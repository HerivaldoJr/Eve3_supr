import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { toast } from "sonner";
import type { BinderShelf, CardCondition, CardDetail, CardEntry, MarketPreference, VariantKey } from "../lib/card-types";
import {
  addToCollection,
  loadCollection,
  loadMarketPreference,
  mergeCollections,
  removeEntry,
  saveCollection,
  saveMarketPreference,
  setEntryQuantity,
  updateEntryMeta,
} from "../lib/collection";

interface CollectionContextValue {
  entries: CardEntry[];
  marketPref: MarketPreference;
  setMarketPref: (pref: MarketPreference) => void;
  addCard: (
    card: CardDetail,
    variant: VariantKey,
    options?: {
      shelf?: BinderShelf | undefined;
      condition?: CardCondition | undefined;
      paidBrl?: number | undefined;
      askingBrl?: number | undefined;
    },
  ) => void;
  setQuantity: (key: string, quantity: number) => void;
  updateMeta: (
    key: string,
    patch: Partial<Pick<CardEntry, "shelf" | "condition" | "paidBrl" | "askingBrl" | "notes">>,
  ) => void;
  removeCard: (key: string) => void;
  importEntries: (incoming: CardEntry[]) => void;
}

const CollectionContext = createContext<CollectionContextValue | null>(null);

export function CollectionProvider({ children }: { children: ReactNode }) {
  const [initial] = useState(() => {
    try {
      return { entries: loadCollection(), error: "" };
    } catch {
      return {
        entries: [] as CardEntry[],
        error:
          "O arquivo salvo neste navegador não pôde ser lido. Ele foi preservado; baixe uma cópia de recuperação.",
      };
    }
  });
  const [entries, setEntries] = useState<CardEntry[]>(initial.entries);
  const current = useRef(entries);
  const [marketPref, setMarketPrefState] = useState<MarketPreference>(() => loadMarketPreference());

  const commit = useCallback(
    (transform: (old: CardEntry[]) => CardEntry[]) => {
      if (initial.error) throw new Error(initial.error);
      const next = transform(current.current);
      saveCollection(next);
      current.current = next;
      setEntries(next);
    },
    [initial.error],
  );

  useEffect(() => {
    const listener = (event: StorageEvent) => {
      if (event.key !== "pokefichario.collection.v1") return;
      try {
        const next = loadCollection();
        current.current = next;
        setEntries(next);
      } catch {
        toast.error("Não foi possível ler a alteração feita em outra aba.");
      }
    };
    window.addEventListener("storage", listener);
    return () => window.removeEventListener("storage", listener);
  }, []);

  const setMarketPref = useCallback((pref: MarketPreference) => {
    try {
      saveMarketPreference(pref);
      setMarketPrefState(pref);
    } catch {
      toast.error("Não foi possível salvar a preferência.");
    }
  }, []);

  const addCard: CollectionContextValue["addCard"] = useCallback(
    (card, variant, options) => {
      commit((old) => addToCollection(old, card, variant, options));
    },
    [commit],
  );

  const setQuantity = useCallback(
    (key: string, quantity: number) => {
      try {
        commit((old) => setEntryQuantity(old, key, quantity));
      } catch (e) {
        toast.error(e instanceof Error ? e.message : "Não foi possível salvar.");
      }
    },
    [commit],
  );

  const updateMeta: CollectionContextValue["updateMeta"] = useCallback(
    (key, patch) => {
      try {
        commit((old) => updateEntryMeta(old, key, patch));
      } catch (e) {
        toast.error(e instanceof Error ? e.message : "Não foi possível salvar.");
      }
    },
    [commit],
  );

  const removeCard = useCallback(
    (key: string) => {
      try {
        commit((old) => removeEntry(old, key));
      } catch (e) {
        toast.error(e instanceof Error ? e.message : "Não foi possível salvar.");
      }
    },
    [commit],
  );

  const importEntries = useCallback(
    (incoming: CardEntry[]) => {
      commit((old) => mergeCollections(old, incoming));
    },
    [commit],
  );

  const value = useMemo(
    () => ({ entries, marketPref, setMarketPref, addCard, setQuantity, updateMeta, removeCard, importEntries }),
    [entries, marketPref, setMarketPref, addCard, setQuantity, updateMeta, removeCard, importEntries],
  );

  return (
    <CollectionContext.Provider value={value}>
      {initial.error && (
        <div className="recovery-banner" role="alert">
          <p>{initial.error}</p>
          <button
            type="button"
            className="button-secondary"
            onClick={() => {
              const blob = new Blob([localStorage.getItem("pokefichario.collection.v1") ?? ""], {
                type: "application/json",
              });
              const url = URL.createObjectURL(blob);
              const a = document.createElement("a");
              a.href = url;
              a.download = "pokefichario-recuperacao.json";
              document.body.appendChild(a);
              a.click();
              a.remove();
              setTimeout(() => URL.revokeObjectURL(url), 30000);
            }}
          >
            Baixar cópia de recuperação
          </button>
        </div>
      )}
      {children}
    </CollectionContext.Provider>
  );
}

export function useCollection(): CollectionContextValue {
  const value = useContext(CollectionContext);
  if (!value) throw new Error("useCollection precisa estar dentro de CollectionProvider");
  return value;
}
