/**
 * Motor visual perceptual multi-zona para cartas TCG:
 * - Auto-recorte de margens externas (trimCardMargins)
 * - 4 janelas (Padrão, Justa, Ampla, Carta Inteira Full-Art) via vision-math.ts
 * - Análise em tempo real de nitidez + estabilidade para Auto-Captura sem clicar no botão
 */
import type { CardCandidate } from "./card-types";
import {
  ART_H,
  ART_W,
  buildCardPoseWindows,
  compareFingerprints,
  packNibbleVector,
  quantizeVectorFromRgba,
} from "./vision-math";

export { compareFingerprints };

export interface PoseSample {
  vec: Int8Array;
  packed: Uint8Array;
  cardBox: [number, number, number, number];
}

export interface MultiArtFingerprint {
  std: Int8Array;
  tight: Int8Array;
  wide: Int8Array;
  full: Int8Array;
  poses?: PoseSample[];
}

export interface RefArtFingerprint {
  std: Int8Array;
  full: Int8Array;
}

export interface LiveFrameMetrics {
  cardReady: boolean;
  steady: boolean;
  sharpness: number;
  contrastSd: number;
  signature: Float64Array;
}

function buildZoneVector(
  source: CanvasImageSource,
  srcW: number,
  srcH: number,
  rx: number,
  ry: number,
  rw: number,
  rh: number,
): Int8Array | null {
  if (!srcW || !srcH) return null;
  const canvas = document.createElement("canvas");
  canvas.width = ART_W;
  canvas.height = ART_H;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) return null;

  const sx = Math.max(0, Math.round(srcW * rx));
  const sy = Math.max(0, Math.round(srcH * ry));
  const sw = Math.max(10, Math.min(srcW - sx, Math.round(srcW * rw)));
  const sh = Math.max(10, Math.min(srcH - sy, Math.round(srcH * rh)));
  ctx.drawImage(source, sx, sy, sw, sh, 0, 0, ART_W, ART_H);

  const rgba = ctx.getImageData(0, 0, ART_W, ART_H).data;
  return quantizeVectorFromRgba(rgba, ART_W, ART_H);
}

/**
 * Tenta aparar margens externas vazias ao redor da carta (mesa/mão/sleeve) antes de extrair texto e arte.
 */
export function trimCardMargins(canvas: HTMLCanvasElement): HTMLCanvasElement {
  const w = canvas.width;
  const h = canvas.height;
  if (w < 120 || h < 160) return canvas;

  const sw = 120;
  const sh = 168;
  const probe = document.createElement("canvas");
  probe.width = sw;
  probe.height = sh;
  const pctx = probe.getContext("2d", { willReadFrequently: true });
  if (!pctx) return canvas;
  pctx.drawImage(canvas, 0, 0, sw, sh);
  const data = pctx.getImageData(0, 0, sw, sh).data;

  const edgeSpread = (vals: number[]) => {
    let min = 255;
    let max = 0;
    for (const v of vals) {
      if (v < min) min = v;
      if (v > max) max = v;
    }
    return max - min;
  };
  const colUniform = (x: number) => {
    const ls: number[] = [];
    for (let y = 10; y < sh - 10; y += 2) {
      const i = (y * sw + x) * 4;
      ls.push(0.299 * (data[i] ?? 0) + 0.587 * (data[i + 1] ?? 0) + 0.114 * (data[i + 2] ?? 0));
    }
    return edgeSpread(ls) < 28;
  };
  const rowUniform = (y: number) => {
    const ls: number[] = [];
    for (let x = 10; x < sw - 10; x += 2) {
      const i = (y * sw + x) * 4;
      ls.push(0.299 * (data[i] ?? 0) + 0.587 * (data[i + 1] ?? 0) + 0.114 * (data[i + 2] ?? 0));
    }
    return edgeSpread(ls) < 28;
  };

  let left = 0;
  while (left < 14 && colUniform(left)) left++;
  let right = sw - 1;
  while (right > sw - 15 && colUniform(right)) right--;
  let top = 0;
  while (top < 18 && rowUniform(top)) top++;
  let bottom = sh - 1;
  while (bottom > sh - 19 && rowUniform(bottom)) bottom--;

  const rx = left / sw;
  const ry = top / sh;
  const rw = (right - left + 1) / sw;
  const rh = (bottom - top + 1) / sh;

  if (rw < 0.72 || rh < 0.72 || (rx < 0.015 && ry < 0.015 && rw > 0.97 && rh > 0.97)) {
    return canvas;
  }

  const out = document.createElement("canvas");
  out.width = Math.round(w * rw);
  out.height = Math.round(h * rh);
  const octx = out.getContext("2d", { willReadFrequently: true });
  if (!octx) return canvas;
  octx.drawImage(canvas, Math.round(w * rx), Math.round(h * ry), out.width, out.height, 0, 0, out.width, out.height);
  return out;
}

