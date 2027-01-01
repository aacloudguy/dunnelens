'use strict';
/**
 * A book's glossary: the abbreviations it spells out and then keeps using. Read-only, no model.
 *
 * The import stores the whole book before the first chapter is written, so this is worked out
 * from the stored text whenever it is asked for, and is the same for every chapter.
 */
const { getDatabase } = require('../../db/database');
const { readable } = require('../synthesis/fidelity');

/** An abbreviation used this often or less is not listed. */
const MIN_USES_OVER = 4;

const JOINING = new Set(['a', 'an', 'and', 'at', 'by', 'de', 'for', 'in', 'of', 'on', 'or', 'the', 'to', 'with', '&']);
/** "Office of Nuclear Energy (NE)": the letters leave the office out, the name should not. */
const OFFICE = /(?:^|\s)((?:Office|Department|Bureau|Agency|Administration|Division|Center|Institute|Commission|Council|Committee|Board)\s+(?:of|for|on)(?:\s+the)?)\s*$/iu;

/** "OIDs" is the plural of OID. */
const singular = (abbr) => (/^[A-Z0-9&-]{2,}s$/.test(abbr) ? abbr.slice(0, -1) : abbr);
const isAbbreviation = (t) => /^[A-Za-z][A-Za-z0-9&-]{1,9}$/.test(t) && (t.match(/[A-Z]/g) || []).length >= 2;

/**
 * The words at the end of `before` that the abbreviation stands for, or null.
 * First by the first letters of the words; else letter by letter from the end, the first letter
 * at the start of a word (Schwartz and Hearst, 2003), for "temporomandibular joint (TMJ)".
 * `extra` words more than letters are allowed when brackets already mark where the name ends.
 */
