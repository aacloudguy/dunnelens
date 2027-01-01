/**
 * From a place in the Lens Reading to the original passages it links to (the Reader's Compare
 * pane). Pure, so the backend's tests can load it.
 */
import { carriesLinks } from './linkedBlocks.ts';

interface LensBlock { type: string; origin?: string }
interface AttributionRow {
  paragraph_index: number;
  source_chunk_ids?: string[] | null;
}

/**
 * The passages linked from the Lens block at `index`. Links belong to paragraphs and lists, so a
 * heading or table uses the nearest of them before it, else the first one after it that has links.
 */
export function chunksForLensBlock(blocks: readonly LensBlock[], index: number, rows: readonly AttributionRow[]): string[] {
  const linked = new Map<number, string[]>();
  for (const r of rows) {
    if (Array.isArray(r.source_chunk_ids) && r.source_chunk_ids.length > 0) linked.set(r.paragraph_index, r.source_chunk_ids);
  }
  let paragraph = -1;
  const perBlock = blocks.map((b) => (carriesLinks(b) ? ++paragraph : null));
  const at = (i: number): string[] | null => {
    const p = perBlock[i];
    return p === null || p === undefined ? null : linked.get(p) ?? null;
  };
  for (let i = Math.min(index, blocks.length - 1); i >= 0; i -= 1) {
    const found = at(i);
    if (found) return found;
  }
  for (let i = Math.max(0, index + 1); i < blocks.length; i += 1) {
    const found = at(i);
    if (found) return found;
  }
  return [];
}

/** GET /api/smart-chapters/:id/source-coverage: the passages a Lens chapter was made from. */
export interface SourceCoverage {
  available: boolean;
  /** Every paragraph DunneLens wrote here has had its source check. */
  checked: boolean;
  /** In reading order. */
  passages: Array<{
    id: string;
    planned: boolean;
    linked: boolean;
    /** Usually one; short chapters can share a passage. */
    chapters: Array<{ id: string; blockIds: string[] }>;
  }>;
}

/** One unlinked passage in one chapter of the original: a mark, and a stop for Next unlinked. */
export interface UnlinkedStop {
  chapterId: string;
  blockIds: string[];
}

/**
 * The passages to mark, in reading order. A block is marked only if no passage it belongs to is
 * linked. Without a finished source check nothing is known to be unlinked, so nothing is marked.
 * `sentences` holds `<chapter>\n<block>` of the sentence links: their passages are linked too.
 */
export function unlinkedStops(coverage: SourceCoverage | null | undefined, sentences: ReadonlySet<string> = new Set()): UnlinkedStop[] {
  if (!coverage?.available || !coverage.checked) return [];
  const taken = new Set<string>();
  const key = (chapterId: string, blockId: string) => `${chapterId}\n${blockId}`;
  const isLinked = (p: SourceCoverage['passages'][number]) =>
    p.linked || p.chapters.some((c) => c.blockIds.some((b) => sentences.has(key(c.id, b))));
  for (const p of coverage.passages) {
    if (isLinked(p)) for (const c of p.chapters) for (const b of c.blockIds) taken.add(key(c.id, b));
  }
  const stops: UnlinkedStop[] = [];
  for (const p of coverage.passages) {
    if (isLinked(p)) continue;
    for (const c of p.chapters) {
      const blockIds = c.blockIds.filter((b) => !taken.has(key(c.id, b)));
      blockIds.forEach((b) => taken.add(key(c.id, b)));
      if (blockIds.length > 0) stops.push({ chapterId: c.id, blockIds });
    }
  }
  return stops;
}

/** The marked blocks of one chapter; true where a passage starts, which is where the words go. */
export function marksIn(stops: readonly UnlinkedStop[], chapterId: string | null): Map<string, boolean> {
  const marks = new Map<string, boolean>();
  for (const s of stops) if (s.chapterId === chapterId) s.blockIds.forEach((b, i) => marks.set(b, i === 0));
  return marks;
}

/**
 * The next unlinked passage after a place in the original, going round to the first; -1 if there
 * are none. `passed` says whether a block of the chapter on show is at or above that place.
 */
export function nextStop(
  stops: readonly UnlinkedStop[],
  chapterOrder: readonly string[],
  chapterId: string | null,
  passed: (blockId: string) => boolean,
): number {
  if (stops.length === 0) return -1;
  const here = chapterId === null ? -1 : chapterOrder.indexOf(chapterId);
  const i = stops.findIndex((s) => (s.chapterId === chapterId ? !passed(s.blockIds[0]) : chapterOrder.indexOf(s.chapterId) > here));
  return i < 0 ? 0 : i;
}
