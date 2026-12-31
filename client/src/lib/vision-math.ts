/**
 * Matemática pura de vetor perceptual YCbCr (zero dependências DOM/Canvas).
 * Compartilhada em runtime entre `vision.ts` e `visual-index.ts`, e espelhada
 * exatamente pelo script de build `scripts/build_visual_index.py`.
 */

export const ART_W = 96;
export const ART_H = 64;
export const VECTOR_DIM = 288; // 192 (16x12 Luma) + 48 (8x6 A) + 48 (8x6 B)
export const PACKED_VECTOR_BYTES = 144; // 2 valores de 4 bits [-8..+7] por byte

function sampleGrid(rgba: Uint8ClampedArray | Uint8Array, w: number, h: number, gw: number, gh: number) {
  const n = gw * gh;
  const L = new Float64Array(n);
  const A = new Float64Array(n);
  const B = new Float64Array(n);
  const count = new Int32Array(n);

  for (let y = 0; y < h; y++) {
    const gy = Math.min(gh - 1, Math.floor((y / h) * gh));
    for (let x = 0; x < w; x++) {
      const gx = Math.min(gw - 1, Math.floor((x / w) * gw));
      const idx = gy * gw + gx;
      const o = (y * w + x) * 4;
      const r = rgba[o] ?? 0;
      const g = rgba[o + 1] ?? 0;
      const b = rgba[o + 2] ?? 0;
      // Rejeita estouros de brilho branco (flash / reflexo de sleeve) mantendo amostras mínimas
      if (r > 248 && g > 248 && b > 248 && (count[idx] ?? 0) > 2) continue;
      L[idx] = (L[idx] ?? 0) + (0.299 * r + 0.587 * g + 0.114 * b);
      A[idx] = (A[idx] ?? 0) + (r - g);
      B[idx] = (B[idx] ?? 0) + (b - (r + g) / 2);
      count[idx] = (count[idx] ?? 0) + 1;
    }
  }

  for (let i = 0; i < n; i++) {
    const c = count[i] || 1;
    L[i] = (L[i] ?? 0) / c;
    A[i] = (A[i] ?? 0) / c;
    B[i] = (B[i] ?? 0) / c;
  }
  return { L, A, B };
}

function mean(arr: Float64Array): number {
  let s = 0;
  for (let i = 0; i < arr.length; i++) s += arr[i] ?? 0;
  return s / (arr.length || 1);
}

/** Quantiza um buffer RGBA (96x64) no vetor perceptual normalizado de 288 dimensões [-8..+7]. */
export function quantizeVectorFromRgba(rgba: Uint8ClampedArray | Uint8Array, w = ART_W, h = ART_H): Int8Array {
  const fine = sampleGrid(rgba, w, h, 16, 12);
  const coarse = sampleGrid(rgba, w, h, 8, 6);

  const colMeans = new Float64Array(16);
  const rowMeans = new Float64Array(12);
  for (let r = 0; r < 12; r++) {
    let rs = 0;
    for (let c = 0; c < 16; c++) rs += fine.L[r * 16 + c] ?? 0;
    rowMeans[r] = rs / 16;
  }
  for (let c = 0; c < 16; c++) {
    let cs = 0;
    for (let r = 0; r < 12; r++) cs += fine.L[r * 16 + c] ?? 0;
    colMeans[c] = cs / 12;
  }
  const globalMean = mean(fine.L);
  const deRamped = new Float64Array(fine.L.length);
  for (let r = 0; r < 12; r++) {
    for (let c = 0; c < 16; c++) {
      const i = r * 16 + c;
      const drift = ((rowMeans[r] ?? 0) - globalMean) * 0.35 + ((colMeans[c] ?? 0) - globalMean) * 0.25;
      deRamped[i] = (fine.L[i] ?? 0) - drift;
    }
  }

  const mL = mean(deRamped);
  let varL = 0;
  for (let i = 0; i < deRamped.length; i++) varL += ((deRamped[i] ?? 0) - mL) ** 2;
  const sdL = Math.sqrt(varL / deRamped.length) || 1;
  const mA = mean(coarse.A);
  const mB = mean(coarse.B);

  const out = new Int8Array(VECTOR_DIM);
  let ptr = 0;
  for (let i = 0; i < deRamped.length; i++) {
    out[ptr++] = Math.max(-8, Math.min(7, Math.round((((deRamped[i] ?? 0) - mL) / sdL) * 3)));
  }
  for (let i = 0; i < coarse.A.length; i++) {
    out[ptr++] = Math.max(-8, Math.min(7, Math.round((((coarse.A[i] ?? 0) - mA) / sdL) * 3)));
  }
  for (let i = 0; i < coarse.B.length; i++) {
    out[ptr++] = Math.max(-8, Math.min(7, Math.round((((coarse.B[i] ?? 0) - mB) / sdL) * 3)));
  }
  return out;
}

