'use strict';

/**
 * The named people, organizations, places, laws and works of a chapter, each with what its source
 * says of them: title, role, relationship to another, or what they found or did (user decision
 * 2026-12-27).
 *
 * Code finds the names; one model question per chapter says who or what each is, with a quote.
 * An answer counts only when the quote is in the source, and the name and the role are in the quote.
 * A name the source only mentions has no role, and is not forced into the chapter.
 */

const F = require('./fidelity');

const KINDS = ['person', 'organization', 'place', 'law', 'work', 'other'];
const NOT_CONTENT = /\b(?:endnotes?|footnotes?|references|bibliography|works cited|further reading|(?:table of )?contents|index)\b/i;
const SECTION = /^\[Section:\s*([^\]]*)\]\s*/;

const TITLE = '(?:Dr|Mr|Mrs|Ms|Prof|St|Sen|Rep|Gen|Col|Lt|Capt|Sgt|Gov|Hon|Rev|Jr|Sr)\\.';
const WORD = `(?:${TITLE}|\\p{Lu}\\.(?:\\s?\\p{Lu}\\.)*|\\p{Lu}[\\p{L}\\d]*(?:[’'-](?!s(?![\\p{L}\\d]))[\\p{L}\\d]+)*)`;
const SMALL = '(?:of|for|and|the|on|de|da|di|la|le|van|von|der|den|del|al|bin|&)';
const NAME = new RegExp(`(?<![\\p{L}\\p{N}’'-])${WORD}(?:\\s(?:${SMALL}\\s){0,2}${WORD})*`, 'gu');
/** With one of these, "and" is part of the name: "Department of Health and Human Services". */
const BODY = /\b(?:Act|Administration|Agency|Association|Board|Bureau|Center|Centre|College|Commission|Committee|Council|Court|Department|Division|Foundation|Fund|Institute|Laboratory|Ministry|Office|Program|School|Service|Society|University)s?\b/;
/** Capitalised for another reason than being a name. */
const COMMON = new Set(('i a an the this that these those it he she we they you his her its our their my your there here what when where who whom whose why how which while '
  + 'if as at by for from in on of to with and or but nor so yet not no yes all any both each every some many most few other another such one two three four five six seven eight nine ten '
  + 'first second third fourth fifth next last finally then thus hence also however moreover furthermore therefore instead rather still even only just once after before during since until because although though unless whether under given like former absent later earlier today now soon recently according despite among between about over '
  + 'monday tuesday wednesday thursday friday saturday sunday january february march april may june july august september october november december '
  + 'chapter section figure table part appendix note source equation theorem lemma definition example exercise problem solution step box page volume').split(' '));
/** Alone they name an office or a whole people, not somebody. */
const ALONE = /^(?:President|Vice|Secretary|Director|Chairman|Chair|Chief|Captain|Doctor|Professor|Commander|Administration|Administrator|Department|Agency|Office|Members?|Americans?|Title|Day|Whatever)s?$|-/;

