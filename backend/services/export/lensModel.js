'use strict';
/**
 * A book's Lens Reading and original text as one format-neutral model, built from the same API
 * snapshots as a .dunnelens bundle (bundleService.collectSnapshots), so every export says exactly
 * what the Reader shows. The DunneNote notebook (notebookExportService.js) and the Markdown, PDF and
 * EPUB files (lensFiles/, docs/LENS_EXPORT.md) are all drawn from it.
 *
 * Blocks: heading {level, spans}, paragraph {spans, align?, anchor?, codeLine?}, list {ordered,
 * start?, items}. Consecutive codeLine paragraphs are one code block, a line each.
 * A list item is an array of spans, or {spans, lists} when lists nest in it.
 * Spans: {text, marks?, href?} or a Source link {link: {page, anchor, chapterTitle, para, opening},
 * label}, or {unsourcedEnd: true} after the last span of a sentence with no source. Marks: strong,
 * em, strike, mono (code), math (kept with its delimiters), unsourced (a Lens sentence with no
 * source in the original).
 *
 * With `annotations: true` (Lens exports, chunk 4b) a text span the reader highlighted also has
 * `highlight: {colour, font}`, a highlight with a note is followed by {noteRef: n}, each Lens chapter
 * has `notes: [{n, note}]`, and `unplaced` lists highlights whose words are no longer in the text.
 * Without it (the DunneNote export) the model is unchanged.
 *
 * With `distilled: true` (Lens exports) a Lens chapter that has a distilled version also has
 * `distilled: {words, stale, topics: [{spans, facts: [spans]}]}`. Each fact ends in links to the Lens
 * blocks it was made from: {lensLink: {page, anchor}, label}. A block they point to starts with
 * {anchorHere: id}. Without the option none of this is there.
 *
 * A chapter's `title` is plain text (utils/titleText.js: "Ridge (L₂)"), for contents lists, page
 * names and link tooltips; `titleSpans` is the title as imported, with its emphasis and mathematics,
 * for headings. Titles never carry a web link, as in the app, where they sit inside links.
 */

const { findMathSpans } = require('../../utils/mathSpans');
const { splitIntoSentences } = require('../semantic/provenanceResolver');
const { carriesLinks } = require('../../utils/linkedBlocks');
const { emphasisSpans: findEmphasis } = require('../../utils/emphasis');
const { wordDiff } = require('../../utils/wordDiff');
const { mendSentences } = require('../../utils/sentenceMend');
const { plainMath, plainTitle } = require('../../utils/titleText');

// ── inline text ──────────────────────────────────────────────────────────────

/** The Reader's emphasis (CanonicalBlock.tsx, renderEmphasis), nested as written. */
const MARKS = { 'strong-em': ['strong', 'em'], strong: ['strong'], em: ['em'], del: ['strike'], code: ['mono'] };

function emphasisSpans(text, base, from = 0, to = text.length) {
  const out = [];
  let last = from;
  for (const sp of findEmphasis(text, from, to)) {
    if (sp.start > last) out.push({ text: text.slice(last, sp.start), marks: base });
    const marks = [...base, ...MARKS[sp.kind]];
    if (sp.kind === 'code') out.push({ text: text.slice(sp.start + 1, sp.end - 1), marks });
    else out.push(...emphasisSpans(text, marks, sp.start + sp.open, sp.end - sp.open));
    last = sp.end;
  }
  if (last < to) out.push({ text: text.slice(last, to), marks: base });
  return out;
}

/**
 * Markdown images and links, as imported Markdown keeps them: `![alt](src)` and `[text](url)`.
 * A URL may hold one level of parentheses (Wikipedia) and a quoted title.
 */
