/**
 * Índice Visual Turbo em IndexedDB (< 30 ms sobre ~24.000 cartas Pokémon).
 * Usa tabela pré-computada de 128 KB (Uint16Array 256x256) para comparar pares de nibbles
 * sem descompactar o buffer inteiro em memória.
 */
import type { CardCandidate, PokemonSetSummary } from "./card-types";
import { compareFingerprints, compareMultiArt, type MultiArtFingerprint } from "./vision";
import { PACKED_VECTOR_BYTES, VECTOR_DIM, packNibbleVector, unpackNibbleVector } from "./vision-math";

const IDB_NAME = "pokefichario-turbo-v1";
const IDB_STORE = "visual_index";
const IDB_KEY = "pokemon_v2";
const HEADER_BYTES = 10;
const RECORD_BYTES = PACKED_VECTOR_BYTES * 2; // 144B std + 144B full
const LUMA_PACKED_BYTES = 96; // primeiros 96 bytes = 192 dimensões de Luma (imunes a brilho foil colorido)

// [id, localId, name, setName, official, imageUrl, lang]
type MetaTuple = [string, string, string, string, number, string, "pt" | "en"];

export interface VisualIndexStats {
  ready: boolean;
  count: number;
  source: "indexeddb" | "network" | "none";
}

interface StoredIndex {
  key: string;
  count: number;
  bin: Uint8Array;
  meta: MetaTuple[];
  extra?: MetaTuple[];
}

let loadedIndex: {
  count: number;
  bin: Uint8Array;
  meta: MetaTuple[];
  extra: MetaTuple[];
  idMap: Map<string, number>;
} | null = null;
let loadPromise: Promise<VisualIndexStats> | null = null;
let pairSqTable: Uint16Array | null = null;

