import { useEffect, useMemo, useRef, useState } from "react";
import { Link } from "wouter";
import {
  AlertCircle,
  ArrowRight,
  Camera,
  Coins,
  Copy,
  Download,
  FileSpreadsheet,
  Heart,
  Layers,
  Minus,
  Plus,
  RefreshCw,
  Search,
  ShieldCheck,
  Sparkles,
  Tag,
  Trash2,
  TrendingDown,
  TrendingUp,
  Upload,
} from "lucide-react";
import { toast } from "sonner";
import AppShell from "../components/AppShell";
import { CardArtwork } from "../components/CardArtwork";
import { useCollection } from "../contexts/CollectionContext";
import type { BinderShelf, CardCondition, CardEntry, FxRates } from "../lib/card-types";
import { CONDITION_LABELS, exportCollection, exportCollectionCsv, parseCollectionImport } from "../lib/collection";
import { formatBRL, formatDate, formatSourcePrice, getFxRates, priceFor, suggestedSalePrice } from "../lib/pricing";
import { setIdFromCardId } from "../lib/tcg";

const SHELVES: Array<{ id: BinderShelf; label: string; emptyHint: string }> = [
  { id: "colecao", label: "Meu Fichário", emptyHint: "Cartas na sua pasta principal aparecerão aqui." },
  { id: "wishlist", label: "Wishlist", emptyHint: "Use a busca ou o scanner e escolha a estante Wishlist." },
  { id: "venda", label: "Venda / Troca", emptyHint: "Separe repetidas ou cartas para vender com sugestão de preço em BRL." },
];

const GAME_TAG: Record<string, string> = {
  pokemon: "Pokémon",
  onepiece: "One Piece",
  magic: "Magic",
  lorcana: "Lorcana",
};

function variantLabel(variant: string): string {
  const labels: Record<string, string> = {
    normal: "Normal",
    holo: "Holo",
    reverse: "Reverse",
    firstEdition: "1ª ed.",
    wPromo: "Promo",
  };
  return labels[variant] ?? variant;
}

