import type { CardCandidate, CardDetail, CardLanguage, PokemonSetSummary, TcgGame } from "./card-types";
import {
  ensureVisualIndexLoaded,
  getIndexedImageById,
  getIndexedPokemonSets,
  getIndexedSetCards,
  searchLocalCatalog,
} from "./visual-index";

const TCGDEX_API = "https://api.tcgdex.net/v2";
const OPTCG_API = "https://optcgapi.com/api";
const SCRYFALL_API = "https://api.scryfall.com";
const LORCAST_API = "https://api.lorcast.com/v0";

const cache = new Map<string, { expires: number; value: unknown }>();
const SEARCH_TTL = 5 * 60 * 1000;
const DETAIL_TTL = 20 * 60 * 1000;
const SETS_TTL = 24 * 60 * 60 * 1000;

const PROMO_BY_ERA: Record<string, string> = {
  swsh: "swshp",
  hgss: "hgssp",
  svp: "svp",
  mep: "mep",
  sm: "smp",
  xy: "xyp",
  bw: "bwp",
  dp: "dpp",
};

async function getJson<T>(url: string, ttl = SEARCH_TTL): Promise<T> {
  const cached = cache.get(url);
  if (cached && cached.expires > Date.now()) return cached.value as T;
  const response = await fetch(url, {
    headers: { Accept: "application/json" },
    signal: AbortSignal.timeout(12000),
  });
  if (!response.ok) throw new Error(`API respondeu ${response.status}`);
  const value = (await response.json()) as T;
  if (cache.size >= 250) {
    const oldest = cache.keys().next().value;
    if (oldest) cache.delete(oldest);
  }
  cache.set(url, { expires: Date.now() + ttl, value });
  return value;
}

