/**
 * Pure helpers for laying out and rearranging Lens Reading blocks (docs/LENS_EDITING_AND_ANNOTATIONS.md).
 * Plain TypeScript with no imports, so backend/tests/lens_blocks_layout_test.js can load it.
 */
/**
 * The Lens Reading's blocks in layout groups for "Copied text: Beside": a paragraph and the
 * quoted paragraphs right after it form one group (the quotes go in the margin beside it).
 * Every other block is a group of its own. Indices only, in order, so callers render each block
 * exactly once and in sequence.
 */
export function groupCopiedText(blocks: ReadonlyArray<{ type: string; origin?: string }>): { main: number; margin: number[] }[] {
  const groups: { main: number; margin: number[] }[] = [];
  const isQuote = (b: { type: string; origin?: string }) => b.type === 'paragraph' && b.origin === 'quoted';
  for (let i = 0; i < blocks.length; i += 1) {
    const g = { main: i, margin: [] as number[] };
    if (blocks[i].type === 'paragraph' && !isQuote(blocks[i])) {
      while (i + 1 < blocks.length && isQuote(blocks[i + 1])) g.margin.push((i += 1));
    }
    groups.push(g);
  }
  return groups;
}

/** Moves list[from] into the gap before index `gap` (0..length). */
export function moveToGap<T>(list: readonly T[], from: number, gap: number): T[] {
  if (from < 0 || from >= list.length || gap < 0 || gap > list.length || gap === from || gap === from + 1) return [...list];
  const next = [...list];
  const [b] = next.splice(from, 1);
  next.splice(gap > from ? gap - 1 : gap, 0, b);
  return next;
}

/** One run of a word diff: unchanged, added (in the new text) or removed (from the old). */
export interface DiffOp {
  type: 'same' | 'ins' | 'del';
  text: string;
}

/**
 * Words and the white space after each, so joining the tokens gives the text back exactly. A
 * token never cuts one of `atoms` ([start, end) of each formula): a formula is one word.
 */
function tokens(s: string, atoms: ReadonlyArray<readonly [number, number]> = []): string[] {
  const out: string[] = [];
  const re = /\S+\s*|\s+/g;
  let m: RegExpExecArray | null;
  let cur = '';
  let curStart = 0;
  while ((m = re.exec(s))) {
    if (!cur) curStart = m.index;
    cur += m[0];
    const end = curStart + cur.trimEnd().length;
    // Inside a formula that goes on past this word: keep going.
    if (atoms.some(([a, b]) => a < end && b > end)) continue;
    out.push(cur);
    cur = '';
  }
  if (cur) out.push(cur);
  return out;
}

/** Longer texts are compared as one replacement (the table below grows with the product). */
const MAX_DIFF_TOKENS = 1500;

/**
 * Word diff of what DunneLens wrote (`before`) and the edited text (`after`): the runs in reading
 * order, and the [start, end) ranges of `after` that are new, for marking in place. A word is
 * compared without the white space after it, so a reflowed line is not a change.
 */
export function wordDiff(
  before: string,
  after: string,
  atoms: { before?: ReadonlyArray<readonly [number, number]>; after?: ReadonlyArray<readonly [number, number]> } = {}
): { ops: DiffOp[]; inserted: Array<[number, number]> } {
  const a = tokens(before, atoms.before);
  const b = tokens(after, atoms.after);
  const ops: DiffOp[] = [];
  const push = (type: DiffOp['type'], text: string) => {
    const last = ops[ops.length - 1];
    if (last && last.type === type) last.text += text;
    else ops.push({ type, text });
  };
  if (a.length * b.length > MAX_DIFF_TOKENS * MAX_DIFF_TOKENS / 4 || a.length > MAX_DIFF_TOKENS || b.length > MAX_DIFF_TOKENS) {
    if (before) push('del', before);
    if (after) push('ins', after);
  } else {
    const key = (t: string) => t.trimEnd();
    // lcs[i][j]: longest common run of a[i..] and b[j..].
    const lcs: Uint16Array[] = Array.from({ length: a.length + 1 }, () => new Uint16Array(b.length + 1));
    for (let i = a.length - 1; i >= 0; i -= 1) {
      for (let j = b.length - 1; j >= 0; j -= 1) {
        lcs[i][j] = key(a[i]) === key(b[j]) ? lcs[i + 1][j + 1] + 1 : Math.max(lcs[i + 1][j], lcs[i][j + 1]);
      }
    }
    let i = 0;
    let j = 0;
    while (i < a.length && j < b.length) {
      if (key(a[i]) === key(b[j])) { push('same', b[j]); i += 1; j += 1; }
      else if (lcs[i + 1][j] >= lcs[i][j + 1]) { push('del', a[i]); i += 1; }
      else { push('ins', b[j]); j += 1; }
    }
    while (i < a.length) push('del', a[i++]);
    while (j < b.length) push('ins', b[j++]);
  }
  // New ranges in `after`, without trailing white space.
  const inserted: Array<[number, number]> = [];
  let at = 0;
  for (const op of ops) {
    if (op.type === 'del') continue;
    if (op.type === 'ins') {
      const word = op.text.trimEnd();
      if (word) inserted.push([at, at + word.length]);
    }
    at += op.text.length;
  }
  return { ops, inserted };
}
