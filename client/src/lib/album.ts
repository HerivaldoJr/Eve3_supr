import type { CardCandidate, CardEntry } from "./card-types";
import { normalizeCollectorNumber, setIdFromCardId } from "./tcg";

export interface BinderSlotPosition {
  page: number;
  pocket: number;
  row: number;
  col: number;
}

export interface SetAlbumProgress {
  setId: string;
  setName?: string;
  ownedCardIds: Set<string>;
  ownedLocalNums: Set<string>;
  wishlistCardIds: Set<string>;
  qtyByCardId: Map<string, number>;
  qtyByLocalNum: Map<string, number>;
  totalCopies: number;
}

export interface BinderPageSheet {
  pageNumber: number;
  rangeLabel: string;
  slots: Array<{
    pocketNumber: number;
    position1Based: number;
    card: CardCandidate | null;
  }>;
}

export function computeBinderSlot(position1Based: number, slotsPerPage = 9): BinderSlotPosition {
  const safePos = Math.max(1, Math.floor(position1Based));
  const zeroIdx = safePos - 1;
  const page = Math.floor(zeroIdx / slotsPerPage) + 1;
  const pocket = (zeroIdx % slotsPerPage) + 1;
  const row = Math.floor((pocket - 1) / 3) + 1;
  const col = ((pocket - 1) % 3) + 1;
  return { page, pocket, row, col };
}

export function parseCardSortNumber(localId: string, fallbackIndex = 0): number {
  const trimmed = (localId || "").trim();
  if (/^\d+$/.test(trimmed)) {
    return Number(trimmed);
  }
  const digits = trimmed.replace(/\D/g, "").replace(/^0+(?=\d)/, "");
  if (digits) {
    const prefixBoost = /^[a-z]+/i.test(trimmed) ? 10000 : 0;
    return prefixBoost + Number(digits);
  }
  return 20000 + fallbackIndex;
}

export function summarizeOwnedBySet(entries: CardEntry[]): Map<string, SetAlbumProgress> {
  const bySet = new Map<string, SetAlbumProgress>();

  for (const entry of entries) {
    if (entry.quantity <= 0) continue;
    const game = entry.card.game ?? "pokemon";
    if (game !== "pokemon") continue;

    const rawSetId = (entry.card.set?.id || setIdFromCardId(entry.card.id)).toLowerCase();
    if (!rawSetId) continue;

    let prog = bySet.get(rawSetId);
    if (!prog) {
      prog = {
        setId: rawSetId,
        setName: entry.card.set?.name,
        ownedCardIds: new Set<string>(),
        ownedLocalNums: new Set<string>(),
        wishlistCardIds: new Set<string>(),
        qtyByCardId: new Map<string, number>(),
        qtyByLocalNum: new Map<string, number>(),
        totalCopies: 0,
      };
      bySet.set(rawSetId, prog);
    }
    if (!prog.setName && entry.card.set?.name) {
      prog.setName = entry.card.set.name;
    }

    const cardIdLower = entry.card.id.toLowerCase();
    const normLocal = normalizeCollectorNumber(entry.card.localId);
    const shelf = entry.shelf ?? "colecao";

    if (shelf === "wishlist") {
      prog.wishlistCardIds.add(cardIdLower);
      continue;
    }

    prog.ownedCardIds.add(cardIdLower);
    if (normLocal) prog.ownedLocalNums.add(normLocal);
    prog.qtyByCardId.set(cardIdLower, (prog.qtyByCardId.get(cardIdLower) ?? 0) + entry.quantity);
    if (normLocal) {
      prog.qtyByLocalNum.set(normLocal, (prog.qtyByLocalNum.get(normLocal) ?? 0) + entry.quantity);
    }
    prog.totalCopies += entry.quantity;
  }

  return bySet;
}

/**
 * Verifica posse no álbum exclusivamente pelo identificador canônico da carta (evita confundir sv1-54 com sv1-54a ou TG05 com 005).
 */
export function getCardOwnedQty(card: CardCandidate, progress?: SetAlbumProgress): number {
  if (!progress) return 0;
  return progress.qtyByCardId.get(card.id.toLowerCase()) ?? 0;
}

export function buildAlbumPages(cards: CardCandidate[], slotsPerPage = 9): BinderPageSheet[] {
  if (cards.length === 0) return [];
  const totalPages = Math.ceil(cards.length / slotsPerPage);
  const pages: BinderPageSheet[] = [];

  for (let p = 0; p < totalPages; p++) {
    const startIdx = p * slotsPerPage;
    const slice = cards.slice(startIdx, startIdx + slotsPerPage);
    const firstCard = slice[0];
    const lastCard = slice[slice.length - 1];
    const rangeLabel =
      firstCard && lastCard
        ? `#${firstCard.localId.padStart(3, "0")} – #${lastCard.localId.padStart(3, "0")}`
        : `Página ${p + 1}`;

    const slots: BinderPageSheet["slots"] = [];
    for (let s = 0; s < slotsPerPage; s++) {
      slots.push({
        pocketNumber: s + 1,
        position1Based: startIdx + s + 1,
        card: slice[s] ?? null,
      });
    }

    pages.push({
      pageNumber: p + 1,
      rangeLabel,
      slots,
    });
  }

  return pages;
}

export function formatMissingListText(
  setName: string,
  missingCards: CardCandidate[],
  officialTotal?: number,
): string {
  const padTot = officialTotal && officialTotal > 0 ? `/${String(officialTotal).padStart(3, "0")}` : "";
  const lines = [
    `📖 Álbum Pokémon — ${setName} (Faltam ${missingCards.length} carta${missingCards.length === 1 ? "" : "s"})`,
    ...missingCards.map((c) => `[ ] #${c.localId.padStart(3, "0")}${padTot} — ${c.name}`),
  ];
  return lines.join("\n");
}
