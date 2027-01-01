'use strict';

const { findMathSpans } = require('../../utils/mathSpans');

/**
 * Figures and key terms: what a Lens chapter must get right.
 *
 * Before writing, the source's terms (bold, or defined in its text) and figures become a checklist
 * for the model.
 * After writing, every figure is looked up in the source, and what the chapter leaves out is
 * listed with the source's own sentence. Nothing here calls a model.
 */

const WORD_VALUES = {
  zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
  eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17,
  eighteen: 18, nineteen: 19, twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70,
  eighty: 80, ninety: 90,
};
const MULTIPLIERS = { hundred: 100, thousand: 1e3, million: 1e6, billion: 1e9, trillion: 1e12 };
const NUMBER_WORD = new RegExp(`\\b(?:${[...Object.keys(WORD_VALUES), ...Object.keys(MULTIPLIERS)].join('|')})\\b`, 'i');

/** Text as a reader sees it: no link targets, markdown marks or LaTeX commands. What a model is shown. */
function readable(text) {
  const t = String(text || '')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\]\((?:[^()]|\([^()]*\))*\)/g, ']')
    .replace(/\[Sources?\s+[^\]]*\]/gi, '');
  // Only the $ around a formula goes: the $ of a price is part of the figure.
  let out = '';
  let last = 0;
  for (const sp of findMathSpans(t)) {
    out += t.slice(last, sp.start) + sp.body;
    last = sp.end;
  }
  return (out + t.slice(last))
    .replace(/\\(?:text|mathrm|mathbf|mathit)\{([^}]*)\}/g, '$1')
    .replace(/\\([%$])/g, '$1')
    .replace(/\^?\\circ/g, '°')
    .replace(/\\times/g, '×')
    .replace(/\\approx/g, '≈')
    .replace(/\\[a-zA-Z]+/g, ' ')
    .replace(/[*`\\{}]/g, '')
    .replace(/[–—−]/g, '-')
    .replace(/[\u00a0\u202f\u2009]/g, ' ')
    .replace(/([A-Za-z]) - ([a-z])/g, '$1$2') // a word the PDF broke at a line end
    .replace(/[ \t]+/g, ' ');
}

/** For comparing: as `readable`, without subscripts, powers and money signs. */
function plain(text) {
  const bare = String(text || '').replace(/[_^]\{(?![^{}]*circ)[^{}]*\}/g, '');
  return readable(bare).replace(/_\w+|\^\S+/g, '').replace(/[$^]/g, '').replace(/[ \t]+/g, ' ');
}

function wordsToNumbers(text) {
  const out = [];
  for (const m of text.toLowerCase().matchAll(/[a-z]+(?:[ -](?:and )?[a-z]+)*/g)) {
    let total = 0;
    let current = null;
    const flush = () => {
      if (current !== null) out.push(total + current);
      total = 0;
      current = null;
    };
    for (const w of m[0].split(/[ -]/)) {
      if (Object.hasOwn(WORD_VALUES, w)) {
        const v = WORD_VALUES[w];
        if (current !== null && !(current % 100 === 0 || (current % 10 === 0 && current % 100 >= 20 && v < 10))) flush();
        current = (current || 0) + v;
      } else if (w === 'hundred' && current !== null) {
        current *= 100;
      } else if (Object.hasOwn(MULTIPLIERS, w) && current !== null) {
        out.push(current); // "fifty million" may be written "50 million"
        total += current * MULTIPLIERS[w];
        current = 0;
      } else if (w !== 'and') flush();
    }
    flush();
  }
  return out;
}

const DIGIT_WORDS = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine'];
const SPOKEN_DECIMAL = new RegExp(
  `\\b((?:(?:${[...Object.keys(WORD_VALUES), 'hundred', 'thousand', 'and'].join('|')})[ -])+)point`
  + `((?:[ -](?:${[...DIGIT_WORDS, 'oh'].join('|')})\\b)+)(?:[ -](thousand|million|billion|trillion)\\b)?`, 'g');

/** "nine-point-two" is 9.2 and "one point eight million" is 1.8 and 1800000. */
function spokenDecimals(text) {
  const out = [];
  for (const [, whole, digits, scale] of text.toLowerCase().matchAll(SPOKEN_DECIMAL)) {
    const before = wordsToNumbers(whole.replace(/[ -]$/, '')).pop();
    if (before === undefined) continue;
    const after = digits.trim().split(/[ -]/).filter(Boolean).map((w) => (w === 'oh' ? 0 : DIGIT_WORDS.indexOf(w))).join('');
    const v = Number(`${before}.${after}`);
    out.push(v);
    if (scale) out.push(Number((v * MULTIPLIERS[scale]).toPrecision(12)));
  }
  return out;
}

/** Every number in the text, digits or words; "2.4 billion" gives 2.4 and 2400000000. */
function numbersIn(text) {
  const p = plain(text);
  const found = new Set();
  for (const m of p.matchAll(/(?<![A-Za-z]-?|[\d.])\d[\d,]*(?:\.\d+)?/g)) {
    const v = Number(m[0].replace(/,/g, ''));
    if (!Number.isFinite(v)) continue;
    found.add(v);
    const scale = /^\s*(thousand|million|billion|trillion)\b/i.exec(p.slice(m.index + m[0].length));
    if (scale) found.add(Number((v * MULTIPLIERS[scale[1].toLowerCase()]).toPrecision(12)));
  }
  if (NUMBER_WORD.test(p)) for (const v of [...wordsToNumbers(p), ...spokenDecimals(p)]) found.add(v);
  return found;
}

/** The figures a sentence states in digits, as written. */
function figuresIn(text) {
  const p = plain(text);
  return [...p.matchAll(/(?<![A-Za-z]-?|[\d.])\d[\d,]*(?:\.\d+)?/g)].map((m) => ({
    value: Number(m[0].replace(/,/g, '')),
    written: m[0].replace(/,$/, ''),
  }));
}

/** Before a number these do not end a sentence: "H.R. 5", "S. 3418", "442 U.S. 347", "No. 93". */
const BEFORE_NUMBER = /(?<![\p{L}\p{N}.])((?:H\.R|H\.J|H\.Res|S|U\.S|U\.S\.C|Res|No|Nos|pp|Vol|Art|Stat|Supp)\.) (\d)/gu;

function sentencesOf(text) {
  return String(text || '')
    .replace(BEFORE_NUMBER, '$1\u2060$2') // "H.R. 5" stays in one piece
    .split(/\n+|(?<=[.!?]["”’)]?\*{0,2}(?:\s*\[Sources?\s+[^\]]*\])?)\s+(?=[A-Z("“*$\d•])/)
    .map((s) => s.replace(/\u2060/g, ' ').trim())
    .filter((s) => s && !/^\[Section:/.test(s) && !s.startsWith('{"id"') && !/^!\[/.test(s));
}

const stem = (w) => w.toLowerCase().slice(0, 6);
const contentWords = (s) => new Set((plain(s).match(/[A-Za-z]{4,}/g) || []).map(stem));

/** Comparable form of a term: no parentheses, leading article or plural s. */
function termKey(term) {
  return plain(term).toLowerCase().replace(/\s*\([^)]*\)/g, '').replace(/^(?:the|a|an)\s+/, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ').trim().replace(/s$/, '');
}

const abbreviation = (term) => /\(([A-Z][A-Za-z0-9-]{1,9})\)/.exec(term)?.[1] || null;

const flat = (s) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

/**
 * Whether the text has the term, in any of the ways one is written: with or without what is in
 * parentheses ("Expertise Reversal (or Coherence Reversal) Effect"), with or without subscripts.
 */
function hasTerm(text, term) {
  const shown = plain(text);
  const texts = [shown, shown.replace(/\s*\([^)]*\)/g, ''), readable(text)].map((t) => ` ${flat(t)} `);
  const keys = [termKey(term), flat(plain(term)), flat(readable(term))].filter((k) => k.length > 1);
  return keys.some((k) => texts.some((t) => t.includes(` ${k} `) || t.includes(` ${k}s `)))
    || (abbreviation(term) !== null && new RegExp(`\\b${abbreviation(term)}s?\\b`).test(plain(text)));
}

const escapeRe = (t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** A figure that measures something: a percentage, money, a scale or a unit, not a bare number. */
const MEASURE = /(?:[$€£]\s?\d(?:[\d,.]*\d)?(?:\s(?:thousand|million|billion|trillion)\b)?|\d[\d,.]*(?:\s?-\s?\d[\d,.]*)?\s?(?:%|percent\b|°|(?:thousand|million|billion|trillion|times|years?|months?|weeks?|days?|hours?|minutes?|seconds?|milliseconds?|ms|Hz|kHz|km|cm|mm|nm|kg|kilograms?|grams?|kilometers?|meters?|hectares?|miles|people|words|characters)\b))/i;
/** Notes and references: their numbers are years, pages and law numbers. */
const REFERENCE = /\(accessed |https?:|\bPublic Law\b|\bibid\b|\bpp?\. ?\d|\bvol\. ?\d/i;

/** Words set in bold to stress them, not to name something. */
const STRESSED = new Set(['a', 'all', 'always', 'and', 'any', 'before', 'after', 'both', 'but', 'cannot', 'do', 'does', 'each',
  'every', 'few', 'how', 'if', 'is', 'less', 'many', 'may', 'more', 'most', 'must', 'never', 'no', 'none', 'not', 'note', 'only', 'or',
  'same', 'should', 'some', 'the', 'this', 'very', 'what', 'when', 'why', 'will', 'without', 'yes']);

/** A name ends before one of these. */
const NAME_ENDS = new Set(('and or but nor which that who whom whose where when while is are was were be been has have had do does did can '
  + 'could may might must will would shall should by from at for on with as because so if then than after before into to it they he she we '
  + 'you i me him her us them his their its our your my this these those not no in during since under over about out off back up down '
  + 'within outside through between against across among upon only just also often even very there here what how why all both each every some any another other such').split(' '));
/** "A better way is a …" describes; it does not define. */
const NOT_A_NAME = new Set(('better good best bad worse common first second third fourth final last next key single major minor new old more '
  + 'most less least similar recent typical useful simple different great large small long short true real few number lot way result '
  + 'thing person man woman people part kind type sort example reason problem question answer point case fact goal report section '
  + 'related formal chapter figure table author authors book article paper study page one two three four five attention').split(' '));

/**
 * The name that begins `text`, or null: at most five words, ending where the sentence turns.
 * `introduced`: the text says that it is a name ("called the key"), so an ordinary word may be one.
 * A name in capitals goes on past a small word: "Risk Evaluation and Mitigation Strategy".
 */
function nameAt(text, { introduced = false } = {}) {
  const words = [];
  let rest = text.replace(/^\s*(?:(?:the|an?)\s+)?(?:(?:term|word|phrase)\s+(?=[“"\p{Lu}]))?/iu, '').trimStart();
  const capital = (w) => /^\p{Lu}/u.test(w || '');
  for (;;) {
    const m = /^([\p{L}][\p{L}\p{Nd}’'-]*)(\s+|$|(?=[^\s]))/u.exec(rest);
    if (!m) break;
    const after = rest.slice(m[0].length);
    const inside = words.length > 0 && capital(words[words.length - 1]) && /^(?:and|for|in|on|to|of|the)$/.test(m[1])
      && /^(?:the )?\p{Lu}/u.test(after);
    if (!inside && NAME_ENDS.has(m[1].toLowerCase()) && !(words.length > 0 && capital(m[1]))) break;
    words.push(m[1]);
    rest = after;
    if (!/\s$/.test(m[0])) break;
  }
  while (words.length && /^(?:of|the|an?)$/i.test(words[words.length - 1])) words.pop();
  if (words.length === 0 || words.length > (capital(words[0]) ? 9 : 5)) return null;
  if (NOT_A_NAME.has(words[0].toLowerCase()) && !(introduced && words.length === 1 && words[0] !== 'attention')) return null;
  if (!words.some((w) => w.length >= (introduced ? 3 : 4))) return null;
  return words.join(' ');
}

const NAMING = /(\S+)\s+(?:(?:called|termed|dubbed|christened)|(?:known|referred to|described in \S+) as)\s+(?=\S)/giu;
/** Who calls somebody something: "she called the guard", "Vance called Elena". */
const CALLER = /^(?:i|he|she|we|they|you|who|\p{L}+sel(?:f|ves)|\p{Lu}[\p{L}’'-]*)$/u;
const SUBJECT = '(?:the |an? )?((?:[\\p{L}][\\p{L}\\p{N}’\'-]*\\s+){1,5}?)';
const DEFINED_AS = new RegExp(`(?:^|[,;:]\\s+)${SUBJECT}(?:(?:is|are) defined (?:as|to be)|denotes?|refers? to)\\s`, 'iu');
const KIND_OF = new RegExp(`^an?\\s+((?:[\\p{L}][\\p{L}\\p{N}’'-]*\\s+){1,4}?)is (?:an?|the)\\s+(?:[\\p{L}-]+\\s+){1,4}?(?:that|which|whose|in which|of|used|consisting|made)\\s`, 'iu');
const WORD_MEANS = /(?:[“"]([^“”"\n]{3,50})[”"]|(?<![*\w])[*_]([^*_\n]{3,50})[*_](?![*\w]))\s+(?:means|refers to|denotes|is defined as|is the (?:term|name|word) for)\s/u;

/**
 * The terms a sentence defines in plain words, without marking them: "a sequence of bits called
 * the key", "X is defined as …", "A block cipher is a family of …", “reach” means ….
 * It would rather miss one than take an ordinary phrase for a term.
 */
function definedIn(sentence) {
  const out = [];
  if (sentence.startsWith('|') || sentence.length > 900) return out;
  const word = WORD_MEANS.exec(sentence);
  if (word) out.push((word[1] || word[2]).replace(/[,.;:]$/, '').trim());
  // Dashes stay apart: `readable` closes them up, and "Umwelt—the" is two words.
  const s = readable(sentence.replace(/[—–]/g, ' ; ')).replace(/[“”"]/g, '').replace(/^(?:[•-]|\d+[.)])\s+/, '').trim();
  for (const m of s.matchAll(NAMING)) {
    if (/so-?$/i.test(m[1]) || (/called\s+$/i.test(m[0]) && CALLER.test(m[1]))) continue;
    const name = nameAt(s.slice(m.index + m[0].length), { introduced: true });
    if (name) out.push(name);
  }
  for (const re of [DEFINED_AS, KIND_OF]) {
    const m = re.exec(s);
    const subject = m && m[1].trim().replace(/^(?:term|word|phrase)\s+(?=\p{Lu})/iu, '');
    const name = subject && nameAt(subject);
    if (name && name.split(' ').length === subject.split(/\s+/).length) out.push(name);
  }
  return out.filter((t) => termKey(t).length >= 3 && !STRESSED.has(t.toLowerCase()));
}

/** Does the sentence say what the term (its `termKey`) is? For a term marked in another sentence. */
function saysWhat(sentence, key) {
  const flat = ` ${plain(sentence).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ')} `;
  const t = `${escapeRe(key)}s?`;
  return new RegExp(`^ (?:(?:the|an?|\\d+) )?${t} (?:\\S+ ){0,2}?(?:(?:is|are) (?:an?|the|defined|any|when)|refers? to|means|denotes) `, 'u').test(flat)
    || new RegExp(` (?:called|termed|dubbed|known as|referred to as|by) (?:the |an? )?${t} (?!is )`, 'u').test(flat) && !flat.includes(` by ${key}`);
}

/**
 * What the source marks as important, in reading order.
 * terms: bold words, and those the text defines without marking them (definedIn). Abbreviations
 * the source does not mark are the glossary's (lens/glossary.js). A term marked in one sentence
 * and explained in another comes with the sentence that explains it.
 * A bold label that opens a paragraph ("Epistemic Qualification:") is a heading, so it counts
 * only when the text also uses it as a term.
 * figures: bold ones; a passage without any gives its first measured figure instead.
 * @param {Array<{id: string, textContent: string}>} chunks
 * @returns {{terms: object[], figures: object[]}} each with text, chunkId, source (1-based),
 *   sentence and marked (bold in the source); terms also `defined`, when the sentence says what it is
 */
function keyItems(chunks) {
  const texts = chunks.map((c) => c.textContent || c.text_content || c.content || '');
  const whole = ` ${plain(texts.join('\n')).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ')} `;
  const uses = (key) => whole.split(new RegExp(` ${escapeRe(key)}s?(?= )`, 'u')).length - 1;
  const terms = new Map();
  const figures = new Map();
  const addTerm = (raw, item) => {
    const key = termKey(raw);
    if (key.length < 3) return;
    const known = terms.get(key);
    if (!known || (item.defined && !known.defined)) terms.set(key, { ...item, order: known?.order ?? item.order });
  };
  const split = texts.map(sentencesOf);
  // A bold label that comes back ("Worked Solution:") is a heading, not a term.
  const labels = new Map();
  for (const sentence of split.flat()) {
    const label = /^(?:[•*-]\s+)?\*\*([^*\n]+?):?\*\*(:?)/.exec(sentence);
    if (label && (label[2] || label[0].endsWith(':**'))) labels.set(label[1], (labels.get(label[1]) || 0) + 1);
  }
  texts.forEach((text, i) => {
    let marked = false;
    let measured = null;
    for (const sentence of split[i]) {
      const at = { chunkId: chunks[i].id, source: i + 1, sentence, order: i };
      for (const m of sentence.matchAll(/\*\*([^*\n]{2,120}?)\*\*/g)) {
        const raw = m[1].trim();
        const rest = sentence.slice(m.index + m[0].length);
        const label = /:$/.test(raw) || /^\s*:/.test(rest);
        const shown = readable(raw).replace(/[:.,;!?]+$/, '').trim();
        if (figuresIn(raw).length > 0 && !abbreviation(raw)) {
          if (label) continue;
          marked = true;
          if (!figures.has(shown)) figures.set(shown, { text: shown, marked: true, ...at });
          continue;
        }
        const words = shown.split(/\s+/).length;
        if (words > 6 || !/^[\p{L}"“(]/u.test(shown) || STRESSED.has(shown.toLowerCase()) || labels.get(shown) > 1) continue;
        if (label && !abbreviation(raw) && (words > 4 || /,|&|\/|\band\b|\bvs\b/i.test(shown) || uses(termKey(raw)) < 2)) continue;
        const after = plain(rest).trimStart();
        const before = plain(sentence.slice(0, m.index)).trimEnd();
        const defined = label || abbreviation(raw) !== null || /^(?:\(|-|, or |is |are |refers|means)/.test(after)
          || /(?:called|termed|known as|christened|named|defined as|formulated the|is the|are the|-the|\ban?)$/i.test(before);
        addTerm(raw, { text: shown, defined, marked: true, ...at });
      }
      if (REFERENCE.test(sentence.replace(/\]\((?:[^()]|\([^()]*\))*\)/g, ']'))) continue;
      for (const name of definedIn(sentence)) addTerm(name, { text: name, defined: true, marked: false, ...at });
      const seen = readable(sentence);
      if (!measured && MEASURE.test(seen) && seen.length < 400) measured = { text: MEASURE.exec(seen)[0].trim(), marked: false, ...at };
    }
    if (!marked && measured && !figures.has(measured.text)) figures.set(measured.text, measured);
  });
  for (const [key, term] of terms) {
    if (term.defined) continue;
    for (let i = 0; i < split.length && !term.defined; i++) {
      const sentence = split[i].find((x) => !x.startsWith('|') && saysWhat(x, key));
      if (sentence) Object.assign(term, { chunkId: chunks[i].id, source: i + 1, sentence, defined: true });
    }
  }
  const strip = (list) => list.sort((x, y) => x.order - y.order).map(({ order: _order, ...item }) => item);
  return { terms: strip([...terms.values()]), figures: strip([...figures.values()]) };
}

/** Checklist for the writing prompt, with everything keyItems found; '' when that is nothing. */
function checklist({ terms, figures }) {
  if (terms.length + figures.length === 0) return '';
  const lines = ['CHECKLIST. The source was written to teach these, so every one of them belongs in the compressed text. It is a minimum, not an outline: cover every source chunk in order, including chunks with nothing listed here. Work each item into an ordinary sentence; never use one as a heading or label.'];
  if (terms.length) lines.push(`Terms (use the source's own word and state the meaning the source gives it):\n${terms.map((t) => `- ${t.text} [Source ${t.source}]`).join('\n')}`);
  if (figures.length) lines.push(`Figures (always with what they measure):\n${figures.map((f) => `- ${f.text} [Source ${f.source}]: "${clipAround(readable(f.sentence), f.text, 240)}"`).join('\n')}`);
  return lines.join('\n');
}

/** At most `max` characters, cut at a word. */
function clip(text, max) {
  const t = text.trim();
  return t.length <= max ? t : `${t.slice(0, max).replace(/\s+\S*$/, '')} …`;
}

/** As `clip`, but the part kept holds `needle`: a figure's sentence without the figure is no use. */
function clipAround(text, needle, max) {
  const end = text.indexOf(needle) + needle.length;
  if (text.length <= max || end <= max - 20) return clip(text, max);
  return `… ${clip(text.slice(Math.max(0, end - max + 40)).replace(/^\S*\s+/, ''), max)}`;
}

/** The text without formulas; a quantity set as mathematics ("$55\\text{ to }70\\text{ Hz}$") stays. */
function withoutFormulas(text) {
  let out = '';
  let last = 0;
  for (const sp of findMathSpans(text)) {
    const body = text.slice(sp.start, sp.end).replace(/\\(?:text|mathrm)\{[^}]*\}/g, '')
      .replace(/\\(?:circ|times|approx|sim|pm|mu|leq?|geq?|cdot|[%,;! ])/g, '');
    const quantity = /\d/.test(body) && !/[=_&\\]/.test(body) && (body.match(/[A-Za-z]/g) || []).length <= 4;
    out += text.slice(last, sp.start) + (quantity ? text.slice(sp.start, sp.end) : ' ');
    last = sp.end;
  }
  return out + text.slice(last);
}

/**
 * Looks every figure of a written text up in the source.
 * @returns {Array<{sentence, written, value, status, evidence}>} status 'absent' (no passage has
 *   the number) or 'found'; evidence is the source sentence with that number sharing most words
 */
function checkFigures(text, chunks) {
  const source = chunks.flatMap((c) => sentencesOf(c.textContent || c.text_content || c.content)
    .map((sentence) => ({ chunkId: c.id, sentence, numbers: numbersIn(sentence), words: contentWords(sentence) })));
  const out = [];
  for (const sentence of sentencesOf(text)) {
    const words = contentWords(sentence);
    const seen = new Set();
    for (const f of figuresIn(sentence)) {
      if (seen.has(f.value)) continue;
      seen.add(f.value);
      const best = source.filter((s) => s.numbers.has(f.value))
        .map((s) => ({ s, shared: [...words].filter((w) => s.words.has(w)).length }))
        .sort((a, b) => b.shared - a.shared)[0];
      out.push({ sentence, ...f, status: best ? 'found' : 'absent', evidence: best ? { chunkId: best.s.chunkId, sentence: best.s.sentence } : null });
    }
  }
  return out;
}

/** The marked terms and figures the text leaves out, each with the source's own sentence. */
function leftOut(text, items) {
  const numbers = numbersIn(text);
  return {
    terms: items.terms.filter((t) => !hasTerm(text, t.text)),
    figures: items.figures.filter((f) => !figuresIn(f.text).every((n) => numbers.has(n.value))),
  };
}

module.exports = { plain, readable, clip, withoutFormulas, contentWords, numbersIn, figuresIn, sentencesOf, hasTerm, definedIn, keyItems, checklist, checkFigures, leftOut };
