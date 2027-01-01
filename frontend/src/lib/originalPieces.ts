/**
 * The whole original as one continuous text (components/research/OriginalBook): it is cut into
 * pieces, and only the pieces near the view are on the page. A long PDF has thousands of
 * paragraphs. Pure, so the backend's tests can load it.
 */
interface PieceBlock {
  type: string;
  text?: unknown;
  width?: number;
  height?: number;
}

/** Blocks `from` up to, not including, `to` of one chapter. */
export interface OriginalPiece {
  key: string;
  chapterId: string;
  /** Place of the chapter in the list given to cutPieces. */
  chapter: number;
  from: number;
  to: number;
}

const PIECE_CHARS = 6000;
const PIECE_BLOCKS = 30;

const NOT_TEXT = new Set(['id', 'type', 'origin', 'source', 'sourceText', 'image', 'mathOverlay', 'detected']);

function textLength(value: unknown): number {
  if (typeof value === 'string') return value.length;
  if (Array.isArray(value)) return value.reduce<number>((n, v) => n + textLength(v), 0);
  if (value && typeof value === 'object') {
    return Object.entries(value).reduce((n, [k, v]) => (NOT_TEXT.has(k) ? n : n + textLength(v)), 0);
  }
  return 0;
}

/** Every block of every chapter is in exactly one piece; a chapter without text has one empty piece. */
export function cutPieces(chapters: ReadonlyArray<{ id: string; blocks: readonly PieceBlock[] }>): OriginalPiece[] {
  const pieces: OriginalPiece[] = [];
  chapters.forEach(({ id, blocks }, chapter) => {
    let from = 0;
    let chars = 0;
    const cut = (to: number) => {
      pieces.push({ key: `${id}:${from}`, chapterId: id, chapter, from, to });
      from = to;
      chars = 0;
    };
    blocks.forEach((block, i) => {
      const length = textLength(block);
      if (i > from && (chars + length > PIECE_CHARS || i - from >= PIECE_BLOCKS)) cut(i);
      chars += length;
    });
    cut(blocks.length);
  });
  return pieces;
}

/** Room for a chapter's title, in lines. */
const TITLE_LINES = 3;

/** About how high a piece will be, until it has been on the page and is measured. */
export function guessHeight(blocks: readonly PieceBlock[], piece: OriginalPiece, width: number, fontSize: number): number {
  const line = fontSize * 1.75;
  const perLine = Math.max(10, width / (fontSize * 0.47));
  let height = piece.from === 0 ? TITLE_LINES * line : 0;
  for (let i = piece.from; i < piece.to; i += 1) {
    const b = blocks[i];
    height += b.type === 'figure' && b.width && b.height
      ? Math.min(width, b.width * 0.48) * (b.height / b.width) + 2 * line
      : Math.ceil(Math.max(1, textLength(b)) / perLine) * line + fontSize * 1.1;
  }
  return height;
}

/** Where each piece starts, then where the last one ends. */
export function topsOf(heights: readonly number[]): number[] {
  const tops = [0];
  for (const h of heights) tops.push(tops[tops.length - 1] + h);
  return tops;
}

/** The piece at a height; the nearest one outside the text. */
export function pieceAt(tops: readonly number[], y: number): number {
  let low = 0;
  let high = Math.max(0, tops.length - 2);
  while (low < high) {
    const middle = (low + high + 1) >> 1;
    if (tops[middle] <= y) low = middle;
    else high = middle - 1;
  }
  return low;
}

export interface PieceRange { first: number; last: number }

/** Screens of text kept ready on each side of the view, and how few may be left before more is added. */
const READY = 2.5;
const TOO_FEW = 1.25;

/** The pieces to have on the page for a view. The same object when those there will do. */
export function rangeFor(tops: readonly number[], top: number, room: number, now: PieceRange | null): PieceRange {
  const around = (screens: number): PieceRange => ({
    first: pieceAt(tops, top - screens * room),
    last: pieceAt(tops, top + (1 + screens) * room),
  });
  const needed = around(TOO_FEW);
  if (now && now.first <= needed.first && now.last >= needed.last && now.last - now.first <= (needed.last - needed.first + 2) * 4) return now;
  return around(READY);
}
