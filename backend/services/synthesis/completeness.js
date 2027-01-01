'use strict';

/**
 * After a chapter is written: which of the source's terms, highlighted figures, list items and
 * names with a role did it leave out? Each is asked for once more, with the passage it stands in,
 * and the new sentence goes where the chapter deals with that passage.
 *
 * What is missing is looked up in code (fidelity.leftOut), never asked. A sentence is used only
 * when it has the missing item and is one plain sentence; its source tag is written here. What is
 * still missing afterwards stays "Not found" under the chapter.
 *
 * Never rejects: when the model stops answering or the time is up, the chapter stays as it is.
 */

const F = require('./fidelity');
const { missingItems } = require('./sourceLists');
const { missingNames } = require('./names');
const { locateSentences } = require('./figureCheck');

const TAG = /\s*\[Sources?\s+(?:Sources?|and|&|[\d\s,;–-])+\]/gi;
const TAGS_AFTER = /(?:\s*\[Sources?\s+(?:Sources?|and|&|[\d\s,;–-])+\])*[.!?]?/iy;
const ITEMS_AT_ONCE = 8;
const LONGEST_SENTENCE = 70; // words

const bare = (text) => text.replace(TAG, '').trim();
const wordsIn = (text) => text.split(/\s+/).filter(Boolean).length;

const missingPrompt = (passage, near, items) => `SOURCE PASSAGE:
${passage}

WHAT THE COMPRESSED TEXT ALREADY SAYS HERE:
${near || '(nothing yet)'}

The compressed text leaves out these items of the passage:
${items.map((item, i) => `${i + 1}. ${item.text}${item.role ? ` (a name: say who or what it is: "${item.role}")` : item.listItem ? ` (an item of a list${item.lead ? `: "${item.lead}"` : ''}; say what the passage says of it)` : item.figure ? ' (a figure: say what it measures)' : item.defined ? ' (a term: say what it means)' : ''}`).join('\n')}

Write the sentences that add them. Rules:
- Use each item's exact words; shorten a long list item, keeping its own words. For a term, state the meaning the passage gives it.
- State only what the passage says. Copy numbers and units exactly. If the passage does not explain an item, say in few words what it says about it.
- Two or more items that belong together may share one sentence. Do not repeat what the text already says.
- Full, plain sentences that can stand in a paragraph: no introduction, no heading, no list mark, no source marker.
Answer with one sentence per line and nothing else.`;

/** The sentences of the text with the sources each cites; `end` is after its tags. */
function citedSentences(text, citedSourceNumbers) {
  return locateSentences(text).map((s) => {
    TAGS_AFTER.lastIndex = s.end;
    const end = s.end + (TAGS_AFTER.exec(text)?.[0].length || 0);
    return { text: s.text, end, sources: citedSourceNumbers(text.slice(s.start, end)) };
  });
}

/** Where a sentence from passage `source` goes: after the last one from it, or from the passage before it. */
function placeFor(sentences, source) {
  let best = null;
  for (const s of sentences) {
    for (const n of s.sources) {
      if (n <= source && (!best || n >= best.n)) best = { n, end: s.end };
    }
  }
  return best ? best.end : (sentences[0]?.end ?? 0);
}

/**
 * @param {string} text the chapter's body, with its [Source N] tags
 * @param {Array<object>} chunks the passages it was written from
 * @param {{terms: object[], figures: object[], lists?: object[], names?: object[]}} items fidelity.keyItems(chunks), sourceLists(chunks), sourceNames(chunks)
 * @param {(prompt: string, maxTokens: number) => Promise<string>} ask one model call
 * @param {{ maxMs?: number, citedSourceNumbers: (text: string) => number[] }} options
 * @returns {Promise<{text: string, report: {asked: number, added: number, incomplete: boolean}}>}
 */
