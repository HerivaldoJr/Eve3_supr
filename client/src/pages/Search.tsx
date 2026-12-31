import { useRef, useState, type FormEvent } from "react";
import { AlertCircle, LoaderCircle, Search, Sparkles } from "lucide-react";
import { toast } from "sonner";
import AppShell from "../components/AppShell";
import { CandidateCard } from "../components/CardArtwork";
import CardDetailsDialog from "../components/CardDetailsDialog";
import { useCollection } from "../contexts/CollectionContext";
import type { BinderShelf, CardCandidate, CardCondition, CardDetail, TcgGame, VariantKey } from "../lib/card-types";
import { searchCards } from "../lib/tcg";

const GAMES: Array<{ id: TcgGame; label: string; placeholder: string; hint: string }> = [
  {
    id: "pokemon",
    label: "Pokémon TCG",
    placeholder: "Ex.: Skuntank 054/086, Pikachu, Charizard ex, SWSH001 ou 151...",
    hint: "Busca simultânea em PT-BR e EN no TCGdex com desempate por número/total (ex.: 054/086).",
  },
  {
    id: "onepiece",
    label: "One Piece",
    placeholder: "Ex.: Luffy, Zoro, OP01-001...",
    hint: "Catálogo oficial OPTCG API em tempo real com conversão USD → BRL.",
  },
  {
    id: "magic",
    label: "Magic: The Gathering",
    placeholder: "Ex.: Black Lotus, Lightning Bolt, Sheoldred...",
    hint: "Catálogo Scryfall completo com cotações de mercado em USD → BRL.",
  },
  {
    id: "lorcana",
    label: "Disney Lorcana",
    placeholder: "Ex.: Elsa, Mickey Mouse, Stitch...",
    hint: "Catálogo Lorcast em alta definição com conversão para real.",
  },
];

export default function SearchPage() {
  const { addCard } = useCollection();
  const [game, setGame] = useState<TcgGame>("pokemon");
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<CardCandidate[]>([]);
  const [searched, setSearched] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [selected, setSelected] = useState<CardCandidate | null>(null);
  const requestIdRef = useRef(0);

  const currentGame = GAMES.find((g) => g.id === game) ?? GAMES[0]!;

  const runSearch = async (targetGame = game, targetQuery = query) => {
    const clean = targetQuery.trim();
    if (!clean) return;
    const reqId = ++requestIdRef.current;
    setLoading(true);
    setError("");
    setSearched(true);
    try {
      const found = await searchCards(clean, undefined, undefined, targetGame);
      if (reqId !== requestIdRef.current) return;
      setResults(found);
    } catch (caught) {
      if (reqId !== requestIdRef.current) return;
      setResults([]);
      setError(caught instanceof Error ? caught.message : "Não consegui buscar agora.");
    } finally {
      if (reqId === requestIdRef.current) setLoading(false);
    }
  };

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    void runSearch(game, query);
  };

  const handleAdd = (
    detail: CardDetail,
    variant: VariantKey,
    options?: { shelf?: BinderShelf; condition?: CardCondition },
  ) => {
    addCard(detail, variant, options);
    toast.success(`${detail.name} adicionada (${options?.shelf === "wishlist" ? "Wishlist" : options?.shelf === "venda" ? "Venda" : "Fichário"}).`);
    setSelected(null);
  };

  return (
    <AppShell>
      <div className="page-heading search-heading">
        <div>
          <span className="eyebrow">
            <Search size={13} /> BUSCA RÁPIDA MULTI-TCG
          </span>
          <h1>Buscar por nome ou numeração</h1>
          <p>
            Escolha o TCG, digite o nome ou a numeração completa (<code>054/086</code> ou promo <code>SWSH001</code>) e
            compare preços internacionais já convertidos em reais.
          </p>
        </div>
      </div>

      <div className="game-tabs" role="tablist" aria-label="Selecionar jogo TCG">
        {GAMES.map((g) => (
          <button
            key={g.id}
            type="button"
            role="tab"
            aria-selected={game === g.id}
            className={`game-tab ${game === g.id ? "is-active" : ""}`}
            onClick={() => {
              requestIdRef.current += 1;
              setLoading(false);
              setGame(g.id);
              setResults([]);
              setSearched(false);
              setError("");
            }}
          >
            {g.label}
          </button>
        ))}
      </div>

      <section className="search-panel">
        <form className="search-form" onSubmit={handleSubmit}>
          <Search size={18} />
          <input
            type="search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder={currentGame.placeholder}
            aria-label="Nome ou numeração da carta"
          />
          <button type="submit" className="button-primary" disabled={loading || !query.trim()}>
            {loading ? "Buscando…" : "Buscar"}
          </button>
        </form>
        <div className="search-helper">
          <Sparkles size={13} />
          <span>{currentGame.hint}</span>
        </div>
      </section>

      <section className="catalog-coverage">
        <Sparkles size={17} className="coverage-mark" />
        <p>
          <strong>Dica de ouro para Pokémon em PT-BR:</strong> cole direto o número impresso no rodapé da carta, como{" "}
          <code>Skuntank 054/086</code> ou só <code>054/086</code>, que o motor cruza automaticamente os sets oficiais em
          português e inglês.
        </p>
      </section>

      <section className="results-section">
        {loading && (
          <div className="status-box">
            <LoaderCircle size={17} className="spin" /> Consultando catálogo oficial e mercado…
          </div>
        )}
        {error && (
          <div className="status-box status-error">
            <AlertCircle size={17} /> {error}
          </div>
        )}
        {!loading && !error && !searched && (
          <div className="search-empty">
            <div className="empty-orbit">
              <Search size={24} />
            </div>
            <h2>Digite um termo para começar</h2>
            <p>Ex.: Skuntank 054/086, Charizard, Pikachu 025/165, Luffy ou Black Lotus.</p>
          </div>
        )}
        {!loading && !error && searched && results.length === 0 && (
          <div className="status-box">Nenhuma carta encontrada para essa busca em {currentGame.label}.</div>
        )}
        {!loading && results.length > 0 && (
          <div className="candidate-grid">
            {results.map((candidate, index) => (
              <CandidateCard
                key={`${candidate.language}:${candidate.id}`}
                candidate={candidate}
                onSelect={setSelected}
                highlightTop={index === 0 && (candidate.visualScore ?? 0) >= 65}
              />
            ))}
          </div>
        )}
      </section>

      <CardDetailsDialog candidate={selected} onClose={() => setSelected(null)} onAdd={handleAdd} />
    </AppShell>
  );
}