/**
 * Recorta um sub-retângulo normalizado [cx, cy, cw, ch] de um canvas para alinhar o OCR à carta detectada.
 */
export function cropCanvasToCardBox(
  canvas: HTMLCanvasElement,
  cardBox: [number, number, number, number],
): HTMLCanvasElement {
  const [cx, cy, cw, ch] = cardBox;
  if (cx < 0.015 && cy < 0.015 && cw > 0.96 && ch > 0.96) return canvas;
  const sx = Math.max(0, Math.round(canvas.width * cx));
  const sy = Math.max(0, Math.round(canvas.height * cy));
  const sw = Math.max(64, Math.min(canvas.width - sx, Math.round(canvas.width * cw)));
  const sh = Math.max(96, Math.min(canvas.height - sy, Math.round(canvas.height * ch)));
  const out = document.createElement("canvas");
  out.width = sw;
  out.height = sh;
  const ctx = out.getContext("2d", { willReadFrequently: true });
  if (!ctx) return canvas;
  ctx.drawImage(canvas, sx, sy, sw, sh, 0, 0, sw, sh);
  return out;
}

/**
 * Extrai um sub-retângulo de um buffer RGBA em memória para 96x64 usando interpolação bilinear pura (zero DOM).
 */
function samplePoseFromWorkRgba(
  workRgba: Uint8ClampedArray,
  workW: number,
  workH: number,
  rx: number,
  ry: number,
  rw: number,
  rh: number,
  outRgba: Uint8Array,
): Int8Array {
  const sx0 = Math.max(0, workW * rx);
  const sy0 = Math.max(0, workH * ry);
  const sw = Math.max(8, Math.min(workW - sx0, workW * rw));
  const sh = Math.max(8, Math.min(workH - sy0, workH * rh));

  for (let dy = 0; dy < ART_H; dy++) {
    const fy = sy0 + ((dy + 0.5) / ART_H) * sh - 0.5;
    const y0 = Math.max(0, Math.min(workH - 1, Math.floor(fy)));
    const y1 = Math.min(workH - 1, y0 + 1);
    const wy = Math.max(0, fy - y0);
    const wy0 = 1 - wy;
    for (let dx = 0; dx < ART_W; dx++) {
      const fx = sx0 + ((dx + 0.5) / ART_W) * sw - 0.5;
      const x0 = Math.max(0, Math.min(workW - 1, Math.floor(fx)));
      const x1 = Math.min(workW - 1, x0 + 1);
      const wx = Math.max(0, fx - x0);
      const wx0 = 1 - wx;

      const i00 = (y0 * workW + x0) * 4;
      const i10 = (y0 * workW + x1) * 4;
      const i01 = (y1 * workW + x0) * 4;
      const i11 = (y1 * workW + x1) * 4;
      const o = (dy * ART_W + dx) * 4;

      const w00 = wx0 * wy0;
      const w10 = wx * wy0;
      const w01 = wx0 * wy;
      const w11 = wx * wy;

      outRgba[o] = Math.round(
        (workRgba[i00] ?? 0) * w00 +
          (workRgba[i10] ?? 0) * w10 +
          (workRgba[i01] ?? 0) * w01 +
          (workRgba[i11] ?? 0) * w11,
      );
      outRgba[o + 1] = Math.round(
        (workRgba[i00 + 1] ?? 0) * w00 +
          (workRgba[i10 + 1] ?? 0) * w10 +
          (workRgba[i01 + 1] ?? 0) * w01 +
          (workRgba[i11 + 1] ?? 0) * w11,
      );
      outRgba[o + 2] = Math.round(
        (workRgba[i00 + 2] ?? 0) * w00 +
          (workRgba[i10 + 2] ?? 0) * w10 +
          (workRgba[i01 + 2] ?? 0) * w01 +
          (workRgba[i11 + 2] ?? 0) * w11,
      );
      outRgba[o + 3] = 255;
    }
  }
  return quantizeVectorFromRgba(outRgba, ART_W, ART_H);
}

