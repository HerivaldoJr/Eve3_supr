import type {
  CardDetail,
  CardPricing,
  CardSnapshot,
  FxRates,
  MarketPreference,
  PriceEstimate,
  PriceRecord,
  TrendInfo,
  VariantKey,
} from "./card-types";

const FX_AWESOME_URL = "https://economia.awesomeapi.com.br/json/last/EUR-BRL,USD-BRL,JPY-BRL";
const FX_FRANKFURTER_URL = "https://api.frankfurter.dev/v1/latest?base=BRL&symbols=USD,EUR,JPY";
const FX_CDN_URLS = [
  "https://cdn.jsdelivr.net/npm/@fawazahmed0/currency-api@latest/v1/currencies/brl.json",
  "https://latest.currency-api.pages.dev/v1/currencies/brl.json",
];
const FX_STORAGE_KEY = "pokefichario.fx.v2";
const FX_TTL = 60 * 60 * 1000;
const FALLBACK_FX: FxRates = { fetchedAt: 0, fallback: true };

function record(value: unknown): PriceRecord | undefined {
  return value && typeof value === "object" ? (value as PriceRecord) : undefined;
}

function numberValue(value: unknown): number | undefined {
  const parsed = typeof value === "number" ? value : Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : undefined;
}

function textValue(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function parseAwesomeRate(value: unknown): FxRates["EURBRL"] {
  const item = record(value);
  const bid = item ? numberValue(item["bid"]) : undefined;
  if (!item || !bid) return undefined;
  const timestamp = textValue(item["create_date"]) ?? textValue(item["timestamp"]) ?? new Date().toISOString();
  return { bid, timestamp };
}

function invertRate(perBrl: unknown, timestamp: string): FxRates["EURBRL"] {
  const val = numberValue(perBrl);
  if (!val) return undefined;
  return { bid: Number((1 / val).toFixed(6)), timestamp };
}

async function fetchJsonWithTimeout(url: string, timeoutMs = 8000): Promise<Record<string, unknown>> {
  const response = await fetch(url, {
    headers: { Accept: "application/json" },
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return (await response.json()) as Record<string, unknown>;
}

async function fetchFromAwesomeApi(): Promise<FxRates | undefined> {
  const raw = await fetchJsonWithTimeout(FX_AWESOME_URL, 8000);
  const eur = parseAwesomeRate(raw["EURBRL"]);
  const usd = parseAwesomeRate(raw["USDBRL"]);
  if (!eur || !usd) return undefined;
  return {
    EURBRL: eur,
    USDBRL: usd,
    JPYBRL: parseAwesomeRate(raw["JPYBRL"]),
    provider: "AwesomeAPI",
    fallback: false,
    fetchedAt: Date.now(),
  };
}

async function fetchFromFrankfurter(): Promise<FxRates | undefined> {
  const raw = await fetchJsonWithTimeout(FX_FRANKFURTER_URL, 8000);
  const ratesMap = record(raw["rates"]);
  if (!ratesMap) return undefined;
  const ts = textValue(raw["date"]) ?? new Date().toISOString();
  const eur = invertRate(ratesMap["EUR"], ts);
  const usd = invertRate(ratesMap["USD"], ts);
  if (!eur || !usd) return undefined;
  return {
    EURBRL: eur,
    USDBRL: usd,
    JPYBRL: invertRate(ratesMap["JPY"], ts),
    provider: "Frankfurter (BCE)",
    fallback: false,
    fetchedAt: Date.now(),
  };
}

async function fetchFromCurrencyCdn(url: string): Promise<FxRates | undefined> {
  const raw = await fetchJsonWithTimeout(url, 8000);
  const brlMap = record(raw["brl"]);
  if (!brlMap) return undefined;
  const ts = textValue(raw["date"]) ?? new Date().toISOString();
  const eur = invertRate(brlMap["eur"], ts);
  const usd = invertRate(brlMap["usd"], ts);
  if (!eur || !usd) return undefined;
  return {
    EURBRL: eur,
    USDBRL: usd,
    JPYBRL: invertRate(brlMap["jpy"], ts),
    provider: "Currency CDN",
    fallback: false,
    fetchedAt: Date.now(),
  };
}

function readSavedRates(): FxRates | undefined {
  try {
    const raw = localStorage.getItem(FX_STORAGE_KEY);
    if (!raw) return undefined;
    const parsed = JSON.parse(raw) as FxRates;
    return parsed &&
      typeof parsed.fetchedAt === "number" &&
      parsed.EURBRL &&
      parsed.USDBRL &&
      !parsed.fallback &&
      parsed.EURBRL.bid > 0 &&
      parsed.USDBRL.bid > 0
      ? parsed
      : undefined;
  } catch {
    return undefined;
  }
}

export async function getFxRates(force = false): Promise<FxRates> {
  const saved = typeof window !== "undefined" ? readSavedRates() : undefined;
  if (!force && saved && Date.now() - saved.fetchedAt < FX_TTL) return saved;

  const providers: Array<() => Promise<FxRates | undefined>> = [
    fetchFromAwesomeApi,
    fetchFromFrankfurter,
    ...FX_CDN_URLS.map((url) => () => fetchFromCurrencyCdn(url)),
  ];

  for (const queryProvider of providers) {
    try {
      const rates = await queryProvider();
      if (rates && !rates.fallback) {
        if (typeof window !== "undefined") {
          localStorage.setItem(FX_STORAGE_KEY, JSON.stringify(rates));
        }
        return rates;
      }
    } catch {
      // Failover silencioso para a próxima fonte gratuita sem trava
    }
  }

  return saved ? { ...saved, stale: true } : { ...FALLBACK_FX, fetchedAt: Date.now() };
}

function variantMarket(card: CardDetail | CardSnapshot, variant: VariantKey): CardPricing | undefined {
  const variants = card.variants_detailed ?? [];
  const normalized = variant.toLowerCase();
  const match = variants.find((item) => (item.type ?? "").toLowerCase() === normalized);
  return match?.pricing;
}

function readCardmarket(card: CardDetail | CardSnapshot, variant: VariantKey) {
  const variantPricing = variantMarket(card, variant);
  if ((variant === "reverse" || variant === "firstEdition" || variant === "wPromo") && !variantPricing?.cardmarket) {
    return undefined;
  }
  const cm = record(variantPricing?.cardmarket) ?? record(card.pricing?.cardmarket);
  if (!cm) return undefined;
  const isFoil = variant === "holo" || variant === "reverse";
  const amount = isFoil
    ? numberValue(cm["trend-holo"]) ?? numberValue(cm["avg-holo"]) ?? numberValue(cm["avg7-holo"])
    : numberValue(cm["trend"]) ?? numberValue(cm["avg"]) ?? numberValue(cm["avg7"]) ?? numberValue(cm["avg30"]);

  const avg7 = isFoil ? numberValue(cm["avg7-holo"]) : numberValue(cm["avg7"]);
  const avg30 = isFoil ? numberValue(cm["avg30-holo"]) : numberValue(cm["avg30"]);
  const trend: TrendInfo | undefined =
    avg7 && avg30 ? { avg7, avg30, pct7vs30: ((avg7 - avg30) / avg30) * 100 } : avg7 || avg30 ? { avg7, avg30 } : undefined;

  if (!amount) return { trend };
  return {
    source: "Cardmarket" as const,
    sourceCurrency: "EUR" as const,
    amount,
    updated: textValue(cm["updated"]),
    trend,
  };
}

function readTcgplayer(card: CardDetail | CardSnapshot, variant: VariantKey) {
  const variantPricing = variantMarket(card, variant);
  const tp = record(variantPricing?.tcgplayer) ?? record(card.pricing?.tcgplayer);
  if (!tp) return undefined;
  if (!["normal", "reverse", "holo", "firstEdition"].includes(variant) && !variantPricing?.tcgplayer) {
    return undefined;
  }

  const playerKey =
    variant === "reverse"
      ? "reverse-holofoil"
      : variant === "holo"
        ? "holofoil"
        : variant === "firstEdition"
          ? "1st-edition"
          : "normal";

  const playerVariant = record(tp[playerKey]);
  const amount =
    numberValue(playerVariant?.["marketPrice"]) ??
    numberValue(playerVariant?.["midPrice"]) ??
    numberValue(playerVariant?.["lowPrice"]);

  if (!amount) return undefined;
  return {
    source: "TCGplayer" as const,
    sourceCurrency: "USD" as const,
    amount,
    updated: textValue(tp["updated"]) ?? textValue(playerVariant?.["updated"]),
  };
}

export function priceFor(
  card: CardDetail | CardSnapshot,
  variant: VariantKey,
  rates?: FxRates,
  preference: MarketPreference = "cardmarket",
): PriceEstimate | undefined {
  const cm = readCardmarket(card, variant);
  const tp = readTcgplayer(card, variant);

  const cmValid = cm && "amount" in cm && typeof cm.amount === "number" ? cm : undefined;
  const primary = preference === "tcgplayer" ? tp ?? cmValid : cmValid ?? tp;
  const secondary = preference === "tcgplayer" ? cmValid : tp;

  if (!primary || !("amount" in primary) || typeof primary.amount !== "number") return undefined;

  const rate = primary.sourceCurrency === "EUR" ? rates?.EURBRL : rates?.USDBRL;
  const secRate = secondary ? (secondary.sourceCurrency === "EUR" ? rates?.EURBRL : rates?.USDBRL) : undefined;

  return {
    source: primary.source,
    sourceCurrency: primary.sourceCurrency,
    sourceAmount: primary.amount,
    brlAmount: rate && Number.isFinite(rate.bid) && rate.bid > 0 ? primary.amount * rate.bid : undefined,
    sourceUpdated: primary.updated,
    fxUpdated: rate?.timestamp,
    altSource:
      secondary && "amount" in secondary && typeof secondary.amount === "number" && secondary.source !== primary.source
        ? {
            source: secondary.source,
            sourceCurrency: secondary.sourceCurrency,
            sourceAmount: secondary.amount,
            brlAmount: secRate && Number.isFinite(secRate.bid) && secRate.bid > 0 ? secondary.amount * secRate.bid : undefined,
          }
        : undefined,
    trend: cm?.trend,
  };
}

export function suggestedSalePrice(brl?: number): number | undefined {
  if (!brl || !Number.isFinite(brl) || brl <= 0) return undefined;
  return Math.max(0.5, Math.round(brl * 2) / 2);
}

export function availableVariants(card: CardDetail | CardSnapshot): Array<{ key: VariantKey; label: string }> {
  const labels: Record<string, string> = {
    normal: "Normal",
    holo: "Holo",
    reverse: "Reverse holo",
    firstEdition: "1ª edição",
    wPromo: "Promo",
  };
  const order = ["normal", "holo", "reverse", "firstEdition", "wPromo"];
  const flags = card.variants ?? {};
  const known = order.filter((key) => flags[key]);
  const fromDetailed = (card.variants_detailed ?? [])
    .map((variant) => variant.type)
    .filter((type): type is string => Boolean(type));
  const keys = known.length ? known : [...new Set(fromDetailed)];
  const normalized = keys.length ? keys : ["normal"];
  return normalized.map((key) => ({ key, label: labels[key] ?? key.replace(/([a-z])([A-Z])/g, "$1 $2") }));
}

export function defaultVariant(card: CardDetail | CardSnapshot): VariantKey {
  const variants = availableVariants(card);
  return variants[0]?.key ?? "normal";
}

export function formatBRL(value: number): string {
  return new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" }).format(value);
}

export function formatSourcePrice(amount: number, currency: "EUR" | "USD"): string {
  return new Intl.NumberFormat("pt-BR", { style: "currency", currency, maximumFractionDigits: 2 }).format(amount);
}

export function formatDate(value?: string): string | undefined {
  if (!value) return undefined;
  if (value === "Reserva offline") return value;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return new Intl.DateTimeFormat("pt-BR", { dateStyle: "short", timeStyle: "short" }).format(date);
}
