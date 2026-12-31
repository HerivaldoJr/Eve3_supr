import { useEffect, useState } from "react";
import { Check, LoaderCircle, TrendingDown, TrendingUp, X } from "lucide-react";
import { toast } from "sonner";
import { useCollection } from "../contexts/CollectionContext";
import type { BinderShelf, CardCandidate, CardCondition, CardDetail, VariantKey } from "../lib/card-types";
import { CONDITION_LABELS } from "../lib/collection";
import {
  availableVariants,
  defaultVariant,
  formatBRL,
  formatDate,
  formatSourcePrice,
  getFxRates,
  priceFor,
  suggestedSalePrice,
} from "../lib/pricing";
import { getCardDetail } from "../lib/tcg";
import { CardArtwork } from "./CardArtwork";

interface Props {
  candidate: CardCandidate | null;
  onClose: () => void;
  onAdd: (
    detail: CardDetail,
    variant: VariantKey,
    options?: { shelf?: BinderShelf | undefined; condition?: CardCondition | undefined },
  ) => void;
}

export default function CardDetailsDialog({ candidate, onClose, onAdd }: Props) {
  const { marketPref } = useCollection();
  const [detail, setDetail] = useState<CardDetail | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [variant, setVariant] = useState<VariantKey>("normal");
  const [shelf, setShelf] = useState<BinderShelf>("colecao");
  const [condition, setCondition] = useState<CardCondition>("NM");
  const [rates, setRates] = useState<Awaited<ReturnType<typeof getFxRates>>>();

  useEffect(() => {
    if (!candidate) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [candidate, onClose]);

  useEffect(() => {
    if (!candidate) return;
    let active = true;
    setLoading(true);
    setError("");
    setDetail(null);
    setShelf("colecao");
    setCondition("NM");
    Promise.all([getCardDetail(candidate), getFxRates()])
      .then(([loaded, currentRates]) => {
        if (!active) return;
        setDetail(loaded);
        setRates(currentRates);
        setVariant(defaultVariant(loaded));
      })
      .catch((caught: unknown) => {
        if (active) setError(caught instanceof Error ? caught.message : "Não consegui abrir a ficha desta carta.");
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [candidate]);

  if (!candidate) return null;
  const estimate = detail ? priceFor(detail, variant, rates, marketPref) : undefined;
  const variants = detail ? availableVariants(detail) : [];
  const saleSuggestion = suggestedSalePrice(estimate?.brlAmount);
  const totalTxt = detail?.set?.cardCount?.official
    ? `/${String(detail.set.cardCount.official).padStart(3, "0")}`
    : "";

  return (
    <div
      className="dialog-backdrop"
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <section className="card-dialog" role="dialog" aria-modal="true" aria-labelledby="card-dialog-title">
        <button className="icon-button dialog-close" type="button" onClick={onClose} aria-label="Fechar ficha">
          <X size={19} />
        </button>
        {loading && (
          <div className="dialog-loading">
            <LoaderCircle className="spin" size={28} />
            <span>Buscando ficha completa e cotações…</span>
          </div>
        )}
        {error && (
          <div className="dialog-error">
            <p>{error}</p>
            <button type="button" className="button-secondary" onClick={onClose}>
              Fechar
            </button>
          </div>
        )}
        {detail && (
          <>
            <div className="dialog-art">
              <CardArtwork image={detail.image} alt={detail.name} quality="high" />
            </div>
            <div className="dialog-info">
              <div className="eyebrow">{detail.set?.name ?? "Coleção TCG"}</div>
              <h2 id="card-dialog-title">{detail.name}</h2>
              <p className="dialog-meta">
                Carta #{detail.localId}
                {totalTxt}
                {detail.rarity ? ` · ${detail.rarity}` : ""}
                {detail.illustrator ? ` · Ilust. ${detail.illustrator}` : ""}
                {detail.regulationMark ? ` · Reg. ${detail.regulationMark}` : ""}
              </p>

              <div className="dialog-controls-grid">
                {variants.length > 0 && (
                  <label className="field-label" htmlFor="card-variant">
                    Versão
                    <select id="card-variant" value={variant} onChange={(event) => setVariant(event.target.value)}>
                      {variants.map((item) => (
                        <option key={item.key} value={item.key}>
                          {item.label}
                        </option>
                      ))}
                    </select>
                  </label>
                )}
                <label className="field-label" htmlFor="card-shelf">
                  Estante
                  <select id="card-shelf" value={shelf} onChange={(e) => setShelf(e.target.value as BinderShelf)}>
                    <option value="colecao">Meu Fichário</option>
                    <option value="wishlist">Wishlist (Quero ter)</option>
                    <option value="venda">Venda / Troca</option>
                  </select>
                </label>
                <label className="field-label" htmlFor="card-condition">
                  Estado
                  <select
                    id="card-condition"
                    value={condition}
                    onChange={(e) => setCondition(e.target.value as CardCondition)}
                  >
                    {CONDITION_LABELS.map((c) => (
                      <option key={c} value={c}>
                        {c}
                      </option>
                    ))}
                  </select>
                </label>
              </div>

              <div className="price-box">
                <div className="price-head-row">
                  <span className="price-label">
                    Estimativa de mercado ({marketPref === "tcgplayer" ? "TCGplayer" : "Cardmarket"})
                  </span>
                  {estimate?.trend?.pct7vs30 !== undefined && (
                    <span className={`trend-pill ${estimate.trend.pct7vs30 >= 0 ? "trend-up" : "trend-down"}`}>
                      {estimate.trend.pct7vs30 >= 0 ? <TrendingUp size={12} /> : <TrendingDown size={12} />}
                      {estimate.trend.pct7vs30 >= 0 ? "+" : ""}
                      {estimate.trend.pct7vs30.toFixed(0)}% (7d vs 30d)
                    </span>
                  )}
                </div>

                {estimate?.brlAmount !== undefined ? (
                  <strong className="price-large">{formatBRL(estimate.brlAmount)}</strong>
                ) : estimate ? (
                  <strong className="price-large price-unavailable">
                    {formatSourcePrice(estimate.sourceAmount, estimate.sourceCurrency)}
                  </strong>
                ) : (
                  <strong className="price-large price-unavailable">Sem cotação disponível</strong>
                )}

                {estimate && (
                  <span className="price-source">
                    {estimate.source}: {formatSourcePrice(estimate.sourceAmount, estimate.sourceCurrency)}
                    {estimate.altSource && (
                      <>
                        {" "}
                        · {estimate.altSource.source}:{" "}
                        {estimate.altSource.brlAmount !== undefined
                          ? `${formatBRL(estimate.altSource.brlAmount)} (${formatSourcePrice(
                              estimate.altSource.sourceAmount,
                              estimate.altSource.sourceCurrency,
                            )})`
                          : formatSourcePrice(estimate.altSource.sourceAmount, estimate.altSource.sourceCurrency)}
                      </>
                    )}
                  </span>
                )}

                {saleSuggestion !== undefined && (
                  <span className="price-sale-hint">
                    Referência arredondada (não avalia estado): {formatBRL(saleSuggestion)}
                  </span>
                )}
                {estimate?.sourceUpdated && (
                  <span className="price-updated">Fonte: {formatDate(estimate.sourceUpdated)}</span>
                )}
                {(rates?.stale || rates?.fallback) && (
                  <span className="price-updated">
                    {rates.fallback
                      ? "Câmbio indisponível. Exibindo a moeda original, sem taxa inventada."
                      : "Usando câmbio em cache."}
                  </span>
                )}
              </div>

              <button
                type="button"
                className="button-primary dialog-add"
                onClick={() => {
                  try {
                    onAdd(detail, variant, { shelf, condition });
                    onClose();
                  } catch (err) {
                    toast.error(err instanceof Error ? err.message : "Não foi possível guardar esta carta.");
                  }
                }}
              >
                <Check size={17} /> Guardar carta
              </button>
            </div>
          </>
        )}
      </section>
    </div>
  );
}
