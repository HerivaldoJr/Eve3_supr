#!/usr/bin/env python3
"""
Gera o Índice Visual Único de cartas Pokémon TCG a partir da API pública TCGdex (PT + EN).
Não salva imagens em disco — armazena apenas vetores YCbCr compactados (288 bytes/carta: 144B std + 144B full)
+ metadados mínimos em client/public/data/ para reconhecimento instantâneo (< 30 ms) em IndexedDB no navegador.
"""

import argparse
import concurrent.futures
import gzip
import io
import json
import math
import struct
import threading
import time
from pathlib import Path
from typing import Any, Optional

import numpy as np
import requests
from PIL import Image
from requests.adapters import HTTPAdapter

TCGDEX_API = "https://api.tcgdex.net/v2"
ART_W = 96
ART_H = 64
MAGIC = b"PFVX"
VERSION = 1

ROOT_DIR = Path(__file__).resolve().parent.parent
OUT_DIR = ROOT_DIR / "client" / "public" / "data"
CACHE_DIR = Path(__file__).resolve().parent / ".index_cache"


def make_session(pool_size: int = 48) -> requests.Session:
    s = requests.Session()
    adapter = HTTPAdapter(pool_connections=pool_size, pool_maxsize=pool_size)
    s.mount("https://", adapter)
    s.headers.update({"User-Agent": "PokeFicharioPro-VisualIndexer/2.0", "Accept": "application/json,image/webp,*/*"})
    return s


def quantize_pil_zone(img: Image.Image, rx: float, ry: float, rw: float, rh: float) -> bytes:
    """Espelho exato de buildZoneVector + quantizeVectorFromRgba + packNibbleVector (vision-math.ts)."""
    w, h = img.size
    sx = max(0, round(w * rx))
    sy = max(0, round(h * ry))
    sw = max(10, min(w - sx, round(w * rw)))
    sh = max(10, min(h - sy, round(h * rh)))
    crop = img.crop((sx, sy, sx + sw, sy + sh)).resize((ART_W, ART_H), Image.Resampling.BILINEAR)
    arr = np.asarray(crop.convert("RGB"), dtype=np.float64)  # (64, 96, 3)

    def sample_grid(gw: int, gh: int):
        n = gw * gh
        L = np.zeros(n, dtype=np.float64)
        A = np.zeros(n, dtype=np.float64)
        B = np.zeros(n, dtype=np.float64)
        cnt = np.zeros(n, dtype=np.int32)

        ys = np.minimum(gh - 1, np.floor((np.arange(ART_H) / ART_H) * gh).astype(np.int32))
        xs = np.minimum(gw - 1, np.floor((np.arange(ART_W) / ART_W) * gw).astype(np.int32))
        gy_grid, gx_grid = np.meshgrid(ys, xs, indexing="ij")
        cell_idx = gy_grid * gw + gx_grid

        r = arr[:, :, 0]
        g = arr[:, :, 1]
        b = arr[:, :, 2]
        l_px = 0.299 * r + 0.587 * g + 0.114 * b
        a_px = r - g
        b_px = b - (r + g) * 0.5

        for py in range(ART_H):
            for px in range(ART_W):
                idx = int(cell_idx[py, px])
                rv, gv, bv = r[py, px], g[py, px], b[py, px]
                if rv > 248 and gv > 248 and bv > 248 and cnt[idx] > 2:
                    continue
                L[idx] += l_px[py, px]
                A[idx] += a_px[py, px]
                B[idx] += b_px[py, px]
                cnt[idx] += 1

        safe_cnt = np.maximum(cnt, 1)
        return L / safe_cnt, A / safe_cnt, B / safe_cnt

    fine_L, _, _ = sample_grid(16, 12)
    _, coarse_A, coarse_B = sample_grid(8, 6)

    fine_2d = fine_L.reshape(12, 16)
    row_means = fine_2d.mean(axis=1)
    col_means = fine_2d.mean(axis=0)
    global_mean = float(fine_L.mean())
    drift = (row_means[:, None] - global_mean) * 0.35 + (col_means[None, :] - global_mean) * 0.25
    de_ramped = (fine_2d - drift).reshape(-1)

    mL = float(de_ramped.mean())
    sdL = math.sqrt(float(((de_ramped - mL) ** 2).mean())) or 1.0
    mA = float(coarse_A.mean())
    mB = float(coarse_B.mean())

    vec = np.empty(288, dtype=np.int8)
    # Emula Math.round (half towards +inf) com floor(x + 0.5)
    vals_L = np.floor(((de_ramped - mL) / sdL) * 3.0 + 0.5)
    vals_A = np.floor(((coarse_A - mA) / sdL) * 3.0 + 0.5)
    vals_B = np.floor(((coarse_B - mB) / sdL) * 3.0 + 0.5)

    vec[:192] = np.clip(vals_L, -8, 7).astype(np.int8)
    vec[192:240] = np.clip(vals_A, -8, 7).astype(np.int8)
    vec[240:288] = np.clip(vals_B, -8, 7).astype(np.int8)

    u = (vec.astype(np.int16) + 8) & 0x0F
    packed = ((u[0::2] << 4) | u[1::2]).astype(np.uint8)
    return packed.tobytes()