/** Compacta 288 dimensões [-8..+7] em 144 bytes (2 nibbles/byte). */
export function packNibbleVector(vec: Int8Array): Uint8Array {
  const out = new Uint8Array(PACKED_VECTOR_BYTES);
  for (let i = 0; i < PACKED_VECTOR_BYTES; i++) {
    const hi = ((vec[i * 2] ?? 0) + 8) & 0x0f;
    const lo = ((vec[i * 2 + 1] ?? 0) + 8) & 0x0f;
    out[i] = (hi << 4) | lo;
  }
  return out;
}

/** Descompacta 144 bytes em `Int8Array(288)`. */
export function unpackNibbleVector(packed: Uint8Array, offsetBytes: number, out = new Int8Array(VECTOR_DIM)): Int8Array {
  for (let i = 0; i < PACKED_VECTOR_BYTES; i++) {
    const b = packed[offsetBytes + i] ?? 0;
    out[i * 2] = (b >> 4) - 8;
    out[i * 2 + 1] = (b & 0x0f) - 8;
  }
  return out;
}

export function mseToVisualScore(mse: number): number {
  return Math.max(0, Math.min(100, Math.round(100 * Math.exp(-mse / 4.2))));
}

export interface CardPoseWindow {
  artBox: [number, number, number, number];
  cardBox: [number, number, number, number];
}

/**
 * Gera pirâmide determinística de poses da carta física na foto (cobrindo close-up, mão à esquerda/direita,
 * foto no joelho/mesa, margem cortada e cartas de Treinador).
 */
export function buildCardPoseWindows(imgW: number, imgH: number): CardPoseWindow[] {
  const aspect = imgW > 0 && imgH > 0 ? imgW / imgH : 0.75;
  const cardRatio = 0.722 / aspect;
  const raw: CardPoseWindow[] = [
    { artBox: [0.09, 0.16, 0.82, 0.36], cardBox: [0, 0, 1, 1] },
  ];

  const cws = [0.94, 0.86, 0.78];
  const ys = [-0.03, 0.01, 0.06, 0.12, 0.18, 0.23];

  for (const cw of cws) {
    const ch = Math.min(1.02, cw / cardRatio);
    const remX = Math.max(0, 1 - cw);
    const xSet = new Set<number>([
      -0.03,
      0,
      Number((remX * 0.3).toFixed(3)),
      Number((remX * 0.5).toFixed(3)),
      Number((remX * 0.7).toFixed(3)),
      Number(remX.toFixed(3)),
      Number((remX + 0.02).toFixed(3)),
    ]);
    const xs = [...xSet].sort((a, b) => a - b);

    for (const cx of xs) {
      for (const cy of ys) {
        const rx = cx + 0.09 * cw;
        const ry = cy + 0.16 * ch;
        const rw = 0.82 * cw;
        const rh = 0.36 * ch;
        if (rx >= 0.01 && ry >= 0.03 && rx + rw <= 0.99 && ry + rh <= 0.88) {
          const cbx = Math.max(0, Math.min(0.45, cx));
          const cby = Math.max(0, Math.min(0.45, cy));
          const cbw = Math.min(1 - cbx, cw);
          const cbh = Math.min(1 - cby, ch);
          raw.push({
            artBox: [rx, ry, rw, rh],
            cardBox: [cbx, cby, cbw, cbh],
          });
        }
      }
    }
  }

  const uniq: CardPoseWindow[] = [];
  for (const cand of raw) {
    const [ax, ay, aw, ah] = cand.artBox;
    let dup = false;
    for (const u of uniq) {
      const dist =
        Math.abs(ax - u.artBox[0]) +
        Math.abs(ay - u.artBox[1]) +
        Math.abs(aw - u.artBox[2]) +
        Math.abs(ah - u.artBox[3]);
      if (dist <= 0.044) {
        dup = true;
        break;
      }
    }
    if (!dup) uniq.push(cand);
  }
  return uniq;
}

