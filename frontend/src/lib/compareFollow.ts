/**
 * Follow, in the Reader's Compare pane: where the original belongs for a place in the Lens Reading.
 * The two ends are pinned: the top of the Lens chapter is the start of the first passage it was
 * made from, its bottom the end of the last. Between them the sentence links lead, leaving out the
 * ones that would send the original backwards (a closing paragraph often draws on the opening).
 * Pure, so the backend's tests can load it.
 */
import type { SourceCoverage } from './compareSources';
import { carriesLinks } from './linkedBlocks.ts';

/** How far the links are eased towards an even pace. Measured on 84 chapters (2026-12-23): with 0.1,
 *  97% of sentences are within a passage of a source, and the fastest rushes are 40% slower. */
const EVEN_PACE = 0.1;

/** How much less a link counts when it is far from the even pace: between equals, the nearer leads. */
const FAR_PENALTY = 0.3;

/** Pixels kept free above the first passage, for its label. */
const LABEL_ROOM = 40;

interface LinkRow {
  paragraph_index: number;
  segments?: Array<{ sentence_start: number; sentence_end: number; chunk_id?: string | null; chunk_ids?: string[] | null }> | null;
}

/** A passage in one chapter of the original. `from` and `to` are in passages from the start. */
export interface FollowStop {
  chapterId: string;
  /** The stretch of the original it is in (its first chapter): chapters that follow one another scroll as one. */
  part: string;
  blockIds: string[];
  from: number;
  to: number;
}

export interface FollowPath {
  stops: FollowStop[];
  /** Characters of Lens text before each block, then the total. */
  before: number[];
  /** Lens characters to passages, both rising. */
  knots: Array<[number, number]>;
}

const NOT_TEXT = new Set(['id', 'type', 'origin', 'source', 'sourceText']);

function textLength(value: unknown): number {
  if (typeof value === 'string') return value.length;
  if (Array.isArray(value)) return value.reduce<number>((n, v) => n + textLength(v), 0);
  if (value && typeof value === 'object') {
    return Object.entries(value).reduce((n, [k, v]) => (NOT_TEXT.has(k) ? n : n + textLength(v)), 0);
  }
  return 0;
}

export interface Link { x: number; at: number; weight: number }

/** The heaviest run of links that never goes backwards, with one passage for a sentence. */
export function risingLinks(links: readonly Link[]): Link[] {
  const best: Array<{ weight: number; prev: number }> = [];
  let end = -1;
  links.forEach((link, i) => {
    best[i] = { weight: link.weight, prev: -1 };
    for (let j = 0; j < i; j += 1) {
      if (links[j].x < link.x && links[j].at <= link.at && best[j].weight + link.weight > best[i].weight) best[i] = { weight: best[j].weight + link.weight, prev: j };
    }
    if (end < 0 || best[i].weight > best[end].weight) end = i;
  });
  const run: Link[] = [];
  for (let i = end; i >= 0; i = best[i].prev) run.unshift(links[i]);
  return run;
}

function along(knots: ReadonlyArray<readonly [number, number]>, x: number): number {
  let i = 1;
  while (i < knots.length - 1 && knots[i][0] < x) i += 1;
  const [x0, y0] = knots[i - 1];
  const [x1, y1] = knots[i];
  return x1 <= x0 ? y1 : y0 + (y1 - y0) * Math.min(1, Math.max(0, (x - x0) / (x1 - x0)));
}

/**
 * Null when the passages the chapter was made from are not known (an older bundle, say).
 * `order` is the original's chapters that have text, in order; without it each is on its own.
 */