def fetch_all_catalog(session: requests.Session) -> list[dict[str, Any]]:
    print("[1/3] Buscando catálogo oficial de sets PT + EN no TCGdex...")
    pt_sets = session.get(f"{TCGDEX_API}/pt/sets", timeout=20).json()
    en_sets = session.get(f"{TCGDEX_API}/en/sets", timeout=20).json()

    def load_set(lang: str, set_id: str):
        try:
            r = session.get(f"{TCGDEX_API}/{lang}/sets/{set_id}", timeout=20)
            if r.status_code == 200:
                return lang, r.json()
        except Exception:
            pass
        return lang, None

    merged: dict[str, dict[str, Any]] = {}
    tasks = [("en", s["id"]) for s in en_sets if s.get("id")] + [("pt", s["id"]) for s in pt_sets if s.get("id")]

    set_results: dict[tuple[str, str], dict[str, Any]] = {}
    with concurrent.futures.ThreadPoolExecutor(max_workers=20) as ex:
        for lang, data in ex.map(lambda t: load_set(*t), tasks):
            if data and isinstance(data, dict):
                set_results[(lang, data.get("id", ""))] = data

    # Processa EN primeiro, depois sobrescreve com PT-BR para manter nomes/sets em português quando houver
    no_img_cards: dict[str, dict[str, Any]] = {}
    for lang in ("en", "pt"):
        for (l_key, sid), sdata in set_results.items():
            if l_key != lang:
                continue
            official = int((sdata.get("cardCount") or {}).get("official") or 0)
            set_name = sdata.get("name") or sid.upper()
            for c in sdata.get("cards") or []:
                cid = c.get("id")
                if not cid:
                    continue
                img = c.get("image")
                prev = merged.get(cid) or no_img_cards.get(cid)
                entry = {
                    "id": cid,
                    "localId": c.get("localId") or (prev or {}).get("localId") or "",
                    "name": c.get("name") or (prev or {}).get("name") or cid,
                    "setName": set_name if (lang == "pt" or not prev) else (prev.get("setName") or set_name),
                    "official": official or (prev or {}).get("official") or 0,
                    "image": img or (prev or {}).get("image") or "",
                    "lang": "pt" if (lang == "pt" or (prev or {}).get("lang") == "pt") else "en",
                }
                if entry["image"]:
                    merged[cid] = entry
                    no_img_cards.pop(cid, None)
                else:
                    no_img_cards[cid] = entry

    # Fallback TCGplayer CDN para promos/cartas sem campo image na listagem do TCGdex (ex.: Slowpoke mep-086)
    fb_cache_path = CACHE_DIR / "tcgplayer_fallback_imgs.json"
    fb_cache: dict[str, str] = {}
    if fb_cache_path.exists():
        try:
            fb_cache = json.loads(fb_cache_path.read_text(encoding="utf-8"))
        except Exception:
            fb_cache = {}

    to_probe = [cid for cid in no_img_cards if cid not in fb_cache]
    if to_probe:
        print(f"    -> Buscando imagem complementar (TCGplayer CDN) para {len(to_probe)} cartas sem arte no TCGdex...")

        def probe_card(cid: str) -> tuple[str, str]:
            for probe_lang in ("en", "pt"):
                try:
                    r = session.get(f"{TCGDEX_API}/{probe_lang}/cards/{cid}", timeout=12)
                    if r.status_code != 200:
                        continue
                    d = r.json()
                    if d.get("image"):
                        return cid, str(d["image"])
                    pid = None
                    for vd in d.get("variants_detailed") or []:
                        tp = (vd.get("thirdParty") or {}).get("tcgplayer")
                        if tp:
                            pid = tp
                            break
                    if not pid:
                        tcgp = (d.get("pricing") or {}).get("tcgplayer") or {}
                        for k, v in tcgp.items():
                            if isinstance(v, dict) and v.get("productId"):
                                pid = v["productId"]
                                break
                    if pid:
                        return cid, f"https://tcgplayer-cdn.tcgplayer.com/product/{pid}_in_1000x1000.jpg"
                except Exception:
                    pass
            return cid, ""

        with concurrent.futures.ThreadPoolExecutor(max_workers=32) as ex:
            for cid, url in ex.map(probe_card, to_probe):
                fb_cache[cid] = url
        CACHE_DIR.mkdir(parents=True, exist_ok=True)
        fb_cache_path.write_text(json.dumps(fb_cache, ensure_ascii=False), encoding="utf-8")

    recovered = 0
    still_no_img: list[dict[str, Any]] = []
    for cid, entry in list(no_img_cards.items()):
        fb_url = fb_cache.get(cid, "")
        if fb_url:
            entry["image"] = fb_url
            merged[cid] = entry
            recovered += 1
        else:
            still_no_img.append(entry)

    cards = list(merged.values())
    print(
        f"    -> {len(cards)} cartas com arte ({recovered} recuperadas via TCGplayer CDN) + "
        f"{len(still_no_img)} apenas metadados."
    )
    return cards, still_no_img


