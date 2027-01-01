'use strict';

const F = require('./fidelity');

/**
 * Compares the figures of a written sentence with the source's own tables. No model.
 *
 * A model accepts "AES-128 uses Nk=128" because 128 stands in the row of AES-128, under "Key length
 * (in bits)"; measured with gemma4:12b (2026-12-25), one question per figure did not help. Here the
 * figure is looked up under the column the sentence names. A finding needs all of this, and any
 * doubt means no finding:
 *
 *   - the sentence names one row and one column of one table, in words only that row and column have;
 *   - the figure stands directly beside one of the two names ("Nk=128", "a recall of 0.71"), and the
 *     other is the only one, or the last one named before it, with no comparison in between;
 *   - the cell holds a value, not prose, and the figure is not that value rounded or in another unit;
 *   - no other table and no sentence of the source gives the figure for the same two names.
 */

const CELL = /(?<!\\)\|/;
const ruleRow = (line) => /^\|(?:\s*:?-{2,}:?\s*\|)+\s*$/.test(line);
const cellsOf = (line) => line.trim().replace(/^\|/, '').replace(/\|$/, '').split(CELL).map((c) => c.trim());

/** Tables of a passage, as the preprocessor writes them: a heading row, a rule, rows. */
function tablesIn(text) {
  const lines = String(text || '').split('\n');
  const out = [];
  for (let i = 1; i < lines.length; i++) {
    if (!ruleRow(lines[i].trim()) || !lines[i - 1].trim().startsWith('|')) continue;
    const headers = cellsOf(lines[i - 1]);
    const rows = [];
    let j = i + 1;
    for (; j < lines.length && lines[j].trim().startsWith('|'); j++) {
      const cells = cellsOf(lines[j]);
      if (cells.length === headers.length) rows.push(cells);
    }
    if (headers.length > 1 && rows.length > 0) out.push({ headers, rows });
    i = j;
  }
  return out;
}

/** Comparable text: words, numbers and signs, one space between them; case kept. */
const flat = (t) => F.plain(F.readable(t)).replace(/[“”"'’]/g, '').replace(/\s+/g, ' ').trim();
const SYMBOL = /^(?=.*[A-Z])[A-Za-z][A-Za-z0-9]{0,3}$/;
const FIGURE = String.raw`(?<![A-Za-z]-?|[\d.])\d[\d,]*(?:\.\d+)?`;
const escapeRe = (t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** The names a heading or row label may go by: whole, without its parentheses, and its symbol. */
function namesOf(label) {
  const whole = flat(label).replace(/^\d{1,2}\.\s+/, '').replace(/[:*†‡]+$/, '').trim();
  const bare = whole.replace(/\s*[([][^)\]]*[)\]]/g, '').trim();
  const names = new Set([whole, bare]);
  const words = bare.split(' ');
  if (words.length > 1) {
    const last = words.at(-1);
    if (SYMBOL.test(last) && /[a-z]/.test(words.slice(0, -1).join('')) && !/^[A-Z][a-z]{2,}$/.test(last)) {
      names.add(last);
      names.add(words.slice(0, -1).join(' '));
    }
  }
  for (const m of whole.matchAll(/[([]([^)\]]*)[)\]]/g)) if (SYMBOL.test(m[1])) names.add(m[1]);
  return [...names].filter((n) => (/^(?:1[6-9]|20)\d\d$/.test(n) || (n.length > 1 && /\p{L}/u.test(n))));
}

/** Labels with the names only they have. */
function uniqueNames(labels) {
  const lists = labels.map(namesOf);
  const count = new Map();
  for (const l of lists) for (const n of new Set(l.map((x) => x.toLowerCase()))) count.set(n, (count.get(n) || 0) + 1);
  return labels.map((label, i) => ({ label: flat(label), names: lists[i].filter((n) => count.get(n.toLowerCase()) === 1) }));
}