export default function Home() {
  const { entries, marketPref, setQuantity, updateMeta, removeCard, importEntries } = useCollection();
  const [rates, setRates] = useState<FxRates>();
  const [refreshingRates, setRefreshingRates] = useState(false);
  const [filter, setFilter] = useState("");
  const [activeShelf, setActiveShelf] = useState<BinderShelf | "todas">("todas");
  const fileInputRef = useRef<HTMLInputElement>(null);

  const refreshRates = async (force = false) => {
    setRefreshingRates(true);
    try {
      const next = await getFxRates(force);
      setRates(next);
      if (force) {
        if (next.fallback) toast.error("Câmbio indisponível. Nenhuma taxa foi inventada.");
        else if (next.stale) toast.warning("Sem atualização: mantendo a última taxa salva.");
        else toast.success("Câmbio EUR / USD atualizado.");
      }
    } finally {
      setRefreshingRates(false);
    }
  };

  useEffect(() => {
    void refreshRates(false);
  }, []);

  const shelfCounts = useMemo(() => {
    const counts: Record<BinderShelf | "todas", number> = {
      todas: 0,
      colecao: 0,
      wishlist: 0,
      venda: 0,
    };
    for (const e of entries) {
      const s = e.shelf ?? "colecao";
      counts.todas += e.quantity;
      counts[s] += e.quantity;
    }
    return counts;
  }, [entries]);

  const summary = useMemo(() => {
    const owned = entries.filter((entry) => (entry.shelf ?? "colecao") !== "wishlist");
    const totalCopies = owned.reduce((sum, entry) => sum + entry.quantity, 0);
    let totalBrl = 0;
    let pricedCount = 0;
    for (const entry of owned) {
      const estimate = priceFor(entry.card, entry.variant, rates, marketPref);
      const unitBrl = estimate?.brlAmount;
      if (unitBrl) {
        totalBrl += unitBrl * entry.quantity;
        pricedCount += entry.quantity;
      }
    }
    const uniqueCount = new Set(owned.map((e) => `${e.card.game ?? "pokemon"}:${e.card.language}:${e.card.id}`)).size;
    return { totalCopies, uniqueCount, totalBrl, pricedCount };
  }, [entries, rates, marketPref]);

  const visibleEntries = useMemo(() => {
    const query = filter.trim().toLowerCase();
    return entries.filter((entry) => {
      const entryShelf = entry.shelf ?? "colecao";
      if (activeShelf !== "todas" && entryShelf !== activeShelf) return false;
      if (!query) return true;
      return `${entry.card.name} ${entry.card.set?.name ?? ""} ${entry.card.localId} ${entry.card.game ?? ""}`
        .toLowerCase()
        .includes(query);
    });
  }, [entries, filter, activeShelf]);

  const handleExportJson = () => {
    const blob = new Blob([exportCollection(entries)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `pokefichario-${new Date().toISOString().slice(0, 10)}.json`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 30000);
    toast.success("Backup JSON exportado.");
  };

  const handleExportCsv = () => {
    const blob = new Blob([exportCollectionCsv(entries, rates, marketPref)], {
      type: "text/csv;charset=utf-8",
    });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `pokefichario-${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 30000);
    toast.success("Planilha CSV (Excel PT-BR) exportada.");
  };

  const handleCopyList = async () => {
    const lines = visibleEntries.map((e) => {
      const setCode = (e.card.set?.id ?? e.card.id.split("-")[0] ?? "").toUpperCase();
      return `${e.quantity}x ${e.card.name} (${setCode} #${e.card.localId}) [${e.condition ?? "NM"}]`;
    });
    try {
      await navigator.clipboard.writeText(lines.join("\n"));
      toast.success(`${lines.length} item(ns) copiado(s) para a área de transferência.`);
    } catch {
      toast.error("Não consegui copiar automaticamente neste navegador.");
    }
  };

  const handleImport = async (file?: File) => {
    if (!file) return;
    try {
      if (file.size > 20_000_000) throw new Error("O limite do backup é 20 MB.");
      const imported = parseCollectionImport(await file.text());
      importEntries(imported);
      toast.success(`${imported.length} carta(s) importadas para o fichário.`);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Não consegui ler esse arquivo.");
    }
  };

  return (
    <AppShell>
      <section className="dashboard-intro">
        <div className="intro-copy">
          <span className="eyebrow">
            <Sparkles size={14} /> SEU FICHÁRIO DIGITAL MULTI-TCG
          </span>
          <h1>
            Organize sua coleção e acompanhe valores <span>sem dor de cabeça</span>.
          </h1>
          <p>
            Escaneie pela câmera, busque por nome ou número oficial, navegue por expansões e converta Cardmarket (€)
            e TCGplayer (US$) para real no mesmo instante.
          </p>
          <div className="intro-actions">
            <Link href="/scanner" className="button-primary">
              <Camera size={17} /> Escanear carta
            </Link>
            <Link href="/buscar" className="button-secondary">
              <Search size={17} /> Buscar no catálogo
            </Link>
            <Link href="/colecoes" className="button-secondary">
              <Layers size={17} /> Álbum & coleções
            </Link>
          </div>
        </div>

        <div className="intro-art" aria-hidden="true">
          <div className="orbit orbit-one" />
          <div className="orbit orbit-two" />
          <div className="floating-card floating-card-back">
            <span className="card-star">✦</span>
          </div>
          <div className="floating-card floating-card-mid">
            <div className="card-orb" />
          </div>
          <div className="floating-card floating-card-front">
            <Sparkles size={22} />
            <span>PT-BR · EN<br />MULTI-TCG</span>
          </div>
          <span className="art-sparkle art-sparkle-one">✦</span>
          <span className="art-sparkle art-sparkle-two">✧</span>
        </div>
      </section>

      <section className="stats-grid" aria-label="Resumo do fichário">
        <article className="stat-card">
          <span className="stat-icon stat-icon-lavender">
            <Layers size={20} />
          </span>
          <div>
            <span className="stat-label">Cartas no fichário</span>
            <strong>{summary.totalCopies}</strong>
            <small>{summary.uniqueCount} única(s) · {shelfCounts.wishlist} wishlist</small>
          </div>
        </article>
        <article className="stat-card">
          <span className="stat-icon stat-icon-cyan">
            <Coins size={20} />
          </span>
          <div>
            <span className="stat-label">Valor de referência</span>
            <strong>{summary.pricedCount || !summary.totalCopies ? formatBRL(summary.totalBrl) : "Sem cotação"}</strong>
            <small>{summary.pricedCount} cotada(s) · {marketPref === "cardmarket" ? "Cardmarket" : "TCGplayer"}</small>
          </div>
        </article>
        <article className="stat-card">
          <span className="stat-icon stat-icon-gold">
            <RefreshCw size={18} className={refreshingRates ? "spin" : ""} />
          </span>
          <div>
            <span className="stat-label">Câmbio EUR / USD</span>
            <strong>{rates?.EURBRL ? formatBRL(rates.EURBRL.bid) : "—"}</strong>
            <small>
              US$ {rates?.USDBRL ? rates.USDBRL.bid.toFixed(2).replace(".", ",") : "—"} ·{" "}
              <button
                type="button"
                className="inline-refresh"
                onClick={() => void refreshRates(true)}
                disabled={refreshingRates}
              >
                atualizar
              </button>
            </small>
          </div>
        </article>
      </section>

      {(rates?.fallback || rates?.stale) && (
        <div className="currency-alert" role="status">
          <AlertCircle size={17} />
          <span>
            {rates.fallback
              ? "Câmbio indisponível: veja os valores em EUR ou USD nas fichas. Não usamos taxas inventadas."
              : "Câmbio sem atualização: utilizando a última taxa salva, com sua data original."}
          </span>
        </div>
      )}

      <section className="collection-section">
        <div className="section-title-row collection-title-row">
          <div>
            <span className="eyebrow">
              <Heart size={13} /> ACERVO SALVO LOCALMENTE
            </span>
            <h2>Suas cartas e estantes</h2>
          </div>

          <div className="collection-tools">
            <button type="button" className="text-button" onClick={() => void handleCopyList()} disabled={!visibleEntries.length}>
              <Copy size={15} /> Copiar lista
            </button>
            <button type="button" className="text-button" onClick={handleExportCsv} disabled={!entries.length}>
              <FileSpreadsheet size={15} /> CSV (Excel)
            </button>
            <button type="button" className="text-button" onClick={handleExportJson} disabled={!entries.length}>
              <Download size={15} /> Backup JSON
            </button>
            <button type="button" className="text-button" onClick={() => fileInputRef.current?.click()}>
              <Upload size={15} /> Importar
            </button>
            <input
              ref={fileInputRef}
              type="file"
              accept="application/json"
              className="visually-hidden"
              onChange={(event) => {
                void handleImport(event.target.files?.[0]);
                event.target.value = "";
              }}
            />
          </div>
        </div>

        <div className="shelf-tabs" role="tablist" aria-label="Estantes do fichário">
          <button
            type="button"
            role="tab"
            aria-selected={activeShelf === "todas"}
            className={`shelf-tab ${activeShelf === "todas" ? "is-active" : ""}`}
            onClick={() => setActiveShelf("todas")}
          >
            Todas ({shelfCounts.todas})
          </button>
          {SHELVES.map((s) => (
            <button
              key={s.id}
              type="button"
              role="tab"
              aria-selected={activeShelf === s.id}
              className={`shelf-tab ${activeShelf === s.id ? "is-active" : ""}`}
              onClick={() => setActiveShelf(s.id)}
            >
              {s.label} ({shelfCounts[s.id]})
            </button>
          ))}
        </div>

        {entries.length > 0 && (
          <div className="collection-filter">
            <Search size={15} />
            <input
              type="search"
              value={filter}
              onChange={(event) => setFilter(event.target.value)}
              placeholder="Filtrar por nome, coleção, número ou TCG..."
              aria-label="Filtrar coleção"
            />
          </div>
        )}

        {entries.length === 0 ? (
          <div className="empty-collection">
            <div className="empty-stack" aria-hidden="true">
              <div />
              <div />
              <div>
                <Sparkles size={26} />
              </div>
            </div>
            <div className="empty-content">
              <span className="eyebrow">FICHÁRIO PRONTO PARA RECEBER CARTAS</span>
              <h3>Seu fichário ainda está vazio</h3>
              <p>
                Escaneie uma carta física pela câmera ou foto, navegue pelas coleções oficiais ou busque por nome e
                numeração (ex.: <code>Skuntank 054/086</code>).
              </p>
              <div className="empty-actions">
                <Link href="/scanner" className="button-primary">
                  <Camera size={16} /> Abrir scanner
                </Link>
                <Link href="/buscar" className="inline-link">
                  Buscar cartas <ArrowRight size={14} />
                </Link>
              </div>
            </div>
          </div>
        ) : visibleEntries.length === 0 ? (
          <div className="status-box">
            {SHELVES.find((s) => s.id === activeShelf)?.emptyHint ??
              "Nenhuma carta corresponde ao filtro digitado."}
          </div>
        ) : (
          <div className="owned-grid">
            {visibleEntries.map((entry) => (
              <OwnedCardTile
                key={entry.key}
                entry={entry}
                rates={rates}
                marketPref={marketPref}
                onSetQty={setQuantity}
                onUpdateMeta={updateMeta}
                onRemove={removeCard}
              />
            ))}
          </div>
        )}
      </section>

      <section className="privacy-strip">
        <span className="privacy-icon">
          <ShieldCheck size={18} />
        </span>
        <div>
          <strong>Privacidade 100% local neste navegador</strong>
          <p>
            Seu fichário, Wishlist e estante de venda ficam gravados apenas no seu computador. Faça backup JSON ou
            planilha CSV sempre que quiser.
          </p>
        </div>
        <Link href="/colecoes">
          Explorar coleções <ArrowRight size={13} />
        </Link>
      </section>

      <p className="market-disclaimer">
        Valores convertidos de mercados internacionais (Cardmarket EUR e TCGplayer USD) pela cotação comercial do dia via
        AwesomeAPI ({formatDate(rates?.EURBRL?.timestamp) ?? "reserva offline"}). Use o seletor “Fonte” no topo para
        alternar o mercado principal.
      </p>
    </AppShell>
  );
}

