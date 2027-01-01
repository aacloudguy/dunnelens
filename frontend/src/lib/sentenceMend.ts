/**
 * Mending what the sentence splitter cuts: Markdown links and emphasis split across sentences.
 * The Reader (CanonicalBlock.tsx extractSentencesFromBlock) applies both to a paragraph's
 * sentences, in this order: mendSplitEmphasis(mendSplitMarkdownLinks(sentences)).
 *
 * The backend keeps a CommonJS copy (backend/utils/sentenceMend.js) for annotation anchors and
 * exports; backend/tests/annotation_ranges_test.js runs both copies on the same cases. Keep them
 * in step. Plain TypeScript only: that test loads this file in Node.
 */
import { maskMath } from './mathSpans.ts';
import { emphasisSpans } from './emphasis.ts';

/**
 * The splitter can cut a Markdown link in two ("[Rayner et al." | "(2016)](url) identify").
 * Mend each piece into a link of its own to the same target, and keep a figure whole in the
 * sentence it starts in. The number of sentences never changes: stored sentence indices
 * (sentence_splitter_version 2), Source chips and TTS depend on it.
 */
const MD_LINK_AT = /(!?)\[([^\]\n]*)\]\(\s*((?:[^()\s]|\([^()\s]*\))+)(?:\s+"[^"\n]*")?\s*\)/y;
const MAX_LINK_SPAN = 4;

export function mendSplitMarkdownLinks(sentences: string[]): string[] {
  const out = [...sentences];
  for (let i = 0; i < out.length; i++) {
    let from = 0;
    while (true) {
      const pos = out[i].indexOf('[', from);
      if (pos < 0) break;
      const start = pos > 0 && out[i][pos - 1] === '!' ? pos - 1 : pos;
      MD_LINK_AT.lastIndex = start;
      const own = MD_LINK_AT.exec(out[i]);
      if (own) { from = start + own[0].length; continue; }
      // Try the link across the following sentences, joined as the splitter's whitespace.
      const offs: number[] = [];
      let joined = '';
      let m: RegExpExecArray | null = null;
      let last = i;
      for (let k = i; k < Math.min(out.length, i + MAX_LINK_SPAN); k++) {
        if (k > i) joined += ' ';
        offs.push(joined.length);
        joined += k === i ? out[i].slice(start) : out[k];
        if (k === i) continue;
        MD_LINK_AT.lastIndex = 0;
        m = MD_LINK_AT.exec(joined);
        if (m) { last = k; break; }
      }
      if (!m) { from = pos + 1; continue; }
      const [whole, bang, label, url] = m;
      const labelStart = bang ? 2 : 1;
      const labelEnd = labelStart + label.length;
      const end = whole.length;
      for (let k = i; k <= last; k++) {
        const o = offs[k - i];
        const len = (k === i ? out[i].length - start : out[k].length);
        const piece = joined.slice(Math.max(labelStart, o), Math.min(labelEnd, o + len)).trim();
        const link = bang ? '' : piece ? `[${piece}](${url})` : '';
        if (k === i) {
          out[i] = out[i].slice(0, start) + (bang ? `![${label}](${url})` : link);
        } else if (k < last) {
          out[k] = link;
        } else {
          out[k] = (link + out[k].slice(end - o)).trim();
        }
      }
      break; // the rest of sentence i now ends with the mended link
    }
  }
  return out;
}

/**
 * Emphasis can be cut by the splitter too ("**Keith Rayner, Elizabeth R." | "Schotter**"). Only
 * markers left dangling in their own sentence are touched: what renderEmphasis would pair
 * stays as it is, and mathematics is skipped. A dangling opener (after a space or the start,
 * before a non-space) pairs with the next dangling closer of the same marker in a later
 * sentence; each piece between them is closed and reopened. The number of sentences never
 * changes.
 */
const EMPHASIS_MARKER = /\*\*\*|\*\*|\*|~~|`/g;

type Dangling = { at: number; mk: string; open: boolean; close: boolean };

function danglingMarkers(text: string): Dangling[] {
  // Mask mathematics, then what renderEmphasis renders (the same spans).
  let masked = maskMath(text, ' ');
  for (const sp of emphasisSpans(masked)) {
    masked = masked.slice(0, sp.start) + ' '.repeat(sp.end - sp.start) + masked.slice(sp.end);
  }
  const out: Dangling[] = [];
  for (const m of masked.matchAll(EMPHASIS_MARKER)) {
    const at = m.index ?? 0;
    const before = at > 0 ? text[at - 1] : ' ';
    const after = text[at + m[0].length] ?? ' ';
    out.push({
      at,
      mk: m[0],
      open: /[\s([{"'“‘]/.test(before) && /\S/.test(after),
      close: /\S/.test(before) && /[\s.,;:!?)\]}"'”’]/.test(after),
    });
  }
  return out;
}

export function mendSplitEmphasis(sentences: string[]): string[] {
  if (sentences.length < 2 || !sentences.some((t) => /[*~`]/.test(t))) return sentences;
  type Edit = { at: number; del: number; ins: string };
  const edits: Edit[][] = sentences.map(() => []);
  const dangling = sentences.map(danglingMarkers);
  for (let i = 0; i < sentences.length; i++) {
    for (const op of dangling[i]) {
      if (!op.open || dangling[i].some((d) => d.at > op.at && d.mk === op.mk)) continue;
      // The next later sentence with a dangling marker of this kind must close it.
      let j = -1;
      let cl: Dangling | undefined;
      for (let k = i + 1; k < sentences.length && k <= i + 4; k++) {
        const same = dangling[k].filter((d) => d.mk === op.mk);
        if (!same.length) continue;
        if (same[0].close) { j = k; cl = same[0]; }
        break;
      }
      if (j < 0 || !cl) continue;
      const L = op.mk.length;
      if (sentences[i].slice(op.at + L).trim()) edits[i].push({ at: sentences[i].length, del: 0, ins: op.mk });
      else edits[i].push({ at: op.at, del: L, ins: '' });
      for (let k = i + 1; k < j; k++) {
        if (sentences[k].trim()) edits[k].push({ at: sentences[k].length, del: 0, ins: op.mk }, { at: 0, del: 0, ins: op.mk });
      }
      if (sentences[j].slice(0, cl.at).trim()) edits[j].push({ at: 0, del: 0, ins: op.mk });
      else edits[j].push({ at: cl.at, del: L, ins: '' });
      dangling[j] = dangling[j].filter((d) => d !== cl);
    }
  }
  return sentences.map((t, k) =>
    edits[k]
      .sort((a, b) => b.at - a.at)
      .reduce((acc, e) => acc.slice(0, e.at) + e.ins + acc.slice(e.at + e.del), t)
      .trim()
  );
}