function longForm(before, abbr, extra = 0) {
  const letters = abbr.toLowerCase().replace(/[^a-z0-9]/g, '');
  const text = before.replace(/[\s"“”'’*,]+$/, '');
  // Not past a sentence end, another bracket or a list mark.
  const clause = text.slice(Math.max(...['. ', '; ', ': ', '(', ')', '•', '|', '\n', '? ', '! '].map((c) => {
    const i = text.lastIndexOf(c);
    return i < 0 ? 0 : i + c.length;
  })));
  const words = [...clause.matchAll(/[\p{L}\p{N}&’']+/gu)].map((m) => ({ at: m.index, w: m[0].toLowerCase() }));
  let start = -1;
  let li = 0;
  // "Office of Personnel Management (OPM)" has its O in "Office"; "free on board (FOB)" in "on".
  // "Rapid Eye Movement Sleep (REM)" has one word more at its end.
  for (const [joiningCounts, after] of [[false, 0], [true, 0], [false, 1]]) {
    start = -1;
    li = letters.length - 1;
    for (let i = words.length - 1 - after; i >= 0 && li >= 0; i--) {
      const joining = JOINING.has(words[i].w);
      if (words[i].w[0] === letters[li] && (joiningCounts || !joining)) {
        li--;
        start = words[i].at;
      } else if (!joining) break;
    }
    if (li < 0) break;
  }
  if (li >= 0) {
    start = -1;
    const low = clause.toLowerCase();
    const window = words.slice(-Math.min(letters.length + 5, letters.length * 2));
    const from = window.length ? window[0].at : 0;
    let c = low.length - 1;
    for (li = letters.length - 1; li >= 0; li--, c--) {
      while (c >= from && !(low[c] === letters[li] && (li > 0 || c === 0 || !/[\p{L}\p{N}]/u.test(low[c - 1])))) c--;
      if (c < from) return null;
    }
    start = c + 1;
    // More words than letters: a chance match in a sentence, not a name.
    if (words.filter((w) => w.at >= start && !JOINING.has(w.w)).length > letters.length + extra) return null;
    start -= (/[\d,]+-$/.exec(clause.slice(0, start)) || [''])[0].length; // "3-mercapto-…"
  }
  const name = clause.slice(start).trim().replace(/[’']s$/, '');
  if (name.length <= abbr.length + 2 || name.split(/\s+/).some((w) => w === abbr)) return null;
  const office = OFFICE.exec(clause.slice(0, start));
  return calm((office ? `${office[1]} ${name}` : name).replace(/\s+/g, ' '));
}

/** A name taken from a heading in capitals, in ordinary ones. */
function calm(name) {
  if (/\p{Ll}/u.test(name)) return name;
  return name.toLowerCase().replace(/[\p{L}’']+/gu, (w, i) => (i > 0 && JOINING.has(w) ? w : w[0].toUpperCase() + w.slice(1)));
}

/** Same meaning, written another way: "grapheme-to-phoneme" and "grapheme-phoneme". */
const meaningKey = (name) => name.toLowerCase().split(/[^\p{L}\p{N}]+/u)
  .filter((w) => w && !JOINING.has(w)).map((w) => w.slice(0, 5)).join(' ');

/**
 * @param {Array<{id: string, text: string}>} passages in reading order
 * @returns {Array<{abbr, uses, meanings: Array<{name, chunkId}>}>} alphabetical
 */
function findAbbreviations(passages, { over = MIN_USES_OVER } = {}) {
  const found = new Map();
  const counts = new Map();
  const add = (abbr, name, chunkId) => {
    if (!name) return;
    if (!found.has(abbr)) found.set(abbr, new Map());
    const key = meaningKey(name);
    const all = found.get(abbr);
    // "Nuclear Energy" and "Office of Nuclear Energy" are one meaning, and the fuller name is
    // kept; so are "Clean Air Act" and "Clean Air Act of 1970", and the first is kept.
    const same = [...all.keys()].find((k) => k === key || k.endsWith(` ${key}`) || key.endsWith(` ${k}`)
      || k.startsWith(`${key} `) || key.startsWith(`${k} `) || k.split(' ').sort().join() === key.split(' ').sort().join());
    if (same === undefined) all.set(key, { name, chunkId });
    else if (key.endsWith(` ${same}`)) {
      const first = all.get(same).chunkId;
      all.delete(same);
      all.set(key, { name, chunkId: first });
    }
  };
  for (const { id, text } of passages) {
    // The heading line is DunneLens's own, repeated in every passage of a section.
    const t = readable(String(text || '').replace(/^\[Section:[^\n]*\]\s*/gm, ''));
    for (const m of t.matchAll(/(?<![\p{L}\p{N}])[A-Za-z][A-Za-z0-9&-]{1,9}(?![\p{L}\p{N}])/gu)) {
      if (!isAbbreviation(m[0])) continue;
      const a = singular(m[0]);
      counts.set(a, (counts.get(a) || 0) + 1);
    }
    for (const m of t.matchAll(/\(([A-Za-z][A-Za-z0-9&-]{1,9})(?:[,;][^()]{0,60})?\)/g)) {
      if (isAbbreviation(m[1])) add(singular(m[1]), longForm(t.slice(Math.max(0, m.index - 200), m.index), singular(m[1])), id);
    }
    // The other order: "VWFA (Visual Word Form Area)".
    for (const m of t.matchAll(/(?<![\p{L}\p{N}])([A-Za-z][A-Za-z0-9&-]{1,9}) \(([^()]{6,90})\)/gu)) {
      if (!isAbbreviation(m[1])) continue;
      const inside = m[2].replace(/,[^,]*(?:,\s*)?\b\d{4}[a-z]?\s*$/, '').trim(); // "…, Lundberg & Lee, 2017"
      const name = longForm(inside, singular(m[1]), 1);
      if (name && name.length >= inside.length - 4) add(singular(m[1]), name, id);
    }
  }
  return [...found].map(([abbr, m]) => ({ abbr, uses: counts.get(abbr) || 0, meanings: [...m.values()] }))
    .filter((e) => e.uses > over)
    .sort((a, b) => a.abbr.localeCompare(b.abbr, 'en', { sensitivity: 'base' }));
}

const cache = new Map(); // book id -> { stamp, entries }

/** The entries of a stored book. Kept until its passages change: the count takes a moment in a long book. */
function getGlossary(bookId) {
  const db = getDatabase();
  const { n, last } = db.prepare('SELECT COUNT(*) AS n, MAX(updated_at) AS last FROM semantic_chunks WHERE book_id = ?').get(bookId);
  const stamp = `${n}|${last}`;
  const known = cache.get(bookId);
  if (known?.stamp === stamp) return known.entries;
  const entries = n === 0 ? [] : findAbbreviations(db.prepare(`
    SELECT sc.id, sc.text_content AS text FROM semantic_chunks sc
    LEFT JOIN chapters c ON c.id = sc.chapter_id
    WHERE sc.book_id = ? ORDER BY COALESCE(c.number, 0), sc.sequence
  `).all(bookId));
  if (cache.size >= 8) cache.delete(cache.keys().next().value);
  cache.set(bookId, { stamp, entries });
  return entries;
}

/** The most abbreviations named to the model for one chapter. */
const MAX_IN_PROMPT = 40;

/**
 * For the writing prompt: the full names of the glossary's abbreviations that these passages use,
 * whichever chapter explains them. '' when there are none. They are help, not things to cover:
 * a report names many offices once, and a list of offices is not what the chapter says.
 */
function forPrompt(bookId, chunks) {
  const text = chunks.map((c) => readable(c.textContent || c.text_content || c.content || '')).join('\n');
  const used = new Set((text.match(/(?<![\p{L}\p{N}])[A-Za-z][A-Za-z0-9&-]{1,9}(?![\p{L}\p{N}])/gu) || []).map(singular));
  const entries = getGlossary(bookId).filter((e) => used.has(e.abbr))
    .sort((a, b) => b.uses - a.uses).slice(0, MAX_IN_PROMPT);
  if (entries.length === 0) return '';
  return `ABBREVIATIONS, as this book spells them out. Only if you use one, give its full name the first time. Do not mention one just because it is listed here:\n${entries
    .map((e) => `- ${e.abbr}: ${e.meanings.map((m) => m.name).join('; or, elsewhere in the book, ')}`).join('\n')}`;
}

module.exports = { getGlossary, forPrompt, findAbbreviations, longForm, MIN_USES_OVER };
