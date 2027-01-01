/**
 * Follow by sentences, in the Reader's Compare pane (docs/SENTENCE_LINKS.md): the Lens sentence on
 * the reading line and the sentence of the original it is closest to are kept level there. The
 * line is the middle of the view, except near the ends of the chapter, whose first and last
 * sentences cannot get that far. Where the original has a stretch no Lens sentence is linked to,
 * the Lens Reading waits.
 * Pure, so the backend's tests can load it. Heights: Lens ones as `scrollY` counts them, original
 * ones as the pane's `scrollTop` does.
 */
import { risingLinks, type FollowTrack } from './compareFollow.ts';
import { carriesLinks } from './linkedBlocks.ts';

/** One of a paragraph's `anchors` in GET /api/smart-chapters/:id/provenance. */
export interface SentenceAnchor {
  /** Sentences of the Lens paragraph, as the Reader counts them. */
  sentence_start: number;
  sentence_end: number;
  chapter_id: string;
  block_id: string;
  /** The block id, or `<block id>/<item>` in a list. */
  unit: string;
  /** Place in the unit's plain text. */
  start: number;
  end: number;
  score: number;
}

export interface SentencePlace {
  chapterId: string;
  blockId: string;
  unit: string;
  start: number;
  end: number;
}

export interface SentenceLink extends SentencePlace {
  /** The Lens block, and the first and last of its sentences. */
  block: number;
  first: number;
  last: number;
  /** 'level': on the way through the original. The others would send it back, or too far on. */
  way: 'level' | 'earlier' | 'later';
}

interface AnchorRow {
  paragraph_index: number;
  segments?: readonly unknown[] | null;
  anchors?: readonly SentenceAnchor[] | null;
}

interface OriginalChapter {
  id: string;
  blocks: ReadonlyArray<{ id?: string }>;
}

/** Whether a chapter has linked paragraphs whose sentences have not been looked for. */
export function lacksAnchors(rows: readonly AnchorRow[]): boolean {
  return rows.some((r) => (r.segments?.length ?? 0) > 0 && !r.anchors);
}

/** A chapter's sentence links in reading order; empty without any whose place in the original is known. */
export function sentenceLinks(
  blocks: ReadonlyArray<{ type: string; origin?: string }>,
  rows: readonly AnchorRow[],
  chapters: readonly OriginalChapter[],
): SentenceLink[] {
  const anchorsOf = new Map(rows.map((r) => [r.paragraph_index, r.anchors ?? []]));
  const wanted = new Set(rows.flatMap((r) => (r.anchors ?? []).map((a) => a.chapter_id)));
  if (wanted.size === 0) return [];
  // The blocks of the chapters linked to, counted through.
  const placeOf = new Map<string, number>();
  let count = 0;
  for (const c of chapters) {
    if (!wanted.has(c.id)) continue;
    for (const b of c.blocks) {
      if (b.id) placeOf.set(`${c.id}\n${b.id}`, count);
      count += 1;
    }
  }

  const found: Array<{ link: SentenceLink; at: number; score: number }> = [];
  let paragraph = -1;
  blocks.forEach((block, i) => {
    if (!carriesLinks(block)) return;
    paragraph += 1;
    for (const a of [...(anchorsOf.get(paragraph) ?? [])].sort((x, y) => x.sentence_start - y.sentence_start)) {
      const place = placeOf.get(`${a.chapter_id}\n${a.block_id}`);
      if (place === undefined) continue;
      const item = a.unit.startsWith(`${a.block_id}/`) ? Number(a.unit.slice(a.block_id.length + 1)) || 0 : 0;
      found.push({
        link: { block: i, first: a.sentence_start, last: a.sentence_end, chapterId: a.chapter_id, blockId: a.block_id, unit: a.unit, start: a.start, end: a.end, way: 'level' },
        // Items of a list, then characters, inside the block.
        at: place + (item + a.start / (a.start + 1e5)) / (item + 1e4),
        score: a.score,
      });
    }
  });

  const ways = found.map((f, i) => ({ x: i, at: f.at, weight: f.score }));
  const level = new Set(risingLinks(ways));
  let before = -Infinity;
  found.forEach((f, i) => {
    if (level.has(ways[i])) before = f.at;
    else f.link.way = f.at < before ? 'earlier' : 'later';
  });
  return found.map((f) => f.link);
}