const MD_LINK = /(!?)\[([^\]\n]*)\]\(\s*((?:[^()\s]|\([^()\s]*\))+)(?:\s+"[^"\n]*")?\s*\)/g;
const WEB_URL = /^(?:https?:\/\/|mailto:)\S+$/i;

/**
 * An import keeps only a picture's reference, never the file, so a figure becomes a placeholder
 * that says so. A web link keeps its target; any other link (a file of the original book) keeps
 * only its text, since nothing in an export can open it.
 */
function markdownSpans(text, base) {
  const out = [];
  let last = 0;
  for (const m of text.matchAll(MD_LINK)) {
    if (m.index > last) out.push(...emphasisSpans(text.slice(last, m.index), base));
    const [, bang, label, url] = m;
    if (bang) {
      const alt = plainText(label);
      out.push({ text: `[Figure${alt ? `: ${alt}` : ''}, image not included]`, marks: [...base, 'em'] });
    } else if (WEB_URL.test(url)) {
      out.push(...emphasisSpans(label || url, base).map((sp) => ({ ...sp, href: url })));
    } else {
      out.push(...emphasisSpans(label, base));
    }
    last = m.index + m[0].length;
  }
  if (last < text.length) out.push(...emphasisSpans(text.slice(last), base));
  return out;
}

/** Text with the Reader's inline markup turned into spans. Mathematics keeps its delimiters. */
function inlineSpans(text, marks = []) {
  const str = String(text ?? '');
  const out = [];
  let last = 0;
  // The Reader's math rule (utils/mathSpans.js, same as CanonicalBlock.tsx): "$5 and $10" is text.
  for (const sp of findMathSpans(str)) {
    if (sp.start > last) out.push(...markdownSpans(str.slice(last, sp.start), marks));
    out.push({ text: str.slice(sp.start, sp.end), marks: [...new Set([...marks, 'math'])] });
    last = sp.end;
  }
  if (last < str.length) out.push(...markdownSpans(str.slice(last), marks));
  // An escaped dollar (\$) is shown as $ in text, as the Reader shows it; mathematics and code keep it.
  const shown = (s) => (s.marks.includes('math') || s.marks.includes('mono') ? s.text : s.text.replace(/\\\$/g, '$'));
  return out
    .filter((s) => s.text.length > 0)
    .map((s) => ({
      text: shown(s),
      ...(s.marks.length ? { marks: [...new Set(s.marks)] } : {}),
      ...(s.href ? { href: s.href } : {}),
    }));
}

/** A chapter title as heading spans: emphasis and mathematics, but no link. */
function titleSpans(title) {
  return inlineSpans(title).map(({ href, ...sp }) => sp);
}

/**
 * Spans with their mathematics in ordinary characters ("$L_2$" is L₂): for headings in formats that
 * show LaTeX only as code (docs/LENS_EXPORT.md), where a formula would stand out in monospace.
 */
function plainMathSpans(spans) {
  return spans.map((sp) => {
    if (!sp.marks?.includes('math')) return sp;
    const { marks, ...rest } = sp;
    const [math] = findMathSpans(sp.text);
    const others = marks.filter((m) => m !== 'math');
    return { ...rest, text: plainMath(math ? math.body : sp.text), ...(others.length ? { marks: others } : {}) };
  });
}

/** Plain words of a block's text, without inline markup (for link labels). */
function plainText(text) {
  return String(text ?? '')
    .replace(MD_LINK, (_, bang, label) => (bang ? '' : label))
    .replace(/[*`~]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/** The first words of a paragraph, for a link label; its own opening quotation mark is dropped. */
function openingWords(text, n = 6) {
  const words = plainText(text).replace(/^["'“‘«„]+/u, '').split(' ').filter(Boolean);
  if (words.length === 0) return '';
  return words.length > n ? `${words.slice(0, n).join(' ')}…` : words.join(' ');
}

// ── source chapters ──────────────────────────────────────────────────────────

/** One source canonical block as model blocks (the Research view's text, unaltered). */
function sourceBlocks(block) {
  const text = block?.text ?? '';
  switch (block?.type) {
    case 'heading':
      return text.trim() ? [{ type: 'heading', level: Math.min(3, Math.max(1, Number(block.level) || 2)), spans: inlineSpans(text) }] : [];
    case 'quote':
      return text.trim() ? [{ type: 'paragraph', spans: inlineSpans(text, ['em']) }] : [];
    case 'code': {
      const lines = String(text).replace(/\r\n?/g, '\n').split('\n');
      return lines.map((line) => ({ type: 'paragraph', codeLine: true, spans: line ? [{ text: line, marks: ['mono'] }] : [] }));
    }
    case 'separator':
      return [{ type: 'paragraph', align: 'center', spans: [{ text: '* * *' }] }];
    case 'list': {
      const items = (Array.isArray(block.items) ? block.items : [])
        .map((it) => (typeof it === 'string' ? it : it?.text ?? ''))
        .map((t) => inlineSpans(t));
      if (!items.length) return [];
      const ordered = block.ordered === true;
      const start = ordered && Number.isInteger(block.start) && block.start > 1 ? { start: block.start } : {};
      const depth = Number.isInteger(block.depth) && block.depth > 0 ? { depth: block.depth } : {};
      return [{ type: 'list', ordered, ...start, ...depth, items }];
    }
    case 'callout': {
      const spans = [];
      if (block.title) spans.push({ text: `${plainText(block.title)}${text ? ': ' : ''}`, marks: ['strong'] });
      spans.push(...inlineSpans(text));
      return spans.length ? [{ type: 'paragraph', spans }] : [];
    }
    case 'table': {
      const out = [];
      if (block.caption) out.push({ type: 'paragraph', spans: inlineSpans(block.caption, ['em']) });
      if (Array.isArray(block.headers) && block.headers.length) {
        out.push({ type: 'paragraph', spans: [{ text: block.headers.join(' | '), marks: ['strong'] }] });
      }
      for (const row of Array.isArray(block.rows) ? block.rows : []) {
        if (Array.isArray(row)) out.push({ type: 'paragraph', spans: inlineSpans(row.join(' | ')) });
      }
      return out;
    }
    default:
      return text.trim() ? [{ type: 'paragraph', spans: inlineSpans(text) }] : [];
  }
}

/**
 * Nested Markdown lists as one nested list. The parser keeps each nested run as a list block of
 * its own with a `depth`, and the parent list continues after it in a further block (with its next
 * number as `start`). Here a run goes into the last item of the list one level up, and a
 * continuation joins the list it continues. A run with no parent stays a list of its own. `depth`
 * does not survive.
 */
function nestLists(blocks) {
  const out = [];
  let open = []; // open[d]: the list at depth d that a following run can join or nest in
  for (const block of blocks) {
    if (block.type !== 'list') {
      out.push(block);
      open = [];
      continue;
    }
    const { depth: d = 0, ...list } = block;
    const same = open[d];
    if (same && open.length > d + 1 && same.ordered === list.ordered) {
      // The list continues after a deeper run.
      same.items.push(...list.items);
      open = open.slice(0, d + 1);
      continue;
    }
    const parent = d > 0 ? open[d - 1] : undefined;
    if (parent && open.length >= d) {
      const last = parent.items.length - 1;
      const item = parent.items[last];
      parent.items[last] = Array.isArray(item) ? { spans: item, lists: [list] } : { ...item, lists: [...item.lists, list] };
      open = [...open.slice(0, d), list];
      continue;
    }
    out.push(list);
    open = d === 0 ? [list] : [];
  }
  return out;
}

function chapterBlocksOf(chapter) {
  const blocks = chapter?.canonical_blocks ?? chapter?.canonicalBlocks;
  if (Array.isArray(blocks) && blocks.length) return blocks;
  // No structure: the content as paragraphs, as the Reader shows it.
  return String(chapter?.content ?? '')
    .split(/\n\s*\n/)
    .map((t) => t.trim())
    .filter(Boolean)
    .map((t) => ({ type: 'paragraph', text: t }));
}

/** An id usable in XML and URL fragments for a source paragraph. */
function anchorFor(chapterId, n) {
  return `src-${String(chapterId).replace(/[^A-Za-z0-9_-]/g, '_')}-p${n}`;
}

// ── Lens chapters ────────────────────────────────────────────────────────────

// Sentences are counted after removing exactly what the Reader removes (`[Source 3]`), so the
// provenance indices land where the Reader puts them. The lists models also write
// (`[Source 5, Source 6]`, `[Sources 5, 6]`, `[Source 5-7]`) are removed afterwards, from the
// text only.
const SOURCE_TAGS = /\s*\[Source \d+\]/g;
const SOURCE_TAG_LISTS = /\s*\[Sources?\s+\d+(?:\s*[,–-]\s*(?:Sources?\s+)?\d+)*\]/gi;
const SOURCE_PARENS = /\s*\(Sources? \d+(?:\s*-\s*\d+)?(?:\s*,\s*\d+(?:\s*-\s*\d+)?)*\)/g;

/** A Lens paragraph's sentences, exactly as the Reader counts them (CanonicalBlock.tsx). */
function lensSentences(block) {
  const clean = (t) => String(t || '').replace(SOURCE_TAGS, '').replace(SOURCE_PARENS, '').trim();
  if (!clean(block?.text)) return [];
  const raw = Array.isArray(block.sentences) && block.sentences.length
    ? block.sentences.map((s) => clean(s?.text)).filter(Boolean)
    : splitIntoSentences(clean(block.text));
  // A link or emphasis the splitter cut is mended as the Reader mends it (utils/sentenceMend.js).
  return mendSentences(raw.map((s) => s.replace(SOURCE_TAG_LISTS, '').trim()));
}

// ── highlights and notes (chunk 4b) ─────────────────────────────────────────

/**
 * The placed highlights of one chapter, by annotation unit (services/annotations/anchor.js).
 * `last` marks an annotation's last range: its note reference goes after it.
 */
function highlightsByUnit(annotations, smartChapterId) {
  const out = new Map();
  annotations.forEach((a, order) => {
    if (a.status === 'orphaned' || a.smartChapterId !== smartChapterId) return;
    const ranges = Array.isArray(a.ranges) ? a.ranges : [];
    ranges.forEach((r, i) => {
      const list = out.get(r.blockId) || [];
      list.push({ ann: a, start: r.start, end: r.end, last: i === ranges.length - 1, order });
      out.set(r.blockId, list);
    });
  });
  return out;
}

/**
 * Marks highlighted text in a unit's spans. The spans' text is walked against the unit's plain
 * text: a span whose text continues it is content (and may be cut at highlight edges); any other
 * (a Source link's space, a figure placeholder, a callout's title) is passed through untouched.
 */
function applyHighlights(spans, plain, hls, state) {
  if (!hls || !hls.length || typeof plain !== 'string') return spans;
  const sorted = [...hls].sort((a, b) => a.order - b.order);
  const top = (from, to) => {
    const cover = sorted.filter((h) => h.start <= from && h.end >= to && h.end > h.start);
    return cover.length ? cover[cover.length - 1] : null;
  };
  const out = [];
  const ended = new Set();
  const noteAfter = (pos) => {
    for (const h of sorted) {
      if (h.last && h.end === pos && !ended.has(h)) {
        ended.add(h);
        const ref = state.noteRef(h.ann);
        if (ref) out.push(ref);
      }
    }
  };
  let cursor = 0;
  for (const sp of spans) {
    if (typeof sp.text !== 'string' || sp.link) {
      out.push(sp);
      continue;
    }
    const isMath = (sp.marks || []).includes('math');
    const t = sp.text; // inlineSpans already shows \$ as $
    if (!t || !plain.startsWith(t, cursor)) {
      out.push(sp);
      continue;
    }
    const from = cursor;
    const to = cursor + t.length;
    cursor = to;
    if (isMath) {
      const over = sorted.filter((h) => h.start < to && h.end > from);
      const h = over[over.length - 1];
      out.push(h ? { ...sp, highlight: { colour: h.ann.colour, font: h.ann.font } } : sp);
      if (h) state.placed.add(h.ann.id);
      for (const x of over) if (x.last && x.end <= to) noteAfter(x.end);
      continue;
    }
    const cuts = new Set([from, to]);
    for (const h of sorted) {
      if (h.start > from && h.start < to) cuts.add(h.start);
      if (h.end > from && h.end < to) cuts.add(h.end);
    }
    const points = [...cuts].sort((a, b) => a - b);
    if (points.length === 2 && !top(from, to)) {
      out.push(sp);
      noteAfter(to);
      continue;
    }
    for (let i = 0; i < points.length - 1; i++) {
      const [a, b] = [points[i], points[i + 1]];
      const h = top(a, b);
      const piece = { ...sp, text: t.slice(a - from, b - from) };
      if (h) {
        piece.highlight = { colour: h.ann.colour, font: h.ann.font };
        state.placed.add(h.ann.id);
      }
      out.push(piece);
      noteAfter(b);
    }
  }
  // A note whose words were not all found in this unit still gets its reference, at the end.
  for (const h of sorted) if (h.last && !ended.has(h) && state.placed.has(h.ann.id)) noteAfter(h.end);
  return out;
}

/**
 * The words the reader added or changed in an edited paragraph: [start, end) ranges of its plain
 * text, as the Reader underlines them (ReaderView editDiffs; utils/wordDiff.js). `b.ai.block` is
 * what DunneLens wrote (lensEditService.withAiOriginals); without it, nothing is marked.
 */
function editedRanges(b, key) {
  if (b?.origin !== 'edited' || !b.ai?.block) return { plain: '', ranges: [] };
  const { unitsOf } = require('../annotations/anchor');
  const plainOf = (block) => unitsOf([{ ...block, id: key }])[0]?.text ?? '';
  const now = plainOf(b);
  const then = plainOf(b.ai.block);
  if (!now) return { plain: '', ranges: [] };
  const atoms = (t) => findMathSpans(t).map((m) => [m.start, m.end]);
  return { plain: now, ranges: wordDiff(then, now, { before: atoms(then), after: atoms(now) }).inserted };
}

/**
 * Adds the mark 'ins' to the parts of `spans` inside `ranges` (offsets in `plain`, which the spans'
 * text runs through in order, as for applyHighlights). Mathematics is one word: marked whole.
 */
function applyInserted(spans, plain, ranges) {
  if (!ranges.length) return spans;
  const out = [];
  const withIns = (sp, text) => ({ ...sp, text, marks: [...new Set([...(sp.marks || []), 'ins'])] });
  let cursor = 0;
  for (const sp of spans) {
    if (typeof sp.text !== 'string' || sp.link) {
      out.push(sp);
      continue;
    }
    const isMath = (sp.marks || []).includes('math');
    const t = sp.text; // inlineSpans already shows \$ as $
    if (!t || !plain.startsWith(t, cursor)) {
      out.push(sp);
      continue;
    }
    const from = cursor;
    const to = cursor + t.length;
    cursor = to;
    const over = ranges.filter(([a, b]) => a < to && b > from);
    if (!over.length) {
      out.push(sp);
      continue;
    }
    if (isMath) {
      out.push(withIns(sp, sp.text));
      continue;
    }
    const cuts = new Set([from, to]);
    for (const [a, b] of over) {
      if (a > from) cuts.add(a);
      if (b < to) cuts.add(b);
    }
    const points = [...cuts].sort((x, y) => x - y);
    for (let i = 0; i < points.length - 1; i++) {
      const [a, b] = [points[i], points[i + 1]];
      const text = t.slice(a - from, b - from);
      out.push(over.some(([x, y]) => x <= a && y >= b) ? withIns(sp, text) : { ...sp, text });
    }
  }
  return out;
}

function lensBlocksOf(smart) {
  const meta = smart?.metadata ?? {};
  if (Array.isArray(meta.canonicalBlocks) && meta.canonicalBlocks.length) return meta.canonicalBlocks;
  if (String(smart?.content ?? '').trim()) return [{ type: 'paragraph', text: smart.content }];
  return [];
}

/** An id usable in XML and URL fragments for a block of a Lens chapter. */
function lensAnchorFor(smartId, blockId) {
  return `lens-${`${smartId}-${blockId}`.replace(/[^A-Za-z0-9_-]/g, '_')}`;
}

/**
 * The distilled version of a chapter (services/lens/distill.js), or null when it has none.
 * `places`: block id -> {anchor, label} of the Lens blocks in the export. A fact from a block that is
 * no longer there (an old distilled version) keeps its words and loses that link.
 */
function distilledOf(answer, page, places) {
  const items = answer?.distilled?.items;
  if (!Array.isArray(items) || items.length === 0) return null;
  const topics = [];
  let last = null;
  for (const { topic, text, from } of items) {
    if (topics.length === 0 || last !== topic) topics.push({ spans: inlineSpans(topic), facts: [] });
    last = topic;
    const spans = [...inlineSpans(text)];
    for (const block of new Set((from ?? []).map((f) => String(f.block)))) {
      const place = places.get(block);
      if (place) spans.push({ text: ' ' }, { lensLink: { page, anchor: place.anchor }, label: place.label });
    }
    topics[topics.length - 1].facts.push(spans);
  }
  return { words: answer.distilled.words, stale: answer.state === 'stale', topics };
}

/** Puts {anchorHere} before the first words of a block, where nesting lists keeps it. */
function withAnchor(block, anchor) {
  if (block.type !== 'list') return { ...block, spans: [{ anchorHere: anchor }, ...block.spans] };
  const [first, ...rest] = block.items;
  return { ...block, items: [[{ anchorHere: anchor }, ...first], ...rest] };
}

/**
 * Builds the model from API snapshots.
 * @param {(path: string) => any} lookup  the snapshot for a path, or undefined
 * @param {string} bookId
 * @returns {null | {book: object, lens: object[], sources: object[], stats: object}}  null: no such book
 */
function buildLensModel(lookup, bookId, opts = {}) {
  const id = encodeURIComponent(bookId);
  const withAnnotations = opts.annotations === true;
  const annRes = withAnnotations ? lookup(`/api/books/${id}/annotations`) : null;
  const annotations = Array.isArray(annRes?.annotations) ? annRes.annotations : [];
  const unitsOf = annotations.length ? require('../annotations/anchor').unitsOf : null;
  let noteCount = 0;
  let chapterNotes = [];
  const annState = {
    placed: new Set(),
    numbered: new Map(),
    noteRef(ann) {
      if (!ann.note) return null;
      if (!this.numbered.has(ann.id)) {
        noteCount += 1;
        this.numbered.set(ann.id, noteCount);
        chapterNotes.push({ n: noteCount, note: ann.note });
      }
      return { noteRef: this.numbered.get(ann.id) };
    },
  };
  const bookRes = lookup(`/api/books/${id}`);
  const book = bookRes?.book ?? bookRes;
  if (!book) return null;

  // Original text first, so Lens links can name its chapters and paragraphs.
  const chaptersRes = lookup(`/api/books/${id}/chapters`);
  const chapterList = chaptersRes?.chapters ?? (Array.isArray(chaptersRes) ? chaptersRes : []);
  const sources = [];
  /** chapter id -> { key, title, paragraphs: Map<block id, {n, text, anchor}> } */
  const byChapter = new Map();
  for (const ch of chapterList) {
    if (!ch || ch.id == null) continue;
    const full = lookup(`/api/chapters/${encodeURIComponent(ch.id)}`);
    const chapter = full?.chapter ?? full ?? ch;
    const rawTitle = String(chapter.title || ch.title || `Chapter ${ch.number ?? sources.length + 1}`);
    const title = plainTitle(rawTitle) || rawTitle;
    const key = `src:${ch.id}`;
    const paragraphs = new Map();
    const blocks = [];
    let n = 0;
    for (const b of chapterBlocksOf(chapter)) {
      const out = sourceBlocks(b);
      if (b?.type === 'paragraph' && String(b.text ?? '').trim()) {
        n += 1;
        const anchor = anchorFor(ch.id, n);
        if (b.id != null) paragraphs.set(String(b.id), { n, text: b.text, anchor });
        if (out[0]) out[0] = { ...out[0], anchor };
      }
      blocks.push(...out);
    }
    byChapter.set(String(ch.id), { key, title, paragraphs });
    sources.push({ key, title, titleSpans: titleSpans(rawTitle), blocks: nestLists(blocks) });
  }

  const smartRes = lookup(`/api/smart-chapters/book/${id}`);
  const smartList = smartRes?.smartChapters ?? smartRes?.chapters ?? (Array.isArray(smartRes) ? smartRes : []);
  const lens = [];
  let sourced = 0;
  let unsourced = 0;
  let yours = 0;
  let editedWords = 0; // edited paragraphs with words marked as the reader's
  for (const sc of smartList) {
    if (!sc || sc.id == null) continue;
    const sid = encodeURIComponent(sc.id);
    const full = lookup(`/api/smart-chapters/${sid}`);
    const smart = full?.smartChapter ?? full ?? sc;
    const lensBlocks = lensBlocksOf(smart);
    if (lensBlocks.length === 0) continue; // not written yet
    const prov = lookup(`/api/smart-chapters/${sid}/provenance?expand=chunks`) ?? {};
    const chunks = prov.chunks ?? {};
    const meta = smart.metadata ?? {};
    const rawTitle = String(smart.title || sc.title || `Chapter ${lens.length + 1}`);
    const title = plainTitle(rawTitle) || rawTitle;
    chapterNotes = [];
    const hlByUnit = unitsOf ? highlightsByUnit(annotations, String(sc.id)) : new Map();
    const plainByUnit = hlByUnit.size ? new Map(unitsOf(lensBlocks).map((u) => [u.key, u.text])) : new Map();
    const mark = (spans, key) => (hlByUnit.has(key) ? applyHighlights(spans, plainByUnit.get(key), hlByUnit.get(key), annState) : spans);

    const linkTo = (chapterId, blockIds) => {
      const src = byChapter.get(String(chapterId));
      if (!src) return null;
      const para = (blockIds ?? []).map((b) => src.paragraphs.get(String(b))).find(Boolean);
      return {
        link: {
          page: src.key,
          anchor: para ? para.anchor : null,
          chapterTitle: src.title,
          para: para ? para.n : null,
          opening: para ? openingWords(para.text) : '',
        },
        label: para ? `Source ¶${para.n}` : 'Source',
      };
    };
    // One link, or one for each chapter when short chapters share the passage (chunkChapters.js).
    const linksFor = (run) => {
      const chunk = chunks[run.chunk_id] ?? chunks[(run.chunk_ids ?? [])[0]];
      if (!chunk) return [];
      const shared = Array.isArray(chunk.chapters) && chunk.chapters.length > 1
        ? chunk.chapters.map((c) => linkTo(c.id, c.blockIds)).filter(Boolean)
        : [];
      return shared.length ? shared : [linkTo(chunk.chapter_id, chunk.block_ids)].filter(Boolean);
    };

    const answer = opts.distilled === true ? lookup(`/api/smart-chapters/${sid}/distilled`) : null;
    const cited = new Set((answer?.distilled?.items ?? []).flatMap((f) => (f.from ?? []).map((x) => String(x.block))));
    const places = new Map(); // cited block id -> where it is in this export
    const blocks = [];
    /** Adds a Lens block's output; one that a fact was made from gets an anchor. `n`: its paragraph number. */
    const put = (key, out, n = null, type = '') => {
      if (cited.has(String(key)) && out.length > 0 && !places.has(String(key))) {
        const anchor = lensAnchorFor(sc.id, key);
        places.set(String(key), { anchor, label: n !== null ? `Lens ¶${n}` : type === 'table' ? 'Lens table' : 'Lens Reading' });
        out = [withAnchor(out[0], anchor), ...out.slice(1)];
      }
      blocks.push(...out);
    };
    let paraIndex = 0;
    const rowAt = (index) => (prov.paragraphs ?? []).find((p) => p.paragraph_index === index);
    for (const [bi, b] of lensBlocks.entries()) {
      const unitKey = (b && b.id) || `lp-i${bi}`;
      if (b?.type === 'list' && carriesLinks(b)) {
        // As the Reader shows it: an item is a sentence, with its link after the last of its run.
        const row = rowAt(paraIndex);
        paraIndex += 1;
        const [list] = sourceBlocks(b);
        if (!list) continue;
        const runs = row && row.grounded !== false ? row.segments ?? [] : [];
        const whole = row && row.grounded !== false && runs.length === 0 && (row.source_chunk_ids ?? []).length > 0;
        const last = list.items.length - 1;
        const items = list.items.map((spans, i) => {
          const covered = whole || runs.some((r) => i >= r.sentence_start && i <= r.sentence_end);
          if (covered) sourced += 1;
          else unsourced += 1;
          const out = covered ? [...spans] : [...spans.map((sp) => (sp.text ? { ...sp, marks: [...(sp.marks || []), 'unsourced'] } : sp)), { unsourcedEnd: true }];
          const ends = runs.filter((r) => Math.min(r.sentence_end, last) === i);
          if (whole && i === last) ends.push({ chunk_id: row.source_chunk_ids[0], chunk_ids: row.source_chunk_ids });
          for (const run of ends) for (const link of linksFor(run)) out.push({ text: ' ' }, link);
          return hlByUnit.size ? mark(out, `${unitKey}/${i}`) : out;
        });
        put(unitKey, [{ ...list, items }], paraIndex);
        continue;
      }
      if (b?.type !== 'paragraph') {
        // Headings and other blocks carry no provenance in the Reader either.
        const made = [];
        for (const nb of sourceBlocks(b)) {
          let out = nb.type === 'heading' ? { ...nb, level: Math.min(3, nb.level + 1) } : nb;
          if (hlByUnit.size && out.type === 'list') {
            out = { ...out, items: out.items.map((it, idx) => (Array.isArray(it) ? mark(it, `${unitKey}/${idx}`) : it)) };
          } else if (hlByUnit.size && out.spans && (b?.type === 'heading' || b?.type === 'quote' || b?.type === 'callout')) {
            out = { ...out, spans: mark(out.spans, unitKey) };
          }
          made.push(out);
        }
        put(unitKey, made, null, b?.type);
        continue;
      }
      const index = paraIndex;
      paraIndex += 1;
      const sentences = lensSentences(b);
      if (sentences.length === 0) continue;
      const row = rowAt(index);

      // The reader's own paragraphs (chunk 4a, docs/LENS_EDITING_AND_ANNOTATIONS.md): their own
      // words carry no source and no †; original text they copied in is a quotation of its
      // paragraph; AI text they edited keeps the paragraph's sources, not per-sentence ones.
      const origin = b.origin === 'yours' || b.origin === 'quoted' || b.origin === 'edited' ? b.origin : null;
      if (origin) {
        const shown = sentences.map((s) => s.replace(SOURCE_TAG_LISTS, '').trim()).filter(Boolean).join(' ');
        let spans = [...inlineSpans(shown)];
        if (origin === 'edited') {
          const { plain, ranges } = editedRanges(b, unitKey);
          spans = applyInserted(spans, plain, ranges);
          if (spans.some((sp) => sp.marks?.includes('ins'))) editedWords += 1;
        }
        let links = [];
        if (origin === 'quoted') {
          const src = b.source && byChapter.get(String(b.source.chapterId));
          const para = src && src.paragraphs.get(String(b.source.blockId));
          if (src) {
            links = [{
              link: { page: src.key, anchor: para ? para.anchor : null, chapterTitle: src.title, para: para ? para.n : null, opening: para ? openingWords(para.text) : '' },
              label: para ? `Source ¶${para.n}` : 'Source',
            }];
          }
        } else if (origin === 'edited' && row && row.grounded !== false && (row.source_chunk_ids ?? []).length) {
          links = linksFor({ chunk_id: row.source_chunk_ids[0], chunk_ids: row.source_chunk_ids });
        }
        if (origin === 'yours') yours += 1;
        else sourced += sentences.length;
        for (const link of links) spans.push({ text: ' ' }, link);
        put(unitKey, [{ type: 'paragraph', origin, spans: mark(spans, unitKey) }], paraIndex);
        continue;
      }
      const runs = row && row.grounded !== false ? row.segments ?? [] : [];
      const spans = [];
      sentences.forEach((sentence, s) => {
        const covered = runs.some((r) => s >= r.sentence_start && s <= r.sentence_end);
        if (covered) sourced += 1;
        else unsourced += 1;
        const shown = sentence.replace(SOURCE_TAG_LISTS, '').trim();
        if (s > 0 && shown) spans.push({ text: ' ' });
        spans.push(...inlineSpans(shown, covered ? [] : ['unsourced']));
        if (!covered && shown) spans.push({ unsourcedEnd: true }); // where a file export puts its †
        // As the Reader places its chips: after the last sentence of each run.
        for (const run of runs.filter((r) => Math.min(r.sentence_end, sentences.length - 1) === s)) {
          for (const link of linksFor(run)) spans.push({ text: ' ' }, link);
        }
      });
      put(unitKey, [{ type: 'paragraph', spans: mark(spans, unitKey) }], paraIndex);
    }
    const distilled = distilledOf(answer, `lens:${sc.id}`, places);
    lens.push({
      key: `lens:${sc.id}`,
      title,
      titleSpans: titleSpans(rawTitle),
      fellBack: meta.fell_back === true,
      duplicate: meta.duplicate === true,
      blocks: nestLists(blocks),
      ...(withAnnotations ? { notes: chapterNotes } : {}),
      ...(distilled ? { distilled } : {}),
    });
  }

  // Highlights whose words are no longer in the Lens Reading (or could not be placed in it).
  const titleOf = new Map(smartList.filter(Boolean).map((sc) => [String(sc.id), plainTitle(sc.title)]));
  const unplaced = annotations
    .filter((a) => !annState.placed.has(a.id))
    .map((a) => ({ quote: String(a.quote || ''), note: String(a.note || ''), chapterTitle: titleOf.get(String(a.smartChapterId)) || '' }));

  return {
    book,
    lens,
    sources,
    stats: {
      lensPages: lens.length,
      sourcePages: sources.length,
      sourcedSentences: sourced,
      unsourcedSentences: unsourced,
      yourParagraphs: yours,
      ...(editedWords ? { editedParagraphs: editedWords } : {}),
      ...(withAnnotations ? { highlights: annState.placed.size, notes: noteCount, unplaced: unplaced.length } : {}),
      ...(opts.distilled === true ? { distilledChapters: lens.filter((c) => c.distilled).length } : {}),
    },
    ...(withAnnotations ? { unplaced } : {}),
  };
}

/** Why a chapter's text is not a compression (the Reader's fallback notice), or null. */
function fallbackNotice(chapter) {
  if (!chapter.fellBack) return null;
  return chapter.duplicate
    ? 'Fallback text: the model could not write distinct text for this chapter, so this repeats an extract of the source.'
    : 'Structured extract: no model was available, so this chapter was extracted from the source, not compressed.';
}

module.exports = {
  buildLensModel,
  fallbackNotice,
  inlineSpans,
  plainMathSpans,
  lensSentences,
  sourceBlocks,
  nestLists,
  plainText,
  anchorFor,
};
