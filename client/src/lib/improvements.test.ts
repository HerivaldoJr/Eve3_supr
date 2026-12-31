import { describe, expect, it, vi } from "vitest";
import { getCardOwnedQty, summarizeOwnedBySet } from "./album";
import type { CardDetail } from "./card-types";
import {
  addToCollection,
  exportCollection,
  exportCollectionCsv,
  mergeCollections,
  parseCollectionImport,
  setEntryQuantity,
  updateEntryMeta,
} from "./collection";
import { getFxRates, priceFor } from "./pricing";
import { normalizeCollectorNumber } from "./tcg";

const card: CardDetail = {
  id: "sv1-54",
  name: "Pikachu",
  localId: "054",
  language: "pt",
  game: "pokemon",
  set: { id: "sv1" },
  pricing: {
    tcgplayer: { normal: { marketPrice: 2 }, holofoil: { marketPrice: 15 } },
    cardmarket: { trend: 2 },
  },
};

describe("Regras de integridade da coleção", () => {
  it("preserva estados diferentes em entradas separadas", () => {
    let e = addToCollection([], card, "normal", { condition: "NM" });
    e = addToCollection(e, card, "normal", { condition: "LP" });
    expect(e.map((x) => x.condition)).toEqual(["NM", "LP"]);
    expect(e).toHaveLength(2);
  });

  it("mudar estante atualiza a identidade e une somente entradas compatíveis", () => {
    let e = addToCollection([], card, "normal");
    e = addToCollection(e, card, "normal", { shelf: "venda" });
    const key = e[0]?.key;
    if (!key) throw new Error("Falta entrada");
    e = updateEntryMeta(e, key, { shelf: "venda" });
    expect(e).toHaveLength(1);
    e = addToCollection(e, card, "normal", { shelf: "venda" });
    expect(e[0]?.quantity).toBe(3);
  });

  it("reimportar backup não aumenta a quantidade", () => {
    const e = addToCollection([], card, "normal");
    const backup = parseCollectionImport(exportCollection(e));
    expect(mergeCollections(mergeCollections(e, backup), backup)[0]?.quantity).toBe(1);
  });

  it("rejeita integralmente backup com entrada inválida", () => {
    const e = addToCollection([], card, "normal");
    expect(() =>
      parseCollectionImport(JSON.stringify({ schemaVersion: 1, entries: [...e, { ...e[0], quantity: 1.5 }] })),
    ).toThrow("registros inválidos");
  });

  it("bloqueia valores negativos e quantidades fracionárias", () => {
    const e = addToCollection([], card, "normal");
    expect(() => setEntryQuantity(e, e[0]?.key ?? "", 1.5)).toThrow();
    expect(() => addToCollection(e, card, "normal", { paidBrl: -1 })).toThrow();
  });

  it("protege planilhas contra fórmulas em nomes", () => {
    const e = addToCollection([], { ...card, name: '=HYPERLINK("evil")' }, "normal");
    expect(exportCollectionCsv(e)).toContain("'=HYPERLINK");
  });

  it("não confunde números com prefixos e sufixos", () => {
    expect(normalizeCollectorNumber("TG05")).toBe("TG5");
    expect(normalizeCollectorNumber("054a")).toBe("54A");
    expect(normalizeCollectorNumber("TG05")).not.toBe(normalizeCollectorNumber("005"));
  });

  it("não marca outra carta como possuída apenas pelo número", () => {
    const p = summarizeOwnedBySet(addToCollection([], card, "normal"));
    expect(getCardOwnedQty({ ...card, id: "sv1-54a", localId: "054a" }, p.get("sv1"))).toBe(0);
  });
});

describe("Preços de versões específicas", () => {
  it("não usa preço normal para reverse ausente", () => {
    expect(priceFor(card, "reverse", undefined, "tcgplayer")).toBeUndefined();
  });

  it("não usa preço holo para normal ausente", () => {
    expect(priceFor({ ...card, pricing: { tcgplayer: { holofoil: { marketPrice: 15 } } } }, "normal")).toBeUndefined();
  });

  it("converte a fonte exata com a taxa da moeda correta", () => {
    expect(
      priceFor(
        card,
        "normal",
        { EURBRL: { bid: 6, timestamp: "teste" }, USDBRL: { bid: 5, timestamp: "teste" }, fetchedAt: 1 },
        "tcgplayer",
      )?.brlAmount,
    ).toBe(10);
  });
});

