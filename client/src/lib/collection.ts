import type {
  BinderShelf,
  CardCondition,
  CardDetail,
  CardEntry,
  CardSnapshot,
  FxRates,
  MarketPreference,
  VariantKey,
} from "./card-types";
import { priceFor } from "./pricing";

const STORAGE_KEY = "pokefichario.collection.v1";
const PREF_KEY = "pokefichario.market_pref.v1";

export const CONDITION_LABELS: CardCondition[] = ["NM", "M", "LP", "MP", "HP", "DMG", "Graduada"];

export function loadMarketPreference(): MarketPreference {
  try {
    return localStorage.getItem(PREF_KEY) === "tcgplayer" ? "tcgplayer" : "cardmarket";
  } catch {
    return "cardmarket";
  }
}

export function saveMarketPreference(pref: MarketPreference): void {
  localStorage.setItem(PREF_KEY, pref);
}

export function snapshotCard(card: CardDetail): CardSnapshot {
  return {
    id: card.id,
    localId: card.localId,
    name: card.name,
    image: card.image,
    set: card.set,
    rarity: card.rarity,
    language: card.language,
    game: card.game ?? "pokemon",
    usdHint: card.usdHint,
    variants: card.variants,
    variants_detailed: card.variants_detailed,
    pricing: card.pricing,
  };
}

export function entryKey(
  card: CardSnapshot,
  variant: VariantKey,
  shelf: BinderShelf = "colecao",
  condition: CardCondition = "NM",
): string {
  return JSON.stringify([shelf, card.game ?? "pokemon", card.language, card.id, variant, condition]);
}

function money(v: unknown): boolean {
  return v === undefined || (typeof v === "number" && Number.isFinite(v) && v >= 0);
}

function validEntry(value: unknown): value is CardEntry {
  if (!value || typeof value !== "object") return false;
  const e = value as Partial<CardEntry>;
  return Boolean(
    typeof e.key === "string" &&
      e.card &&
      typeof e.card.id === "string" &&
      e.card.id.length > 0 &&
      typeof e.card.name === "string" &&
      typeof e.card.localId === "string" &&
      ["pt", "en", "pt-br"].includes(e.card.language) &&
      (!e.card.game || ["pokemon", "magic", "onepiece", "lorcana"].includes(e.card.game)) &&
      typeof e.variant === "string" &&
      e.variant.length > 0 &&
      Number.isSafeInteger(e.quantity) &&
      (e.quantity ?? 0) > 0 &&
      (e.quantity ?? 0) <= 999999 &&
      (!e.shelf || ["colecao", "wishlist", "venda"].includes(e.shelf)) &&
      (!e.condition || CONDITION_LABELS.includes(e.condition)) &&
      money(e.paidBrl) &&
      money(e.askingBrl),
  );
}

function canonical(e: CardEntry): CardEntry {
  const shelf = e.shelf ?? "colecao";
  const condition = e.condition ?? "NM";
  return { ...e, shelf, condition, key: entryKey(e.card, e.variant, shelf, condition) };
}

export function loadCollection(): CardEntry[] {
  const raw = localStorage.getItem(STORAGE_KEY);
  return raw ? parseCollectionImport(raw) : [];
}

export function saveCollection(entries: CardEntry[]): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ schemaVersion: 1, entries }));
  } catch {
    throw new Error("Não foi possível salvar. Faça um backup antes de fechar esta página.");
  }
}

export function addToCollection(
  entries: CardEntry[],
  card: CardDetail,
  variant: VariantKey,
  options?: {
    shelf?: BinderShelf | undefined;
    condition?: CardCondition | undefined;
    paidBrl?: number | undefined;
    askingBrl?: number | undefined;
  },
): CardEntry[] {
  const shelf = options?.shelf ?? "colecao";
  const condition = options?.condition ?? "NM";
  const snapshot = snapshotCard(card);
  const key = entryKey(snapshot, variant, shelf, condition);
  if (!money(options?.paidBrl) || !money(options?.askingBrl)) {
    throw new Error("Informe valores positivos ou zero.");
  }
  const existing = entries.find((e) => e.key === key);
  if (existing && existing.quantity >= 999999) {
    throw new Error("Quantidade acima do limite.");
  }
  if (existing) {
    return entries.map((e) => (e.key === key ? { ...e, card: snapshot, quantity: e.quantity + 1 } : e));
  }
  return [
    ...entries,
    {
      key,
      card: snapshot,
      variant,
      quantity: 1,
      addedAt: new Date().toISOString(),
      shelf,
      condition,
      paidBrl: options?.paidBrl,
      askingBrl: options?.askingBrl,
    },
  ];
}