const reText = (t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const textOf = (c) => String(c.textContent || c.text_content || c.content || '');
const oneLine = (s) => F.readable(s).replace(/\s+/g, ' ').trim();
const flat = (s) => F.plain(s).toLowerCase().replace(/[’']s\b/g, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
/** The sentences of a text; "Elizabeth R. Schotter" and "Dr. Chen" are not cut apart. */
const sentencesOf = (text) => F.sentencesOf(String(text).replace(new RegExp(`((?<![\\p{L}\\p{N}])(?:\\p{Lu}\\.|${TITLE})) (?=\\p{Lu})`, 'gu'), '$1\u2060'))
  .map((s) => s.replace(/\u2060/g, ' '));
const lastWord = (name) => name.replace(/,?\s+(?:Jr|Sr|I{2,3}|IV)\.?$/, '').split(' ').pop();

/** The passages that are the writer's own text, with their numbers; notes and references are not. */
function readingPassages(chunks) {
  let notes = false;
  return chunks.flatMap((c, i) => {
    const text = textOf(c);
    const section = SECTION.exec(text)?.[1] ?? null;
    if (section !== null) notes = NOT_CONTENT.test(section);
    if (notes || NOT_CONTENT.test(c.section_heading || c.sectionHeading || '')) return [];
    return [{ source: i + 1, chunkId: c.id, text: text.replace(SECTION, '') }];
  });
}

/** "Smith and Jones" are two names, "Health and Human Services" is one. */
function apart(found) {
  const pieces = /\s(?:and|&)\s/.test(found) && !BODY.test(found) ? found.split(/\s(?:and|&)\s(?:the\s)?/) : [found];
  return pieces.flatMap((p) => {
    const words = p.split(' ');
    while (words.length && COMMON.has(words[0].toLowerCase())) words.shift();
    while (words.length && new RegExp(`^${SMALL}$`, 'u').test(words[0])) words.shift();
    return words.length ? [words.join(' ')] : [];
  });
}

/**
 * The names in the text, in reading order, each in its fullest form with every passage it is in.
 * A single word counts when the text never writes it small, and not only at the start of sentences.
 */
function namesIn(chunks) {
  const passages = readingPassages(chunks);
  const small = new Set(passages.flatMap((p) => oneLine(p.text).match(/(?<![\p{L}\p{N}])\p{Ll}[\p{L}\p{N}-]*/gu) || []));
  const found = new Map(); // flat name -> { name, sources, inside }
  for (const p of passages) {
    for (const raw of sentencesOf(p.text)) {
      // A heading has capitals of its own; a bracketed "(Smith, 2017)" is a reference.
      const s = oneLine(raw).replace(/^(?:[•-]|\d+[.)])\s+/, '').replace(/\([^()]*\b(?:1[89]|20)\d\d[a-z]?\)/g, ' ');
      if (s.startsWith('|') || !/\p{Ll}{2}/u.test(s) || (!/[.!?:;,”"’)\d]$/.test(s) && s.split(' ').length < 12)) continue;
      for (const m of s.matchAll(NAME)) {
        const starts = m.index === 0 || /[.!?:“"(]\s*$/.test(s.slice(0, m.index));
        apart(m[0]).forEach((name, i) => {
          const single = !name.includes(' ');
          if (single && (name.length < 3 || ALONE.test(name) || small.has(name.toLowerCase()) || small.has(`${name.toLowerCase()}s`))) return;
          const key = flat(name);
          if (!key) return;
          const known = found.get(key) || { name, sources: [], inside: false, uses: 0 };
          known.uses += 1;
          if (!starts || i > 0 || !single) known.inside = true;
          if (!known.sources.includes(p.source)) known.sources.push(p.source);
          found.set(key, known);
        });
      }
    }
  }
  const all = [...found.values()];
  // "Dehaene" is "Stanislas Dehaene" when only one name ends so.
  return all.filter((n) => {
    if (n.name.includes(' ')) return true;
    const fuller = all.filter((o) => o !== n && o.name.includes(' ') && lastWord(o.name) === n.name);
    if (fuller.length !== 1) return n.inside;
    for (const s of n.sources) if (!fuller[0].sources.includes(s)) fuller[0].sources.push(s);
    fuller[0].uses += n.uses;
    return false;
  }).map(({ name, sources, uses }) => ({ name, sources: sources.sort((a, b) => a - b), uses }));
}

const askPrompt = (passages, names) => `SOURCE:
${passages.map((p) => `[${p.source}] ${oneLine(p.text)}`).join('\n\n')}

NAMES that may be in it: ${names.map((n) => n.name).join('; ')}

List the named people, organizations, places, laws and works that the source tells the reader something about: who or what they are, or, for a person, also what they found, proposed, wrote or did.
One line for each, in the order of the source, with four parts:
NAME | KIND | QUOTE | WHAT
- NAME: the name alone, in the fullest form the source uses, without a year. One person a line, also when several are named together.
- KIND: ${KINDS.join(', ')}. Characters of a story and gods are persons; everything that fits none of these is other.
- QUOTE: copied exactly from the source, at most 30 words, with the name and what is said of it.
- WHAT: at most 12 words, taken from the QUOTE. For a person a title, position, field or relationship comes first, whether it stands before or after the name ("director of the Harbor Clinic", "Mei Chen's brother"): keep all of it, with the institution. Without one, what they did, beginning with a verb ("found the error in the dose tables"). For anything else, what it is or is for; not what it did, what happened there or what should be done with it. Then leave it out: most places and agencies are only mentioned. If the quote does not say, leave the name out: never write a word such as "researcher" or "journal" that the quote does not have, and never repeat the KIND.
Leave out names that are only mentioned, names that stand only in a reference in brackets, journals an article appeared in, headings, job titles without a person, nationalities, and names of methods, theories, substances, products or species.

Example of the form:
Mei Chen | person | the error was found by Mei Chen, director of the Harbor Clinic | director of the Harbor Clinic
Omar Reyes | person | Reyes (2004) showed that short breaks restore attention | showed that short breaks restore attention
Ruth Adler | person | the first survey was made by the botanist and painter Ruth Adler of Leeds University | botanist and painter of Leeds University
Tom Hale | person | letters showed that Clinic President Tom Hale and his deputy, Ana Ruiz, were paid | Clinic President
Ana Ruiz | person | letters showed that Clinic President Tom Hale and his deputy, Ana Ruiz, were paid | deputy of Clinic President Tom Hale
Clean Rivers Act | law | the Clean Rivers Act, which limits what factories may discharge | limits what factories may discharge

Answer with such lines and nothing else, or with NONE.`;

const stemsOf = (text) => [...new Set([...F.contentWords(text), ...(F.plain(text).match(/\b[A-Z]{2,}\b/g) || []).map((w) => w.toLowerCase())])];
/** The share of the role's words that the text has. */
function shareOf(role, text) {
  const want = stemsOf(role);
  if (want.length === 0) return ` ${flat(text)} `.includes(` ${flat(role)} `) ? 1 : 0;
  const has = new Set(stemsOf(text));
  return want.filter((w) => has.has(w)).length / want.length;
}

/** Whether the text names them: a person by the last name, anything else as a term is found. */
function isNamed(text, { name, kind }) {
  if (F.hasTerm(text, name)) return true;
  return kind === 'person' && name.includes(' ') && ` ${flat(text)} `.includes(` ${flat(lastWord(name))} `);
}

/** "showed that …": what somebody did, not who they are. A chapter says it in words of its own. */
const DEED = /^(?:(?:first|later|also|\p{Ll}+ly)\s)?(?:\p{Ll}+ed|found|showed|wrote|led|built|made|gave|held|won|began|saw|drew|set|put|took|taught|thought|said|told|laid|sat|stood|kept|left|ran|came|went|brought|heard|felt|spoke|fell|threw|caught|knew|argues?|shows?|finds?|proposes?|describes?)\s/u;

/** "NIH Director Francis Collins": the title is what the source says of the person. */
const TITLED = /^((?:.*\s)?(?:Director|Secretary|President|Chair(?:man|woman)?|Senator|Governor|Representative|Justice|Judge|Attorney General|General|Admiral|Colonel|Captain|Commander|Lieutenant|Professor|Dean|Administrator|Commissioner|Ambassador|Minister|Pope|King|Queen|Emperor|Saint|Sir|Chief(?: of Staff)?)(?:\sof\s(?:the\s)?(?:State|Defense|War|Labor|Energy|Commerce|Education|Transportation|Agriculture|Interior|Treasury|Navy|Army|Air Force|Homeland Security|National Intelligence|Veterans Affairs|Health and Human Services|Housing and Urban Development))?)\s+(\p{Lu}.*)$/u;

/** The title right before a name, "Fauci’s Deputy Director, Clifford Lane"; '' when there is none. */
function titleBefore(name, quote) {
  const text = oneLine(quote);
  const at = text.indexOf(name);
  const run = at > 0 && /(?:\p{Lu}[\p{L}\d]*(?:[’'-][\p{L}\d]+)*,?\s+(?:of\s+(?:the\s+)?)?)+$/u.exec(text.slice(0, at));
  const title = run && TITLED.exec(`${run[0].replace(/,?\s+$/, '')} ${name}`);
  return title && title[2] === name && !/,/.test(title[1]) ? title[1] : '';
}

/** Says no more than the kind does: "country", "place where the show was held", "journal". */
const EMPTY = /^(?:an?\s|the\s)?(?:place|location|country|state|city|nation|region|continent|organization|entity|agency|company|person|people|character|work|book|title|journal|publication|law|name)(?:$|\s(?:where|in|of|for|that|which|to|with)\b)/i;

/** A statement about something ("declawing is banned", "has created swarms"), not what it is. */
const STATEMENT = /^(?:(?!\b(?:that|which|who|where|whose)\b).)*\b(?:is|are|was|were|has|have|had|contains?|does|do|should|must|will|can|recorded|stood)\s/i;

/** Whether the role tells the reader something the name does not. */
function says(role, name, kind) {
  if (role.length < 3 || /^[’']/.test(role) || EMPTY.test(role) || spellsOut(role, name)) return false;
  const inName = new Set(stemsOf(name));
  if (!stemsOf(role.replace(/\([^)]*\)/g, '')).some((w) => !inName.has(w))) return false;
  if (STATEMENT.test(role) && !DEED.test(role)) return false;
  return kind === 'person' || (role.includes(' ') && !DEED.test(role) && !F.hasTerm(role, name));
}

/** "President Ronald Reagan" says "President" of him. A name inside the role is another matter: "Hoerl's theorem". */
function withoutName(role, name) {
  if (!flat(role).includes(flat(name))) return role;
  const at = role.indexOf(name);
  if (at > 0 && at + name.length === role.length && !/(?:\s(?:of|by|and|&|from|with|to)|[(,])\s*$/.test(role.slice(0, at))) return role.slice(0, at).trim();
  if (/^[’']s?\s/.test(role.slice(at + name.length))) return ''; // "Fauci's division" is not what he is
  return at === 0 ? role.slice(name.length).replace(/^[\s,]+/, '') : '';
}
/** "Department of the Interior" only spells out DOI. */
const spellsOut = (role, name) => /^[A-Z]{2,8}$/.test(name) && (role.split(' ').every((w) => /^(?:\p{Lu}|(?:of|for|and|the|on)$)/u.test(w)) || [/\b\p{Lu}/gu, /(?<![\p{L}\p{N}])\p{L}/gu]
  .some((re) => (role.match(re) || []).join('').toUpperCase() === name));

const givenNames = (name) => name.replace(lastWord(name), '').trim().split(/\s+/);
/** "George H. W. Bush" and "George W. Bush" are two people; "Elizabeth Schotter" may leave out her "R.". */
function samePerson(a, b) {
  if (flat(lastWord(a)) !== flat(lastWord(b))) return false;
  const [x, y] = [givenNames(a), givenNames(b)];
  return flat(x[0]) === flat(y[0]) && (x.length === 1 || y.length === 1 || flat(x.join(' ')) === flat(y.join(' ')));
}

/** One entry for each: "Fauci" is "Anthony Fauci", "NCB" is "National Council on Bioethics (NCB)". */
function merged(entries, text) {
  const out = [];
  const people = entries.filter((e) => e.kind === 'person' && e.name.includes(' ')).map((e) => e.name);
  /** A last name alone is somebody's only when one person here has it. */
  const surnameOf = (short, full) => !short.includes(' ') && full.includes(' ') && flat(short) === flat(lastWord(full))
    && people.every((p) => flat(lastWord(p)) !== flat(short) || samePerson(p, full));
  const isSame = (a, b) => flat(a.name) === flat(b.name)
    || (a.kind === 'person' && b.kind === 'person' && (surnameOf(a.name, b.name) || surnameOf(b.name, a.name)
      || (a.name.includes(' ') && b.name.includes(' ') && samePerson(a.name, b.name))))
    || [[a, b], [b, a]].some(([x, y]) => /^[A-Z][A-Za-z&-]{1,9}$/.test(x.name) && text.includes(`${y.name} (${x.name})`));
  for (const e of entries) {
    const known = out.find((o) => isSame(o, e));
    if (!known) { out.push({ ...e }); continue; }
    const name = e.name.length > known.name.length ? e.name : known.name;
    // Who somebody is says more than one thing they did.
    if (DEED.test(known.role) && !DEED.test(e.role)) Object.assign(known, e);
    known.name = name;
  }
  return out;
}

/** "Trump campaign adviser Carter Page": the role between two names is the second one's. */
const isNextOnes = (role, name, quote) => new RegExp(`(?<![\\p{L}\\p{N}])${reText(lastWord(name))} ${reText(role)} \\p{Lu}`, 'u').test(oneLine(quote));

/** Where the source says it: the model's quote, else a sentence that has the name and nearly all of the role. */
function proofOf(entry, quote, texts) {
  const pieces = quote.split(/\s*(?:\[?\.{3}\]?|\[?…\]?)\s*/).map(flat).filter((q) => q.length > 8);
  const at = pieces.length > 0 && texts.find((t) => pieces.every((q) => t.flat.includes(` ${q} `)));
  if (at && isNamed(quote, entry) && shareOf(entry.role, quote) >= 0.6) return { at, quote };
  for (const t of texts) {
    const sentence = t.sentences.find((s) => isNamed(s, entry) && shareOf(entry.role, s) >= 0.8);
    if (sentence) return { at: t, quote: F.clip(sentence, 400) };
  }
  return null;
}

/** The model's lines that the source bears out, one for each name. */
function provenNames(answer, passages) {
  const texts = passages.map((p) => ({ ...p, flat: ` ${flat(p.text)} `, sentences: sentencesOf(oneLine(p.text)) }));
  // Where a name must stand at least once: "(Perfetti, 2007)" is a reference, not a mention.
  const prose = passages.map((p) => oneLine(p.text)).join('\n').replace(/\([^()]*\b(?:1[89]|20)\d\d[a-z]?[^()]*\)|\[[^[\]]*\b(?:1[89]|20)\d\d[a-z]?\]/g, (m) => (/^.\d{4}/.test(m) ? m : ' '));
  const out = [];
  for (const line of String(answer || '').split('\n')) {
    const cells = line.replace(/^\s*(?:[-*•]|\d+[.)])\s+/, '').replace(/^\||\|\s*$/g, '').split('|').map((c) => c.replace(/\*\*/g, '').trim());
    if (cells.length < 4) continue;
    const [said, kindSaid] = cells;
    let role = cells[cells.length - 1];
    let name = said.replace(/,?\s*\(?\b(?:1[89]|20)\d\d[a-z]?\)?$/, '').replace(/,?\s+et al\.?$/, '').replace(/^["“]+|["”]+$/g, '');
    let quote = cells.slice(2, -1).join(' ').replace(/^["“]+|["”]+$/g, '').trim();
    const kind = /\bet al\b/.test(said) ? 'person' : KINDS.find((k) => k === kindSaid.toLowerCase());
    const titled = kind === 'person' && TITLED.exec(name);
    if (titled) {
      name = titled[2];
      if (DEED.test(role) || EMPTY.test(role)) role = titled[1];
    }
    if (kind === 'person' && (EMPTY.test(role) || flat(name).includes(flat(role)) || flat(role) === flat(said))) role = titleBefore(name, quote) || role;
    if (!kind || !/\p{Lu}/u.test(name) || name.split(' ').length > 14 || flat(role).length < 3 || flat(role) === flat(name)) continue;
    if (kind === 'person') role = withoutName(role.replace(/^(?:an?\s|the\s)?(?:person|one) who\s|^(?:is|was|are|were)\s/i, ''), name);
    if (kind === 'other' || (kind === 'person' && /\s(?:&|and)\s/.test(name)) || !says(role, name, kind) || !isNamed(prose, { name, kind })) continue;
    // The model sometimes quotes another sentence than the one that says it.
    const proven = proofOf({ name, kind, role }, quote, texts);
    if (!proven) continue;
    const { at } = proven;
    quote = proven.quote;
    if (kind === 'person' && isNextOnes(role, name, quote)) continue;
    const numbers = F.numbersIn(quote);
    if (F.figuresIn(role).some((f) => !numbers.has(f.value))) continue;
    out.push({ name, kind, role: role.replace(/[.;,]+$/, ''), quote, chunkId: at.chunkId, source: at.source });
  }
  return merged(out, prose).sort((a, b) => a.source - b.source);
}

/**
 * Who and what the chapter's source tells about.
 * @param {Array<object>} chunks the passages, in order
 * @param {(prompt: string, maxTokens: number) => Promise<string>} ask one model call
 * @returns {Promise<Array<{name, kind, role, quote, chunkId, source}>>} `source` is N of [Source N].
 *   Never rejects: without an answer the chapter is written without this list.
 */
async function sourceNames(chunks, ask) {
  const names = namesIn(chunks);
  if (names.length === 0) return [];
  const passages = readingPassages(chunks);
  try {
    return provenNames(await ask(askPrompt(passages, names), Math.min(5000, 400 + 80 * names.length)), passages);
  } catch (err) {
    console.warn(`[Names] Not collected: ${err.message}`);
    return [];
  }
}

/** In a story: who the characters are. What each one does is for the story to tell. */
const whoIsWho = (names) => names.filter((n) => n.kind === 'person' && !DEED.test(n.role));

/** The part of the writing prompt that says who is who; '' without names. */
function namesForPrompt(names) {
  if (names.length === 0) return '';
  return `NAMES. The source says who or what these are. Where the compressed text first uses one, say so in the same sentence, in a few words ("Mei Chen, director of the clinic, found …"), and credit a finding or idea to the people named for it. Never make a list of them:\n${names
    .map((n) => `- ${n.name}: ${n.role} [Source ${n.source}]`).join('\n')}`;
}

/** The names the text leaves out, or uses without saying who or what they are. */
function missingNames(text, names) {
  const sentences = sentencesOf(text);
  return names.filter((n) => {
    const near = sentences.flatMap((s, i) => (isNamed(s, n) ? [s, sentences[i + 1] || ''] : [])).join(' ');
    return !near || (!DEED.test(n.role) && shareOf(n.role, near) < 0.5);
  });
}

module.exports = { KINDS, COMMON, TITLE, TITLED, DEED, EMPTY, BODY, flat, lastWord, samePerson, namesIn, provenNames, sourceNames, whoIsWho, namesForPrompt, missingNames };