export function normalizeText(value: string): string {
  return value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

export function normalizeCollectorNumber(value: string): string {
  return value
    .trim()
    .toUpperCase()
    .replace(/^0+(?=\d)/, "")
    .replace(/([A-Z])0+(?=\d)/g, "$1");
}

export function collectorNumberForms(value: string): string[] {
  const normalized = normalizeCollectorNumber(value);
  if (!normalized) return [];
  if (!/^\d+$/.test(normalized)) return [normalized];
  return [...new Set([normalized, normalized.padStart(2, "0"), normalized.padStart(3, "0")])];
}

export function parseQueryInput(rawQuery: string, explicitNumber?: string, explicitTotal?: string): {
  cleanTerm: string;
  collectorNumber?: string;
  collectorTotal?: number;
  promoPrefix?: string;
  promoNum?: number;
} {
  const trimmed = rawQuery.trim();
  const promoMatch = trimmed.match(/^#?\s*(swsh|hgss|svp|mep|sm|xy|bw|dp)\s*[-#]?\s*(?:en\s*-?\s*)?0*(\d{1,3})$/i);
  if (promoMatch && promoMatch[1] && promoMatch[2]) {
    return {
      cleanTerm: "",
      promoPrefix: promoMatch[1].toLowerCase(),
      promoNum: Number(promoMatch[2]),
    };
  }

  const slashMatch = trimmed.match(/\b0*(\d{1,3})\s*\/\s*0*(\d{1,3})\b/);
  const soloNumMatch = !slashMatch ? trimmed.match(/^#?\s*0*(\d{1,3})$/) : null;
  const collectorNumber = explicitNumber
    ? normalizeCollectorNumber(explicitNumber)
    : slashMatch?.[1]
      ? normalizeCollectorNumber(slashMatch[1])
      : soloNumMatch?.[1]
        ? normalizeCollectorNumber(soloNumMatch[1])
        : undefined;

  const parsedTotal = explicitTotal
    ? Number(normalizeCollectorNumber(explicitTotal))
    : slashMatch?.[2]
      ? Number(normalizeCollectorNumber(slashMatch[2]))
      : undefined;

  const cleanTerm = trimmed
    .replace(/\b0*\d{1,3}\s*\/\s*0*\d{1,3}\b/g, " ")
    .replace(/^#?\s*0*\d{1,3}$/, "")
    .trim();

  return {
    cleanTerm,
    collectorNumber: collectorNumber || undefined,
    collectorTotal: parsedTotal && Number.isFinite(parsedTotal) && parsedTotal > 0 ? parsedTotal : undefined,
  };
}

function cardListUrl(language: "pt" | "en", field: string, value: string, itemsPerPage = 80): string {
  const params = new URLSearchParams();
  params.set(field, value);
  params.set("pagination:page", "1");
  params.set("pagination:itemsPerPage", String(itemsPerPage));
  return `${TCGDEX_API}/${language}/cards?${params.toString()}`;
}

let setsIndexPromise: Promise<Map<string, PokemonSetSummary>> | undefined;

const ptSetIds = new Set<string>();

export async function getPokemonSets(language: "pt" | "en" = "pt"): Promise<PokemonSetSummary[]> {
  try {
    const raw = await getJson<PokemonSetSummary[]>(`${TCGDEX_API}/${language}/sets`, SETS_TTL);
    return [...raw].reverse();
  } catch (err) {
    await ensureVisualIndexLoaded().catch(() => undefined);
    const localSets = getIndexedPokemonSets();
    if (localSets.length > 0) return localSets;
    throw err;
  }
}

async function getSetsOfficialCounts(): Promise<Map<string, PokemonSetSummary>> {
  if (!setsIndexPromise) {
    setsIndexPromise = Promise.allSettled([getPokemonSets("en"), getPokemonSets("pt")]).then(([enRes, ptRes]) => {
      const map = new Map<string, PokemonSetSummary>();
      if (enRes.status === "fulfilled") {
        for (const s of enRes.value) map.set(s.id, s);
      }
      if (ptRes.status === "fulfilled") {
        for (const s of ptRes.value) {
          ptSetIds.add(s.id);
          const prev = map.get(s.id);
          map.set(s.id, {
            ...prev,
            ...s,
            cardCount: prev?.cardCount ?? s.cardCount,
            logo: s.logo || prev?.logo,
            symbol: s.symbol || prev?.symbol,
          });
        }
      }
      return map;
    });
  }
  return setsIndexPromise;
}

export function setIdFromCardId(id: string): string {
  const separator = id.lastIndexOf("-");
  return separator > 0 ? id.slice(0, separator) : id;
}

export function scoreCandidate(
  candidate: CardCandidate,
  term: string,
  collectorNumber?: string,
  collectorTotal?: number,
): number {
  let result = 0;
  const name = normalizeText(candidate.name);
  const query = normalizeText(term);
  if (query && name === query) result += 340;
  else if (query && name.startsWith(query)) result += 210;
  else if (query && name.includes(query)) result += 120;

  const wanted = collectorNumber ? normalizeCollectorNumber(collectorNumber) : "";
  const actual = normalizeCollectorNumber(candidate.localId);
  if (wanted && actual === wanted) result += 200;

  const setOfficial = candidate.set?.cardCount?.official;
  if (collectorTotal && setOfficial === collectorTotal) {
    result += 300;
  }

  if (candidate.language === "pt") result += 8;
  if (candidate.image) result += 15;
  if (typeof candidate.visualScore === "number") {
    result += Math.round(candidate.visualScore * 3.8);
  }
  return result;
}

async function searchPokemonPromo(prefix: string, num: number): Promise<CardCandidate[]> {
  const setId = PROMO_BY_ERA[prefix];
  if (!setId) return [];
  const [ptSet, enSet] = await Promise.allSettled([
    getJson<{ id: string; name: string; logo?: string; cards?: Array<Omit<CardCandidate, "language">> }>(`${TCGDEX_API}/pt/sets/${setId}`),
    getJson<{ id: string; name: string; logo?: string; cards?: Array<Omit<CardCandidate, "language">> }>(`${TCGDEX_API}/en/sets/${setId}`),
  ]);
  const merged = new Map<string, CardCandidate>();
  for (const [lang, res] of [["en", enSet], ["pt", ptSet]] as const) {
    if (res.status !== "fulfilled" || !res.value?.cards) continue;
    for (const c of res.value.cards) {
      if (Number(normalizeCollectorNumber(c.localId)) !== num) continue;
      merged.set(c.id, {
        ...c,
        language: lang,
        game: "pokemon",
        set: { id: res.value.id, name: res.value.name, logo: res.value.logo },
      });
    }
  }
  return [...merged.values()];
}

export async function searchPokemonCards(
  term: string,
  collectorNumber?: string,
  collectorTotal?: number,
  setIdHint?: string,
): Promise<CardCandidate[]> {
  const parsed = parseQueryInput(term, collectorNumber, collectorTotal ? String(collectorTotal) : undefined);
  const localHits = searchLocalCatalog(
    parsed.cleanTerm || term,
    parsed.collectorNumber ?? (parsed.promoNum ? String(parsed.promoNum) : collectorNumber),
    parsed.collectorTotal ?? collectorTotal,
    setIdHint ?? (parsed.promoPrefix ? PROMO_BY_ERA[parsed.promoPrefix] : undefined),
    null,
    48,
  );

  if (parsed.promoPrefix && parsed.promoNum) {
    const remotePromos = await searchPokemonPromo(parsed.promoPrefix, parsed.promoNum).catch(() => []);
    const mergedPromo = new Map<string, CardCandidate>();
    for (const c of [...localHits, ...remotePromos]) {
      const prev = mergedPromo.get(c.id);
      mergedPromo.set(c.id, { ...c, image: c.image || prev?.image });
    }
    return [...mergedPromo.values()];
  }

  const cleanTerm = parsed.cleanTerm;
  const targetNumber = parsed.collectorNumber;
  const targetTotal = parsed.collectorTotal;

  const requests: Array<{ language: "pt" | "en"; promise: Promise<Array<Omit<CardCandidate, "language">>> }> = [];
  const languages: Array<"pt" | "en"> = ["pt", "en"];

  if (cleanTerm) {
    for (const language of languages) {
      requests.push({ language, promise: getJson(cardListUrl(language, "name", cleanTerm)) });
      requests.push({ language, promise: getJson(cardListUrl(language, "set.name", cleanTerm)) });
    }
  }

  if (targetNumber) {
    const forms = collectorNumberForms(targetNumber);
    for (const language of languages) {
      for (const form of forms) {
        requests.push({ language, promise: getJson(cardListUrl(language, "localId", form, 200)) });
      }
    }
  }

  if (requests.length === 0 && localHits.length === 0) return [];
  const setsMap = await getSetsOfficialCounts().catch(() => new Map<string, PokemonSetSummary>());

  // Se soubermos o total oficial impresso (ex.: /086) ou setIdHint (ex.: me04/mep), busca exatamente a carta no set!
  if (targetNumber && (targetTotal || setIdHint)) {
    const matchingSetIds = setIdHint
      ? [setIdHint]
      : [...setsMap.values()]
          .filter((s) => s.cardCount?.official === targetTotal)
          .slice(0, 8)
          .map((s) => s.id);
    const wantedNorm = normalizeCollectorNumber(targetNumber);
    for (const setId of matchingSetIds) {
      const setLang: "pt" | "en" = ptSetIds.has(setId) ? "pt" : "en";
      requests.push({
        language: setLang,
        promise: getJson<{ name?: string; cards?: Array<Omit<CardCandidate, "language">> }>(
          `${TCGDEX_API}/${setLang}/sets/${encodeURIComponent(setId)}`,
          SETS_TTL,
        )
          .then((s) =>
            (s.cards ?? [])
              .filter((c) => normalizeCollectorNumber(c.localId) === wantedNorm)
              .map((c) => ({ ...c, set: { id: setId, name: s.name } })),
          )
          .catch(() => []),
      });
    }
  }

  const responses = await Promise.allSettled(requests.map((r) => r.promise));

  const candidates = new Map<string, CardCandidate>();
  for (const loc of localHits) {
    candidates.set(loc.id, loc);
  }
  let successfulLists = localHits.length > 0 ? 1 : 0;

  responses.forEach((response, index) => {
    const req = requests[index];
    if (!req || response.status !== "fulfilled" || !Array.isArray(response.value)) return;
    successfulLists += 1;
    const language = req.language;
    for (const raw of response.value) {
      if (!raw?.id || !raw.name || !raw.localId) continue;
      const setId = raw.set?.id || setIdFromCardId(raw.id);
      const setMeta = setsMap.get(setId);
      const prev = candidates.get(raw.id);
      const candidate: CardCandidate = {
        ...raw,
        image: raw.image || prev?.image,
        language: prev?.language === "pt" ? "pt" : language,
        game: "pokemon",
        set: {
          id: setId,
          name: raw.set?.name || prev?.set?.name || setMeta?.name || setId.toUpperCase(),
          logo: raw.set?.logo || setMeta?.logo,
          symbol: raw.set?.symbol || setMeta?.symbol,
          cardCount: raw.set?.cardCount || prev?.set?.cardCount || setMeta?.cardCount,
        },
      };
      if (!prev || (prev.language !== "pt" && language === "pt") || (!prev.image && candidate.image)) {
        candidates.set(candidate.id, candidate);
      }
    }
  });

  if (successfulLists === 0) {
    throw new Error("Não consegui acessar o catálogo TCGdex. Verifique sua conexão e tente novamente.");
  }

  return [...candidates.values()]
    .sort((a, b) => scoreCandidate(b, cleanTerm, targetNumber, targetTotal) - scoreCandidate(a, cleanTerm, targetNumber, targetTotal))
    .slice(0, 60);
}

interface ScryfallCardRaw {
  id: string;
  name: string;
  collector_number: string;
  set: string;
  set_name: string;
  rarity?: string;
  image_uris?: { small?: string; normal?: string };
  card_faces?: Array<{ image_uris?: { small?: string; normal?: string } }>;
  prices?: { usd?: string | null; usd_foil?: string | null; eur?: string | null; eur_foil?: string | null };
}

interface LorcastCardRaw {
  id: string;
  name: string;
  collector_number: string;
  rarity?: string;
  set?: { code?: string; name?: string };
  image_uris?: { digital?: { normal?: string; small?: string } };
  prices?: { usd?: string | number | null };
}

interface OnePieceCardRaw {
  card_image_id: string;
  card_name: string;
  card_set_id: string;
  card_image?: string;
  set_name?: string;
  set_id?: string;
  rarity?: string;
  market_price?: number | null;
  inventory_price?: number | null;
}

let onepieceCachePromise: Promise<OnePieceCardRaw[]> | undefined;

export async function searchCards(
  term: string,
  collectorNumber?: string,
  collectorTotal?: number,
  game: TcgGame = "pokemon",
  setIdHint?: string,
): Promise<CardCandidate[]> {
  if (game === "pokemon") {
    return searchPokemonCards(term, collectorNumber, collectorTotal, setIdHint);
  }

  const q = term.trim();
  if (!q) return [];

  if (game === "magic") {
    const res = await getJson<{ data?: ScryfallCardRaw[] }>(
      `${SCRYFALL_API}/cards/search?q=${encodeURIComponent(q)}&unique=prints&order=released`,
    ).catch(() => ({ data: [] }));
    return (res.data || []).slice(0, 40).map((c) => {
      const img = c.image_uris?.normal || c.card_faces?.[0]?.image_uris?.normal;
      const usd = Number(c.prices?.usd || c.prices?.usd_foil || 0) || undefined;
      return {
        id: `mtg-${c.id}`,
        localId: c.collector_number,
        name: c.name,
        image: img,
        rarity: c.rarity,
        set: { id: c.set, name: c.set_name },
        language: "en" as const,
        game: "magic" as const,
        usdHint: usd,
      };
    });
  }

  if (game === "lorcana") {
    const res = await getJson<{ results?: LorcastCardRaw[] }>(
      `${LORCAST_API}/cards/search?q=${encodeURIComponent(q)}`,
    ).catch(() => ({ results: [] }));
    return (res.results || []).slice(0, 40).map((c) => ({
      id: `lor-${c.id}`,
      localId: c.collector_number,
      name: c.name,
      image: c.image_uris?.digital?.normal || c.image_uris?.digital?.small,
      rarity: c.rarity,
      set: { id: c.set?.code, name: c.set?.name || "Disney Lorcana" },
      language: "en" as const,
      game: "lorcana" as const,
      usdHint: Number(c.prices?.usd || 0) || undefined,
    }));
  }

  // One Piece
  if (!onepieceCachePromise) {
    onepieceCachePromise = Promise.all([
      getJson<OnePieceCardRaw[]>(`${OPTCG_API}/allSetCards/`, SETS_TTL).catch(() => []),
      getJson<OnePieceCardRaw[]>(`${OPTCG_API}/allSTCards/`, SETS_TTL).catch(() => []),
    ]).then(([sets, decks]) => [...sets, ...decks]);
  }
  const all = await onepieceCachePromise;
  const f = normalizeText(q);
  const unique = new Map<string, CardCandidate>();
  for (const c of all) {
    if (!c.card_image_id) continue;
    const hay = normalizeText(`${c.card_name} ${c.card_image_id} ${c.card_set_id}`);
    if (!hay.includes(f)) continue;
    const safePrice =
      c.market_price && c.market_price === c.inventory_price && c.market_price > 1000
        ? undefined
        : c.market_price ?? undefined;
    unique.set(c.card_image_id, {
      id: `op-${c.card_image_id}`,
      localId: c.card_set_id || c.card_image_id,
      name: c.card_name,
      image: c.card_image,
      rarity: c.rarity,
      set: { id: c.set_id, name: c.set_name || "One Piece Card Game" },
      language: "en",
      game: "onepiece",
      usdHint: safePrice,
    });
    if (unique.size >= 40) break;
  }
  return [...unique.values()];
}

export async function getPokemonSetCards(setId: string): Promise<{ set: PokemonSetSummary; cards: CardCandidate[] }> {
  await ensureVisualIndexLoaded().catch(() => undefined);
  const [ptRes, enRes] = await Promise.allSettled([
    getJson<PokemonSetSummary & { cards?: Array<Omit<CardCandidate, "language">> }>(`${TCGDEX_API}/pt/sets/${encodeURIComponent(setId)}`, SETS_TTL),
    getJson<PokemonSetSummary & { cards?: Array<Omit<CardCandidate, "language">> }>(`${TCGDEX_API}/en/sets/${encodeURIComponent(setId)}`, SETS_TTL),
  ]);
  const ptSet = ptRes.status === "fulfilled" ? ptRes.value : undefined;
  const enSet = enRes.status === "fulfilled" ? enRes.value : undefined;
  const baseSet = ptSet || enSet;
  if (!baseSet) {
    const offlineFallback = getIndexedSetCards(setId);
    if (offlineFallback) return offlineFallback;
    throw new Error("Coleção não encontrada no catálogo TCGdex.");
  }

  const ptCards = new Map((ptSet?.cards || []).map((c) => [c.id, c]));
  const rawList = enSet?.cards?.length ? enSet.cards : ptSet?.cards || [];
  const cards: CardCandidate[] = rawList.map((c) => {
    const ptCard = ptCards.get(c.id);
    const fallbackImg = getIndexedImageById(c.id);
    return {
      id: c.id,
      localId: ptCard?.localId || c.localId,
      name: ptCard?.name || c.name,
      image: ptCard?.image || c.image || fallbackImg,
      language: ptCard ? "pt" : "en",
      game: "pokemon",
      set: {
        id: baseSet.id,
        name: ptSet?.name || baseSet.name,
        logo: ptSet?.logo || enSet?.logo,
        cardCount: enSet?.cardCount || ptSet?.cardCount,
      },
    };
  });

  return {
    set: {
      id: baseSet.id,
      name: ptSet?.name || baseSet.name,
      logo: ptSet?.logo || enSet?.logo,
      symbol: ptSet?.symbol || enSet?.symbol,
      cardCount: enSet?.cardCount || ptSet?.cardCount,
      releaseDate: enSet?.releaseDate || ptSet?.releaseDate,
    },
    cards,
  };
}

async function getPokemonCard(language: "pt" | "en", id: string): Promise<CardDetail> {
  const url = `${TCGDEX_API}/${language}/cards/${encodeURIComponent(id)}`;
  const result = await getJson<Omit<CardDetail, "language">>(url, DETAIL_TTL);
  return { ...result, language, game: "pokemon" };
}

/** Busca ficha localizada (pt) combinada com dados de mercado completos (en). */
export async function getCardDetail(candidate: CardCandidate): Promise<CardDetail> {
  if (candidate.game && candidate.game !== "pokemon") {
    return {
      ...candidate,
      pricing: candidate.usdHint
        ? { tcgplayer: { unit: "USD", normal: { marketPrice: candidate.usdHint } } }
        : undefined,
      variants: { normal: true },
    };
  }

  const [localizedRes, marketRes] = await Promise.allSettled([
    candidate.language === "en" ? Promise.reject(new Error("en-only")) : getPokemonCard("pt", candidate.id),
    getPokemonCard("en", candidate.id),
  ]);
  const localized = localizedRes.status === "fulfilled" ? localizedRes.value : undefined;
  const market = marketRes.status === "fulfilled" ? marketRes.value : undefined;

  if (!localized && !market) {
    // Fallback offline quando estiver sem internet usando o candidato local
    return {
      id: candidate.id,
      localId: candidate.localId,
      name: candidate.name,
      image: candidate.image,
      set: candidate.set,
      rarity: candidate.rarity,
      language: candidate.language,
      game: "pokemon",
    };
  }
  const base = market ?? localized!;

  // Recupera arte oficial via TCGplayer CDN para promos sem campo image no TCGdex (ex.: Slowpoke mep-086)
  let resolvedImage = localized?.image || base.image || candidate.image;
  if (!resolvedImage) {
    const vdList = (market?.variants_detailed ?? localized?.variants_detailed ?? []) as Array<{
      thirdParty?: { tcgplayer?: number };
    }>;
    let tcgPid = vdList.find((v) => v.thirdParty?.tcgplayer)?.thirdParty?.tcgplayer;
    if (!tcgPid) {
      const tcgPricing = (market?.pricing?.tcgplayer ?? localized?.pricing?.tcgplayer) as
        | Record<string, { productId?: number }>
        | undefined;
      if (tcgPricing) {
        for (const val of Object.values(tcgPricing)) {
          if (val && typeof val === "object" && typeof val.productId === "number") {
            tcgPid = val.productId;
            break;
          }
        }
      }
    }
    if (tcgPid) {
      resolvedImage = `https://tcgplayer-cdn.tcgplayer.com/product/${tcgPid}_in_1000x1000.jpg`;
    }
  }

  return {
    ...base,
    name: localized?.name || base.name,
    localId: localized?.localId || base.localId,
    image: resolvedImage,
    set: localized?.set?.name ? { ...base.set, ...localized.set, cardCount: base.set?.cardCount ?? localized.set?.cardCount } : base.set,
    rarity: localized?.rarity || base.rarity,
    language: localized ? "pt" : "en",
    game: "pokemon",
    pricing: market?.pricing ?? localized?.pricing,
    variants_detailed: market?.variants_detailed ?? localized?.variants_detailed,
    variants: market?.variants ?? localized?.variants,
  };
}

export function cardImageUrl(image?: string, quality: "low" | "high" = "low"): string | undefined {
  if (!image) return undefined;
  if (/^https?:\/\/.+\.(?:webp|png|jpg|jpeg|avif)(?:\?.*)?$/i.test(image)) return image;
  if (image.includes("assets.tcgdex.net")) {
    return `${image.replace(/\/$/, "")}/${quality}.webp`;
  }
  return image;
}

export function setCodeFromCardId(id: string): string {
  const separator = id.lastIndexOf("-");
  return separator > 0 ? id.slice(0, separator).toUpperCase() : "TCG";
}

export function toSnapshot(detail: CardDetail): CardDetail {
  return {
    id: detail.id,
    localId: detail.localId,
    name: detail.name,
    image: detail.image,
    set: detail.set,
    rarity: detail.rarity,
    language: detail.language,
    game: detail.game ?? "pokemon",
    usdHint: detail.usdHint,
    variants: detail.variants,
    variants_detailed: detail.variants_detailed,
    pricing: detail.pricing,
  };
}
