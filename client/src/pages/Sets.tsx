import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link } from "wouter";
import {
  AlertCircle,
  ArrowLeft,
  BookOpen,
  Camera,
  Check,
  Copy,
  Grid3x3,
  LayoutGrid,
  Layers,
  LoaderCircle,
  Plus,
  Search,
  Sparkles,
  Star,
} from "lucide-react";
import { toast } from "sonner";
import AppShell from "../components/AppShell";
import { CardArtwork } from "../components/CardArtwork";
import CardDetailsDialog from "../components/CardDetailsDialog";
import { useCollection } from "../contexts/CollectionContext";
import {
  buildAlbumPages,
  computeBinderSlot,
  formatMissingListText,
  getCardOwnedQty,
  parseCardSortNumber,
  summarizeOwnedBySet,
  type SetAlbumProgress,
} from "../lib/album";
import type {
  BinderShelf,
  CardCandidate,
  CardCondition,
  CardDetail,
  PokemonSetSummary,
  VariantKey,
} from "../lib/card-types";
import { defaultVariant } from "../lib/pricing";
import { getCardDetail, getPokemonSetCards, getPokemonSets } from "../lib/tcg";

type AlbumFilterMode = "all" | "owned" | "missing" | "secrets";
type AlbumLayoutMode = "grid" | "binder9";

function SetLogo({ logo, id, name }: { logo?: string; id: string; name: string }) {
  const [stage, setStage] = useState<"primary" | "en" | "fallback">(logo ? "primary" : "fallback");

  useEffect(() => {
    setStage(logo ? "primary" : "fallback");
  }, [logo, id]);

  if (!logo || stage === "fallback") {
    return <span className="set-fallback-code">{id.toUpperCase()}</span>;
  }

  const src =
    stage === "en" && logo.includes("/pt/")
      ? `${logo.replace("/pt/", "/en/")}.webp`
      : `${logo}.webp`;

  return (
    <img
      src={src}
      alt={name}
      loading="lazy"
      onError={() => {
        if (stage === "primary" && logo.includes("/pt/")) {
          setStage("en");
        } else {
          setStage("fallback");
        }
      }}
    />
  );
}

function readQuerySetId(): string | null {
  if (typeof window === "undefined") return null;
  const searchParams = new URLSearchParams(window.location.search);
  const fromSearch = searchParams.get("set");
  if (fromSearch) return fromSearch.trim();
  const hash = window.location.hash;
  const qPos = hash.indexOf("?");
  if (qPos >= 0) {
    const hashParams = new URLSearchParams(hash.slice(qPos));
    const fromHash = hashParams.get("set");
    if (fromHash) return fromHash.trim();
  }
  return null;
}