export function computeArtFingerprint(source: CanvasImageSource, srcW: number, srcH: number): Int8Array | null {
  return buildZoneVector(source, srcW, srcH, 0.09, 0.16, 0.82, 0.36);
}

export function computeMultiArtFingerprints(source: CanvasImageSource, srcW: number, srcH: number): MultiArtFingerprint | null {
  const std = buildZoneVector(source, srcW, srcH, 0.09, 0.16, 0.82, 0.36);
  const tight = buildZoneVector(source, srcW, srcH, 0.13, 0.19, 0.74, 0.3);
  const wide = buildZoneVector(source, srcW, srcH, 0.06, 0.13, 0.88, 0.4);
  const full = buildZoneVector(source, srcW, srcH, 0.08, 0.11, 0.84, 0.74);
  if (!std || !tight || !wide || !full) return null;

  // Pirâmide rápida em único canvas de trabalho (320x420) para fotos reais com mão/joelho/inclinação leve
  const workW = 320;
  const workH = Math.max(240, Math.min(560, Math.round((srcH / Math.max(1, srcW)) * workW)));
  const workCanvas = document.createElement("canvas");
  workCanvas.width = workW;
  workCanvas.height = workH;
  const wctx = workCanvas.getContext("2d", { willReadFrequently: true });
  const poses: PoseSample[] = [{ vec: std, packed: packNibbleVector(std), cardBox: [0, 0, 1, 1] }];

  if (wctx) {
    wctx.drawImage(source, 0, 0, workW, workH);
    const workRgba = wctx.getImageData(0, 0, workW, workH).data;
    const scratch = new Uint8Array(ART_W * ART_H * 4);
    const windows = buildCardPoseWindows(srcW, srcH);
    for (let i = 1; i < windows.length; i++) {
      const win = windows[i];
      if (!win) continue;
      const { artBox, cardBox } = win;
      const vec = samplePoseFromWorkRgba(workRgba, workW, workH, artBox[0], artBox[1], artBox[2], artBox[3], scratch);
      poses.push({ vec, packed: packNibbleVector(vec), cardBox });
    }
  }

  return { std, tight, wide, full, poses };
}

export function compareMultiArt(captured: MultiArtFingerprint, ref: RefArtFingerprint): number {
  let best = Math.max(
    compareFingerprints(captured.std, ref.std),
    compareFingerprints(captured.tight, ref.std),
    compareFingerprints(captured.wide, ref.std),
    Math.round(compareFingerprints(captured.full, ref.full) * 0.96),
  );
  if (captured.poses) {
    for (let i = 1; i < captured.poses.length; i++) {
      const poseObj = captured.poses[i];
      if (!poseObj) continue;
      const sc = compareFingerprints(poseObj.vec, ref.std);
      if (sc > best) best = sc;
    }
  }
  return best;
}

export async function fingerprintFromUrl(url: string): Promise<RefArtFingerprint | null> {
  return new Promise((resolve) => {
    const img = new Image();
    img.crossOrigin = "anonymous";
    const timer = setTimeout(() => resolve(null), 5000);
    img.onload = () => {
      clearTimeout(timer);
      try {
        const std = buildZoneVector(img, img.naturalWidth, img.naturalHeight, 0.09, 0.16, 0.82, 0.36);
        const full = buildZoneVector(img, img.naturalWidth, img.naturalHeight, 0.08, 0.11, 0.84, 0.74);
        resolve(std && full ? { std, full } : null);
      } catch {
        resolve(null);
      }
    };
    img.onerror = () => {
      clearTimeout(timer);
      resolve(null);
    };
    img.src = url;
  });
}

