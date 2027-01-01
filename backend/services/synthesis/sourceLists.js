'use strict';

/**
 * The lists a source makes: its writer collected and sorted them, so they belong in the Lens
 * Reading, complete and in their order (user decision 2026-12-27).
 *
 * Found in code, never by the model: lines with a bullet or a number, numbering inside a sentence
 * ("1) …; 2) …"), "First, … Second, …", and "three kinds: a, b and c" when the count agrees.
 * Notes, references, contents pages and exercises are lists of another sort and are left out.
 */

const F = require('./fidelity');

const MARK = /^\s*(?:([•‣◦▪●⁃*+-])|\(?(\d{1,2}|[a-z])[.)])\s+(?=\S)/;
const NOT_CONTENT = /\b(?:endnotes?|footnotes?|references|bibliography|works cited|further reading|(?:table of )?contents|index|acknowledge?ments)\b/i;
const CITATION = /https?:\/\/|\bdoi\b|\baccessed\b|\bibid\b|\bet al\.,? \(?\d{4}|\bpp?\. ?\d|\bvol\. ?\d|\bno\. ?\d+ \(|\bpress, \d{4}|\bU\.S\.C\.|\bFed\. Reg\./i;
const COUNTS = { two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10 };
const ORDINALS = ['first', 'second', 'third', 'fourth', 'fifth', 'sixth', 'seventh'];
const EXERCISE = /^(?:exercise|problem|worked solution|solution|answer|question)\b/i;
const SECTION = /^\[Section:\s*([^\]]*)\]\s*/;

const textOf = (c) => String(c.textContent || c.text_content || c.content || '');
const words = (s) => s.split(/\s+/).filter(Boolean);
const oneLine = (s) => F.readable(s).replace(/\s+/g, ' ').trim();

/** What an item is about: its bold beginning, else its first sentence, shortened. */
function labelOf(raw) {
  const bold = /^\*\*([^*]{2,140}?)\*\*/.exec(raw.trim());
  const lead = bold ? oneLine(bold[1]).replace(/[:.]+$/, '') : '';
  if (lead && !/^(?:note|example|worked solution|answer|question)$/i.test(lead)) return lead;
  const first = oneLine(F.sentencesOf(raw)[0] || raw).replace(/[;,.]+$/, '');
  return F.clip(first, 160);
}

const item = (raw, source) => ({ label: labelOf(raw), text: oneLine(raw), source });

/** The end of what stands before a list: the sentence that says what it is a list of. */
function leadIn(before) {
  const last = before.replace(SECTION, '').trim().split(/\n\s*\n/).pop() || '';
  const sentence = F.sentencesOf(last).pop() || '';
  return MARK.test(sentence) ? '' : F.clip(oneLine(sentence), 220);
}

/** Lists set as lines. An unfinished one may go on in the next passage. */
function lineLists(text, source) {
  const lists = [];
  let open = null;
  let before = '';
  let blank = false;
  for (const line of text.split('\n')) {
    if (!line.trim()) { blank = true; continue; }
    const m = MARK.exec(line);
    // "*Felis catus* is" and "- 5" are not bullets with text.
    const kind = m && (m[1] ? 'bullet' : /\d/.test(m[2]) ? 'number' : 'letter');
    if (kind && /[\p{L}\p{N}$"“(*[]/u.test(line.slice(m[0].length))) {
      const body = line.slice(m[0].length);
      if (!open || open.kind !== kind) {
        open = { kind, lead: open ? '' : leadIn(before), first: m[2] || null, atStart: !before.replace(SECTION, '').trim(), raw: [] };
        lists.push(open);
      }
      open.raw.push(body);
    } else if (open && !blank) {
      open.raw[open.raw.length - 1] += ` ${line.trim()}`;
    } else {
      if (open) open.closed = true;
      open = null;
      before += `${blank ? '\n\n' : '\n'}${line}`;
    }
    blank = false;
  }
  return lists.map((l) => ({ kind: l.kind, lead: l.lead, first: l.first, atStart: l.atStart, atEnd: !l.closed, items: l.raw.map((r) => item(r, source)) }));
}

/** Lists inside a paragraph. */
function runInLists(text, source) {
  const out = [];
  for (const para of text.replace(SECTION, '').split(/\n\s*\n/)) {
    if (MARK.test(para) || para.trim().startsWith('|')) continue;
    // 1) … 2) …   (a) … (b) …
    const marks = [...para.matchAll(/(?:^|[\s:;,])\(?(\d|[a-h])\)\s+/g)];
    const run = [];
    for (const m of marks) {
      const n = /\d/.test(m[1]) ? Number(m[1]) : m[1].charCodeAt(0) - 96;
      if (n === run.length + 1) run.push(m);
      else if (n === 1 && run.length < 2) run.splice(0, run.length, m);
    }
    if (run.length >= 2) {
      const pieces = run.map((m, i) => {
        const piece = para.slice(m.index + m[0].length, run[i + 1]?.index ?? para.length);
        return i < run.length - 1 ? piece.replace(/[;,.]?\s*(?:and|or)?\s*$/, '') : (F.sentencesOf(piece)[0] || piece);
      });
      if (pieces.every((p) => p.trim().length > 2 && words(p).length <= 80)) {
        out.push({ kind: 'number', lead: leadIn(para.slice(0, run[0].index + 1)), items: pieces.map((p) => item(p, source)) });
        continue;
      }
    }
    const sentences = F.sentencesOf(para);
    // First, … Second, … Third, …
    const steps = [];
    for (const s of sentences) {
      if (new RegExp(`^(?:The )?${ORDINALS[steps.length]}(?:ly)?\\b`, 'i').test(s)) steps.push(s);
    }
    if (steps.length >= 3 || (steps.length === 2 && steps.every((s) => /^\w+,/.test(s)))) {
      out.push({ kind: 'number', lead: leadIn(para.slice(0, para.indexOf(steps[0]))), items: steps.map((s) => item(s.replace(/^\w+,\s*/, ''), source)) });
      continue;
    }
    // three kinds: a, b and c
    for (const s of sentences) {
      const m = /\b(two|three|four|five|six|seven|eight|nine|ten|[2-9])\s+(?:[\p{L}-]+\s+){0,4}[\p{L}-]+[^:.;]{0,60}[:—]\s*(.{8,400})$/iu.exec(oneLine(s));
      if (!m) continue;
      const count = COUNTS[m[1].toLowerCase()] || Number(m[1]);
      const sep = m[2].includes(';') ? /\s*;\s*(?:and\s+|or\s+)?/ : /\s*,\s*(?:and\s+|or\s+)?|\s+and\s+/;
      const parts = m[2].replace(/[.!?]["”]?$/, '').split(sep).filter((p) => p.trim());
      if (parts.length === count && parts.every((p) => words(p).length <= 25)) {
        out.push({ kind: 'bullet', lead: F.clip(oneLine(s), 220), items: parts.map((p) => item(p, source)) });
      }
    }
  }
  return out;
}

const joins = (a, b) => a.kind === b.kind && a.atEnd && b.atStart && a.nextSource === b.items[0].source
  && (a.kind === 'bullet' || (b.first !== null && b.first !== '1' && b.first !== 'a'));

/**
 * @param {Array<object>} chunks the passages of a chapter, in order
 * @returns {Array<{kind: 'bullet'|'number'|'letter', lead: string, items: Array<{label: string, text: string, source: number}>}>}
 *   `source` is the passage's number, as in [Source N]
 */
function sourceLists(chunks) {
  const found = [];
  let notes = false;
  chunks.forEach((c, i) => {
    const text = textOf(c);
    const section = SECTION.exec(text)?.[1] ?? null;
    if (section !== null) notes = NOT_CONTENT.test(section);
    if (notes || NOT_CONTENT.test(c.section_heading || c.sectionHeading || '') || (c.contentType || c.content_type) === 'table') return;
    const lists = lineLists(text, i + 1);
    for (const l of lists) {
      const last = found[found.length - 1];
      if (last && l === lists[0] && joins(last, l)) {
        last.items.push(...l.items);
        last.atEnd = l.atEnd;
        last.nextSource = i + 2;
        continue;
      }
      if (l.atStart && !l.lead && i > 0) l.lead = leadIn(textOf(chunks[i - 1]));
      found.push({ ...l, nextSource: i + 2 });
    }
    found.push(...runInLists(text, i + 1));
  });
  return found
    .map(({ kind, lead, items }) => ({ kind, lead, items: items.filter((x) => x.label) }))
    .filter((l) => l.items.length >= 2 && !l.items.some((x) => EXERCISE.test(x.label)) && l.items.filter((x) => CITATION.test(x.text)).length <= l.items.length / 3);
}

/** The part of the writing prompt that names every list and item; '' without lists. */
function listsForPrompt(lists) {
  if (lists.length === 0) return '';
  return `LISTS. The source collects these on purpose. Each belongs in the compressed text, complete and in this order:\n${lists.map((l, n) => {
    const head = `List ${n + 1}${l.kind === 'bullet' ? '' : ' (numbered)'}${l.lead ? `, introduced by "${l.lead}"` : ''}, ${l.items.length} items:`;
    return `${head}\n${l.items.map((x) => `  - ${x.label} [Source ${x.source}]`).join('\n')}`;
  }).join('\n')}`;
}

/** Whether the text has a list's item: its name, or most of its words close together. */
function hasItem(pieces, x) {
  const want = [...F.contentWords(x.label)];
  if (want.length < 3) return pieces.some((p) => F.hasTerm(p.text, x.label)) || (want.length > 0 && pieces.some((p) => want.every((w) => p.words.has(w))));
  return pieces.some((p, i) => {
    const near = pieces[i + 1];
    const hits = want.filter((w) => p.words.has(w)).length;
    return hits >= want.length * 0.5 || want.filter((w) => p.words.has(w) || near?.words.has(w)).length >= want.length * 0.7;
  });
}

/** The items the text leaves out, in the source's order. */
function missingItems(text, lists) {
  const pieces = String(text).split('\n').flatMap((line) => F.sentencesOf(line)).map((t) => ({ text: t, words: F.contentWords(t) }));
  return lists.flatMap((l) => l.items.filter((x) => !hasItem(pieces, x)).map((x) => ({ ...x, lead: l.lead })));
}

const same = (s) => F.plain(s).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

/**
 * Items written as paragraphs of their own ("Arginine: Cats …") become the lines of a list: two or
 * more paragraphs in a row that each begin with the name of an item of the same list.
 */
function itemsAsLines(text, lists) {
  const paras = String(text).split(/\n[ \t]*\n/);
  const listOf = paras.map((p) => {
    const head = /^\s*(?:\*\*)?([^\n:*]{2,160}?)(?:\*\*\s*:|:\s*\*\*|:)\s+\S/.exec(p);
    if (!head || p.trim().includes('\n')) return null;
    return lists.find((l) => l.items.some((x) => same(x.label) === same(head[1]))) || null;
  });
  return paras.map((p, i) => {
    if (!listOf[i] || (listOf[i] !== listOf[i - 1] && listOf[i] !== listOf[i + 1])) return p;
    return `- ${p.trim()}`;
  }).join('\n\n');
}

const LIST_LINE = /^\s*(?:([-*+•])|(\d{1,2})[.)])\s+\S/;

const TAGS = /\s*\[Sources?\s[^\]]*\]/gi;
// Tables, code, displayed formulas, quotes and headings have lines of their own kind.
const OTHER_LINES = /^\s*(?:\||```|\$\$|>|#|\\\[)|\$\$\s*$/;
const isLead = (line) => /:\**\s*$/.test(line.replace(TAGS, ''));
/** "Mystacial vibrissae: 24 stiff whiskers …" */
const LABELLED = /^\s*(?:\*\*)?[^\s:.][^:.]{0,80}:(?:\*\*)?\s+\S/;
const ARGUES = /^\s*(?:for example|for instance|thus|therefore|hence|here|where|so|this|these|it|then|as a result|because)\b/i;
const endsSentence = (line) => /[.!?…]["”’)*\]]*\s*$/.test(line.replace(TAGS, ''));

/**
 * A list written without marks, one item a line, gets its marks: the lines would otherwise run
 * together in one paragraph ("0: 0000 1: 0001 …"). Left as they are: prose broken into lines (a
 * line goes on in the next), whole paragraphs with no empty line between them, and a heading with
 * its text.
 */
function markLists(text) {
  return String(text).split(/\n[ \t]*\n/).map((para) => {
    const lines = para.split('\n').filter((l) => l.trim());
    if (lines.length < 2 || lines.some((l) => LIST_LINE.test(l) || OTHER_LINES.test(l))) return para;
    const rest = lines.slice(1);
    // The first line may introduce the list without a colon: "It has two parts." and then the parts.
    const led = isLead(lines[0]) || (rest.length > 1 && endsSentence(lines[0]) && !LABELLED.test(lines[0])
      && (!rest.some(endsSentence) || rest.every((l) => LABELLED.test(l))));
    const items = (led ? rest : lines).filter((l) => !isLead(l));
    // Two items in a row, or it is one formula or remark after a colon; and an argument is no list.
    if (!lines.some((l, i) => i > (led ? 1 : 0) && !isLead(l) && !isLead(lines[i - 1])) || items.some((l) => ARGUES.test(l))) return para;
    if (!led) {
      const sentences = items.filter(endsSentence).length;
      const labelled = items.filter((l) => LABELLED.test(l)).length;
      // Prose: a line stops in the middle of a sentence, and the next goes on in lower case.
      if (lines.some((l, i) => i > 0 && !isLead(lines[i - 1]) && !endsSentence(lines[i - 1]) && /^\s*\p{Ll}{2,}/u.test(l))) return para;
      // A heading and its text.
      if (sentences > 0 && !endsSentence(items[0]) && sentences >= items.length - 1) return para;
      // Whole paragraphs, or the steps of a calculation.
      if (sentences === items.length && labelled < items.length
        && (items.some((l) => words(l).length > 30) || items.filter((l) => l.includes('$')).length > items.length / 2)) return para;
    }
    return lines.map((l, i) => (isLead(l) || (led && i === 0) ? `\n${l.trim()}\n` : `- ${l.trim()}`)).join('\n').replace(/\n{3,}/g, '\n\n').trim();
  }).join('\n\n');
}

/**
 * Every list of a written text stands alone: an empty line before and after it, none inside, and
 * one kind of mark. Then a list is one paragraph of the text and one block (aiNormalizer).
 */
function separateLists(text) {
  const out = [];
  let last = null; // kind of the last line that has text: 'bullet', 'number' or null
  let blank = false;
  let n = 0;
  for (const line of String(text).split('\n')) {
    if (!line.trim()) { blank = true; continue; }
    const m = LIST_LINE.exec(line);
    const kind = m ? (m[1] ? 'bullet' : 'number') : null;
    const goesOn = kind !== null && kind === last && !(kind === 'number' && Number(m[2]) === 1);
    if (out.length > 0 && !goesOn && (blank || kind !== null || last !== null)) out.push('');
    n = goesOn ? n + 1 : 1;
    out.push(kind ? line.trim().replace(/^(?:[-*+•]|\d{1,2}[.)])\s+/, kind === 'bullet' ? '- ' : `${n}. `) : line);
    last = kind;
    blank = false;
  }
  return withoutRepeatedLead(out.join('\n'));
}

/** The sentence before a list written twice, at the end of a paragraph and again on its own: once is enough. */
function withoutRepeatedLead(text) {
  const bare = (s) => same(s.replace(/\[Sources?[^\]]*\]/gi, ''));
  const paras = text.split('\n\n');
  return paras.filter((p, i) => {
    if (i === 0 || !LIST_LINE.test(paras[i + 1] || '') || LIST_LINE.test(p) || p.includes('\n')) return true;
    const lead = bare(p);
    return lead.length < 12 || !(bare(paras[i - 1]) === lead || bare(paras[i - 1]).endsWith(` ${lead}`));
  }).join('\n\n');
}

module.exports = { sourceLists, listsForPrompt, missingItems, itemsAsLines, markLists, separateLists };
