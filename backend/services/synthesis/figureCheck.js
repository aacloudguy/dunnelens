'use strict';

/**
 * Checks the figures of a chapter the model has just written, before it is stored.
 *
 * Measured with gemma4:12b (2026-12-22). Asking about a whole chapter at once caught planted
 * errors but also "corrected" a figure the book really prints. One question per statement, where
 * the model must quote the book and the quote is then looked up here, caught 14 of 14 planted
 * errors with no false alarm in 56 right statements. So:
 *
 *   1. a figure no passage contains is a fault, and so is one that differs from the source's table
 *      under the row and column the sentence names (tableFigures.js), without asking the model;
 *   2. every other statement with a figure is asked about, and counts as wrong only when the
 *      quoted words are really in the source;
 *   2b. a statement with three or more figures that is not proven wrong is asked about figure by figure, since
 *      one question for all of them misses swaps. A figure counts as wrong only when a second
 *      question, which shows the statement with that figure left out and does not say what was
 *      there, gives another one. Trial on new sentences (2026-12-25): 50 of 53 wrong ones caught
 *      (40 with step 2 alone), no false alarm in 97 unchanged ones; without the second question 7;
 *   3. a faulty sentence is rewritten once, alone, and the new one must pass both tests;
 *   4. what still fails stays as written and is reported, for the Reader to mark.
 *
 * Never rejects: when the model stops answering or the time is up, the rest is left unchecked.
 */

const { splitIntoSentences } = require('../semantic/provenanceResolver');
const F = require('./fidelity');
const { readTables, tableMismatch } = require('./tableFigures');

const PASSAGES_SHOWN = 3;
const FIGURES_ASKED = { from: 3, to: 12 }; // more than 12 is a list of data, too slow to ask one by one
const TAG = /\s*\[Sources?\s+(?:Sources?|and|&|[\d\s,;–-])+\]/gi;

const norm = (t) => F.plain(t).toLowerCase().replace(/[^\p{L}\p{N}.%]+/gu, ' ').replace(/\.(?=\s|$)/g, '').trim();

/** The sentences of a tagged text, each with its place in it (source tags left out). */
function locateSentences(text) {
  const out = [];
  // A list item is a text of its own, without its mark.
  for (const para of text.matchAll(/(?<=^[ \t]*(?:[-*+•]|\d{1,3}\.)[ \t]+)\S[^\n]*|^(?![ \t]*(?:[-*+•]|\d{1,3}\.)[ \t]+\S)[^\n]+(?:\n(?!\s*\n|[ \t]*(?:[-*+•]|\d{1,3}\.)[ \t]+\S)[^\n]+)*/gm)) {
    let bare = '';
    const at = []; // index in `bare` -> index in the text
    let last = 0;
    const take = (from, to) => {
      for (let i = from; i < to; i++) at.push(para.index + i);
      bare += para[0].slice(from, to);
    };
    for (const m of para[0].matchAll(TAG)) {
      take(last, m.index);
      last = m.index + m[0].length;
    }
    take(last, para[0].length);
    let from = 0;
    for (const s of splitIntoSentences(bare)) {
      const i = bare.indexOf(s, from);
      if (i < 0) continue;
      from = i + s.length;
      out.push({ text: s, start: at[i], end: at[i + s.length - 1] + 1 });
    }
  }
  return out;
}