/** Where a sentence names each label; the longest name wins ("Recall at 5" is not "Recall"). */
function mentions(sentence, labels) {
  const found = [];
  labels.forEach((l, index) => {
    for (const n of l.names) {
      // Symbols keep their case: "Nr" is not "nr". A name in words may be a plural.
      const re = new RegExp(`(?<![\\p{L}\\p{N}_-])${escapeRe(n)}${SYMBOL.test(n) ? '' : 's?'}(?![\\p{L}\\p{N}_]|-\\p{L})`, SYMBOL.test(n) ? 'gu' : 'giu');
      for (const m of sentence.matchAll(re)) found.push({ index, start: m.index, end: m.index + m[0].length });
    }
  });
  return found
    .filter((a) => !found.some((b) => b !== a && b.start <= a.start && b.end >= a.end && b.end - b.start > a.end - a.start))
    .filter((a, i, all) => all.findIndex((b) => b.start === a.start && b.end === a.end && b.index === a.index) === i)
    .sort((a, b) => a.start - b.start);
}

/** The numbers of a cell that is a value; null for prose, ranges and empty cells. */
function cellValues(cell) {
  const t = flat(cell);
  const numbers = F.figuresIn(t).map((f) => f.value);
  if (numbers.length === 0 || numbers.length > 2) return null;
  if (/\d\s*(?:-|to|\/)\s*\d/.test(t) || (t.replace(/\([^)]*\)/g, '').match(/\p{L}/gu) || []).length > 12) return null;
  return numbers;
}

/** The figure as stated could be this value: rounded, a percentage of it, or in thousands or millions. */
function sameValue(value, written) {
  const stated = Number(written.replace(/,/g, ''));
  const decimals = (/\.(\d+)/.exec(written)?.[1] || '').length;
  const zeros = decimals === 0 && stated !== 0 ? /0*$/.exec(written.replace(/,/g, ''))[0].length : 0;
  // Rounded to its last decimal, or "30" for 28.5: its trailing zeros may be rounding too.
  const within = (decimals ? 10 ** -decimals : 10 ** zeros) / 2;
  if (value === 0 || stated === 0) return value === stated;
  return [1, 1e3, 1e6, 1e9, 1e-3, 1e-6, 1e-9, 100, 0.01]
    .some((unit) => Math.abs(value * unit - stated) <= within * (1 + 1e-9));
}

/** Words between a figure and the row or column it is said of that make the tie a guess. */
const COMPARES = /\b(?:while|whereas|but|than|versus|vs|compared|unlike|against|from|respectively|others?|both|each|all|except|not|instead|beats?|outperforms?|exceeds?|above|below|over|beyond|like|relative)\b/i;
/** "Compared with X, a recall of 1.0": said of something else than X. */
const COMPARED_WITH = /\b(?:compared|unlike|like|than|versus|vs|against|from|over|beyond|above|below|except|without|not|relative|beats?|outperforms?|exceeds?|replac\w+|instead of)\b[.,]?\s*(?:with|to|for|of|in)?\s*(?:the|a|an|its)?\s*$/i;
const LINK_BEFORE = /^\s*(?:\([^()]*\)\s*)?(?:[=:≈]|\b(?:of|is|was|are|were|at|equals|reaches|reached)\b(?:\s+(?:about|roughly|only|just|approximately|nearly|exactly))?)?\s*[$€£+-]?\s*$/i;
const LINK_AFTER = /^\s*(?:%|percent)?\s*$/i;

/** "… $36.9 billion in 2022", "… 0.95 for the clean one": the other name follows. */
const NAMED_NEXT = /^\s*(?:%|percent|thousand|million|billion|trillion)?\s*(?:for|in|on|with|of|at)\s+(?:the\s+)?$/i;
/** "3 to 5" and "7-9" are ranges, "4 or 6" a choice, "[7]" a reference. */
const RANGE_BEFORE = /(?:\d\s*%?\s*(?:-|to|and|or|\/)|\[)\s*[$€£]?$/;
const RANGE_AFTER = /^\s*%?\s*(?:(?:-|to|and|or|\/)\s*[$€£]?\d|\])/;

/**
 * Figures standing directly beside a name, each with the other name it belongs to.
 * @returns {Array<{near: number, far: number, written: string}>}
 */
