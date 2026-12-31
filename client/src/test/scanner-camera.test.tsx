import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import ScannerPage from "../pages/Scanner";

vi.mock("../contexts/CollectionContext", () => ({
  useCollection: () => ({ addCard: vi.fn(), marketPref: "cardmarket", setMarketPref: vi.fn() }),
}));
vi.mock("../lib/pricing", async (original) => ({
  ...(await original<typeof import("../lib/pricing")>()),
  getFxRates: () => new Promise(() => {}),
}));
vi.mock("../lib/visual-index", async (original) => ({
  ...(await original<typeof import("../lib/visual-index")>()),
  ensureVisualIndexLoaded: () => new Promise(() => {}),
}));

function mountScanner() {
  return render(<ScannerPage />);
}

function mockCamera() {
  const stop = vi.fn();
  const stream = { getTracks: () => [{ stop }] } as unknown as MediaStream;
  Object.defineProperty(navigator, "mediaDevices", {
    configurable: true,
    value: { getUserMedia: vi.fn().mockResolvedValue(stream) },
  });
  vi.stubGlobal("isSecureContext", true);
  return { stop, stream };
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("Encerramento seguro da câmera", () => {
  it("encerra o vídeo quando a reprodução falha e permite enviar foto", async () => {
    const { stop } = mockCamera();
    vi.spyOn(HTMLMediaElement.prototype, "play").mockRejectedValue(new Error("Falha de reprodução"));
    mountScanner();
    fireEvent.click(screen.getByRole("button", { name: "Abrir câmera" }));
    await screen.findByText("Não consegui abrir a câmera. Verifique as permissões ou envie uma foto da carta.");
    expect(stop).toHaveBeenCalled();
    expect(document.querySelector("video")?.srcObject).toBeNull();
    expect(screen.getByRole("button", { name: "Enviar foto" })).toBeEnabled();
  });

  it("encerra o vídeo ao sair mesmo com reprodução ainda pendente", async () => {
    const { stop } = mockCamera();
    let release: () => void = () => {};
    const play = vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          release = resolve;
        }),
    );
    const view = mountScanner();
    fireEvent.click(screen.getByRole("button", { name: "Abrir câmera" }));
    await waitFor(() => expect(play).toHaveBeenCalled());
    view.unmount();
    expect(stop).toHaveBeenCalled();
    release();
    await waitFor(() => expect(stop).toHaveBeenCalledTimes(2));
  });

  it("descarta a permissão que chega depois de sair da tela", async () => {
    const { stop, stream } = mockCamera();
    let release: (s: MediaStream) => void = () => {};
    vi.mocked(navigator.mediaDevices.getUserMedia).mockImplementation(
      () =>
        new Promise<MediaStream>((resolve) => {
          release = resolve;
        }),
    );
    const play = vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue();
    const view = mountScanner();
    fireEvent.click(screen.getByRole("button", { name: "Abrir câmera" }));
    view.unmount();
    release(stream);
    await waitFor(() => expect(stop).toHaveBeenCalled());
    expect(play).not.toHaveBeenCalled();
  });
});