export default function SetsPage() {
  const { entries, addCard } = useCollection();
  const [sets, setSets] = useState<PokemonSetSummary[]>([]);
  const [loadingSets, setLoadingSets] = useState(true);
  const [error, setError] = useState("");
  const [filter, setFilter] = useState("");

  const [selectedSet, setSelectedSet] = useState<PokemonSetSummary | null>(null);
  const [setCards, setSetCards] = useState<CardCandidate[]>([]);
  const [loadingCards, setLoadingCards] = useState(false);
  const [cardFilter, setCardFilter] = useState("");
  const [filterMode, setFilterMode] = useState<AlbumFilterMode>("all");
  const [layoutMode, setLayoutMode] = useState<AlbumLayoutMode>("grid");
  const [selectedCard, setSelectedCard] = useState<CardCandidate | null>(null);
  const [pastingIds, setPastingIds] = useState<Record<string, boolean>>({});
  const autoOpenedRef = useRef<string | null>(null);

  const progressBySet = useMemo(() => summarizeOwnedBySet(entries), [entries]);

  const openSet = useCallback(async (setSummary: PokemonSetSummary) => {
    setSelectedSet(setSummary);
    setCardFilter("");
    setFilterMode("all");
    setLoadingCards(true);
    setError("");
    try {
      const result = await getPokemonSetCards(setSummary.id);
      const ordered = [...result.cards].sort(
        (a, b) => parseCardSortNumber(a.localId) - parseCardSortNumber(b.localId),
      );
      setSelectedSet(result.set);
      setSetCards(ordered);
    } catch (caught: unknown) {
      setError(caught instanceof Error ? caught.message : "Não consegui carregar as cartas deste álbum.");
    } finally {
      setLoadingCards(false);
    }
  }, []);

  useEffect(() => {
    let active = true;
    setLoadingSets(true);
    getPokemonSets("pt")
      .then((list) => {
        if (!active) return;
        setSets(list);
      })
      .catch((caught: unknown) => {
        if (active) setError(caught instanceof Error ? caught.message : "Não consegui carregar as coleções Pokémon.");
      })
      .finally(() => {
        if (active) setLoadingSets(false);
      });
    return () => {
      active = false;
    };
  }, []);

  // Une os sets oficiais PT-BR com eventuais sets Promo EN/PT onde o usuário já salvou cartas (ex.: MEP Black Star Promos)
  const allKnownSets = useMemo(() => {
    const knownIds = new Set(sets.map((s) => s.id.toLowerCase()));
    const extraStarted: PokemonSetSummary[] = [];
    for (const [sid, prog] of progressBySet.entries()) {
      if (!knownIds.has(sid) && prog.ownedCardIds.size > 0) {
        extraStarted.push({
          id: sid,
          name: prog.setName || sid.toUpperCase(),
          cardCount: undefined,
        });
      }
    }
    return [...extraStarted, ...sets];
  }, [sets, progressBySet]);

  // Abre automaticamente o álbum se vier via ?set=me04 do Meu Fichário
  useEffect(() => {
    if (loadingSets) return;
    const requestedSet = readQuerySetId();
    if (!requestedSet || autoOpenedRef.current === requestedSet.toLowerCase()) return;
    autoOpenedRef.current = requestedSet.toLowerCase();
    const found = allKnownSets.find((s) => s.id.toLowerCase() === requestedSet.toLowerCase()) ?? {
      id: requestedSet,
      name: requestedSet.toUpperCase(),
    };
    void openSet(found);
  }, [loadingSets, allKnownSets, openSet]);

  const startedSets = useMemo(() => {
    return allKnownSets
      .filter((s) => (progressBySet.get(s.id.toLowerCase())?.ownedCardIds.size ?? 0) > 0)
      .sort((a, b) => {
        const oa = progressBySet.get(a.id.toLowerCase())?.ownedCardIds.size ?? 0;
        const ob = progressBySet.get(b.id.toLowerCase())?.ownedCardIds.size ?? 0;
        return ob - oa;
      });
  }, [allKnownSets, progressBySet]);

  const filteredSets = useMemo(() => {
    const q = filter.trim().toLowerCase();
    if (!q) return allKnownSets;
    return allKnownSets.filter((s) => `${s.name} ${s.id}`.toLowerCase().includes(q));
  }, [allKnownSets, filter]);

  const activeProgress: SetAlbumProgress | undefined = selectedSet
    ? progressBySet.get(selectedSet.id.toLowerCase())
    : undefined;

  const albumStats = useMemo(() => {
    const official = selectedSet?.cardCount?.official && selectedSet.cardCount.official > 0
      ? selectedSet.cardCount.official
      : setCards.length;

    let ownedRegular = 0;
    let ownedSecret = 0;
    let totalOwnedUnique = 0;
    let duplicateCopies = 0;
    const regularMissing: CardCandidate[] = [];
    const allMissing: CardCandidate[] = [];

    setCards.forEach((card, idx) => {
      const sortNum = parseCardSortNumber(card.localId, idx + 1);
      const isSecret = official > 0 && sortNum > official && sortNum < 10000;
      const qty = getCardOwnedQty(card, activeProgress);
      if (qty > 0) {
        totalOwnedUnique += 1;
        if (qty > 1) duplicateCopies += qty - 1;
        if (isSecret) ownedSecret += 1;
        else ownedRegular += 1;
      } else {
        allMissing.push(card);
        if (!isSecret) regularMissing.push(card);
      }
    });

    const regularTotal = setCards.filter((c, idx) => {
      const n = parseCardSortNumber(c.localId, idx + 1);
      return !(official > 0 && n > official && n < 10000);
    }).length || official;

    const secretTotal = Math.max(0, setCards.length - regularTotal);
    const pct = regularTotal > 0 ? Math.min(100, Math.round((ownedRegular / regularTotal) * 100)) : 0;

    return {
      official,
      regularTotal,
      secretTotal,
      ownedRegular,
      ownedSecret,
      totalOwnedUnique,
      duplicateCopies,
      regularMissing,
      allMissing,
      pct,
    };
  }, [selectedSet, setCards, activeProgress]);

  // Posição fixa 1..N de cada carta no álbum completo (para não perder o nº da página/bolso ao filtrar!)
  const positionByCardId = useMemo(() => {
    const map = new Map<string, number>();
    setCards.forEach((c, idx) => {
      const numeric = /^\d+$/.test(c.localId.trim()) ? Number(c.localId.trim()) : idx + 1;
      map.set(c.id, numeric > 0 ? numeric : idx + 1);
    });
    return map;
  }, [setCards]);

  const filteredCards = useMemo(() => {
    const q = cardFilter.trim().toLowerCase();
    const official = albumStats.official;
    return setCards.filter((c, idx) => {
      const qty = getCardOwnedQty(c, activeProgress);
      const sortNum = parseCardSortNumber(c.localId, idx + 1);
      const isSecret = official > 0 && sortNum > official && sortNum < 10000;

      if (filterMode === "owned" && qty === 0) return false;
      if (filterMode === "missing" && qty > 0) return false;
      if (filterMode === "secrets" && !isSecret) return false;

      if (!q) return true;
      return `${c.name} ${c.localId} #${c.localId.padStart(3, "0")}`.toLowerCase().includes(q);
    });
  }, [setCards, cardFilter, filterMode, activeProgress, albumStats.official]);

  const binderPages = useMemo(() => {
    if (layoutMode !== "binder9") return [];
    // Se não houver busca/filtro ativo, monta as folhas físicas exatas do álbum inteiro (9 bolsos por página)
    return buildAlbumPages(filteredCards, 9);
  }, [layoutMode, filteredCards]);

  const handleAdd = (
    detail: CardDetail,
    variant: VariantKey,
    options?: { shelf?: BinderShelf; condition?: CardCondition },
  ) => {
    addCard(detail, variant, options);
    toast.success(
      `${detail.name} colada no álbum (${options?.shelf === "wishlist" ? "Wishlist" : options?.shelf === "venda" ? "Venda" : "Fichário"})!`,
    );
    setSelectedCard(null);
  };

  const handleQuickPaste = async (card: CardCandidate) => {
    if (pastingIds[card.id]) return;
    setPastingIds((prev) => ({ ...prev, [card.id]: true }));
    try {
      const detail = await getCardDetail(card);
      addCard(detail, defaultVariant(detail), { shelf: "colecao", condition: "NM" });
      if (typeof navigator.vibrate === "function") {
        try {
          navigator.vibrate(30);
        } catch {
          // ignore
        }
      }
      toast.success(`✨ Figurinha #${card.localId.padStart(3, "0")} (${card.name}) colada no álbum!`);
    } catch {
      toast.error("Não consegui colar esta carta agora.");
    } finally {
      setPastingIds((prev) => ({ ...prev, [card.id]: false }));
    }
  };

  const handleCopyMissing = async () => {
    if (!selectedSet) return;
    const targetList = albumStats.regularMissing.length > 0 ? albumStats.regularMissing : albumStats.allMissing;
    if (targetList.length === 0) {
      toast.success("Parabéns! Este álbum já está 100% completo!");
      return;
    }
    const text = formatMissingListText(selectedSet.name, targetList, albumStats.official);
    try {
      await navigator.clipboard.writeText(text);
      toast.success(`Lista com ${targetList.length} carta(s) faltantes copiada!`);
    } catch {
      toast.error("Não consegui copiar automaticamente neste navegador.");
    }
  };

  const renderSetTile = (s: PokemonSetSummary, highlightStarted = false) => {
    const prog = progressBySet.get(s.id.toLowerCase());
    const ownedCount = prog?.ownedCardIds.size ?? 0;
    const official = s.cardCount?.official && s.cardCount.official > 0
      ? s.cardCount.official
      : (s.cardCount?.total ?? 0);
    const pct = official > 0 ? Math.min(100, Math.round((ownedCount / official) * 100)) : (ownedCount > 0 ? 100 : 0);
    const missing = official > 0 ? Math.max(0, official - ownedCount) : 0;

    return (
      <button
        key={`${highlightStarted ? "started" : "all"}-${s.id}`}
        type="button"
        className={`set-tile ${ownedCount > 0 ? "set-tile-started" : ""}`}
        onClick={() => void openSet(s)}
      >
        <div className="set-tile-logo">
          <SetLogo logo={s.logo} id={s.id} name={s.name} />
        </div>
        <div className="set-tile-info">
          <strong>{s.name}</strong>
          <small>
            {s.id.toUpperCase()} · {official > 0 ? `${official} cartas` : "Coleção Especial"}
          </small>
        </div>
        {ownedCount > 0 ? (
          <div className="set-tile-progress">
            <div className="set-tile-progress-labels">
              <span className="set-owned-pill">
                <Sparkles size={11} /> {official > 0 ? `${ownedCount}/${official} coladas` : `${ownedCount} colada(s)`}
              </span>
              {official > 0 && (
                <span className="set-missing-count">{missing === 0 ? "Completo!" : `Faltam ${missing}`}</span>
              )}
            </div>
            <div className="album-mini-bar" aria-hidden="true">
              <span style={{ width: `${Math.max(6, pct)}%` }} />
            </div>
          </div>
        ) : (
          <div className="set-tile-unstarted">
            <span>0/{official || "?"} · Toque p/ abrir álbum</span>
          </div>
        )}
      </button>
    );
  };

  const renderStickerSlot = (card: CardCandidate, fallbackPos: number) => {
    const pos = positionByCardId.get(card.id) ?? fallbackPos;
    const slot = computeBinderSlot(pos, 9);
    const ownedQty = getCardOwnedQty(card, activeProgress);
    const isOwned = ownedQty > 0;
    const isWish = !isOwned && Boolean(activeProgress?.wishlistCardIds.has(card.id.toLowerCase()));
    const official = albumStats.official;
    const padNum = card.localId.padStart(3, "0");
    const totalSuffix = official > 0 ? `/${String(official).padStart(3, "0")}` : "";
    const isPasting = Boolean(pastingIds[card.id]);

    return (
      <article
        key={card.id}
        className={`album-slot-card ${isOwned ? "is-owned" : "is-missing"}`}
      >
        <button
          type="button"
          className="album-slot-art-btn"
          onClick={() => setSelectedCard(card)}
          title={`${card.name} (#${padNum}${totalSuffix}) — Clique para ver ficha e preços`}
        >
          <span className="album-slot-num">
            #{padNum}
            <small>{totalSuffix}</small>
          </span>

          {isOwned ? (
            <span className="album-slot-badge badge-owned">
              <Check size={11} strokeWidth={2.8} /> {ownedQty > 1 ? `Colada · ${ownedQty}x` : "Colada"}
            </span>
          ) : isWish ? (
            <span className="album-slot-badge badge-wish">
              <Star size={10} /> Wishlist
            </span>
          ) : (
            <span className="album-slot-badge badge-missing">Falta</span>
          )}

          <div className="album-slot-art-wrap">
            <CardArtwork image={card.image} alt={card.name} />
            {!isOwned && (
              <span className="album-missing-watermark" aria-hidden="true">
                #{padNum}
              </span>
            )}
          </div>
        </button>

        <div className="album-slot-footer">
          <div className="album-slot-meta">
            <strong title={card.name}>{card.name}</strong>
            <span>
              Pág. {slot.page} · Bolso {slot.pocket}
            </span>
          </div>
          {!isOwned && (
            <button
              type="button"
              className="album-paste-btn"
              disabled={isPasting}
              onClick={() => void handleQuickPaste(card)}
              title="Marcar figurinha como colada no meu fichário"
            >
              {isPasting ? <LoaderCircle size={12} className="spin" /> : <Plus size={12} strokeWidth={2.6} />}
              Colar
            </button>
          )}
        </div>
      </article>
    );
  };

  return (
    <AppShell>
      <div className="page-heading">
        <div>
          <span className="eyebrow">
            <BookOpen size={13} /> ÁLBUM DE FIGURINHAS POKÉMON (PT-BR & PROMOS)
          </span>
          <h1>{selectedSet ? selectedSet.name : "Álbum Pokémon & Coleções"}</h1>
          <p>
            {selectedSet
              ? "As cartas que você escaneia ou salva acendem coloridas automaticamente. As apagadinhas em preto e branco mostram exatamente os números que ainda faltam!"
              : "Acompanhe quantas cartas já colou em cada coleção, veja os espaços numerados que faltam e organize sua pasta física de 9 bolsos."}
          </p>
        </div>
        {selectedSet && (
          <button
            type="button"
            className="button-secondary"
            onClick={() => {
              setSelectedSet(null);
              setSetCards([]);
              setError("");
            }}
          >
            <ArrowLeft size={16} /> Todos os álbuns
          </button>
        )}
      </div>

      {!selectedSet ? (
        <>
          {startedSets.length > 0 && !filter.trim() && (
            <section className="started-albums-section" aria-label="Meus álbuns em andamento">
              <div className="section-title-row">
                <div>
                  <span className="eyebrow">
                    <Sparkles size={13} /> COLEÇÕES QUE VOCÊ JÁ COMEÇOU
                  </span>
                  <h2>Meus Álbuns em Andamento ({startedSets.length})</h2>
                </div>
                <Link href="/scanner" className="button-primary">
                  <Camera size={16} /> Escanear nova figurinha
                </Link>
              </div>
              <div className="sets-grid">{startedSets.map((s) => renderSetTile(s, true))}</div>
            </section>
          )}

          <div className="section-title-row" style={{ marginTop: startedSets.length > 0 && !filter.trim() ? 32 : 0 }}>
            <div>
              <span className="eyebrow">
                <Layers size={13} /> CATÁLOGO COMPLETO ({filteredSets.length})
              </span>
              <h2>Todas as Expansões Oficiais</h2>
            </div>
          </div>

          <div className="collection-filter sets-filter">
            <Search size={15} />
            <input
              type="search"
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
              placeholder="Filtrar álbum ou expansão (ex.: Caos Ascendente, Escuridão Absoluta, 151, me04)..."
              aria-label="Filtrar expansões"
            />
          </div>

          {loadingSets && (
            <div className="status-box">
              <LoaderCircle size={17} className="spin" /> Carregando álbuns oficiais do TCGdex…
            </div>
          )}
          {error && (
            <div className="status-box status-error">
              <AlertCircle size={17} /> {error}
            </div>
          )}

          {!loadingSets && !error && <div className="sets-grid">{filteredSets.map((s) => renderSetTile(s, false))}</div>}
        </>
      ) : (
        <>
          {!loadingCards && !error && setCards.length > 0 && (
            <section className="album-hero-card" aria-label="Progresso do álbum">
              <div className="album-hero-top">
                <div className="album-hero-brand">
                  <div className="album-hero-logo">
                    <SetLogo logo={selectedSet.logo} id={selectedSet.id} name={selectedSet.name} />
                  </div>
                  <div>
                    <div className="album-hero-title-row">
                      <strong>
                        {albumStats.ownedRegular} de {albumStats.regularTotal} figurinhas coladas
                      </strong>
                      <span className="album-pct-pill">{albumStats.pct}% completo</span>
                    </div>
                    <p>
                      {albumStats.regularMissing.length === 0
                        ? "🎉 Parabéns! Você completou todas as cartas numeradas desta coleção!"
                        : `Faltam ${albumStats.regularMissing.length} carta(s) numeradas para fechar ${selectedSet.name}.`}
                      {albumStats.secretTotal > 0 &&
                        ` · Secretas extras ★: ${albumStats.ownedSecret}/${albumStats.secretTotal}`}
                      {albumStats.duplicateCopies > 0 && ` · Repetidas p/ troca: ${albumStats.duplicateCopies}`}
                    </p>
                  </div>
                </div>

                <div className="album-hero-actions">
                  <button type="button" className="button-secondary" onClick={() => void handleCopyMissing()}>
                    <Copy size={15} /> Copiar faltantes ({albumStats.regularMissing.length})
                  </button>
                  <Link href="/scanner" className="button-primary">
                    <Camera size={16} /> Escanear carta
                  </Link>
                </div>
              </div>

              <div className="album-hero-bar" aria-hidden="true">
                <span style={{ width: `${Math.max(albumStats.ownedRegular > 0 ? 3 : 0, albumStats.pct)}%` }} />
              </div>
            </section>
          )}

          <div className="album-controls-bar">
            <div className="shelf-tabs album-filter-tabs" role="tablist" aria-label="Filtrar figurinhas do álbum">
              <button
                type="button"
                className={`shelf-tab ${filterMode === "all" ? "is-active" : ""}`}
                onClick={() => setFilterMode("all")}
              >
                📖 Álbum Completo ({setCards.length})
              </button>
              <button
                type="button"
                className={`shelf-tab ${filterMode === "owned" ? "is-active" : ""}`}
                onClick={() => setFilterMode("owned")}
              >
                ✨ Já tenho ({albumStats.totalOwnedUnique})
              </button>
              <button
                type="button"
                className={`shelf-tab ${filterMode === "missing" ? "is-active" : ""}`}
                onClick={() => setFilterMode("missing")}
              >
                🔍 Faltam ({albumStats.allMissing.length})
              </button>
              {albumStats.secretTotal > 0 && (
                <button
                  type="button"
                  className={`shelf-tab ${filterMode === "secrets" ? "is-active" : ""}`}
                  onClick={() => setFilterMode("secrets")}
                >
                  ⭐ Secretas ({albumStats.ownedSecret}/{albumStats.secretTotal})
                </button>
              )}
            </div>

            <div className="album-layout-switch" role="group" aria-label="Modo de visualização da pasta">
              <button
                type="button"
                className={`layout-switch-btn ${layoutMode === "grid" ? "is-active" : ""}`}
                onClick={() => setLayoutMode("grid")}
              >
                <LayoutGrid size={14} /> Grade
              </button>
              <button
                type="button"
                className={`layout-switch-btn ${layoutMode === "binder9" ? "is-active" : ""}`}
                onClick={() => setLayoutMode("binder9")}
              >
                <Grid3x3 size={14} /> Folhas 3×3 (9 Bolsos)
              </button>
            </div>
          </div>

          <div className="collection-filter sets-filter">
            <Search size={15} />
            <input
              type="search"
              value={cardFilter}
              onChange={(e) => setCardFilter(e.target.value)}
              placeholder="Buscar neste álbum por número ou Pokémon (ex.: 054, Skuntank, Philippe)..."
              aria-label="Filtrar cartas do álbum"
            />
          </div>

          {loadingCards && (
            <div className="status-box">
              <LoaderCircle size={17} className="spin" /> Montando álbum ilustrado de {selectedSet.name}…
            </div>
          )}
          {error && (
            <div className="status-box status-error">
              <AlertCircle size={17} /> {error}
            </div>
          )}

          {!loadingCards && !error && filteredCards.length === 0 && (
            <div className="status-box">
              {filterMode === "owned"
                ? "Você ainda não colou nenhuma figurinha desta coleção. Escaneie uma carta ou clique em '+ Colar' em qualquer número!"
                : filterMode === "missing"
                  ? "🎉 Nenhuma carta faltando neste filtro — tudo completo!"
                  : "Nenhuma carta encontrada para essa busca."}
            </div>
          )}

          {!loadingCards && !error && filteredCards.length > 0 && layoutMode === "grid" && (
            <div className="album-slots-grid">
              {filteredCards.map((c, idx) => renderStickerSlot(c, idx + 1))}
            </div>
          )}

          {!loadingCards && !error && filteredCards.length > 0 && layoutMode === "binder9" && (
            <div className="binder-pages-stack">
              {binderPages.map((sheet) => (
                <section key={sheet.pageNumber} className="binder-sheet-card">
                  <header className="binder-sheet-header">
                    <strong>Folha {sheet.pageNumber} da Pasta (3×3)</strong>
                    <span>Bolsos 1 a 9 · Cartas {sheet.rangeLabel}</span>
                  </header>
                  <div className="binder-sheet-grid">
                    {sheet.slots.map((slot) =>
                      slot.card ? (
                        renderStickerSlot(slot.card, slot.position1Based)
                      ) : (
                        <div key={`empty-${sheet.pageNumber}-${slot.pocketNumber}`} className="binder-empty-pocket">
                          <span>Bolso {slot.pocketNumber} livre</span>
                        </div>
                      ),
                    )}
                  </div>
                </section>
              ))}
            </div>
          )}
        </>
      )}

      <CardDetailsDialog candidate={selectedCard} onClose={() => setSelectedCard(null)} onAdd={handleAdd} />
    </AppShell>
  );
}