function getPairSqTable(): Uint16Array {
  if (pairSqTable) return pairSqTable;
  const tbl = new Uint16Array(65536);
  for (let a = 0; a < 256; a++) {
    const aHi = (a >> 4) - 8;
    const aLo = (a & 0x0f) - 8;
    const base = a << 8;
    for (let b = 0; b < 256; b++) {
      const dHi = aHi - ((b >> 4) - 8);
      const dLo = aLo - ((b & 0x0f) - 8);
      tbl[base | b] = dHi * dHi + dLo * dLo;
    }
  }
  pairSqTable = tbl;
  return tbl;
}

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(IDB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(IDB_STORE)) {
        db.createObjectStore(IDB_STORE, { keyPath: "key" });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function readFromIdb(): Promise<StoredIndex | null> {
  if (typeof indexedDB === "undefined") return null;
  try {
    const db = await openDb();
    return await new Promise((resolve) => {
      const tx = db.transaction(IDB_STORE, "readonly");
      const req = tx.objectStore(IDB_STORE).get(IDB_KEY);
      req.onsuccess = () => resolve((req.result as StoredIndex | undefined) ?? null);
      req.onerror = () => resolve(null);
    });
  } catch {
    return null;
  }
}

async function saveToIdb(payload: StoredIndex): Promise<void> {
  if (typeof indexedDB === "undefined") return;
  try {
    const db = await openDb();
    await new Promise<void>((resolve) => {
      const tx = db.transaction(IDB_STORE, "readwrite");
      tx.objectStore(IDB_STORE).put(payload);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    });
  } catch {
    // ignore quota errors
  }
}

async function gunzipIfNeeded(buf: ArrayBuffer): Promise<Uint8Array> {
  const bytes = new Uint8Array(buf);
  if (bytes.length >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b && typeof DecompressionStream !== "undefined") {
    const decompressed = await new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip"))).arrayBuffer();
    return new Uint8Array(decompressed);
  }
  return bytes;
}

function parseBinaryIndex(raw: Uint8Array): { count: number; vectors: Uint8Array } {
  if (raw.length < HEADER_BYTES) throw new Error("Índice visual inválido.");
  if (raw[0] !== 0x50 || raw[1] !== 0x46 || raw[2] !== 0x56 || raw[3] !== 0x58) {
    throw new Error("Assinatura PFVX ausente.");
  }
  const view = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
  const count = view.getUint32(6, true);
  const vectors = raw.subarray(HEADER_BYTES);
  if (vectors.length < count * RECORD_BYTES) {
    throw new Error("Índice visual truncado.");
  }
  return { count, vectors };
}

export function getVisualIndexStats(): VisualIndexStats {
  return loadedIndex
    ? { ready: true, count: loadedIndex.count, source: "indexeddb" }
    : { ready: false, count: 0, source: "none" };
}

function buildIdMap(meta: MetaTuple[]): Map<string, number> {
  const m = new Map<string, number>();
  for (let i = 0; i < meta.length; i++) {
    const item = meta[i];
    if (item) m.set(item[0].toLowerCase(), i);
  }
  return m;
}

export async function ensureVisualIndexLoaded(): Promise<VisualIndexStats> {
  if (loadedIndex) return { ready: true, count: loadedIndex.count, source: "indexeddb" };
  if (loadPromise) return loadPromise;

  loadPromise = (async (): Promise<VisualIndexStats> => {
    const cached = await readFromIdb();
    if (cached && cached.count > 0 && cached.bin?.length >= cached.count * RECORD_BYTES && cached.meta?.length === cached.count) {
      loadedIndex = {
        count: cached.count,
        bin: cached.bin,
        meta: cached.meta,
        extra: cached.extra ?? [],
        idMap: buildIdMap(cached.meta),
      };
      return { ready: true, count: cached.count, source: "indexeddb" };
    }

    try {
      const [binRes, metaRes] = await Promise.all([
        fetch("./data/pokemon-art-index.bin.gz"),
        fetch("./data/pokemon-art-meta.json.gz"),
      ]);
      if (!binRes.ok || !metaRes.ok) return { ready: false, count: 0, source: "none" };

      const [binRaw, metaRaw] = await Promise.all([
        binRes.arrayBuffer().then(gunzipIfNeeded),
        metaRes.arrayBuffer().then(gunzipIfNeeded),
      ]);
      const parsedBin = parseBinaryIndex(binRaw);
      const parsedMeta = JSON.parse(new TextDecoder().decode(metaRaw)) as { items?: MetaTuple[]; extra?: MetaTuple[] };
      const meta = parsedMeta.items ?? [];
      const extra = parsedMeta.extra ?? [];
      if (meta.length !== parsedBin.count || parsedBin.count === 0) {
        return { ready: false, count: 0, source: "none" };
      }

      loadedIndex = {
        count: parsedBin.count,
        bin: parsedBin.vectors,
        meta,
        extra,
        idMap: buildIdMap(meta),
      };
      await saveToIdb({ key: IDB_KEY, count: parsedBin.count, bin: parsedBin.vectors, meta, extra });
      return { ready: true, count: parsedBin.count, source: "network" };
    } catch {
      return { ready: false, count: 0, source: "none" };
    } finally {
      loadPromise = null;
    }
  })();

  return loadPromise;
}

function normStr(v: string): string {
  return v
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

function normNum(v: string): string {
  return v
    .trim()
    .toUpperCase()
    .replace(/^0+(?=\d)/, "")
    .replace(/([A-Z])0+(?=\d)/g, "$1");
}

function tupleToCandidate(t: MetaTuple, visualScore?: number, matchReason?: string): CardCandidate {
  const [id, localId, name, setName, official, image, lang] = t;
  const setId = id.includes("-") ? id.slice(0, id.lastIndexOf("-")) : id;
  return {
    id,
    localId,
    name,
    image: image || undefined,
    language: lang,
    game: "pokemon",
    visualScore,
    matchReason,
    set: {
      id: setId,
      name: setName,
      cardCount: official > 0 ? { official } : undefined,
    },
  };
}

/**
 * Recupera URL de imagem do índice local (incluindo as 1.493 promos recuperadas via TCGplayer CDN).
 */
export function getIndexedImageById(cardId: string): string | undefined {
  if (!loadedIndex) return undefined;
  const idx = loadedIndex.idMap.get(cardId.toLowerCase());
  if (idx === undefined) return undefined;
  return loadedIndex.meta[idx]?.[5] || undefined;
}

/**
 * Reconstrói a lista de sets Pokémon a partir do índice local (fallback offline + sets Promo EN/PT).
 */
export function getIndexedPokemonSets(): PokemonSetSummary[] {
  if (!loadedIndex) return [];
  const map = new Map<string, { name: string; official: number; total: number }>();
  for (const arr of [loadedIndex.meta, loadedIndex.extra]) {
    for (const t of arr) {
      const [id, , , setName, official, image] = t;
      if (image.includes("/tcgp/")) continue;
      const setId = id.includes("-") ? id.slice(0, id.lastIndexOf("-")) : id;
      const prev = map.get(setId);
      if (!prev) {
        map.set(setId, { name: setName, official, total: 1 });
      } else {
        prev.total += 1;
        if (official > prev.official) prev.official = official;
      }
    }
  }
  return [...map.entries()].map(([id, info]) => ({
    id,
    name: info.name,
    cardCount: { official: info.official || info.total, total: info.total },
  }));
}

/**
 * Reconstrói todas as cartas de uma coleção direto do índice local em memória (modo 100% offline).
 */
export function getIndexedSetCards(setId: string): { set: PokemonSetSummary; cards: CardCandidate[] } | null {
  if (!loadedIndex) return null;
  const wanted = setId.toLowerCase();
  const cards: CardCandidate[] = [];
  let setName = setId.toUpperCase();
  let official = 0;

  for (const arr of [loadedIndex.meta, loadedIndex.extra]) {
    for (const t of arr) {
      const id = t[0];
      const sid = (id.includes("-") ? id.slice(0, id.lastIndexOf("-")) : id).toLowerCase();
      if (sid !== wanted) continue;
      if (t[3]) setName = t[3];
      if (t[4] > official) official = t[4];
      cards.push(tupleToCandidate(t));
    }
  }
  if (cards.length === 0) return null;
  return {
    set: {
      id: setId,
      name: setName,
      cardCount: { official: official || cards.length, total: cards.length },
    },
    cards,
  };
}

/**
 * Pontua instantaneamente (< 0.1 ms) qualquer carta do índice local contra o fingerprint capturado (zero HTTP).
 */
export function scoreCardVisualById(cardId: string, captured: MultiArtFingerprint): number | undefined {
  if (!loadedIndex) return undefined;
  const idx = loadedIndex.idMap.get(cardId.toLowerCase());
  if (idx === undefined) return undefined;
  const offStd = idx * RECORD_BYTES;
  const refStd = unpackNibbleVector(loadedIndex.bin, offStd);
  const refFull = unpackNibbleVector(loadedIndex.bin, offStd + PACKED_VECTOR_BYTES);
  let sc = compareMultiArt(captured, { std: refStd, full: refFull });
  if (loadedIndex.meta[idx]?.[5]?.includes("/tcgp/")) sc = Math.max(0, sc - 15);
  return sc;
}

/**
 * Busca textual/numérica/set 100% local sobre as ~24.000 cartas do catálogo em < 1 ms (sem depender de paginação da API).
 */
export function searchLocalCatalog(
  term: string,
  collectorNumber?: string,
  collectorTotal?: number,
  setIdHint?: string,
  captured?: MultiArtFingerprint | null,
  limit = 40,
): CardCandidate[] {
  if (!loadedIndex) return [];
  const q = normStr(term);
  const qTokens = q.split(/\s+/).filter((t) => t.length >= 3);
  const wantedNum = collectorNumber ? normNum(collectorNumber) : "";
  const wantedSet = setIdHint ? setIdHint.toLowerCase() : "";

  if (!q && !wantedNum && !wantedSet) return [];

  const scored: Array<{ pts: number; tuple: MetaTuple; idx: number; reason: string }> = [];
  const pools: Array<{ arr: MetaTuple[]; indexed: boolean }> = [
    { arr: loadedIndex.meta, indexed: true },
    { arr: loadedIndex.extra, indexed: false },
  ];

  for (const pool of pools) {
    for (let i = 0; i < pool.arr.length; i++) {
      const t = pool.arr[i];
      if (!t) continue;
      const [id, localId, name, , official, image, lang] = t;
      if (image.includes("/tcgp/")) continue;

      const setId = (id.includes("-") ? id.slice(0, id.lastIndexOf("-")) : id).toLowerCase();
      const cNum = normNum(localId);
      const cName = normStr(name);

      let pts = 0;
      const reasons: string[] = [];

      if (wantedSet && setId === wantedSet) {
        pts += 320;
        reasons.push(`Set ${setId.toUpperCase()}`);
      }
      if (wantedNum && cNum === wantedNum) {
        pts += 240;
        if (collectorTotal && official === collectorTotal) {
          pts += 360;
          reasons.push("Nº + Total batem");
        } else {
          reasons.push("Nº bate");
        }
      } else if (wantedNum && collectorTotal && official === collectorTotal) {
        // Mesma coleção pelo total, mas número diferente: ignora a menos que nome bata forte
        if (!q || !cName.includes(q)) continue;
      }

      if (q) {
        if (cName === q) {
          pts += 360;
        } else if (cName.startsWith(q) && q.length >= 3) {
          pts += 240;
        } else if (q.length >= 3 && cName.includes(q)) {
          pts += 150;
        } else if (qTokens.length > 0) {
          for (const tk of qTokens) {
            if (cName === tk || (tk.length >= 4 && cName.includes(tk))) {
              pts += 130;
              break;
            }
          }
        }
      }

      if (pts < 130) continue;
      if (lang === "pt") pts += 10;
      if (image) pts += 12;

      scored.push({
        pts,
        tuple: t,
        idx: pool.indexed ? i : -1,
        reason: reasons.join(" · ") || "Catálogo Local",
      });
    }
  }

  scored.sort((a, b) => b.pts - a.pts);
  const topSlice = scored.slice(0, Math.max(limit, 48));

  const refStd = new Int8Array(VECTOR_DIM);
  const refFull = new Int8Array(VECTOR_DIM);

  const enriched = topSlice.map((entry) => {
    let vScore: number | undefined;
    if (captured && entry.idx >= 0 && loadedIndex) {
      const offStd = entry.idx * RECORD_BYTES;
      unpackNibbleVector(loadedIndex.bin, offStd, refStd);
      unpackNibbleVector(loadedIndex.bin, offStd + PACKED_VECTOR_BYTES, refFull);
      vScore = compareMultiArt(captured, { std: refStd, full: refFull });
    }
    const totalPts = entry.pts + (typeof vScore === "number" ? Math.round(vScore * 4.5) : 0);
    return {
      totalPts,
      cand: tupleToCandidate(entry.tuple, vScore, entry.reason),
    };
  });

  enriched.sort((a, b) => b.totalPts - a.totalPts);
  return enriched.slice(0, limit).map((e) => e.cand);
}

export interface VisualSearchResult {
  candidates: CardCandidate[];
  bestCardBox: [number, number, number, number];
}

/**
 * Busca visual multi-pose instantânea em todo o catálogo Pokémon pré-indexado (resistente a mão/joelho/foil).
 */
export function searchVisualIndexWithPose(captured: MultiArtFingerprint, limit = 24): VisualSearchResult {
  if (!loadedIndex) return { candidates: [], bestCardBox: [0, 0, 1, 1] };
  const { count, bin, meta } = loadedIndex;
  const tbl = getPairSqTable();

  const poses =
    captured.poses && captured.poses.length > 0
      ? captured.poses
      : [
          { vec: captured.std, packed: packNibbleVector(captured.std), cardBox: [0, 0, 1, 1] as [number, number, number, number] },
          { vec: captured.tight, packed: packNibbleVector(captured.tight), cardBox: [0.04, 0.04, 0.92, 0.92] as [number, number, number, number] },
        ];
  const pFull = packNibbleVector(captured.full);

  const TOP_K = 128;
  const bestIdx = new Int32Array(TOP_K).fill(-1);
  const bestDist = new Int32Array(TOP_K).fill(0x7fffffff);
  const bestPoseIdx = new Int32Array(TOP_K).fill(0);
  let worstTopPos = 0;
  let worstTopVal = 0x7fffffff;

  const insertTop = (idx: number, dist: number, poseIdx: number) => {
    bestIdx[worstTopPos] = idx;
    bestDist[worstTopPos] = dist;
    bestPoseIdx[worstTopPos] = poseIdx;
    let wPos = 0;
    let wVal = bestDist[0] ?? 0x7fffffff;
    for (let k = 1; k < TOP_K; k++) {
      const dVal = bestDist[k] ?? 0x7fffffff;
      if (dVal > wVal) {
        wVal = dVal;
        wPos = k;
      }
    }
    worstTopPos = wPos;
    worstTopVal = wVal;
  };

  const numPoses = poses.length;

  // Passo 1: Triagem ultra-rápida em Luma (48 pares de bytes espaçados = 96 células 16x12, imune a foil colorido)
  for (let i = 0; i < count; i++) {
    const offStd = i * RECORD_BYTES;
    let cardMinDist = worstTopVal;
    let cardWinPose = 0;

    for (let p = 0; p < numPoses; p++) {
      const poseObj = poses[p];
      if (!poseObj) continue;
      const pArr = poseObj.packed;
      let d = 0;
      for (let j = 0; j < LUMA_PACKED_BYTES; j += 2) {
        d += tbl[((pArr[j] ?? 0) << 8) | (bin[offStd + j] ?? 0)] ?? 0;
        if (d >= cardMinDist) break;
      }
      if (d < cardMinDist) {
        cardMinDist = d;
        cardWinPose = p;
      }
    }

    // Também testa janela Full-Art
    const offFull = offStd + PACKED_VECTOR_BYTES;
    let dFull = 0;
    for (let j = 0; j < LUMA_PACKED_BYTES; j += 2) {
      dFull += tbl[((pFull[j] ?? 0) << 8) | (bin[offFull + j] ?? 0)] ?? 0;
      if (dFull >= cardMinDist) break;
    }
    const scaledFull = Math.round(dFull * 1.06);
    if (scaledFull < cardMinDist) {
      cardMinDist = scaledFull;
      cardWinPose = 0;
    }

    if (cardMinDist < worstTopVal) {
      insertTop(i, cardMinDist, cardWinPose);
    }
  }

  // Passo 2: Re-ranqueamento exato com Cosseno + Anti-Foil + Multi-Pose nos TOP_K candidatos
  const refStdBuf = new Int8Array(VECTOR_DIM);
  const refFullBuf = new Int8Array(VECTOR_DIM);
  const results: Array<{ cand: CardCandidate; poseIdx: number }> = [];

  for (let k = 0; k < TOP_K; k++) {
    const idx = bestIdx[k] ?? -1;
    if (idx < 0) continue;
    const tuple = meta[idx];
    if (!tuple) continue;
    const offStd = idx * RECORD_BYTES;
    unpackNibbleVector(bin, offStd, refStdBuf);
    unpackNibbleVector(bin, offStd + PACKED_VECTOR_BYTES, refFullBuf);

    let bestScore = Math.max(
      compareFingerprints(captured.std, refStdBuf),
      compareFingerprints(captured.tight, refStdBuf),
      compareFingerprints(captured.wide, refStdBuf),
      Math.round(compareFingerprints(captured.full, refFullBuf) * 0.96),
    );
    let winPose = bestPoseIdx[k] ?? 0;

    for (let p = 0; p < numPoses; p++) {
      const poseObj = poses[p];
      if (!poseObj) continue;
      const sc = compareFingerprints(poseObj.vec, refStdBuf);
      if (sc > bestScore) {
        bestScore = sc;
        winPose = p;
      }
    }

    if (tuple[5].includes("/tcgp/")) {
      bestScore = Math.max(0, bestScore - 15);
    }

    results.push({
      cand: tupleToCandidate(tuple, bestScore, "Índice Turbo Instantâneo"),
      poseIdx: winPose,
    });
  }

  results.sort((a, b) => {
    const diff = (b.cand.visualScore ?? 0) - (a.cand.visualScore ?? 0);
    if (diff !== 0) return diff;
    return (b.cand.language === "pt" ? 1 : 0) - (a.cand.language === "pt" ? 1 : 0);
  });

  const winPoseIdx = results[0]?.poseIdx ?? 0;
  return {
    candidates: results.slice(0, limit).map((r) => r.cand),
    bestCardBox: poses[winPoseIdx]?.cardBox ?? [0, 0, 1, 1],
  };
}

export function searchVisualIndex(captured: MultiArtFingerprint, limit = 24): CardCandidate[] {
  return searchVisualIndexWithPose(captured, limit).candidates;
}