export function setEntryQuantity(entries: CardEntry[], key: string, quantity: number): CardEntry[] {
  if (!Number.isSafeInteger(quantity) || quantity > 999999) {
    throw new Error("A quantidade precisa ser um número inteiro válido.");
  }
  return quantity <= 0
    ? entries.filter((e) => e.key !== key)
    : entries.map((e) => (e.key === key ? { ...e, quantity } : e));
}

export function updateEntryMeta(
  entries: CardEntry[],
  key: string,
  patch: Partial<Pick<CardEntry, "shelf" | "condition" | "paidBrl" | "askingBrl" | "notes">>,
): CardEntry[] {
  if (!money(patch.paidBrl) || !money(patch.askingBrl)) {
    throw new Error("Informe valores positivos ou zero.");
  }
  const old = entries.find((e) => e.key === key);
  if (!old) return entries;
  const changed = canonical({ ...old, ...patch });
  const rest = entries.filter((e) => e.key !== key);
  const target = rest.find((e) => e.key === changed.key);
  if (target && target.quantity + changed.quantity > 999999) {
    throw new Error("Quantidade acima do limite.");
  }
  return target
    ? rest.map((e) => (e.key === changed.key ? { ...changed, quantity: target.quantity + changed.quantity } : e))
    : [...rest, changed];
}

export function removeEntry(entries: CardEntry[], key: string): CardEntry[] {
  return entries.filter((e) => e.key !== key);
}

export function exportCollection(entries: CardEntry[]): string {
  return JSON.stringify(
    {
      app: "PokéFichário Pro",
      schemaVersion: 1,
      exportedAt: new Date().toISOString(),
      entries,
    },
    null,
    2,
  );
}

export function exportCollectionCsv(
  entries: CardEntry[],
  rates?: FxRates,
  pref: MarketPreference = "cardmarket",
): string {
  const esc = (v: string | number | undefined) => {
    let s = typeof v === "number" ? v.toFixed(2).replace(".", ",") : String(v ?? "");
    if (/^[\s]*[=+@-]/.test(s)) s = "'" + s;
    return /[;"\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const rows = entries.map((e) => {
    const est = priceFor(e.card, e.variant, rates, pref);
    const unit = est?.brlAmount;
    return [
      e.shelf ?? "colecao",
      e.card.game ?? "pokemon",
      e.card.set?.name ?? e.card.id,
      e.card.localId,
      e.card.name,
      e.variant,
      e.condition ?? "NM",
      String(e.quantity),
      unit,
      unit === undefined ? undefined : unit * e.quantity,
      e.askingBrl,
      est?.source ?? "",
    ]
      .map(esc)
      .join(";");
  });
  return (
    "\uFEFF" +
    [
      [
        "Estante",
        "Jogo",
        "Coleção",
        "Número",
        "Nome",
        "Variante",
        "Condição",
        "Qtd",
        "Referência R$",
        "Total referência R$",
        "Preço pedido R$",
        "Fonte",
      ].join(";"),
      ...rows,
    ].join("\r\n")
  );
}

export function parseCollectionImport(text: string): CardEntry[] {
  if (text.length > 20_000_000) throw new Error("Backup muito grande. O limite é 20 MB.");
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error("Esse arquivo não é um JSON válido.");
  }
  if (!parsed || typeof parsed !== "object") throw new Error("Backup não reconhecido.");
  const p = parsed as { schemaVersion?: number; entries?: unknown };
  if (p.schemaVersion !== 1 || !Array.isArray(p.entries)) {
    throw new Error("Backup não reconhecido do PokéFichário.");
  }
  if (p.entries.length > 50_000 || !p.entries.every(validEntry)) {
    throw new Error("Backup com registros inválidos. Nenhuma carta foi importada.");
  }
  const consolidated = new Map<string, CardEntry>();
  for (const raw of p.entries) {
    const e = canonical(raw);
    const previous = consolidated.get(e.key);
    const quantity = (previous?.quantity ?? 0) + e.quantity;
    if (quantity > 999999) throw new Error("Backup com quantidade acima do limite.");
    consolidated.set(e.key, { ...e, quantity });
  }
  return [...consolidated.values()];
}

export function mergeCollections(current: CardEntry[], imported: CardEntry[]): CardEntry[] {
  const map = new Map(current.map((e) => [e.key, e]));
  for (const raw of imported) {
    const e = canonical(raw);
    const old = map.get(e.key);
    map.set(e.key, old ? { ...old, quantity: Math.max(old.quantity, e.quantity) } : e);
  }
  return [...map.values()];
}