export function buildFollowPath(
  coverage: SourceCoverage | null | undefined,
  blocks: ReadonlyArray<{ type: string }>,
  rows: readonly LinkRow[],
  order: readonly string[] = [],
): FollowPath | null {
  if (!coverage?.available || blocks.length === 0) return null;
  const passages = coverage.passages.filter((p) => p.planned && p.chapters.some((c) => c.blockIds.length > 0));
  if (passages.length === 0) return null;

  const passageAt = new Map(passages.map((p, i) => [p.id, i]));
  const stops: FollowStop[] = [];
  const partOf = (chapterId: string): string => {
    const before = stops[stops.length - 1];
    const known = stops.find((s) => s.chapterId === chapterId);
    if (known) return known.part;
    const i = order.indexOf(chapterId);
    return before && i > 0 && order[i - 1] === before.chapterId ? before.part : chapterId;
  };
  passages.forEach((p, i) => {
    const total = p.chapters.reduce((n, c) => n + c.blockIds.length, 0);
    let done = 0;
    for (const c of p.chapters) {
      if (c.blockIds.length === 0) continue;
      const from = i + done / total;
      done += c.blockIds.length;
      stops.push({ chapterId: c.id, part: partOf(c.id), blockIds: c.blockIds, from, to: i + done / total });
    }
  });

  const before = [0];
  const links: Link[] = [];
  let paragraph = -1;
  for (const block of blocks) {
    const start = before[before.length - 1];
    const length = Math.max(1, textLength(block));
    before.push(start + length);
    if (!carriesLinks(block)) continue;
    paragraph += 1;
    const index = paragraph;
    const segments = rows.find((r) => r.paragraph_index === index)?.segments ?? [];
    const sentences = Math.max(1, ...segments.map((s) => s.sentence_end + 1));
    for (const s of segments) {
      const at = (s.chunk_ids?.length ? s.chunk_ids : s.chunk_id ? [s.chunk_id] : [])
        .flatMap((id) => passageAt.get(id) ?? []);
      const weight = ((s.sentence_end - s.sentence_start + 1) / sentences) * length;
      const x = start + (s.sentence_start / sentences) * length + weight / 2;
      for (const i of new Set(at)) links.push({ x, at: i + 0.5, weight });
    }
  }
  const total = before[before.length - 1];
  links.sort((a, b) => a.x - b.x);
  for (const l of links) l.weight *= 1 - FAR_PENALTY * Math.abs(l.at / passages.length - l.x / total);

  const linked: Array<[number, number]> = [[0, 0], ...risingLinks(links).map((l): [number, number] => [l.x, l.at]), [total, passages.length]];
  return {
    stops,
    before,
    knots: linked.map(([x, at]) => [x, (1 - EVEN_PACE) * at + EVEN_PACE * passages.length * (x / total)]),
  };
}

/** The place in the original, in passages, for a place in a Lens block (`into` is 0 to 1). */
export function followPlace(path: FollowPath, block: number, into: number): number {
  const i = Math.min(Math.max(0, block), path.before.length - 2);
  const x = path.before[i] + (path.before[i + 1] - path.before[i]) * Math.min(1, Math.max(0, into));
  return along(path.knots, x);
}

function stopAt(path: FollowPath, place: number): FollowStop {
  let found = path.stops[0];
  for (const s of path.stops) if (s.from <= place) found = s;
  return found;
}

/** Chapters of the original that follow one another, as stretches; `order` is all of them. */
export function stretchesOf(order: readonly string[], chapterIds: ReadonlySet<string>): string[][] {
  const out: string[][] = [];
  let isOpen = false;
  for (const id of order) {
    if (!chapterIds.has(id)) {
      isOpen = false;
      continue;
    }
    if (isOpen) out[out.length - 1].push(id);
    else out.push([id]);
    isOpen = true;
  }
  return out;
}

/** The chapter of the original on show at a place. */
export function followChapter(path: FollowPath, place: number): string {
  return stopAt(path, place).chapterId;
}

/** The stretch of the original on show at a place. */
export function followPart(path: FollowPath, place: number): string {
  return stopAt(path, place).part;
}

/** The stretch a chapter of the original is in; null when the Lens chapter was not made from it. */
export function partOfChapter(path: FollowPath, chapterId: string | null): string | null {
  return path.stops.find((s) => s.chapterId === chapterId)?.part ?? null;
}

export interface BlockBox { top: number; bottom: number }

/**
 * For one stretch of the original: the scroll position that puts a place as far down
 * the pane as the reading line is down the page (`line`, 0 to 1). It never shows less of the first
 * or last passage than the pane has room for. Null when none of its blocks can be found.
 */