describe("Falhas e câmbio", () => {
  it("sem câmbio válido não inventa conversão BRL", () => {
    expect(priceFor(card, "normal")?.brlAmount).toBeUndefined();
  });

  it("não reutiliza taxas de reserva antigas como reais", async () => {
    localStorage.setItem(
      "pokefichario.fx.v2",
      JSON.stringify({
        EURBRL: { bid: 5.6, timestamp: "Reserva offline" },
        USDBRL: { bid: 5, timestamp: "Reserva offline" },
        fetchedAt: Date.now(),
        fallback: true,
      }),
    );
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("offline")));
    try {
      const rates = await getFxRates();
      expect(rates.fallback).toBe(true);
      expect(rates.EURBRL).toBeUndefined();
    } finally {
      vi.unstubAllGlobals();
      localStorage.removeItem("pokefichario.fx.v2");
    }
  });

  it("faz failover automático para Frankfurter (BCE) quando AwesomeAPI retorna 429", async () => {
    localStorage.removeItem("pokefichario.fx.v2");
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation(async (url: string) => {
        if (url.includes("awesomeapi.com.br")) {
          return { ok: false, status: 429 } as Response;
        }
        if (url.includes("frankfurter.dev")) {
          return {
            ok: true,
            status: 200,
            json: async () => ({ date: "2026-12-30", rates: { EUR: 0.16, USD: 0.2, JPY: 25 } }),
          } as Response;
        }
        throw new Error("unexpected url");
      }),
    );
    try {
      const rates = await getFxRates(true);
      expect(rates.fallback).toBe(false);
      expect(rates.provider).toBe("Frankfurter (BCE)");
      expect(rates.EURBRL?.bid).toBeCloseTo(6.25);
      expect(rates.USDBRL?.bid).toBeCloseTo(5.0);
    } finally {
      vi.unstubAllGlobals();
      localStorage.removeItem("pokefichario.fx.v2");
    }
  });

  it("faz failover para Currency CDN estática quando AwesomeAPI e Frankfurter falham", async () => {
    localStorage.removeItem("pokefichario.fx.v2");
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation(async (url: string) => {
        if (url.includes("awesomeapi.com.br") || url.includes("frankfurter.dev")) {
          throw new Error("quota/offline");
        }
        if (url.includes("jsdelivr.net")) {
          return {
            ok: true,
            status: 200,
            json: async () => ({ date: "2026-12-30", brl: { eur: 0.166667, usd: 0.181818, jpy: 28 } }),
          } as Response;
        }
        throw new Error("unexpected url");
      }),
    );
    try {
      const rates = await getFxRates(true);
      expect(rates.fallback).toBe(false);
      expect(rates.provider).toBe("Currency CDN");
      expect(rates.EURBRL?.bid).toBeCloseTo(6.0, 2);
      expect(rates.USDBRL?.bid).toBeCloseTo(5.5, 2);
    } finally {
      vi.unstubAllGlobals();
      localStorage.removeItem("pokefichario.fx.v2");
    }
  });
});

describe("Compatibilidade com cópias antigas", () => {
  it("preserva quantidades de entradas antigas que passaram a ter a mesma identidade", () => {
    const entries = addToCollection([], card, "normal");
    const first = entries[0];
    if (!first) throw new Error("Carta ausente");
    const backup = parseCollectionImport(
      JSON.stringify({
        schemaVersion: 1,
        entries: [
          { ...first, key: "antiga-a", quantity: 2 },
          { ...first, key: "antiga-b", quantity: 3 },
        ],
      }),
    );
    expect(backup).toHaveLength(1);
    expect(backup[0]?.quantity).toBe(5);
    expect(mergeCollections(backup, backup)[0]?.quantity).toBe(5);
  });
});
