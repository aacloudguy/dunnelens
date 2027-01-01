'use strict';
/**
 * A book's list of names: the people, organizations, places, laws and works its chapters tell
 * about, one entry each, with who or what they are and the passage that says so. Read-only, no
 * model: every chapter keeps the proven names of its source (metadata `names`, synthesis/names.js).
 *
 * Names the book only mentions join them once they were collected (nameMentions.js), marked `mentioned`.
 *
 * Two names become one entry only when the book leaves no doubt. Otherwise both stay.
 */
const { getDatabase } = require('../../db/database');
const { readable } = require('../synthesis/fidelity');
const { getGlossary } = require('./glossary');
const { KINDS, COMMON, TITLE, TITLED, DEED, EMPTY, BODY, flat, lastWord, samePerson } = require('../synthesis/names');

/** The most statements shown for one name. */
const MAX_SAYS = 4;

const escaped = (t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const isAbbreviation = (t) => /^[A-Z][A-Za-z0-9&-]{1,9}$/.test(t) && (t.match(/[A-Z]/g) || []).length >= 2;
const words = (t) => flat(t).split(' ').filter(Boolean);

/** An office, not somebody: "Financial Officer (CFO)", "Deputy Commissioner for Operations", "NEC Director", "DAS". */
const OFFICE = /\([A-Z]{2,}\)|\s(?:for|of) the\s|(?:^|\s)(?:Vice|Deputy|Assistant|Senior|Principal|(?:Attorney|Inspector|Surgeon|Solicitor)s? General|(?:President|Officer|Director|Administrator|Counsel|Auditor|Chairman|Commissioner|Advis[eo]r|Chief)s?|Secretar(?:y|ies))(?=\s|$)|(?:^|\s|-)(?!I{2,3}$|IV$)[A-Z]{2,}s?$/;
const DOCTOR = new RegExp(`^(?:\\p{Lu}[\\p{L}-]+\\s){0,2}${TITLE}\\s+(?=\\p{Lu})`, 'u');

/** The small words of a last name: "van den Broek". Two spellings of a name may differ in what stands before them. */
const PARTICLES = /\s(?:(?:van|von|der|den|de|del|della|di|da|du|la|le|ten|ter)\s)+(?=\p{Lu})/gu;
const plainName = (name) => name.replace(PARTICLES, ' ');
/** A last name alone, "Broek" or "van den Broek". */
const isSurname = (name) => !plainName(` ${name}`.replace(/^ De /, ' de ')).trim().includes(' ');
const isOne = (a, b) => samePerson(plainName(a), plainName(b));

/** The name without what stands before it: "Geophysicist Dr. Mara Lin", "NIH Director Francis Collins". */
function bare(name) {
  const plain = name.replace(DOCTOR, '').replace(/\s+et al\b.*$/, '');
  const titled = TITLED.exec(plain);
  return titled ? titled[2] : plain;
}
const calm = (name) => (/\p{Ll}/u.test(name) || !name.includes(' ') ? name : name.toLowerCase().replace(/(?<!\p{L})\p{L}/gu, (c) => c.toUpperCase()));

/* ---------- what is said of a name ---------- */

const POST = /(?:^|[\s-])(?:\p{L}*(?:ologist|icist|ientist|omist|nomer|matician|ician|orian|ropher|ist|crat)|president|vice|secretary|director|chair(?:man|woman)?|senator|governor|representative|congress(?:man|woman)|justice|judge|attorney|general|admiral|colonel|captain|commander|commandant|lieutenant|specialist|professor|dean|administrator|commissioner|ambassador|minister|pope|king|queen|emperor|pharaoh|saint|chief|officer|adviser|advisor|counsel|fellow|researcher|engineer|author|editor|writer|poet|painter|artist|teacher|doctor|physician|surgeon|nurse|lawyer|leader|founder|owner|manager|member|pilot|technician|auditor|analyst|assistant|deputy|dictator|philosopher|inventor|explorer|god(?:dess)?|guardian|wife|husband|son|daughter|brother|sister|father|mother|friend|colleague|student|veterinarian|breeder|candidate|nominee|successor)s?(?=$|[\s,;-])/iu;
/** What should be done with an office is not what it is: "evaluate and eliminate directorates". */
const ORDER = /^(?:abolish|access|adopt|allow|amend|assist|build|conduct|consolidate|continue|coordinate|create|cut|develop|direct|eliminate|end|enforce|enhance|ensure|establish|evaluate|expand|facilitate|focus|implement|improve|increase|initiate|maintain|make|move|pass|politicize|prioritize|promote|protect|provide|reduce|reform|reintroduce|reject|remove|repeal|require|restore|return|review|revise|stop|streamline|strengthen|support|terminate|transfer|use|withdraw|work)\s/;

/** Not who or what it is: a movement in a story, a scrap of a sentence, or the other half of the name. */
function isScrap(role, kind, nameWords) {
  if (EMPTY.test(role) || /^(?:government|federal) \p{L}+$/iu.test(role) || /^chief$/i.test(role)) return true;
  if (/^(?:cannot|can|could|will|would|should|must|may|wants?|needs?|lacks?|is|are|was|were|has|have|had|and)\s/i.test(role)) return true;
  if (/^(?!acting|leading|founding|sitting|presiding|managing)\p{L}+ing\s(?!\p{Lu})/iu.test(role)) return true; // not "Wyoming Representative"
  if (/\s(?:like|of|for|with|to|and|or|by|in|the)$/i.test(role)) return true; // cut off
  if (kind !== 'person') return ORDER.test(role) || /^(?:under|over|by|with|from|in|on|at|to|as|after|before|during|like|against|about)\s/i.test(role);
  if (/^(?:over|by|with|in|on|to|as|after|before|during|like|against|about|across|under(?!\s(?:secretary|sheriff)))\s/i.test(role)) return true;
  if (/^(?:at|of|from)\s/i.test(role)) return !/\s\p{Lu}/u.test(role); // "at Utrecht University" is who they are
  if (/^\p{L}+\s(?:the|his|her|its|their|my|our|your)\s/iu.test(role) && !DEED.test(role)) return true;
  if (/^(?:face|tell|ask|address|call|follow|join|see|hear|watch|meet|thank|listen)\s/i.test(role)) return true;
  if (/^\p{Lu}\p{L}*$/u.test(role) && !POST.test(role)) return true; // "Rostova"
  // "Elena unbuckled her harness": a sentence about somebody.
  if (/^\p{Lu}\p{L}+\s\p{Ll}/u.test(role) && nameWords.has(words(role)[0]) && !POST.test(role)) return true;
  return words(role).every((w) => nameWords.has(w)) && !POST.test(role);
}

/** What it is comes before what it did or does. */
const THING = /\b(?:department|agency|office|bureau|division|board|council|committee|commission|company|corporation|organization|group|union|cartel|bank|university|school|institute|center|court|branch|party|program|law|act|rule|statute|amendment|decision|treaty|country|state|city|region|island|river|book|report|study|paper|journal|novel|handbook|textbook|story)s?\b/i;
const rank = (role, kind) => {
  if (kind === 'person') return POST.test(role) && !DEED.test(role) ? 0 : DEED.test(role) ? 1 : 2;
  return THING.test(role) ? 0 : 1;
};

/** The clearest statements first, each once: "Specialist" and "systems specialist" are one. */
function statements(told, kind, nameWords, names = []) {
  const said = new Map();
  for (const { role, chunkId } of told) {
    const text = readable(role).replace(/\s+/g, ' ').trim().replace(/^(?:an?|the)\s(?=\S)/i, '');
    if (!text || isScrap(text, kind, nameWords)) continue;
    const key = flat(text);
    if (names.some((n) => flat(n) === key)) continue; // only spells the name out
    const known = said.get(key);
    if (known) known.times += 1;
    else said.set(key, { role: text, chunkId, times: 1, rank: rank(text, kind), words: new Set(key.split(' ')) });
  }
  let all = [...said.values()];
  // A loose phrase is shown only when nothing better is known of the person.
  if (kind === 'person' && all.some((s) => s.rank < 2)) all = all.filter((s) => s.rank < 2);
  all.sort((a, b) => a.rank - b.rank || b.times - a.times); // stable: else in book order
  const out = [];
  for (const s of all) {
    const same = out.findIndex((o) => o.rank === s.rank
      && ([...s.words].every((w) => o.words.has(w)) || [...o.words].every((w) => s.words.has(w))));
    if (same < 0) out.push(s);
    else if (out[same].times === 1 && s.words.size > out[same].words.size) out[same] = s;
  }
  return out.slice(0, MAX_SAYS).map(({ role, chunkId }) => ({ role, chunkId }));
}

/* ---------- which names are one ---------- */

/**
 * Whether the book also has somebody else of this last name: "Bradley Smith" beside "Jerry Smith".
 * One pass over the text for all of them.
 */
function givenNamesInText(surnames, texts) {
  const found = new Map(surnames.map((s) => [s, new Map()]));
  if (surnames.length === 0) return found;
  const re = new RegExp(`(?<![\\p{L}\\p{N}’'-])(\\p{Lu}\\p{Ll}+)\\s(?:\\p{Lu}\\.\\s?)*(${surnames.map(escaped).join('|')})(?![\\p{L}\\p{N}-])`, 'gu');
  const small = new Set();
  for (const text of texts) {
    for (const m of text.matchAll(re)) found.get(m[2])?.set(m[1], (found.get(m[2]).get(m[1]) || 0) + 1);
  }
  const before = new Set([...found.values()].flatMap((m) => [...m.keys()]).map((w) => w.toLowerCase()));
  if (before.size) {
    const low = new RegExp(`(?<![\\p{L}\\p{N}])(${[...before].map(escaped).join('|')})(?![\\p{L}\\p{N}])`, 'gu');
    for (const text of texts) for (const m of text.matchAll(low)) small.add(m[1]);
  }
  // "Former Trump", "President Trump", "Under Trump": not given names.
  for (const m of found.values()) {
    for (const w of m.keys()) if (COMMON.has(w.toLowerCase()) || small.has(w.toLowerCase()) || POST.test(w) || BODY.test(w)) m.delete(w);
  }
  return found;
}

/**
 * @param {Array<{name, kind, role, chunkId}>} told in reading order
 * @param {{texts?: string[], glossary?: Array<{abbr, meanings}>}} book its passages and abbreviations
 * @returns {Array<{name, kind, also: string[], says: Array<{role, chunkId}>, chunkId, mentioned?: true}>} alphabetical.
 *   `told` with `mentioned` say nothing of the name; an entry of only such ones is `mentioned`
 */
function mergeNames(told, { texts = [], glossary = [] } = {}) {
  /* One group for each spelling. A single word may be a person here and a place there ("Washington"). */
  const groups = new Map();
  for (const t of told) {
    if (!KINDS.includes(t.kind) || t.kind === 'other') continue;
    const person = t.kind === 'person';
    // "Udall-who" is a dash without spaces; "Communications Act of" lost its year.
    const written = t.name.replace(/[-–—](?:who|which|that|the|and)$/, '').replace(/\s+of$/, '');
    const name = person ? bare(calm(written)) : written.replace(/^the\s/i, (m) => (t.kind === 'work' ? m : ''));
    if (person && OFFICE.test(name)) continue;
    const short = !person && /^(.+?)\s*\(([A-Z][A-Za-z0-9&-]{1,9})\)$/.exec(name);
    const full = short ? short[1] : name;
    const key = `${person && isSurname(full) ? 'person ' : ''}${flat(full.replace(/^the\s/i, ''))}`;
    if (!groups.has(key)) groups.set(key, { key, spellings: new Map(), abbrs: new Set(), told: [] });
    const g = groups.get(key);
    g.spellings.set(full, (g.spellings.get(full) || 0) + 1);
    if (short && isAbbreviation(short[2])) g.abbrs.add(short[2]);
    g.told.push(t);
  }
  const kindOf = (g) => {
    const n = {};
    const described = g.told.filter((t) => !t.mentioned);
    for (const t of described.length ? described : g.told) n[t.kind] = (n[t.kind] || 0) + 1;
    // A country acts, so the model sometimes calls it an organization.
    if (n.place && n.organization && !BODY.test(g.key)) return 'place';
    return Object.keys(n).sort((a, b) => n[b] - n[a])[0];
  };
  const spellingOf = (g) => [...g.spellings].sort((a, b) => b[1] - a[1])[0][0];
  let all = [...groups.values()].map((g) => ({ ...g, kind: kindOf(g), name: spellingOf(g), also: new Set(g.spellings.keys()) }));
  const join = (from, into) => {
    into.told.push(...from.told);
    for (const s of from.also) into.also.add(s);
    for (const a of from.abbrs) into.abbrs.add(a);
    if (from.kind === 'person' && from.name.split(' ').length > into.name.split(' ').length) into.name = from.name;
    all = all.filter((g) => g !== from);
  };
  const people = () => all.filter((g) => g.kind === 'person');

  /* People: "Competitive Enterprise Institute Kent Lassman" is Kent Lassman. */
  for (const g of people()) {
    const into = people().find((o) => o !== g && !isSurname(o.name) && g.name.endsWith(` ${o.name}`) && BODY.test(g.name.slice(0, -o.name.length)));
    if (into) { g.name = into.name; join(g, into); }
  }
  /* "Dustin J. Carmack" is Dustin Carmack; "George Bush" is nobody's when there are two of them. */
  const full = people().filter((p) => !isSurname(p.name));
  const oneWith = (g) => full.filter((o) => o !== g && isOne(o.name, g.name));
  const clear = full.filter((g) => { const o = oneWith(g); return o.every((x) => isOne(x.name, o[0].name)); });
  for (const g of clear) {
    const into = clear.find((o) => o !== g && all.includes(o) && isOne(o.name, g.name));
    if (into) join(g, into);
  }
  /* "Reagan" is Ronald Reagan when the book has no other, or when both hold the same post.
     "Elena" is Elena Rostova likewise. */
  const singles = people().filter((g) => isSurname(g.name));
  const inText = givenNamesInText(singles.map((g) => g.name), texts);
  const posts = (g) => new Set(g.told.map((t) => flat(t.role)).filter((x) => POST.test(x) && !DEED.test(x)));
  for (const g of singles) {
    const fulls = people().filter((o) => !isSurname(o.name));
    const byLast = fulls.filter((o) => flat(lastWord(o.name)) === flat(lastWord(g.name)));
    const fits = [...new Set([...byLast, ...fulls.filter((o) => flat(o.name.split(' ')[0]) === flat(g.name))])];
    const others = byLast.length ? [...(inText.get(g.name)?.keys() || [])].filter((w) => !fits.some((f) => words(f.name).includes(flat(w)))) : [];
    if (fits.length === 1 && others.length === 0) { join(g, fits[0]); continue; }
    const mine = posts(g);
    const alike = byLast.filter((o) => [...posts(o)].some((x) => mine.has(x)));
    if (alike.length === 1) join(g, alike[0]);
  }

  /* The rest: "OPM" is the Office of Personnel Management; "U.S. Air Force" the Air Force. */
  const things = () => all.filter((g) => g.kind !== 'person');
  const meaning = new Map(glossary.filter((e) => e.meanings.length === 1).map((e) => [e.abbr, e.meanings[0].name]));
  for (const g of things().filter((t) => isAbbreviation(t.name))) {
    const spelled = things().filter((o) => o !== g && o.abbrs.has(g.name));
    const full = meaning.get(g.name);
    const into = spelled.length === 1 ? spelled[0]
      : spelled.length === 0 && full ? things().find((o) => o !== g && flat(o.name) === flat(full.replace(/^the\s/i, ''))) : null;
    if (into) { into.abbrs.add(g.name); join(g, into); } else if (spelled.length === 0 && full) { g.abbrs.add(g.name); g.also.add(full); g.name = full; }
  }
  for (const g of things().filter((t) => /^(?:U\.S\.|United States)\s/.test(t.name))) {
    const into = things().find((o) => o !== g && o.kind === g.kind && flat(o.name) === flat(g.name.replace(/^(?:U\.S\.|United States)\s/, '')));
    if (into) join(g, into);
  }

  const nameWords = new Set(people().flatMap((p) => words(p.name)));
  return all.map((g) => {
    const abbr = g.kind !== 'person' && g.abbrs.size === 1 ? [...g.abbrs][0] : null;
    const first = g.told.find((t) => !t.mentioned);
    const name = abbr && g.name !== abbr ? `${g.name} (${abbr})` : g.name;
    return { name, kind: g.kind, also: [...g.also].filter((s) => s !== g.name), says: statements(g.told, g.kind, nameWords, [g.name, ...g.also]), chunkId: (first || g.told[0]).chunkId, ...(first ? {} : { mentioned: true }) };
  }).sort((a, b) => a.name.replace(/^the\s/i, '').localeCompare(b.name.replace(/^the\s/i, ''), 'en', { sensitivity: 'base' }));
}

const cache = new Map(); // book id -> { stamp, entries }

/** Changes when a chapter or a passage does. */
function stampOf(bookId) {
  const db = getDatabase();
  const c = db.prepare('SELECT COUNT(*) AS n, MAX(updated_at) AS last FROM semantic_chunks WHERE book_id = ?').get(bookId);
  const s = db.prepare('SELECT COUNT(*) AS n, MAX(updated_at) AS last FROM smart_chapters WHERE book_id = ?').get(bookId);
  return [c.n, c.last, s.n, s.last].join('|');
}

/** The names of a stored book. Kept until a chapter, a passage or the collected names change. */
function getNames(bookId) {
  const db = getDatabase();
  const mentions = require('./nameMentions').answered(bookId);
  const stamp = `${stampOf(bookId)}|${mentions.length}`;
  const known = cache.get(bookId);
  if (known?.stamp === stamp) return known.entries;
  const passages = new Map(db.prepare('SELECT id, text_content AS text FROM semantic_chunks WHERE book_id = ?').all(bookId).map((p) => [p.id, p.text || '']));
  const told = db.prepare(`
    SELECT json_extract(metadata_json, '$.names') AS names FROM smart_chapters
    WHERE book_id = ? AND json_type(metadata_json, '$.names') = 'array' ORDER BY sequence
  `).all(bookId).flatMap((r) => JSON.parse(r.names))
    // Only what can still be shown in the original.
    .filter((n) => n && typeof n.name === 'string' && typeof n.role === 'string' && passages.has(n.chunkId));
  const named = mentions.filter((m) => m.kind !== 'no').map((m) => ({ name: m.name, kind: m.kind, role: '', chunkId: m.chunkId, mentioned: true }));
  const entries = told.length + named.length === 0 ? [] : mergeNames([...told, ...named], { texts: [...passages.values()], glossary: getGlossary(bookId) });
  if (cache.size >= 8) cache.delete(cache.keys().next().value);
  cache.set(bookId, { stamp, entries });
  return entries;
}

module.exports = { getNames, mergeNames, stampOf };