export interface Box { top: number; bottom: number }

export interface SentenceGeometry {
  /** The level links, in order: the Lens sentence and its source. */
  pairs: ReadonlyArray<{ lens: Box; source: Box }>;
  /** The Lens text, and the stretch of the original it was made from. */
  lens: Box;
  original: Box;
  /** The part of the window that shows the Lens text. */
  view: Box;
  /** The part of the pane that lies beside `view`, or all of it (above and below), from the pane's top. */
  pane: Box;
  /** How far the page, and the pane, can scroll. */
  lensRoom: number;
  paneRoom: number;
}

/** Around a sentence on the line the two texts move together, for this much of its height. */
const TOGETHER = 0.8;

/** Between two sentences the original moves this many times as fast as the Lens Reading; what is left it skips. */
const FASTEST = 20;

/** The original always moves at least this many times as fast, so that it can lead without the Lens Reading leaping. */
const SLOWEST = 0.25;

const middle = (b: Box) => (b.top + b.bottom) / 2;

/** How far down the view the line is, 0 to 1. Near the ends it moves with the page. */
export function lineShare(lensTop: number, lensRoom: number, viewHeight: number): number {
  const ramp = Math.min(viewHeight, lensRoom) / 2;
  if (ramp <= 0) return 0.5;
  if (lensTop < ramp) return (0.5 * Math.max(0, lensTop)) / ramp;
  const left = lensRoom - lensTop;
  return left < ramp ? 1 - (0.5 * Math.max(0, left)) / ramp : 0.5;
}

/** The reading line, in the Lens text and from the top of the pane, at a scroll position of the page. */
export function linesAt(g: Pick<SentenceGeometry, 'view' | 'pane' | 'lensRoom'>, lensTop: number): { lens: number; pane: number } {
  const height = g.view.bottom - g.view.top;
  const share = lineShare(lensTop, g.lensRoom, height);
  return { lens: lensTop + g.view.top + share * height, pane: g.pane.top + share * (g.pane.bottom - g.pane.top) };
}

/** The scroll position of the page that puts a height of the Lens text on the line. */
export function lensTopWithLineAt(g: Pick<SentenceGeometry, 'view' | 'pane' | 'lensRoom'>, height: number): number {
  let low = 0;
  let high = g.lensRoom;
  for (let i = 0; i < 40 && high - low > 0.01; i += 1) {
    const mid = (low + high) / 2;
    if (linesAt(g, mid).lens < height) low = mid;
    else high = mid;
  }
  return (low + high) / 2;
}

/** Heights of the Lens text and of the original that belong together, neither ever going back. */
function heights(g: SentenceGeometry): FollowTrack {
  const at = g.pairs.map((p) => ({ x: middle(p.lens), y: middle(p.source), tall: p.lens.bottom - p.lens.top }));
  // Sentences that share a source take their turns down it.
  for (let i = 0; i < at.length;) {
    let j = i + 1;
    while (j < at.length && g.pairs[j].source.top === g.pairs[i].source.top && g.pairs[j].source.bottom === g.pairs[i].source.bottom) j += 1;
    const { top, bottom } = g.pairs[i].source;
    for (let k = i; j - i > 1 && k < j; k += 1) at[k].y = top + ((bottom - top) * (k - i + 0.5)) / (j - i);
    i = j;
  }
  const points = [
    { x: g.lens.top, y: Math.min(g.original.top, at[0]?.y ?? Infinity), tall: 0 },
    ...at,
    { x: g.lens.bottom, y: Math.max(g.original.bottom, at[at.length - 1]?.y ?? 0), tall: 0 },
  ];
  for (let i = 1; i < points.length; i += 1) {
    points[i].x = Math.max(points[i].x, points[i - 1].x);
    points[i].y = Math.max(points[i].y, points[i - 1].y + SLOWEST * (points[i].x - points[i - 1].x));
  }
  const out: FollowTrack = [];
  points.forEach((p, i) => {
    const before = points[i - 1];
    const after = points[i + 1];
    const room = (q: typeof p | undefined) => (q ? Math.min(Math.abs(q.x - p.x), Math.abs(q.y - p.y)) / 2 : 0);
    const up = Math.min((p.tall * TOGETHER) / 2, room(before));
    const down = Math.min((p.tall * TOGETHER) / 2, room(after));
    if (before) {
      const [x0, y0] = out[out.length - 1];
      const x1 = p.x - up;
      const y1 = p.y - up;
      const reach = (FASTEST * (x1 - x0)) / 2;
      if (y1 - y0 > 2 * reach) out.push([(x0 + x1) / 2, y0 + reach], [(x0 + x1) / 2, y1 - reach]);
      if (up > 0) out.push([x1, y1]);
    }
    out.push([p.x, p.y]);
    if (down > 0) out.push([p.x + down, p.y + down]);
  });
  return out;
}