async function addMissing(text, chunks, items, ask, { maxMs = 180000, citedSourceNumbers }) {
  const wanted = { terms: items.terms, figures: items.figures.filter((f) => f.marked) };
  const absent = (t) => {
    const left = F.leftOut(bare(t), wanted);
    return [...left.terms, ...left.figures.map((f) => ({ ...f, figure: true })), ...missingItems(bare(t), items.lists || []).map((x) => ({ ...x, listItem: true, text: x.label })),
      ...missingNames(bare(t), items.names || []).map((n) => ({ ...n, text: n.name }))];
  };
  const missing = absent(text);
  const report = { asked: missing.length, added: 0, incomplete: false };
  if (missing.length === 0) return { text, report };

  const bySource = new Map();
  for (const item of missing) bySource.set(item.source, [...(bySource.get(item.source) || []), item]);
  const elapsed = require('../ai/turnstile').stopwatch();
  let out = text;

  passages: for (const [source, all] of [...bySource].sort((a, b) => a[0] - b[0])) {
    const chunk = chunks[source - 1];
    const passage = F.readable(chunk.textContent || chunk.content || chunk.text_content || '');
    for (let i = 0; i < all.length; i += ITEMS_AT_ONCE) {
      // A sentence added for another passage may have brought it in.
      const batch = all.slice(i, i + ITEMS_AT_ONCE).filter((item) => stillMissing(out, item));
      if (batch.length === 0) continue;
      if (elapsed() > maxMs) {
        report.incomplete = true;
        break passages;
      }
      const sentences = citedSentences(out, citedSourceNumbers);
      const near = sentences.filter((s) => s.sources.includes(source)).map((s) => s.text).join(' ');
      let answer;
      try {
        answer = await ask(missingPrompt(passage, near, batch), 120 + 90 * batch.length);
      } catch (err) {
        console.warn(`[Completeness] Stopped with ${missing.length - report.added} items still missing: ${err.message}`);
        report.incomplete = true;
        break passages;
      }
      let left = batch;
      const added = [];
      let onlyNames = true; // who someone is, is no item of a list
      for (const line of String(answer || '').split('\n')) {
        const sentence = bare(line).replace(/^(?:[•*-]|\d+[.)])\s+/, '').trim();
        if (!/[.!?]["”’)]?$/.test(sentence) || wordsIn(sentence) < 4 || wordsIn(sentence) > LONGEST_SENTENCE) continue;
        const brings = left.filter((item) => !stillMissing(sentence, item));
        if (brings.length === 0) continue;
        left = left.filter((item) => !brings.includes(item));
        if (!brings.every((item) => item.role)) onlyNames = false;
        added.push(`${sentence} [Source ${source}]`);
      }
      if (added.length === 0) continue;
      let at = placeFor(sentences, source);
      // In a list the new sentences become items of it: on a line of their own, with its mark.
      const line = out.slice(out.lastIndexOf('\n', at - 1) + 1, at);
      const listed = /^(\s*)(?:[-•*]|(\d+)\.)\s+/.exec(line);
      const mark = onlyNames ? null : listed;
      // A line that ends without a full stop is a list item without its mark, or a heading: the
      // new sentences are a paragraph of their own after it and the lines that go with it.
      const unmarked = !mark && at > 0 && (listed || !/[.!?:;,]["”’)]*$/.test(bare(line)));
      if (unmarked) at = out.indexOf('\n\n', at) < 0 ? out.length : out.indexOf('\n\n', at);
      const joined = mark
        ? added.map((s, i) => `\n${mark[1]}${mark[2] ? `${Number(mark[2]) + i + 1}.` : '-'} ${s}`).join('')
        : `${unmarked ? '\n\n' : ' '}${added.join(' ')}`;
      out = `${out.slice(0, at)}${joined}${out.slice(at)}`;
    }
  }
  report.added = missing.length - missing.filter((item) => stillMissing(out, item)).length;
  return { text: out, report };
}

function stillMissing(text, item) {
  if (item.role) return missingNames(bare(text), [item]).length > 0;
  if (item.listItem) return missingItems(bare(text), [{ lead: '', items: [item] }]).length > 0;
  const left = F.leftOut(bare(text), item.figure ? { terms: [], figures: [item] } : { terms: [item], figures: [] });
  return left.terms.length + left.figures.length > 0;
}

module.exports = { addMissing };