export function analyzeLiveGuideFrame(
  video: HTMLVideoElement,
  guide: HTMLElement,
  prevSig: Float64Array | null,
): LiveFrameMetrics | null {
  const videoRect = video.getBoundingClientRect();
  const guideRect = guide.getBoundingClientRect();
  const sw = video.videoWidth;
  const sh = video.videoHeight;
  if (!sw || !sh || !videoRect.width || !videoRect.height) return null;

  const scale = Math.max(videoRect.width / sw, videoRect.height / sh);
  const rx = (guideRect.left - videoRect.left + (sw * scale - videoRect.width) / 2) / scale;
  const ry = (guideRect.top - videoRect.top + (sh * scale - videoRect.height) / 2) / scale;
  const rw = guideRect.width / scale;
  const rh = guideRect.height / scale;

  const pw = 96;
  const ph = 134;
  const probe = document.createElement("canvas");
  probe.width = pw;
  probe.height = ph;
  const ctx = probe.getContext("2d", { willReadFrequently: true });
  if (!ctx) return null;
  ctx.drawImage(video, Math.max(0, rx), Math.max(0, ry), Math.min(sw, rw), Math.min(sh, rh), 0, 0, pw, ph);

  const d = ctx.getImageData(0, 0, pw, ph).data;
  const luma = new Float64Array(pw * ph);
  let sumL = 0;
  for (let i = 0, p = 0; i < d.length; i += 4, p++) {
    const l = 0.299 * (d[i] ?? 0) + 0.587 * (d[i + 1] ?? 0) + 0.114 * (d[i + 2] ?? 0);
    luma[p] = l;
    sumL += l;
  }
  const mL = sumL / luma.length;
  let varL = 0;
  for (let i = 0; i < luma.length; i++) varL += ((luma[i] ?? 0) - mL) ** 2;
  const contrastSd = Math.sqrt(varL / luma.length);

  let gradSum = 0;
  let gradCount = 0;
  for (let y = 12; y < ph - 12; y++) {
    for (let x = 10; x < pw - 10; x++) {
      const idx = y * pw + x;
      const gx = Math.abs((luma[idx + 1] ?? 0) - (luma[idx - 1] ?? 0));
      const gy = Math.abs((luma[idx + pw] ?? 0) - (luma[idx - pw] ?? 0));
      gradSum += gx + gy;
      gradCount++;
    }
  }
  const sharpness = gradSum / (gradCount || 1);

  const sig = new Float64Array(48);
  const sigCount = new Int32Array(48);
  for (let y = 0; y < ph; y++) {
    const gy = Math.min(5, Math.floor((y / ph) * 6));
    for (let x = 0; x < pw; x++) {
      const gx = Math.min(7, Math.floor((x / pw) * 8));
      const idx = gy * 8 + gx;
      sig[idx] = (sig[idx] ?? 0) + (luma[y * pw + x] ?? 0);
      sigCount[idx] = (sigCount[idx] ?? 0) + 1;
    }
  }
  let motion = 999;
  let diffSum = 0;
  for (let i = 0; i < 48; i++) {
    sig[i] = (sig[i] ?? 0) / (sigCount[i] || 1);
    if (prevSig) diffSum += Math.abs((sig[i] ?? 0) - (prevSig[i] ?? 0));
  }
  if (prevSig) motion = diffSum / 48;

  return {
    cardReady: sharpness >= 14.5 && contrastSd >= 22,
    steady: motion <= 4.5,
    sharpness,
    contrastSd,
    signature: sig,
  };
}

export interface MatchPartition {
  primary: CardCandidate[];
  alternatives: CardCandidate[];
  isExact: boolean;
}

export function selectPrimaryMatches(ranked: CardCandidate[]): MatchPartition {
  if (ranked.length <= 1) {
    const topScore = ranked[0]?.visualScore ?? 0;
    return { primary: ranked, alternatives: [], isExact: topScore >= 75 };
  }

  const top = ranked[0];
  const second = ranked[1];
  if (!top || !second) {
    return { primary: ranked, alternatives: [], isExact: false };
  }
  const topScore = top.visualScore ?? 0;
  const secondScore = second.visualScore ?? 0;
  const numberConfirmed = Boolean(top.matchReason?.includes("Nº + Total"));

  const strongConfidence =
    topScore >= 84 ||
    (topScore >= 68 && topScore - secondScore >= 10) ||
    (topScore >= 54 && numberConfirmed && topScore - secondScore >= 6) ||
    (topScore >= 72 && numberConfirmed);

  if (!strongConfidence) {
    return { primary: ranked, alternatives: [], isExact: false };
  }

  const cutoff = Math.max(68, topScore - 9);
  const primary = ranked.filter((item, idx) => {
    if (idx === 0) return true;
    const score = item.visualScore ?? 0;
    if (numberConfirmed && !item.matchReason?.includes("Nº")) return false;
    return score >= cutoff;
  });

  const primaryIds = new Set(primary.map((c) => `${c.language}:${c.id}`));
  const alternatives = ranked.filter((item) => !primaryIds.has(`${item.language}:${item.id}`));

  return {
    primary,
    alternatives,
    isExact: primary.length === 1 || topScore >= 84,
  };
}
