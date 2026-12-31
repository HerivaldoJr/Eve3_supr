import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertCircle,
  Camera,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  LoaderCircle,
  RefreshCw,
  ScanLine,
  ShieldCheck,
  Sparkles,
  Upload,
  Zap,
} from "lucide-react";
import { toast } from "sonner";
import AppShell from "../components/AppShell";
import { CardArtwork, CandidateCard } from "../components/CardArtwork";
import CardDetailsDialog from "../components/CardDetailsDialog";
import { useCollection } from "../contexts/CollectionContext";
import type { BinderShelf, CardCandidate, CardCondition, CardDetail, FxRates, VariantKey } from "../lib/card-types";
import {
  captureGuideFromVideo,
  extractOCRClues,
  fileToCanvas,
  recognizeCardImage,
  type OCRProgress,
} from "../lib/ocr";
import { defaultVariant, formatBRL, formatSourcePrice, getFxRates, priceFor } from "../lib/pricing";
import { cardImageUrl, getCardDetail, normalizeCollectorNumber, normalizeText, scoreCandidate, searchCards } from "../lib/tcg";
import {
  analyzeLiveGuideFrame,
  compareMultiArt,
  computeMultiArtFingerprints,
  cropCanvasToCardBox,
  fingerprintFromUrl,
  selectPrimaryMatches,
  trimCardMargins,
  type MultiArtFingerprint,
} from "../lib/vision";
import {
  ensureVisualIndexLoaded,
  getVisualIndexStats,
  scoreCardVisualById,
  searchLocalCatalog,
  searchVisualIndexWithPose,
  type VisualIndexStats,
} from "../lib/visual-index";

const TIPS = [
  "Com Auto-Captura ativa, apenas centralize a carta firme por ~1s — o scanner dispara sozinho sem tocar em botões.",
  "Evite reflexo direto no foil; incline levemente a carta se a luz do teto estourar na ilustração.",
  "O motor combina nitidez em tempo real + corte de margens + 4 zonas visuais (Normal/Full-Art) + OCR de dígitos 054/086.",
];

type AutoState = "idle" | "focusing" | "locked" | "paused";

