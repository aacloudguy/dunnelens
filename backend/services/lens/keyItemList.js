'use strict';
/**
 * "Key terms and figures" under a Lens chapter: what the original marks as important, each in the
 * original's own sentence, and which of them the chapter's text does not have. Read-only, no model.
 *
 * Whether the chapter has one is a lookup of words and numbers. It can miss a term said another
 * way, and a number used for something else counts as there, so only "not found" is ever claimed.
 *
 * The items are those of the writing checklist (synthesis/fidelity.js), except the names of a
 * table's rows and a figure given twice, which read badly as a list.
 */
const { getDatabase } = require('../../db/database');
const smartChapterRepository = require('../../repositories/smartChapterRepository');
const { plannedChunkIds } = require('./sourceCoverage');
const { contentText } = require('../synthesis/sourceNotes');
const { keyItems, leftOut, sentencesOf, hasTerm, numbersIn, plain } = require('../synthesis/fidelity');

/** A full stop after one of these does not end a sentence. */
const SHORT_FORM = /(?:^|[\s(])(?:al|approx|cf|Dr|e\.g|Fig|i\.e|Mr|Mrs|Ms|No|Prof|St|vs)\.$/;

/** Links as the words they show: cut apart, their addresses would stand in the quotes. */
const withoutLinks = (text) => String(text || '')
  .replace(/!\[[^\]]*\]\((?:[^()]|\([^()]*\))*\)/g, ' ')
  .replace(/\[([^\]\n]*)\]\((?:https?:|mailto:|#|\/)(?:[^()\s]|\([^()\s]*\))*(?:\s+"[^"\n]*")?\)/g, '$1');

const isTableRow = (sentence) => sentence.startsWith('|');
const cellsOf = (row) => row.replace(/^\||\|$/g, '').split('|').map((c) => c.trim());

/** The splitter stopped inside a sentence: at "et al.", or where the PDF ended a line. */
function brokenBetween(before, after) {
  if (isTableRow(before) || isTableRow(after)) return false;
  if (SHORT_FORM.test(before)) return true;
  return !/[.!?:;]["”’)*\d\s]*$/.test(before) && /^\p{Ll}(?!\s+\p{Lu})/u.test(after);
}

/** The whole sentence. One that began in another passage starts with an ellipsis. */
function wholeSentence(sentences, sentence) {
  let from = sentences.indexOf(sentence);
  if (from < 0) return sentence;
  let to = from;
  while (from > 0 && brokenBetween(sentences[from - 1], sentences[from])) from--;
  while (to < sentences.length - 1 && brokenBetween(sentences[to], sentences[to + 1])) to++;
  const whole = sentences.slice(from, to + 1).join(' ');
  return from === 0 && /^\p{Ll}(?!\s+\p{Lu})/u.test(whole) ? `… ${whole}` : whole;
}

/** What is quoted: a list mark is not part of the sentence ("l" is a PDF's bullet), and a table row is its cells. */
const quoted = (sentence) => (isTableRow(sentence) ? cellsOf(sentence).filter(Boolean).join(' · ')
  : sentence.replace(/^(?:[•*-]|\d+[.)]|l(?=\s+\p{Lu}))\s+/u, ''));

/** "225 to 250 milliseconds" and "225-250 ms" are one figure. */
function figureKey(text) {
  const t = plain(text).toLowerCase();
  const unit = (/\d\s*-?\s*([a-z%°]+)[^\d]*$/.exec(t) || [])[1] || '';
  const short = { milliseconds: 'ms', millisecond: 'ms', percent: '%', kilometers: 'km', kilometer: 'km', kilograms: 'kg', kilogram: 'kg' };
  return `${[...numbersIn(text)].join(' ')}|${(short[unit] || unit).replace(/(?<=..)s$/, '')}`;
}

/**
 * @param {Array<{id: string, text: string}>} passages in reading order
 * @param {string} written the Lens chapter's text
 * @returns {{terms: object[], figures: object[]}} each { text, chunkId, quote, found }
 */
function listKeyItems(passages, written) {
  const chunks = passages.map((p) => ({ id: p.id, textContent: withoutLinks(p.text) }));
  const sentences = new Map(chunks.map((c) => [c.id, sentencesOf(c.textContent)]));
  const items = keyItems(chunks);
  const prose = chunks.flatMap((c) => sentences.get(c.id).filter((s) => !isTableRow(s)).map((sentence) => ({ chunkId: c.id, sentence })));

  const terms = items.terms.flatMap((t) => {
    if (!isTableRow(t.sentence)) return [t];
    const inText = prose.find((s) => hasTerm(s.sentence, t.text));
    if (inText) return [{ ...t, ...inText }];
    // The name of a row says what is compared; in a table of two columns it is the term explained.
    const cells = cellsOf(t.sentence);
    return cells.length > 2 && hasTerm(cells[0], t.text) ? [] : [t];
  });

  const marked = new Set(items.figures.filter((f) => f.marked).map((f) => figureKey(f.text)));
  const seen = new Set();
  const figures = items.figures.filter((f) => {
    const key = figureKey(f.text);
    if (seen.has(key) || (!f.marked && marked.has(key))) return false;
    seen.add(key);
    return true;
  });

  const missing = leftOut(written, { terms, figures });
  const shown = (list, absent) => list.map((item) => ({
    text: item.text,
    chunkId: item.chunkId,
    quote: quoted(wholeSentence(sentences.get(item.chunkId), item.sentence)),
    found: !absent.includes(item),
  }));
  return { terms: shown(terms, missing.terms), figures: shown(figures, missing.figures) };
}

/** The list for a stored Lens chapter as it reads now, the reader's edits included; null when there is no such chapter. */
function getKeyItems(smartChapterId) {
  const smart = smartChapterRepository.getById(smartChapterId);
  if (!smart) return null;
  const written = String(smart.content || '');
  if (!written.trim()) return { available: true, terms: [], figures: [] };
  const passages = getDatabase().prepare(`
    SELECT sc.id, sc.text_content AS text, sc.section_heading FROM semantic_chunks sc
    LEFT JOIN chapters c ON c.id = sc.chapter_id
    WHERE sc.id IN (SELECT value FROM json_each(?)) ORDER BY COALESCE(c.number, 0), sc.sequence
  `).all(JSON.stringify(plannedChunkIds(smart)));
  // Only what is content in them: a term or figure of a note that cites is none of the chapter's.
  const content = passages.map((p) => ({ ...p, text: contentText({ textContent: p.text, section_heading: p.section_heading }) }));
  return { available: true, ...listKeyItems(content, written) };
}

module.exports = { getKeyItems, listKeyItems };