/** The original's height for a height of the Lens text; at a skip, the one before it. */
function between(points: FollowTrack, x: number): number {
  let i = 1;
  while (i < points.length - 1 && points[i][0] < x) i += 1;
  const [x0, y0] = points[i - 1];
  const [x1, y1] = points[i];
  return x1 <= x0 ? y0 : y0 + (y1 - y0) * Math.min(1, Math.max(0, (x - x0) / (x1 - x0)));
}

/**
 * The scroll positions of both texts that belong together, both rising, as in buildFollowTrack:
 * either can lead. Where two pairs have the same Lens position the original skips, or, when it
 * leads, the Lens Reading waits.
 */
export function buildSentenceTrack(g: SentenceGeometry): FollowTrack {
  const points = heights(g);
  const ramp = Math.min(g.view.bottom - g.view.top, g.lensRoom) / 2;
  const turns = [0, ramp, g.lensRoom - ramp, g.lensRoom];
  const all: Array<[y: number, x: number, original: number]> = [
    ...turns.map((y): [number, number, number] => {
      const x = linesAt(g, y).lens;
      return [y, x, between(points, x)];
    }),
    ...points.map(([x, original]): [number, number, number] => [lensTopWithLineAt(g, x), x, original]),
  ].sort((a, b) => a[1] - b[1] || a[2] - b[2]);
  const from = linesAt(g, 0).lens;
  const to = linesAt(g, g.lensRoom).lens;
  const raw = all.filter(([, x]) => x >= from && x <= to).map(([y, , original]): [number, number] => [y, original - linesAt(g, y).pane]);
  const track: FollowTrack = [];
  for (const [y, top] of rising(raw)) {
    // (Rounding can set two equal points a hair apart.)
    const last = track[track.length - 1] ?? [0, 0];
    track.push([Math.max(last[0], y), Math.max(last[1], Math.min(g.paneRoom, top))]);
  }
  return track;
}

/**
 * The nearest positions of the original that rise by SLOWEST or more. Near the ends the line moves
 * down the pane too, which can ask the original to go back: neighbours then share the difference.
 */
function rising(points: FollowTrack): FollowTrack {
  const runs: Array<{ sum: number; count: number }> = [];
  const mean = (r: { sum: number; count: number }) => r.sum / r.count;
  for (const [y, top] of points) {
    runs.push({ sum: top - SLOWEST * y, count: 1 });
    while (runs.length > 1 && mean(runs[runs.length - 2]) > mean(runs[runs.length - 1])) {
      const last = runs.pop() as { sum: number; count: number };
      runs[runs.length - 1].sum += last.sum;
      runs[runs.length - 1].count += last.count;
    }
  }
  const level = runs.flatMap((r) => Array<number>(r.count).fill(mean(r)));
  return points.map(([y], i) => [y, level[i] + SLOWEST * y]);
}

/** The box a height is in; between boxes, the nearest within `slack`. -1: none. */
export function boxAt(boxes: ReadonlyArray<Box | null>, height: number, slack = 0): number {
  let best = -1;
  let least = Infinity;
  boxes.forEach((b, i) => {
    if (!b) return;
    const off = Math.max(b.top - height, height - b.bottom, 0);
    if (off > slack || off >= least) return;
    best = i;
    least = off;
  });
  return best;
}
