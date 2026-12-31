export type TcgGame = "pokemon" | "onepiece" | "magic" | "lorcana";
export type CardLanguage = "pt" | "en" | "pt-br";
export type VariantKey = "normal" | "holo" | "reverse" | "firstEdition" | "wPromo" | string;
export type BinderShelf = "colecao" | "wishlist" | "venda";
export type CardCondition = "M" | "NM" | "LP" | "MP" | "HP" | "DMG" | "Graduada";
export type MarketPreference = "tcgplayer" | "cardmarket";

export interface CardSetBrief {
  id?: string;
  name?: string;
  logo?: string;
  symbol?: string;
  cardCount?: {
    official?: number;
    total?: number;
  };
}

export interface CardCandidate {
  id: string;
  localId: string;
  name: string;
  image?: string;
  set?: CardSetBrief;
  rarity?: string;
  language: CardLanguage;
  game?: TcgGame;
  usdHint?: number;
  visualScore?: number;
  matchReason?: string;
}

export interface PriceRecord {
  [key: string]: unknown;
}

export interface CardPricing {
  cardmarket?: PriceRecord | null;
  tcgplayer?: PriceRecord | null;
}

export interface DetailedVariant {
  type?: string;
  subtype?: string;
  foil?: string;
  stamp?: string[];
  pricing?: CardPricing;
}

export interface CardDetail extends CardCandidate {
  category?: string;
  hp?: number;
  types?: string[];
  illustrator?: string;
  regulationMark?: string;
  set?: CardSetBrief;
  rarity?: string;
  variants?: Record<string, boolean>;
  variants_detailed?: DetailedVariant[];
  pricing?: CardPricing;
}

export interface CardSnapshot {
  id: string;
  localId: string;
  name: string;
  image?: string;
  set?: CardSetBrief;
  rarity?: string;
  language: CardLanguage;
  game?: TcgGame;
  usdHint?: number;
  variants?: Record<string, boolean>;
  variants_detailed?: DetailedVariant[];
  pricing?: CardPricing;
}

export interface CardEntry {
  key: string;
  card: CardSnapshot;
  variant: VariantKey;
  quantity: number;
  addedAt: string;
  shelf?: BinderShelf;
  condition?: CardCondition;
  paidBrl?: number;
  askingBrl?: number;
  notes?: string;
}

export interface FxRate {
  bid: number;
  timestamp: string;
}

export interface FxRates {
  EURBRL?: FxRate;
  USDBRL?: FxRate;
  JPYBRL?: FxRate;
  fetchedAt: number;
  provider?: string;
  stale?: boolean;
  fallback?: boolean;
}

export interface TrendInfo {
  avg7?: number;
  avg30?: number;
  pct7vs30?: number;
}

export interface PriceEstimate {
  source: "Cardmarket" | "TCGplayer";
  sourceCurrency: "EUR" | "USD";
  sourceAmount: number;
  brlAmount?: number;
  sourceUpdated?: string;
  fxUpdated?: string;
  altSource?: {
    source: "Cardmarket" | "TCGplayer";
    sourceCurrency: "EUR" | "USD";
    sourceAmount: number;
    brlAmount?: number;
  };
  trend?: TrendInfo;
}

export interface PokemonSetSummary {
  id: string;
  name: string;
  logo?: string;
  symbol?: string;
  cardCount?: {
    official?: number;
    total?: number;
  };
  releaseDate?: string;
}