export default function ScannerPage() {
  const { addCard, marketPref } = useCollection();
  const videoRef = useRef<HTMLVideoElement>(null);
  const guideRef = useRef<HTMLDivElement>(null);
  const uploadRef = useRef<HTMLInputElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const cameraRequestRef = useRef(0);
  const scanningRef = useRef(false);
  const resultsRef = useRef<HTMLElement>(null);

  const prevSigRef = useRef<Float64Array | null>(null);
  const steadyStreakRef = useRef(0);
  const clearStreakRef = useRef(0);

  const [cameraOn, setCameraOn] = useState(false);
  const [autoCapture, setAutoCapture] = useState(true);
  const [autoState, setAutoState] = useState<AutoState>("idle");
  const [facingMode, setFacingMode] = useState<"environment" | "user">("environment");
  const [cameraError, setCameraError] = useState("");
  const [processing, setProcessing] = useState(false);
  const [ocrProgress, setOcrProgress] = useState<OCRProgress>({ status: "", progress: 0 });
  const [previewUrl, setPreviewUrl] = useState("");
  const [capturedFp, setCapturedFp] = useState<MultiArtFingerprint | null>(null);

  const [recognizedText, setRecognizedText] = useState("");
  const [confidence, setConfidence] = useState(0);
  const [nameQuery, setNameQuery] = useState("");
  const [numberQuery, setNumberQuery] = useState("");
  const [totalQuery, setTotalQuery] = useState("");

  const [candidates, setCandidates] = useState<CardCandidate[]>([]);
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState("");
  const [selected, setSelected] = useState<CardCandidate | null>(null);
  const [showAlternatives, setShowAlternatives] = useState(false);
  const [winnerDetail, setWinnerDetail] = useState<CardDetail | null>(null);
  const [rates, setRates] = useState<FxRates>();
  const [indexStats, setIndexStats] = useState<VisualIndexStats>(() => getVisualIndexStats());

  const partitioned = useMemo(() => selectPrimaryMatches(candidates), [candidates]);

  useEffect(() => {
    void getFxRates(false).then(setRates).catch(() => undefined);
    void ensureVisualIndexLoaded().then(setIndexStats).catch(() => undefined);
  }, []);

  useEffect(() => {
    const top = partitioned.primary[0];
    if (!top || !partitioned.isExact) {
      setWinnerDetail(null);
      return;
    }
    let active = true;
    void getCardDetail(top)
      .then((detail) => {
        if (active) setWinnerDetail(detail);
      })
      .catch(() => {
        if (active) setWinnerDetail(null);
      });
    return () => {
      active = false;
    };
  }, [partitioned.primary, partitioned.isExact]);

  const stopCamera = useCallback(() => {
    cameraRequestRef.current += 1;
    streamRef.current?.getTracks().forEach((track) => track.stop());
    streamRef.current = null;
    if (videoRef.current) videoRef.current.srcObject = null;
    setCameraOn(false);
    setAutoState("idle");
    steadyStreakRef.current = 0;
    prevSigRef.current = null;
  }, []);

  useEffect(() => () => stopCamera(), [stopCamera]);

  const startCamera = async (nextFacing = facingMode) => {
    setCameraError("");
    stopCamera();
    const cameraRequest = cameraRequestRef.current;
    if (!window.isSecureContext && location.hostname !== "localhost" && location.hostname !== "127.0.0.1") {
      setCameraError(
        "A câmera ao vivo exige HTTPS fora do computador principal. No GitHub Pages (HTTPS) ela abre direto; em HTTP use 'Enviar foto'.",
      );
      return;
    }
    if (!navigator.mediaDevices?.getUserMedia) {
      setCameraError("Este navegador não liberou acesso à câmera ao vivo. Use a opção Enviar foto.");
      return;
    }
    let openedStream: MediaStream | null = null;
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: {
          facingMode: { ideal: nextFacing },
          width: { ideal: 1920 },
          height: { ideal: 1080 },
        },
      });
      openedStream = stream;
      if (cameraRequest !== cameraRequestRef.current || !videoRef.current) {
        stream.getTracks().forEach((t) => t.stop());
        return;
      }
      streamRef.current = stream;
      if (videoRef.current) {
        videoRef.current.srcObject = stream;
        await videoRef.current.play();
      }
      if (cameraRequest !== cameraRequestRef.current || videoRef.current?.srcObject !== stream) {
        stream.getTracks().forEach((track) => track.stop());
        return;
      }
      setCameraOn(true);
      setAutoState("idle");
    } catch {
      openedStream?.getTracks().forEach((track) => track.stop());
      if (cameraRequest !== cameraRequestRef.current) return;
      stopCamera();
      setCameraError("Não consegui abrir a câmera. Verifique as permissões ou envie uma foto da carta.");
    }
  };

  const rankWithVisual = useCallback(
    async (
      rawList: CardCandidate[],
      fp: MultiArtFingerprint | null,
      targetNum?: string,
      targetTotal?: number,
      cleanName?: string,
    ): Promise<CardCandidate[]> => {
      const wantedNum = targetNum ? normalizeCollectorNumber(targetNum) : "";
      const normQuery = cleanName ? normalizeText(cleanName) : "";

      // Nunca deixa texto OCR ruidoso esconder cartas onde Nº + Total batem!
      const exactNumMatches = wantedNum
        ? rawList.filter((c) => {
            const actual = normalizeCollectorNumber(c.localId);
            if (actual !== wantedNum) return false;
            return targetTotal ? c.set?.cardCount?.official === targetTotal : true;
          })
        : [];
      const nameMatches = normQuery
        ? rawList.filter((c) => normalizeText(c.name).includes(normQuery))
        : [];

      const orderedPool: CardCandidate[] = [];
      const seenPool = new Set<string>();
      for (const c of [...exactNumMatches, ...nameMatches, ...rawList]) {
        const k = `${c.language}:${c.id}`;
        if (!seenPool.has(k)) {
          seenPool.add(k);
          orderedPool.push(c);
        }
      }

      const topHead = orderedPool.slice(0, 32);
      const topKeys = new Set(topHead.map((c) => `${c.language}:${c.id}`));
      const tail = orderedPool.filter((c) => !topKeys.has(`${c.language}:${c.id}`));

      const enrichedHead = await Promise.all(
        topHead.map(async (c) => {
          const reasons: string[] = [];
          if (c.matchReason && !c.matchReason.includes("Nº")) {
            reasons.push(c.matchReason);
          }
          const actualNum = normalizeCollectorNumber(c.localId);
          const setOfficial = c.set?.cardCount?.official;
          if (wantedNum && actualNum === wantedNum) {
            reasons.unshift(targetTotal && setOfficial === targetTotal ? "Nº + Total batem" : "Nº bate");
          }

          let visualScore: number | undefined = c.visualScore;
          if (fp && visualScore === undefined) {
            visualScore = scoreCardVisualById(c.id, fp);
          }
          if (fp && visualScore === undefined && c.image) {
            const url = cardImageUrl(c.image, "low");
            if (url) {
              const refFp = await fingerprintFromUrl(url);
              if (refFp) {
                visualScore = compareMultiArt(fp, refFp);
              }
            }
          }

          return {
            ...c,
            visualScore,
            matchReason: [...new Set(reasons)].join(" · ") || undefined,
          };
        }),
      );

      return [...enrichedHead, ...tail].sort(
        (a, b) => scoreCandidate(b, cleanName ?? "", targetNum, targetTotal) - scoreCandidate(a, cleanName ?? "", targetNum, targetTotal),
      );
    },
    [],
  );

  const lookupCandidates = useCallback(
    async (
      term: string,
      collectorNumber?: string,
      collectorTotalStr?: string,
      fp: MultiArtFingerprint | null = capturedFp,
      fillMissingMeta = false,
      setCodeHint?: string,
      turboPool: CardCandidate[] = [],
    ) => {
      const clean = term.trim();
      const num = collectorNumber?.trim();
      const tot = collectorTotalStr ? Number(collectorTotalStr) || undefined : undefined;
      if (!clean && !num && !setCodeHint && turboPool.length === 0) return;

      setSearching(true);
      setSearchError("");
      setShowAlternatives(false);
      setWinnerDetail(null);
      try {
        const localMatches = searchLocalCatalog(clean, num, tot, setCodeHint, fp, 36);
        let remoteMatches: CardCandidate[] = [];
        if (clean || num || setCodeHint) {
          remoteMatches = await searchCards(clean, num, tot, "pokemon", setCodeHint).catch(() => []);
        }

        const mergedMap = new Map<string, CardCandidate>();
        for (const item of [...localMatches, ...remoteMatches, ...turboPool]) {
          const prev = mergedMap.get(item.id);
          if (!prev) {
            mergedMap.set(item.id, item);
          } else {
            mergedMap.set(item.id, {
              ...prev,
              ...item,
              language: prev.language === "pt" || item.language === "pt" ? "pt" : item.language,
              image: item.image || prev.image,
              visualScore:
                typeof prev.visualScore === "number" && typeof item.visualScore === "number"
                  ? Math.max(prev.visualScore, item.visualScore)
                  : (prev.visualScore ?? item.visualScore),
              matchReason: prev.matchReason?.includes("Nº") ? prev.matchReason : (item.matchReason ?? prev.matchReason),
            });
          }
        }

        const ranked = await rankWithVisual([...mergedMap.values()], fp, num, tot, clean);
        setCandidates(ranked);

        if (fillMissingMeta) {
          const part = selectPrimaryMatches(ranked);
          const top = part.primary[0];
          if (part.isExact && part.primary.length === 1 && top) {
            const strongArt = (top.visualScore ?? 0) >= 68;
            const numMatched = Boolean(top.matchReason?.includes("Nº"));
            if (top.name && (strongArt || numMatched)) setNameQuery(top.name);
            if ((!num || strongArt) && top.localId) setNumberQuery(top.localId);
            if ((!tot || strongArt) && top.set?.cardCount?.official) {
              setTotalQuery(String(top.set.cardCount.official).padStart(3, "0"));
            } else if (!top.set?.cardCount?.official && strongArt) {
              setTotalQuery("");
            }
          }
        }
      } catch (error) {
        setCandidates([]);
        setSearchError(error instanceof Error ? error.message : "Não consegui consultar o catálogo.");
      } finally {
        setSearching(false);
      }
    },
    [capturedFp, rankWithVisual],
  );

  const scanCanvas = useCallback(
    async (rawCanvas: HTMLCanvasElement, fromAuto = false) => {
      if (scanningRef.current) return;
      scanningRef.current = true;
      setProcessing(true);
      setCandidates([]);
      setSearchError("");
      setShowAlternatives(false);
      setWinnerDetail(null);

      try {
        // Aparar margens externas vazias ao redor da carta melhora alinhamento do OCR + arte
        const canvas = trimCardMargins(rawCanvas);
        setPreviewUrl(canvas.toDataURL("image/jpeg", 0.92));
        const liveStats = indexStats.ready ? indexStats : await ensureVisualIndexLoaded();
        if (!indexStats.ready && liveStats.ready) {
          setIndexStats(liveStats);
        }

        const artFp = computeMultiArtFingerprints(canvas, canvas.width, canvas.height);
        setCapturedFp(artFp);
        const visualSearch =
          artFp && liveStats.ready
            ? searchVisualIndexWithPose(artFp, 24)
            : { candidates: [] as CardCandidate[], bestCardBox: [0, 0, 1, 1] as [number, number, number, number] };
        const turboResults = visualSearch.candidates;

        // 1. Modo Turbo Multi-Pose: comparação direta contra todo o catálogo em IndexedDB (< 50 ms, zero OCR prévio!)
        if (turboResults.length > 0) {
          const top = turboResults[0];
          const second = turboResults[1];
          const topScore = top?.visualScore ?? 0;
          const secondScore = second?.visualScore ?? 0;
          const clearVisualLock = Boolean(
            top && (topScore >= 84 || (topScore >= 68 && topScore - secondScore >= 10)),
          );

          if (clearVisualLock && top) {
            if (typeof navigator.vibrate === "function") {
              try {
                navigator.vibrate(45);
              } catch {
                // ignore vibrate restriction
              }
            }
            setCandidates(turboResults);
            setConfidence(topScore);
            setNameQuery(top.name);
            setNumberQuery(top.localId);
            setTotalQuery(
              top.set?.cardCount?.official ? String(top.set.cardCount.official).padStart(3, "0") : "",
            );
            setRecognizedText(
              `[Modo Turbo Instantâneo (${liveStats.count} cartas em IndexedDB) — match visual multi-pose ${topScore}% sem OCR prévio]`,
            );
            if (!fromAuto) {
              setTimeout(() => resultsRef.current?.scrollIntoView({ behavior: "smooth", block: "start" }), 60);
            } else {
              setAutoState("paused");
              clearStreakRef.current = 0;
            }
            return;
          }
        }

        // 2. Desempate Híbrido (Foil intenso / Reprints idênticos): recorta a carta pela pose detectada e roda OCR + fusão local
        const alignedOcrCanvas = cropCanvasToCardBox(canvas, visualSearch.bestCardBox);
        const result = await recognizeCardImage(alignedOcrCanvas, setOcrProgress);
        const clues = extractOCRClues(result.text, result.headerText, result.footerText);
        setRecognizedText(result.text);
        setConfidence(Math.round(result.confidence));
        setNameQuery(clues.name);
        setNumberQuery(clues.collectorNumber);
        setTotalQuery(clues.collectorTotal);

        if (!fromAuto) {
          setTimeout(() => resultsRef.current?.scrollIntoView({ behavior: "smooth", block: "start" }), 60);
        }

        if (clues.name || clues.collectorNumber || clues.setCode || turboResults.length > 0) {
          await lookupCandidates(
            clues.name,
            clues.collectorNumber,
            clues.collectorTotal,
            artFp,
            true,
            clues.setCode,
            turboResults,
          );
          if (fromAuto) {
            setAutoState("paused");
            clearStreakRef.current = 0;
          }
        } else {
          setSearchError("Não consegui ler nome ou número nítidos. Digite abaixo ou aproxime a carta.");
          if (fromAuto) {
            setAutoState("idle");
            steadyStreakRef.current = 0;
          }
        }
      } catch (error) {
        const msg = error instanceof Error ? error.message : "Não consegui analisar esta imagem.";
        setSearchError(msg);
        toast.error(msg);
        if (fromAuto) setAutoState("idle");
      } finally {
        scanningRef.current = false;
        setProcessing(false);
      }
    },
    [indexStats.count, indexStats.ready, lookupCandidates],
  );

  // Loop contínuo de Auto-Captura sem precisar clicar no botão
  useEffect(() => {
    if (!cameraOn || !autoCapture || processing || searching) return;

    const timer = window.setInterval(() => {
      const video = videoRef.current;
      const guide = guideRef.current;
      if (!video || !guide) return;

      const metrics = analyzeLiveGuideFrame(video, guide, prevSigRef.current);
      if (!metrics) return;
      prevSigRef.current = metrics.signature;

      if (autoState === "paused") {
        // Quando usuário retira a carta da frente da câmera por ~0.8s, rearma automaticamente para a próxima
        if (!metrics.cardReady) {
          clearStreakRef.current += 1;
          if (clearStreakRef.current >= 3) {
            steadyStreakRef.current = 0;
            clearStreakRef.current = 0;
            setAutoState("idle");
          }
        } else {
          clearStreakRef.current = 0;
        }
        return;
      }

      if (metrics.cardReady && metrics.steady) {
        steadyStreakRef.current += 1;
        if (steadyStreakRef.current === 1) setAutoState("focusing");
        if (steadyStreakRef.current >= 3) {
          steadyStreakRef.current = 0;
          setAutoState("locked");
          try {
            const snap = captureGuideFromVideo(video, guide);
            void scanCanvas(snap, true);
          } catch {
            setAutoState("idle");
          }
        }
      } else {
        steadyStreakRef.current = Math.max(0, steadyStreakRef.current - 1);
        if (steadyStreakRef.current === 0) setAutoState("idle");
      }
    }, 260);

    return () => window.clearInterval(timer);
  }, [cameraOn, autoCapture, processing, searching, autoState, scanCanvas]);

  const handleCapture = async () => {
    if (!videoRef.current || !guideRef.current) return;
    try {
      await scanCanvas(captureGuideFromVideo(videoRef.current, guideRef.current), false);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Ajuste a câmera e tente de novo.");
    }
  };

  const handleUpload = async (file?: File) => {
    if (!file) return;
    if (file.size > 20_000_000) {
      toast.error("Envie uma imagem de até 20 MB.");
      return;
    }
    try {
      await scanCanvas(await fileToCanvas(file), false);
    } catch {
      toast.error("Não consegui ler essa imagem.");
    }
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

  const guideCaption = !cameraOn
    ? "ALINHE NOME NO TOPO E Nº NO RODAPÉ"
    : !autoCapture
      ? "MODO MANUAL · CLIQUE EM CAPTURAR"
      : autoState === "locked"
        ? "FOCO TRAVADO · IDENTIFICANDO…"
        : autoState === "focusing"
          ? "CARTA DETECTADA · FIRME PARA LER…"
          : autoState === "paused"
            ? "PRONTO! RETIRE A CARTA P/ PRÓXIMA"
            : "AUTO-CAPTURA · CENTRALIZE A CARTA";

  return (
    <AppShell>
      <div className="page-heading scanner-heading">
        <div>
          <span className="eyebrow">
            <Camera size={13} /> AUTO-CAPTURA + MULTI-ZONA + OCR
          </span>
          <h1>Escanear carta física</h1>
          <p>
            Aponte a câmera com <strong>Auto-Captura</strong> (lê e identifica sozinho ao estabilizar) ou envie uma
            foto. O motor combina 4 janelas da arte + leitura numérica de dígitos (<code>054/086</code>).
          </p>
        </div>
        <div className="scanner-badges-col">
          <span className="privacy-pill">
            <ShieldCheck size={14} /> Processamento local no navegador
          </span>
          <span className={`turbo-pill ${indexStats.ready ? "is-ready" : ""}`}>
            <Zap size={13} />
            {indexStats.ready
              ? `Modo Turbo: ${indexStats.count.toLocaleString("pt-BR")} cartas (${indexStats.source === "indexeddb" ? "Offline OK" : "Em cache"})`
              : "Carregando índice turbo…"}
          </span>
        </div>
      </div>

      <section className="scanner-layout">
        <div className="scanner-camera-card">
          <div className="camera-card-head">
            <div>
              <span className="camera-step">ETAPA 1</span>
              <h2>Enquadre ou envie a foto</h2>
            </div>
            <div className="camera-head-right">
              <button
                type="button"
                className={`auto-toggle-pill ${autoCapture ? "is-on" : ""}`}
                onClick={() => {
                  setAutoCapture((v) => !v);
                  steadyStreakRef.current = 0;
                  setAutoState("idle");
                }}
              >
                <ScanLine size={13} />
                {autoCapture ? "Auto-Captura ON" : "Modo Manual"}
              </button>
              <span className="camera-status">
                <i className={cameraOn ? "status-live" : ""} />
                {cameraOn ? "Câmera ligada" : "Desligada"}
              </span>
            </div>
          </div>

          <div className="camera-viewport-wrap">
            <video ref={videoRef} playsInline muted className="camera-video" />
            {!cameraOn && (
              <div className="camera-placeholder">
                <div className="camera-placeholder-icon">
                  <Camera size={28} />
                </div>
                <strong>A câmera está desligada</strong>
                <span>Ligue no celular (HTTPS) para leitura automática sem botão ou envie uma imagem.</span>
              </div>
            )}
            <div
              ref={guideRef}
              className={`scan-guide ${autoState === "focusing" ? "is-focusing" : ""} ${autoState === "locked" ? "is-locked" : ""}`}
              aria-hidden="true"
            >
              <span className="guide-corner corner-tl" />
              <span className="guide-corner corner-tr" />
              <span className="guide-corner corner-bl" />
              <span className="guide-corner corner-br" />
              <span className="guide-caption">{guideCaption}</span>
            </div>
          </div>

          <div className="camera-actions">
            {cameraOn ? (
              <>
                <button
                  type="button"
                  className="button-primary camera-main-button"
                  onClick={() => {
                    if (autoState === "paused") {
                      steadyStreakRef.current = 0;
                      setAutoState("idle");
                    } else {
                      void handleCapture();
                    }
                  }}
                  disabled={processing}
                >
                  {processing ? <LoaderCircle size={17} className="spin" /> : <Camera size={17} />}
                  {processing ? "Lendo…" : autoState === "paused" ? "Ler próxima agora" : "Capturar manual"}
                </button>
                <button
                  type="button"
                  className="button-icon-secondary"
                  onClick={() => {
                    const next = facingMode === "environment" ? "user" : "environment";
                    setFacingMode(next);
                    void startCamera(next);
                  }}
                  aria-label="Trocar câmera"
                >
                  <RefreshCw size={16} />
                </button>
                <button type="button" className="button-secondary" onClick={stopCamera}>
                  Desligar
                </button>
              </>
            ) : (
              <button
                type="button"
                className="button-primary camera-main-button"
                onClick={() => void startCamera()}
                disabled={processing}
              >
                <Camera size={17} /> Abrir câmera
              </button>
            )}
            <span className="camera-or">ou</span>
            <button
              type="button"
              className="button-secondary"
              onClick={() => uploadRef.current?.click()}
              disabled={processing}
            >
              <Upload size={16} /> Enviar foto
            </button>
            <input
              ref={uploadRef}
              type="file"
              accept="image/*"
              capture="environment"
              className="visually-hidden"
              onChange={(event) => {
                void handleUpload(event.target.files?.[0]);
                event.target.value = "";
              }}
            />
          </div>
          <p className="camera-hint">
            Dica: mantenha a carta firme dentro da moldura por ~1 segundo para disparar sozinho.
          </p>
          {cameraError && (
            <p className="inline-error">
              <AlertCircle size={15} /> {cameraError}
            </p>
          )}
        </div>

        <aside className="scanner-guide-card">
          <div className="guide-icon">
            <Sparkles size={18} />
          </div>
          <h2>Precisão máxima em 3 passos</h2>
          <ol className="scan-tips">
            {TIPS.map((tip, index) => (
              <li key={tip}>
                <span>0{index + 1}</span>
                <p>{tip}</p>
              </li>
            ))}
          </ol>
          <div className="local-ocr-note">
            <ShieldCheck size={16} />
            <p>
              Tesseract PT+EN em linha única + 4 impressões visuais rodam 100% no aparelho — zero envio de fotos para
              fora.
            </p>
          </div>
        </aside>
      </section>

      {processing && (
        <section className="ocr-progress-card">
          <div className="progress-heading">
            <LoaderCircle size={18} className="spin" />
            <div>
              <strong>Lendo nome, dígitos do set e 4 zonas da arte…</strong>
              <small>{ocrProgress.status || "Analisando zonas da carta"}</small>
            </div>
            <span>{Math.round((ocrProgress.progress || 0.25) * 100)}%</span>
          </div>
          <div className="progress-track">
            <span style={{ width: `${Math.max(12, Math.round((ocrProgress.progress || 0.25) * 100))}%` }} />
          </div>
        </section>
      )}

      {(previewUrl || candidates.length > 0 || searchError) && (
        <section ref={resultsRef} className="scan-results-section">
          <div className="section-title-row">
            <div>
              <span className="eyebrow">ETAPA 2</span>
              <h2>Confirme a carta identificada</h2>
            </div>
          </div>

          <div className="scan-review-card">
            {previewUrl && <img src={previewUrl} alt="Imagem recortada da carta" className="scan-preview" />}
            <form
              className="scan-review-fields scan-review-fields-3"
              onSubmit={(event) => {
                event.preventDefault();
                void lookupCandidates(nameQuery, numberQuery, totalQuery, capturedFp, true);
              }}
            >
              <div className={`confidence-chip ${confidence < 50 ? "confidence-low" : ""}`}>
                <CheckCircle2 size={14} /> Confiança OCR: {confidence}% (revise se precisar)
              </div>
              <label className="field-label">
                <span>Nome detectado</span>
                <input
                  value={nameQuery}
                  onChange={(event) => setNameQuery(event.target.value)}
                  placeholder="Ex.: Skuntank"
                />
              </label>
              <label className="field-label">
                <span>Número</span>
                <input
                  value={numberQuery}
                  onChange={(event) => setNumberQuery(event.target.value)}
                  placeholder="Ex.: 054"
                />
              </label>
              <label className="field-label">
                <span>Total do Set</span>
                <input
                  value={totalQuery}
                  onChange={(event) => setTotalQuery(event.target.value)}
                  placeholder="Ex.: 086"
                />
              </label>
              <button type="submit" className="button-primary" disabled={searching}>
                {searching ? "Buscando…" : "Atualizar candidatos"}
              </button>
              {recognizedText && (
                <details className="recognized-text">
                  <summary>Ver texto bruto lido pelo OCR</summary>
                  <pre>{recognizedText}</pre>
                </details>
              )}
            </form>
          </div>

          {searching && (
            <div className="status-box" style={{ marginTop: 14 }}>
              <LoaderCircle size={17} className="spin" /> Buscando candidatos e comparando arte visual…
            </div>
          )}
          {searchError && (
            <div className="status-box status-error" style={{ marginTop: 14 }}>
              <AlertCircle size={17} /> {searchError}
            </div>
          )}
          {!searching && candidates.length > 0 && (
            <>
              {partitioned.isExact && partitioned.primary.length === 1 ? (
                <div className="exact-match-panel">
                  <div className="candidate-heading">
                    <strong>
                      <Sparkles size={14} className="best-sparkle" /> Carta identificada com precisão (
                      {partitioned.primary[0]?.visualScore ?? 100}% arte)
                    </strong>
                    <span>
                      {partitioned.alternatives.length > 0
                        ? `${partitioned.alternatives.length} variação(ões) de outras coleções ocultada(s)`
                        : "Correspondência única encontrada"}
                    </span>
                  </div>

                  {(() => {
                    const top = partitioned.primary[0];
                    if (!top) return null;
                    const totalTxt = top.set?.cardCount?.official
                      ? `/${String(top.set.cardCount.official).padStart(3, "0")}`
                      : "";
                    const vKey = winnerDetail ? defaultVariant(winnerDetail) : "normal";
                    const est = winnerDetail ? priceFor(winnerDetail, vKey, rates, marketPref) : undefined;
                    return (
                      <div className="exact-match-card">
                        <div className="exact-match-art" onClick={() => setSelected(top)}>
                          <CardArtwork image={top.image} alt={top.name} quality="high" />
                        </div>
                        <div className="exact-match-info">
                          <span className="eyebrow">{top.set?.name ?? top.id}</span>
                          <h3>{top.name}</h3>
                          <p className="exact-match-meta">
                            #{top.localId}
                            {totalTxt} · {top.language === "pt" || top.language === "pt-br" ? "PT-BR" : "EN"}
                            {winnerDetail?.rarity ? ` · ${winnerDetail.rarity}` : ""}
                          </p>
                          <div className="exact-match-badges">
                            <span className="visual-badge">{top.visualScore ?? 100}% arte</span>
                            {top.matchReason && <span className="reason-badge">{top.matchReason}</span>}
                            {est?.brlAmount !== undefined ? (
                              <span className="exact-price-pill">
                                {formatBRL(est.brlAmount)} ({est.source}:{" "}
                                {formatSourcePrice(est.sourceAmount, est.sourceCurrency)})
                              </span>
                            ) : est ? (
                              <span className="exact-price-pill">
                                {est.source}: {formatSourcePrice(est.sourceAmount, est.sourceCurrency)}
                              </span>
                            ) : null}
                          </div>
                          <div className="exact-match-actions">
                            {winnerDetail && (
                              <button
                                type="button"
                                className="button-primary"
                                onClick={() => handleAdd(winnerDetail, vKey, { shelf: "colecao", condition: "NM" })}
                              >
                                <Check size={16} /> Guardar direto no Fichário
                              </button>
                            )}
                            <button type="button" className="button-secondary" onClick={() => setSelected(top)}>
                              Revisar versão &amp; cotações
                            </button>
                          </div>
                        </div>
                      </div>
                    );
                  })()}

                  {partitioned.alternatives.length > 0 && (
                    <div className="alternatives-wrap">
                      <button
                        type="button"
                        className="alternatives-toggle"
                        onClick={() => setShowAlternatives((prev) => !prev)}
                      >
                        {showAlternatives ? <ChevronUp size={15} /> : <ChevronDown size={15} />}
                        {showAlternatives
                          ? `Ocultar outras ${partitioned.alternatives.length} candidatas`
                          : `Ver outras ${partitioned.alternatives.length} candidatas (menor similaridade)`}
                      </button>

                      {showAlternatives && (
                        <div className="candidate-grid" style={{ marginTop: 12 }}>
                          {partitioned.alternatives.map((candidate) => (
                            <CandidateCard
                              key={`${candidate.language}:${candidate.id}`}
                              candidate={candidate}
                              onSelect={setSelected}
                            />
                          ))}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              ) : (
                <>
                  <div className="candidate-heading">
                    <strong>
                      {partitioned.primary.length} melhor(es) correspondência(s)
                      {partitioned.alternatives.length > 0 ? ` de ${candidates.length}` : ""}
                    </strong>
                    <span>Clique na carta para ver cotação EUR/USD → BRL e salvar no fichário</span>
                  </div>
                  <div className="candidate-grid">
                    {partitioned.primary.map((candidate, index) => (
                      <CandidateCard
                        key={`${candidate.language}:${candidate.id}`}
                        candidate={candidate}
                        onSelect={setSelected}
                        highlightTop={index === 0 && (candidate.visualScore ?? 0) >= 65}
                      />
                    ))}
                  </div>
                  {partitioned.alternatives.length > 0 && (
                    <div className="alternatives-wrap">
                      <button
                        type="button"
                        className="alternatives-toggle"
                        onClick={() => setShowAlternatives((prev) => !prev)}
                      >
                        {showAlternatives ? <ChevronUp size={15} /> : <ChevronDown size={15} />}
                        {showAlternatives
                          ? `Ocultar outras ${partitioned.alternatives.length} candidatas`
                          : `Ver outras ${partitioned.alternatives.length} candidatas`}
                      </button>
                      {showAlternatives && (
                        <div className="candidate-grid" style={{ marginTop: 12 }}>
                          {partitioned.alternatives.map((candidate) => (
                            <CandidateCard
                              key={`${candidate.language}:${candidate.id}`}
                              candidate={candidate}
                              onSelect={setSelected}
                            />
                          ))}
                        </div>
                      )}
                    </div>
                  )}
                </>
              )}
            </>
          )}
        </section>
      )}

      <CardDetailsDialog candidate={selected} onClose={() => setSelected(null)} onAdd={handleAdd} />
    </AppShell>
  );
}
