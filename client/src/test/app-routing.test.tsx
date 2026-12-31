import { cleanup, render, screen } from "@testing-library/react";
import { memoryLocation } from "wouter/memory-location";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AppRoutes } from "../App";
import { CollectionProvider } from "../contexts/CollectionContext";

vi.mock("../lib/pricing", async (original) => ({
  ...(await original<typeof import("../lib/pricing")>()),
  getFxRates: () => new Promise(() => {}),
}));
vi.mock("../lib/visual-index", async (original) => ({
  ...(await original<typeof import("../lib/visual-index")>()),
  ensureVisualIndexLoaded: () => new Promise(() => {}),
}));
vi.mock("../lib/tcg", async (original) => ({
  ...(await original<typeof import("../lib/tcg")>()),
  getPokemonSets: () => new Promise(() => {}),
}));

afterEach(() => {
  cleanup();
});

describe("Roteamento soberano Wouter (5 rotas principais)", () => {
  it("renderiza Meu Fichário na rota /", () => {
    const { hook } = memoryLocation({ path: "/" });
    render(
      <CollectionProvider>
        <AppRoutes hook={hook} />
      </CollectionProvider>,
    );
    expect(screen.getByText(/SEU FICHÁRIO DIGITAL MULTI-TCG/i)).toBeInTheDocument();
  });

  it("renderiza a nova página de Auditoria & Fusão Soberana em /melhorias", () => {
    const { hook } = memoryLocation({ path: "/melhorias" });
    render(
      <CollectionProvider>
        <AppRoutes hook={hook} />
      </CollectionProvider>,
    );
    expect(screen.getByText(/Mais confiança em cada carta/i)).toBeInTheDocument();
    expect(screen.getByText(/100% estático, offline-ready e livre de lock-in/i)).toBeInTheDocument();
  });
});