function OwnedCardTile({
  entry,
  rates,
  marketPref,
  onSetQty,
  onUpdateMeta,
  onRemove,
}: {
  entry: CardEntry;
  rates?: FxRates;
  marketPref: "cardmarket" | "tcgplayer";
  onSetQty: (key: string, quantity: number) => void;
  onUpdateMeta: (
    key: string,
    patch: Partial<Pick<CardEntry, "shelf" | "condition" | "paidBrl" | "askingBrl" | "notes">>,
  ) => void;
  onRemove: (key: string) => void;
}) {
  const estimate = priceFor(entry.card, entry.variant, rates, marketPref);
  const saleHint = suggestedSalePrice(estimate?.brlAmount);
  const totalTxt = entry.card.set?.cardCount?.official
    ? `/${String(entry.card.set.cardCount.official).padStart(3, "0")}`
    : "";

  return (
    <article className="owned-card">
      <div className="owned-image-wrap">
        <CardArtwork image={entry.card.image} alt={entry.card.name} />
        <span className="owned-qty">{entry.quantity}x</span>
        <span className="owned-game-pill">{GAME_TAG[entry.card.game ?? "pokemon"] ?? "TCG"}</span>
      </div>
      <div className="owned-body">
        <div className="owned-set">
          {(entry.card.game ?? "pokemon") === "pokemon" ? (
            <Link
              href={`/colecoes?set=${encodeURIComponent(entry.card.set?.id || setIdFromCardId(entry.card.id))}`}
              className="owned-set-link"
              title="Abrir Álbum de Figurinhas desta coleção"
            >
              {entry.card.set?.name ?? entry.card.id}
            </Link>
          ) : (
            (entry.card.set?.name ?? entry.card.id)
          )}
        </div>
        <h3 title={entry.card.name}>{entry.card.name}</h3>
        <div className="owned-meta">
          #{entry.card.localId}
          {totalTxt} <span>·</span> {variantLabel(entry.variant)} <span>·</span> {entry.condition ?? "NM"}
        </div>

        <div className="owned-price">
          {estimate?.brlAmount !== undefined ? (
            <>
              <div>
                {formatBRL(estimate.brlAmount * entry.quantity)}{" "}
                <small>
                  ({estimate.source}: {formatSourcePrice(estimate.sourceAmount, estimate.sourceCurrency)})
                </small>
              </div>
              {estimate.trend?.pct7vs30 !== undefined && Math.abs(estimate.trend.pct7vs30) >= 0.5 && (
                <div className={`trend-mini ${estimate.trend.pct7vs30 >= 0 ? "trend-up" : "trend-down"}`}>
                  {estimate.trend.pct7vs30 >= 0 ? <TrendingUp size={11} /> : <TrendingDown size={11} />}
                  <span>
                    7d vs 30d: {estimate.trend.pct7vs30 > 0 ? "+" : ""}
                    {estimate.trend.pct7vs30.toFixed(1)}%
                  </span>
                </div>
              )}
              {(entry.shelf ?? "colecao") === "venda" && (
                <label className="asking-price-row">
                  <Tag size={11} />
                  <span>Pedir R$</span>
                  <input
                    type="number"
                    step="0.5"
                    min="0"
                    aria-label={`Preço pedido de ${entry.card.name}`}
                    value={entry.askingBrl ?? ""}
                    placeholder={saleHint !== undefined ? saleHint.toFixed(2) : "0.00"}
                    onChange={(e) => {
                      const raw = e.target.value;
                      onUpdateMeta(entry.key, {
                        askingBrl: raw === "" ? undefined : Number(raw),
                      });
                    }}
                  />
                </label>
              )}
            </>
          ) : estimate ? (
            <div>
              {formatSourcePrice(estimate.sourceAmount * entry.quantity, estimate.sourceCurrency)}{" "}
              <small>({estimate.source} · sem câmbio BRL)</small>
            </div>
          ) : (
            <small>Cotação indisponível no catálogo</small>
          )}
        </div>

        <div className="owned-meta-controls">
          <select
            aria-label={`Estante de ${entry.card.name}`}
            value={entry.shelf ?? "colecao"}
            onChange={(e) => onUpdateMeta(entry.key, { shelf: e.target.value as BinderShelf })}
          >
            <option value="colecao">Fichário</option>
            <option value="wishlist">Wishlist</option>
            <option value="venda">Venda</option>
          </select>
          <select
            aria-label={`Condição de ${entry.card.name}`}
            value={entry.condition ?? "NM"}
            onChange={(e) => onUpdateMeta(entry.key, { condition: e.target.value as CardCondition })}
          >
            {CONDITION_LABELS.map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
          </select>
        </div>

        <div className="quantity-row">
          <div className="quantity-control">
            <button type="button" onClick={() => onSetQty(entry.key, entry.quantity - 1)} aria-label="Diminuir quantidade">
              <Minus size={14} />
            </button>
            <span>{entry.quantity}</span>
            <button type="button" onClick={() => onSetQty(entry.key, entry.quantity + 1)} aria-label="Aumentar quantidade">
              <Plus size={14} />
            </button>
          </div>
          <button type="button" className="remove-card" onClick={() => onRemove(entry.key)} aria-label={`Remover ${entry.card.name}`}>
            <Trash2 size={14} />
          </button>
        </div>
      </div>
    </article>
  );
}