def load_cache() -> dict[str, dict[str, Any]]:
    cache_file = CACHE_DIR / "vectors_cache.jsonl"
    cache: dict[str, dict[str, Any]] = {}
    if not cache_file.exists():
        return cache
    with cache_file.open("r", encoding="utf-8") as f:
        for line in f:
            line = line.strip()
            if not line:
                continue
            try:
                rec = json.loads(line)
                cache[rec["id"]] = rec
            except Exception:
                pass
    return cache


def process_card(session: requests.Session, card: dict[str, Any]) -> Optional[tuple[str, bytes, bytes]]:
    base_img = card["image"].rstrip("/")
    if "tcgplayer-cdn.tcgplayer.com/product/" in base_img:
        candidates = [base_img.replace("_in_1000x1000.jpg", "_200w.jpg"), base_img]
    elif base_img.endswith((".jpg", ".jpeg", ".png", ".webp")):
        candidates = [base_img]
    else:
        candidates = [f"{base_img}/low.webp"]
        if card["lang"] == "pt" and "/pt/" in base_img:
            candidates.append(f"{base_img.replace('/pt/', '/en/')}/low.webp")

    for url in candidates:
        for _ in range(2):
            try:
                resp = session.get(url, timeout=12)
                if resp.status_code == 200 and resp.content:
                    with Image.open(io.BytesIO(resp.content)) as im:
                        std_b = quantize_pil_zone(im, 0.09, 0.16, 0.82, 0.36)
                        full_b = quantize_pil_zone(im, 0.08, 0.11, 0.84, 0.74)
                    return card["id"], std_b, full_b
                if resp.status_code == 404:
                    break
            except Exception:
                time.sleep(0.15)
    return None