/**
 * Compara duas assinaturas combinando:
 * 1) Média aparada (80% padrão + modo anti-foil arco-íris com 82% Luma / 45% Chroma)
 * 2) Correlação estrutural de cosseno (elimina falsos positivos de cartas lisas/energias)
 */
export function compareFingerprints(a: Int8Array, b: Int8Array): number {
  const n = a.length;
  if (n !== b.length || n === 0) return 0;

  if (n !== VECTOR_DIM) {
    const diffs = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      const d = (a[i] ?? 0) - (b[i] ?? 0);
      diffs[i] = d * d;
    }
    diffs.sort();
    const keep = Math.max(1, Math.floor(n * 0.75));
    let sum = 0;
    for (let i = 0; i < keep; i++) sum += diffs[i] ?? 0;
    return mseToVisualScore(sum / keep);
  }

  const diffsAll = new Float64Array(288);
  const diffsLuma = new Float64Array(192);
  const diffsChroma = new Float64Array(96);

  let dotAll = 0;
  let normA = 0;
  let normB = 0;
  let dotLum = 0;
  let normAL = 0;
  let normBL = 0;

  for (let i = 0; i < 192; i++) {
    const av = a[i] ?? 0;
    const bv = b[i] ?? 0;
    const d = av - bv;
    const sq = d * d;
    diffsAll[i] = sq;
    diffsLuma[i] = sq;
    const p = av * bv;
    const aa = av * av;
    const bb = bv * bv;
    dotAll += p;
    normA += aa;
    normB += bb;
    dotLum += p;
    normAL += aa;
    normBL += bb;
  }

  for (let i = 192; i < 288; i++) {
    const av = a[i] ?? 0;
    const bv = b[i] ?? 0;
    const d = av - bv;
    const sq = d * d;
    diffsAll[i] = sq;
    diffsChroma[i - 192] = sq;
    dotAll += av * bv;
    normA += av * av;
    normB += bv * bv;
  }

  const cosAll = normA > 0 && normB > 0 ? dotAll / Math.sqrt(normA * normB) : normA === normB ? 1 : 0;
  const cosLum = normAL > 0 && normBL > 0 ? dotLum / Math.sqrt(normAL * normBL) : normAL === normBL ? 1 : 0;

  diffsAll.sort();
  let sumStd = 0;
  for (let i = 0; i < 230; i++) sumStd += diffsAll[i] ?? 0;
  const mseStd = sumStd / 230;
  const multStd = Math.max(0.2, Math.min(1.06, 0.55 + 0.55 * cosAll));
  const scStd = 100 * Math.exp(-mseStd / 4.8) * multStd;

  diffsLuma.sort();
  diffsChroma.sort();
  let sumL = 0;
  for (let i = 0; i < 157; i++) sumL += diffsLuma[i] ?? 0;
  let sumC = 0;
  for (let i = 0; i < 43; i++) sumC += diffsChroma[i] ?? 0;
  const mseFoil = (sumL / 157) * 0.82 + (sumC / 43) * 0.18;
  const multFoil = Math.max(0.2, Math.min(1.06, 0.50 + 0.60 * cosLum));
  const scFoil = 98 * Math.exp(-mseFoil / 4.6) * multFoil;

  return Math.max(0, Math.min(100, Math.round(Math.max(scStd, scFoil))));
}