/** "[7, 8]" after a word is a reference, not a figure; "in [1, 5]" and "[0, 1]" are intervals. */
const REFERENCE_MARK = /(?<=[\p{L}\p{N})”"’*]\s?)(?<!\b(?:in|on|of|from|to|over|range|interval|between|set|is|are|and|or|with|by|at)\s)\[[1-9]\d{0,2}(?:\s*[,–-]\s*[1-9]\d{0,2})*\]/giu;
const withoutReferences = (sentence) => sentence.replace(REFERENCE_MARK, '').replace(/\s+([.,;:])/g, '$1');

/** Numbers worth a question: any in digits, and written-out ones from ten up. */
function statedNumbers(sentence) {
  const t = F.withoutFormulas(withoutReferences(sentence));
  const digits = F.figuresIn(t).map((f) => f.value);
  return { digits, any: digits.length > 0 || [...F.numbersIn(t)].some((v) => v >= 10) };
}

/** The passages that share most with the sentence; the words of `near` count twice. */
function closestPassages(sentence, passages, numbers, near = '') {
  const words = [...F.contentWords(sentence), ...F.contentWords(near)];
  return passages
    .map((p, i) => ({
      p, i,
      score: words.filter((w) => p.words.has(w)).length + 3 * numbers.filter((n) => p.numbers.has(n)).length,
    }))
    .sort((a, b) => b.score - a.score || a.i - b.i)
    .slice(0, PASSAGES_SHOWN)
    .sort((a, b) => a.i - b.i)
    .map(({ p }) => p.text)
    .join('\n\n');
}

const checkPrompt = (source, statement) => `SOURCE:
${source}

STATEMENT: ${statement}

For each figure in the statement: find where the source gives that figure, and compare what it measures, who or what it is about, and the direction. Paraphrase and rounding words ("about", "roughly") are fine; do not judge anything but the figures. Do not correct the source, even if it looks mistaken.
Answer in exactly two lines:
QUOTE: <the source's exact words that decide it>
VERDICT: MATCH or MISMATCH`;

const figurePrompt = (source, statement, figure, near) => `SOURCE:
${source}

STATEMENT: ${statement}

Check one figure of the statement only: ${figure}, marked >><< in "${near}".
First say what the statement ties this figure to: what it measures, and who or what it is about. Then find where the source gives that same measure for that same thing, and compare the figure. The figure appearing in the source for something else is not a match. Paraphrase and rounding words ("about", "roughly") are fine; do not judge the other figures or anything else. Do not correct the source, even if it looks mistaken.
Answer in exactly three lines:
TIED TO: <what the statement says this figure is>
QUOTE: <the source's exact words that decide it>
VERDICT: MATCH or MISMATCH`;

const blankPrompt = (source, blanked) => `SOURCE:
${source}

STATEMENT with one figure left out: ${blanked}

Which figure belongs in the place of ____ according to the source? Go by what the statement says about the missing figure: what it measures or numbers, and who or what it is about. The other figures of the statement may be wrong, so do not rely on them. Copy the figure from the source, even if it looks mistaken. If the source does not give it, write NOT GIVEN.
Answer in exactly two lines:
QUOTE: <the source's exact words that give it>
FIGURE: <the figure alone, or NOT GIVEN>`;

/** Each figure of a sentence, marked in the words around it, and the sentence with it left out. */
function figuresInPlace(sentence) {
  const bare = F.plain(F.withoutFormulas(withoutReferences(sentence)));
  const out = new Map();
  for (const m of bare.matchAll(/(?<![A-Za-z]-?|[\d.])\d[\d,]*(?:\.\d+)?/g)) {
    const written = m[0].replace(/,$/, '');
    const from = Math.max(0, m.index - 60);
    const end = m.index + m[0].length;
    let before = bare.slice(from, m.index);
    let after = bare.slice(end, end + 45);
    if (from > 0) before = before.replace(/^\S*\s/, '');
    if (end + 45 < bare.length) after = after.replace(/\s\S*$/, '');
    const near = `${before}>>${m[0]}<<${after}`.replace(/\s+/g, ' ').trim();
    if (out.has(near)) continue;
    const blanked = `${bare.slice(0, m.index)}____${bare.slice(m.index + written.length)}`.replace(/\s+/g, ' ').trim();
    out.set(near, { written, value: Number(written.replace(/,/g, '')), near, blanked });
  }
  return [...out.values()];
}

/** Is `stated` the source's figure, or that figure rounded to the digits stated? 500 for 502, not 42 for 43.3. */
function sameFigure(inSource, stated) {
  if (inSource === stated) return true;
  if (Number.isInteger(inSource) && inSource >= 1000 && inSource <= 2200) return false; // may be a year
  const digits = String(stated).replace(/^0?\.0*/, '').replace('.', '');
  const kept = Number.isInteger(stated) ? digits.replace(/0+$/, '') : digits;
  return Number(inSource.toPrecision(Math.min(15, Math.max(1, kept.length)))) === stated;
}

const repairPrompt = (source, statement, fault) => `SOURCE:
${source}

SENTENCE: ${statement}

A figure in the sentence does not agree with the source. ${fault}
Rewrite the sentence so that every figure is copied exactly from the source, with its unit, for what the source says it measures. Leave a figure out if the source does not give it. Keep the rest of the sentence and about the same length. Do not correct the source, even if it looks mistaken.
Answer with the one rewritten sentence and nothing else.`;

/**
 * @param {string} text the chapter's body, with its [Source N] tags
 * @param {Array<object>} chunks the passages it was written from
 * @param {(prompt: string, maxTokens: number) => Promise<string>} ask one model call
 * @param {{ maxMs?: number, knownText?: string }} [options] knownText: other words of the book
 *   (its title) whose numbers may be used
 * @returns {Promise<{text: string, report: {checked: number, corrected: number, incomplete: boolean,
 *   flagged: Array<{sentence: string, reason: 'absent'|'mismatch', quote: string|null,
 *   table?: {row: string, column: string, value: string}}>}}>} table: the cell that differs
 */
async function checkChapterFigures(text, chunks, ask, { maxMs = 180000, knownText = '' } = {}) {
  const passages = chunks.map((c) => {
    const raw = c.textContent || c.content || c.text_content || '';
    return { text: F.readable(raw), numbers: F.numbersIn(raw), words: F.contentWords(raw) };
  });
  const known = new Set([...F.numbersIn(knownText), ...passages.flatMap((p) => [...p.numbers])]);
  const sourceNorm = ` ${passages.map((p) => norm(p.text)).join(' ')} `;
  const tables = readTables(chunks.map((c) => c.textContent || c.content || c.text_content || ''));
  const report = { checked: 0, corrected: 0, incomplete: false, flagged: [] };
  const elapsed = require('../ai/turnstile').stopwatch();

  const verdictOf = (answer) => /VERDICT:\W*(MISMATCH|MATCH)\b/i.exec(answer)?.[1]?.toUpperCase();
  const quoteOf = (answer) => (/QUOTE:\s*(.+)/i.exec(answer)?.[1] || '').trim().replace(/^["“]+|["”]+$/g, '');
  const isInSource = (quote) => {
    const pieces = quote.split(/\s*(?:\[?\.{3}\]?|\[?…\]?)\s*/).map(norm).filter((q) => q.length > 8);
    return pieces.length > 0 && pieces.every((q) => sourceNorm.includes(q)) && F.numbersIn(quote).size > 0;
  };

  /** One question per figure, and a second before one counts as wrong. */
  const judgeEachFigure = async (sentence) => {
    const figures = figuresInPlace(sentence);
    const different = new Set(figures.map((f) => f.written)).size;
    if (different < FIGURES_ASKED.from || different > FIGURES_ASKED.to) return null;
    const statement = F.readable(withoutReferences(sentence)).trim();
    for (const f of figures) {
      if (elapsed() > maxMs) {
        report.incomplete = true;
        return null;
      }
      const source = closestPassages(statement, passages, [f.value], f.near);
      const answer = await ask(figurePrompt(source, statement, f.written, f.near), 320);
      const quote = quoteOf(answer);
      if (verdictOf(answer) !== 'MISMATCH' || !isInSource(quote)) continue;
      const second = await ask(blankPrompt(source, f.blanked), 260);
      const given = /FIGURE:\s*(.+)/i.exec(second)?.[1] || '';
      const values = /NOT GIVEN/i.test(given) ? [] : [...F.numbersIn(given)];
      if (values.length > 0 && isInSource(quoteOf(second)) && !values.some((v) => sameFigure(v, f.value))) {
        return { reason: 'mismatch', quote };
      }
    }
    return null;
  };

  /** @returns {Promise<{fault: object|null, sure: boolean}>} sure: the model said MATCH or was not needed */
  const judge = async (sentence, source) => {
    const { digits } = statedNumbers(sentence);
    const absent = digits.filter((n) => !known.has(n));
    if (absent.length > 0) return { fault: { reason: 'absent', quote: null, numbers: absent }, sure: true };
    const cell = tableMismatch(withoutReferences(sentence), tables);
    if (cell) return { fault: { reason: 'mismatch', quote: null, table: cell }, sure: true };
    const answer = await ask(checkPrompt(source, F.readable(withoutReferences(sentence)).trim()), 260);
    const verdict = verdictOf(answer);
    const quote = quoteOf(answer);
    if (verdict === 'MISMATCH' && isInSource(quote)) return { fault: { reason: 'mismatch', quote }, sure: false };
    // Also after a mismatch with a quote that is not in the source: that alone proves nothing.
    const fault = await judgeEachFigure(sentence);
    return { fault, sure: verdict === 'MATCH' };
  };

  const flag = (sentence, fault) => report.flagged.push({
    sentence,
    reason: fault.reason,
    quote: fault.quote ? F.clip(fault.quote, 300) : null,
    ...(fault.table ? { table: { row: fault.table.row, column: fault.table.column, value: fault.table.value } } : {}),
  });

  const edits = [];
  for (const s of locateSentences(text)) {
    const numbers = statedNumbers(s.text);
    if (!numbers.any) continue;
    if (elapsed() > maxMs) {
      report.incomplete = true;
      break;
    }
    const source = closestPassages(s.text, passages, numbers.digits);
    let fault = null;
    try {
      ({ fault } = await judge(s.text, source));
      report.checked++;
      if (!fault) continue;
      const why = fault.reason === 'absent'
        ? `The source does not contain: ${fault.numbers.join(', ')}.`
        : fault.table
          ? `A table in the source gives "${fault.table.column}" of "${fault.table.row}" as ${fault.table.value}, not ${fault.table.written}.`
          : `The source says: "${fault.quote}"`;
      const answer = (await ask(repairPrompt(source, s.text, why), 400)).replace(TAG, '').trim().replace(/^SENTENCE:\s*/i, '');
      const oneSentence = !answer.includes('\n') && splitIntoSentences(answer).length === 1 && /[.!?]["”’)]?$/.test(answer);
      const fits = answer.length > 20 && answer.length < s.text.length * 1.6 + 60;
      if (oneSentence && fits && answer !== s.text) {
        const again = await judge(answer, source);
        if (!again.fault && again.sure) {
          const tags = (text.slice(s.start, s.end).match(TAG) || []).join('');
          edits.push({ ...s, with: answer + tags });
          report.corrected++;
          continue;
        }
      }
      flag(s.text, fault);
    } catch (err) {
      // The model stopped answering: the chapter is still a reading, so it is kept.
      console.warn(`[FigureCheck] Stopped after ${report.checked} statements: ${err.message}`);
      if (fault) flag(s.text, fault);
      report.incomplete = true;
      break;
    }
  }
  let out = text;
  for (const e of edits.reverse()) out = out.slice(0, e.start) + e.with + out.slice(e.end);
  return { text: out, report };
}

module.exports = { checkChapterFigures, locateSentences };