function ties(sentence, nearNames, farNames) {
  const figures = [...sentence.matchAll(new RegExp(FIGURE, 'g'))]
    .map((m) => ({ written: m[0].replace(/,$/, ''), start: m.index, end: m.index + m[0].replace(/,$/, '').length }))
    .filter((f) => ![...nearNames, ...farNames].some((n) => n.start <= f.start && n.end >= f.end));
  const out = [];
  const distinct = new Set(farNames.map((f) => f.index));
  for (const fig of figures) {
    if (RANGE_BEFORE.test(sentence.slice(0, fig.start)) || RANGE_AFTER.test(sentence.slice(fig.end))) continue;
    const before = nearNames.filter((n) => n.end <= fig.start && LINK_BEFORE.test(sentence.slice(n.end, fig.start))).at(-1);
    const after = nearNames.find((n) => n.start >= fig.end && LINK_AFTER.test(sentence.slice(fig.end, n.start))
      && !figures.some((g) => g.start >= n.end && LINK_BEFORE.test(sentence.slice(n.end, g.start))));
    const near = before || after;
    if (!near || (before && after && before.index !== after.index)) continue;
    const previous = farNames.filter((n) => n.end <= Math.min(fig.start, near.start)).at(-1);
    let far = null;
    if (previous) {
      const between = sentence.slice(previous.end, Math.min(fig.start, near.start));
      const earlier = farNames.filter((n) => n.end <= previous.start && n.index !== previous.index).at(-1);
      // "AES-128 and AES-192 use Nk=4": the figure is said of both.
      const listed = earlier && /^\s*(?:,|and|or|&|\/|\s)+\s*$/.test(sentence.slice(earlier.end, previous.start));
      const next = farNames.find((n) => n.start >= fig.end && n.index !== previous.index);
      const joined = next && NAMED_NEXT.test(sentence.slice(Math.max(fig.end, near.end), next.start));
      const compared = COMPARED_WITH.test(sentence.slice(0, previous.start));
      if (!COMPARES.test(between) && !compared && !listed && !joined) far = previous;
    } else if (distinct.size === 1) {
      const only = farNames.find((n) => n.start >= Math.max(fig.end, near.end));
      if (only && NAMED_NEXT.test(sentence.slice(Math.max(fig.end, near.end), only.start))) far = only;
    }
    if (far) out.push({ near: near.index, far: far.index, written: fig.written });
  }
  // Two figures for the same two names: one of them is of something this table does not name.
  return out.filter((t) => out.filter((u) => u.near === t.near && u.far === t.far).length === 1);
}

/** Tables and sentences of a chapter's passages, read once. */
function readTables(texts) {
  const tables = texts.flatMap(tablesIn).map(({ headers, rows }) => ({
    rows,
    columnNames: uniqueNames(headers.slice(1)),
    rowNames: uniqueNames(rows.map((r) => r[0])),
  }));
  const prose = tables.length === 0 ? [] : texts.flatMap((t) => F.sentencesOf(String(t || '').replace(/^\s*\|.*$/gm, ''))).map(flat);
  return { tables, prose };
}

/**
 * The first figure of a sentence that differs from the cell of the row and column it is said of.
 * @param {string} sentence
 * @param {{tables: object[], prose: string[]}} source from `readTables`
 * @returns {{written: string, row: string, column: string, value: string}|null}
 */
function tableMismatch(sentence, source) {
  if (source.tables.length === 0) return null;
  const s = flat(sentence);
  const all = [];
  for (const table of source.tables) {
    const cols = mentions(s, table.columnNames);
    const rows = mentions(s, table.rowNames);
    if (cols.length === 0 || rows.length === 0) continue;
    const found = [
      ...ties(s, cols, rows).map((t) => ({ column: t.near, row: t.far, written: t.written })),
      ...ties(s, rows, cols).map((t) => ({ column: t.far, row: t.near, written: t.written })),
    ];
    for (const t of found) {
      const cell = table.rows[t.row][t.column + 1];
      const values = cellValues(cell);
      if (!values) continue;
      all.push({ ...t, table, cell, same: values.some((v) => sameValue(v, t.written)) });
    }
  }
  for (const t of all) {
    if (t.same || all.some((u) => u.same && u.written === t.written)) continue;
    const row = t.table.rowNames[t.row];
    const column = t.table.columnNames[t.column];
    const stated = Number(t.written.replace(/,/g, ''));
    const saidInText = source.prose.some((p) => F.numbersIn(p).has(stated) && mentions(p, [row]).length > 0 && mentions(p, [column]).length > 0);
    if (!saidInText) return { written: t.written, row: row.label, column: column.label, value: flat(t.cell) };
  }
  return null;
}

module.exports = { tablesIn, readTables, tableMismatch };