export function followScroller(
  path: FollowPath,
  part: string,
  room: number,
  boxOf: (blockId: string, chapterId: string) => BlockBox | null,
): ((place: number, line: number) => number) | null {
  const stops = path.stops.filter((s) => s.part === part);
  // A long paragraph can be split over several passages: each has its own part of the block.
  const sharing = new Map<string, FollowStop[]>();
  const keyOf = (s: FollowStop, blockId: string) => `${s.chapterId}\n${blockId}`;
  for (const s of stops) for (const b of new Set(s.blockIds)) sharing.set(keyOf(s, b), [...(sharing.get(keyOf(s, b)) ?? []), s]);
  const edge = (stop: FollowStop, blockId: string, side: 0 | 1): number | null => {
    const box = boxOf(blockId, stop.chapterId);
    const all = sharing.get(keyOf(stop, blockId)) ?? [stop];
    return box && box.top + ((box.bottom - box.top) * (all.indexOf(stop) + side)) / all.length;
  };
  const knots: Array<[number, number]> = [];
  let end: [number, number] | null = null;
  for (const s of stops) {
    const top = edge(s, s.blockIds[0], 0);
    const bottom = edge(s, s.blockIds[s.blockIds.length - 1], 1);
    if (top === null || bottom === null) continue;
    knots.push([s.from, Math.max(top, knots[knots.length - 1]?.[1] ?? top)]);
    end = [s.to, Math.max(bottom, end?.[1] ?? bottom)];
  }
  if (!end) return null;
  knots.push(end);
  const first = Math.max(0, knots[0][1] - LABEL_ROOM);
  const last = Math.max(first, end[1] - room);
  knots[0][1] = first;
  return (place, line) => Math.min(last, Math.max(first, along(knots, place) - line * room));
}

/** Points along the Lens Reading's scroll that a track is made from. */
const TRACK_STEPS = 96;

/** How much of a track is an even pace, so that neither text ever stands still while the other moves. */
const TRACK_EVEN = 0.1;

/**
 * Scroll positions of the Lens Reading and of one stretch of the original that belong together,
 * both rising, so either text can lead. Empty when the stretch is not one the Lens chapter was
 * made from; a single pair when there is nothing to scroll.
 */
export type FollowTrack = Array<[lens: number, original: number]>;

/** `placeAt` gives the place in the original for a scroll position of the Lens Reading, up to `lensRoom`. */
export function buildFollowTrack(
  path: FollowPath,
  part: string,
  lensRoom: number,
  placeAt: (lensTop: number) => number,
  scrollTopFor: (place: number, line: number) => number,
): FollowTrack {
  const raw: FollowTrack = [];
  for (let i = 0; i <= TRACK_STEPS; i += 1) {
    const line = i / TRACK_STEPS;
    const place = placeAt(line * lensRoom);
    if (followPart(path, place) !== part) continue;
    raw.push([line * lensRoom, Math.max(scrollTopFor(place, line), raw[raw.length - 1]?.[1] ?? 0)]);
  }
  if (raw.length < 2) return raw;
  const [x0, y0] = raw[0];
  const [x1, y1] = raw[raw.length - 1];
  if (x1 <= x0 || y1 <= y0) return [raw[0]];
  return raw.map(([x, y]) => [x, (1 - TRACK_EVEN) * y + TRACK_EVEN * (y0 + ((y1 - y0) * (x - x0)) / (x1 - x0))]);
}

export function originalTopFor(track: FollowTrack, lensTop: number): number | null {
  if (track.length === 0) return null;
  return track.length === 1 ? track[0][1] : along(track, lensTop);
}

/** Null when the original's position says nothing about the Lens Reading's. */
export function lensTopFor(track: FollowTrack, originalTop: number): number | null {
  if (track.length > 1 && originalTop <= track[0][1]) return track[0][0];
  return track.length < 2 ? null : along(track.map(([x, y]): [number, number] => [y, x]), originalTop);
}

/** Whether the Lens chapter draws on another chapter of the original after (1) or before (-1) this one. */
export function hasChapterBeyond(path: FollowPath, chapterId: string, direction: 1 | -1): boolean {
  const ids = path.stops.map((s) => s.chapterId);
  return direction > 0 ? ids.includes(chapterId) && ids.lastIndexOf(chapterId) < ids.length - 1 : ids.indexOf(chapterId) > 0;
}

/**
 * Where the Lens Reading starts on the chapter of the original after (1) or before (-1) this one.
 * Null when it draws on no other that way.
 */
export function lensTopOfChapterBeyond(
  path: FollowPath,
  chapterId: string,
  lensRoom: number,
  placeAt: (lensTop: number) => number,
  direction: 1 | -1,
): number | null {
  const tops = Array.from({ length: TRACK_STEPS + 1 }, (_, i) => (i / TRACK_STEPS) * lensRoom);
  const shown = tops.map((y) => followChapter(path, placeAt(y)));
  const edge = direction > 0 ? shown.lastIndexOf(chapterId) : shown.indexOf(chapterId);
  const beyond = edge < 0 ? undefined : shown[edge + direction];
  return beyond === undefined ? null : tops[direction > 0 ? edge + 1 : shown.indexOf(beyond)];
}