def main():
    parser = argparse.ArgumentParser(description="Construtor do Índice Visual Turbo do PokéFichário Pro")
    parser.add_argument("--limit", type=int, default=0, help="Limita quantidade (0 = catálogo completo)")
    parser.add_argument("--workers", type=int, default=32, help="Threads HTTP paralelas")
    args = parser.parse_args()

    OUT_DIR.mkdir(parents=True, exist_ok=True)
    CACHE_DIR.mkdir(parents=True, exist_ok=True)

    session = make_session(max(48, args.workers + 8))
    cards, text_only_cards = fetch_all_catalog(session)
    if args.limit > 0:
        cards = cards[: args.limit]

    cache = load_cache()
    print(f"[2/3] Cache local reaproveitado: {len(cache)} cartas já vetorizadas.")

    missing = [c for c in cards if c["id"] not in cache]
    print(f"    -> Baixando e calculando vetores de {len(missing)} cartas faltantes ({args.workers} workers)...")

    if missing:
        cache_file = CACHE_DIR / "vectors_cache.jsonl"
        lock = threading.Lock()
        done = 0
        ok_new = 0
        t0 = time.time()

        with cache_file.open("a", encoding="utf-8") as cf, concurrent.futures.ThreadPoolExecutor(
            max_workers=args.workers
        ) as ex:
            futures = [ex.submit(process_card, session, c) for c in missing]
            for fut in concurrent.futures.as_completed(futures):
                done += 1
                res = fut.result()
                if res:
                    cid, std_b, full_b = res
                    rec = {"id": cid, "std": std_b.hex(), "full": full_b.hex()}
                    cache[cid] = rec
                    with lock:
                        cf.write(json.dumps(rec) + "\n")
                        ok_new += 1
                if done % 500 == 0 or done == len(missing):
                    elapsed = max(0.1, time.time() - t0)
                    print(f"    Progresso: {done}/{len(missing)} ({ok_new} indexadas) · {done/elapsed:.0f} cartas/s")

    print("[3/3] Empacotando índice binário comprimido em client/public/data/...")
    indexed_cards = [c for c in cards if c["id"] in cache]

    bin_buf = bytearray()
    bin_buf.extend(MAGIC)
    bin_buf.extend(struct.pack("<HI", VERSION, len(indexed_cards)))

    meta_items = []
    for c in indexed_cards:
        rec = cache[c["id"]]
        bin_buf.extend(bytes.fromhex(rec["std"]))
        bin_buf.extend(bytes.fromhex(rec["full"]))
        # Tupla compacta: [id, localId, name, setName, official, imageUrl, lang]
        meta_items.append(
            [c["id"], c["localId"], c["name"], c["setName"], c["official"], c["image"], c["lang"]]
        )

    bin_path = OUT_DIR / "pokemon-art-index.bin.gz"
    meta_path = OUT_DIR / "pokemon-art-meta.json.gz"

    with gzip.open(bin_path, "wb", compresslevel=9) as gf:
        gf.write(bin_buf)

    extra_items = [
        [c["id"], c["localId"], c["name"], c["setName"], c["official"], "", c["lang"]]
        for c in text_only_cards
    ]
    for c in cards:
        if c["id"] not in cache:
            extra_items.append([c["id"], c["localId"], c["name"], c["setName"], c["official"], c["image"], c["lang"]])

    meta_payload = json.dumps(
        {"version": 2, "count": len(indexed_cards), "items": meta_items, "extra": extra_items},
        ensure_ascii=False,
        separators=(",", ":"),
    ).encode("utf-8")
    with gzip.open(meta_path, "wb", compresslevel=9) as gf:
        gf.write(meta_payload)

    print(
        f"CONCLUÍDO! {len(indexed_cards)} cartas indexadas:\n"
        f"  - {bin_path} ({bin_path.stat().st_size / 1024:.1f} KB)\n"
        f"  - {meta_path} ({meta_path.stat().st_size / 1024:.1f} KB)"
    )


if __name__ == "__main__":
    main()
