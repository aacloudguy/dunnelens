'use strict';
/**
 * Names a book only mentions: "Suez Canal" in a passage that says nothing of it. The chapters keep
 * the names their source tells something about (synthesis/names.js); these are the others, collected
 * when the user asks for them (Collect names on the book page).
 *
 * Code finds the capitalised phrases. Most are not names ("Merit Pay", headings, terms), so the
 * model sorts them: one of five kinds, or no. It is asked once for each phrase of a book, SIZE at a
 * time, and can add none of its own. Every answer is stored, "no" too, so a run that was stopped goes
 * on where it was and a later one asks only for what is new. Chapters are never changed.
 */
const { getDatabase } = require('../../db/database');
const F = require('../synthesis/fidelity');
const N = require('../synthesis/names');

const KINDS = ['person', 'organization', 'place', 'law', 'work'];
const SIZE = 40;
const BODY = /\b(?:Universit(?:y|ies)|College|Institute|Center|Centre|Foundation|Agency|Department|Association|Program)\b/;
const PRINTED = /\b(?:Report|Review|Survey|Journal|Strategy|Handbook|Guide|Bulletin|Proceedings)$/;

const escaped = (t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const oneLine = (s) => F.readable(s).replace(/\u00AD/g, '').replace(/\s+/g, ' ').trim();

/* ---------- finding them ---------- */

/** Letters that stand for a character the finder would cut a name at. */
const MASK = { '’': '\u02BC', "'": '\u02BC', '/': '\u01C0', ' ': '\u01C2' };
const GROUP = "(?:People|Peoples|Workers?|Women|Men|Children|Veterans?|Farmers|Consumers|Citizens|Teachers|Nurses|Writers|Mothers|Seamen|Bankers|Lawyers)";
const PLURAL_NAME = new RegExp(`(?<![\\p{L}\\p{N}])(${GROUP})[’'](s?)(?=\\s\\p{Lu})`, 'gu');
/** A line that is a name and nothing else, as in a list of members. */
const NAME_LINE = /^\s*(?:[•*-]\s+)?(?:The\s)?\p{Lu}[^\s.,;:!?]*(?:\s(?:of|for|and|the|on|in|to|a|an|&|\p{Lu}[^\s.,;:!?]*))*\s*$/u;
/** The lines of such a list do not run into one name. A heading or a wrapped line has no such neighbour. */
function listedApart(text) {
  const lines = text.split('\n');
  const isName = lines.map((l) => l.length < 90 && NAME_LINE.test(l) && !/\s(?:of|for|and|the|on|in|to|a|an|&)\s*$/.test(l));
  const written = lines.map((l, i) => i).filter((i) => lines[i].trim());
  const listed = new Set(written.filter((i, n) => isName[i] && (isName[written[n - 1]] || isName[written[n + 1]])));
  return lines.map((l, i) => (listed.has(i) ? `${l}, ` : l)).join('\n');
}
/** "People's Republic of China", "HIV/AIDS Program" and "Individuals with Disabilities Education Act" are one name each. */
const mask = (text) => listedApart(String(text || '').replace(/\u00AD/g, ''))
  .replace(PLURAL_NAME, `$1${MASK['’']}$2`)
  .replace(/\b([A-Z]{2,6})\/([A-Z]{2,6})(?=\s\p{Lu})/gu, `$1${MASK['/']}$2`)
  .replace(/(\p{Lu}\p{L}+)\swith\s(?=(?:\p{Lu}\p{L}+\s){1,4}Act\b)/gu, `$1${MASK[' ']}with${MASK[' ']}`);
const unmask = (text) => text.replace(/\u02BC/g, '’').replace(/\u01C0/g, '/').replace(/\u01C2/g, ' ');
/** For looking a name up in the text, which may have the other apostrophe, or the number of a note after it: "Natural Gas Act⁸". */
const patternOf = (name) => new RegExp(`(?<![\\p{L}\\p{Nd}])${escaped(name).replace(/’/g, "[’']").replace(/ /g, '\\s')}(?![\\p{L}\\p{Nd}])`, 'u');

/** "National Hurricane Center and National Weather Service" are two, "Health and Human Services" is one. */
function apart(name) {
  const at = [...name.matchAll(/\s(?:and|&)\s(the\s)?/g)].find((m) => {
    const left = name.slice(0, m.index);
    const right = name.slice(m.index + m[0].length);
    if (!right.includes(' ') && !/^[A-Z]{2,8}$/.test(right)) return false; // "Historically Black Colleges and Universities"
    return new RegExp(`(?:\\bUniversity of \\p{Lu}\\p{L}+|${N.BODY.source}|\\b[A-Z]{2,8})$`, 'u').test(left) || /^[A-Z]{2,8}\b/.test(right)
      || (m[1] && N.BODY.test(left) && N.BODY.test(right));
  });
  return at ? [name.slice(0, at.index), ...apart(name.slice(at.index + at[0].length))] : [name];
}

/** The phrase as it is asked for: "President Ronald Reagan" is Ronald Reagan. Null for what cannot be a name. */
function tidy(phrase) {
  let name = phrase;
  for (let i = 0; i < 2; i += 1) {
    const titled = N.TITLED.exec(name);
    if (titled && !/^(?:of|for)\b/.test(titled[2])) [, , name] = titled;
  }
  name = name.replace(/^\p{Lu}\p{L}*(?:ologist|icist|omist|istorian|resident-elect|ongressman|ongresswoman)\s(?=\p{Lu}\p{L}+\s\p{Lu})/u, '').replace(new RegExp(`^(?:${N.TITLE}\\s+)+`, 'u'), '').replace(/^\S+ing\s(?:.*\s)?the\s(?=.*\bAct$)|^\p{Lu}\p{L}+\sthe\s(?=.*\bAct$)/u, '');
  if (name.length < 3 || /^(?:Departments|Secretaries|Directors|Ministries|Universities|Offices) of\b/.test(name)) return null;
  return name;
}

/** The phrase with the words around it, for the model. */
function around(text, name) {
  const m = patternOf(name).exec(text);
  if (!m) return null;
  const before = text.slice(0, m.index).split(' ').slice(-14).join(' ');
  const after = text.slice(m.index + m[0].length).split(' ').slice(0, 12).join(' ');
  return `${before}${m[0]}${after}`;
}

/**
 * The phrases of a book that its described names do not cover, each once, in reading order.
 * A long report takes seconds, so other requests get their turn between chapters.
 * @param {Array<Array<{id, textContent, section_heading}>>} chapters each one's passages
 * @param {Array<{name, also, kind}>} described
 * @returns {Promise<Array<{key, name, chunkId, says: string[]}>>}
 */
async function phrasesIn(chapters, described = []) {
  const known = new Set();
  const surnames = new Set();
  for (const e of described) {
    for (const written of [e.name, ...e.also]) {
      const abbr = /\(([^)]*)\)$/.exec(written);
      for (const n of [written, written.replace(/\s*\([^)]*\)$/, ''), abbr ? abbr[1] : '']) if (n) known.add(N.flat(n.replace(/^the\s/i, '')));
      if (e.kind === 'person') surnames.add(N.flat(N.lastWord(written)));
    }
  }
  const found = new Map();
  for (const passages of chapters) {
    await new Promise((resolve) => { setImmediate(resolve); });
    const texts = new Map();
    const textAt = (i) => { if (!texts.has(i)) texts.set(i, oneLine(passages[i].textContent)); return texts.get(i); };
    const names = N.namesIn(passages.map((p) => ({ ...p, textContent: mask(p.textContent) })))
      .flatMap((n) => apart(unmask(n.name)).map((name) => ({ name: tidy(name), sources: n.sources })));
    for (const { name, sources } of names) {
      if (!name) continue;
      const key = N.flat(name.replace(/^the\s/i, ''));
      if (!key || known.has(key) || (!name.includes(' ') && surnames.has(key))) continue;
      const entry = found.get(key) || { key, name, chunkId: null, says: [] };
      for (const s of sources) {
        if (entry.says.length >= 2) break;
        const said = around(textAt(s - 1), name);
        if (!said) continue;
        entry.chunkId = entry.chunkId || passages[s - 1].id;
        if (!entry.says.includes(said)) entry.says.push(said);
      }
      // Without a place to show it in the original it is not listed.
      if (entry.chunkId) found.set(key, entry);
    }
  }
  return [...found.values()];
}

/* ---------- asking ---------- */

const askPrompt = (title, list) => `These are capitalised phrases found in the book "${title}", each with a piece of the text around it. Most are not names. Say for each whether it is the proper name of one particular person, organization, place, law or work, as it stands.

KINDS
- person: a named human, god or character. Not a job title ("Deputy Director") and not a title with only an office.
- organization: a named body: agency, office, company, university, team, party.
- place: a named country, region, city, river, building, ship or station.
- law: a named act, treaty, rule, order or court case.
- work: a named book, article, report, journal, film, programme of record or data set.
- no: everything else. Headings, terms, methods, theories, measures, substances, species, products, medicines, apps, job titles, nationalities and peoples, dates, exclamations, ordinary words that only have a capital, two names run together, and a name that is cut off or has extra words stuck to it.
An abbreviation of a name counts as that name (HEA for a law, NIH for an agency). A last name alone counts as a person.
When in doubt, answer no.

PHRASES
${list.map((p, i) => `${i + 1}. ${p.name}\n${p.says.map((s) => `   … ${s} …`).join('\n')}`).join('\n')}

Answer with one line for each of the ${list.length} phrases, in order: NUMBER | PHRASE | KIND
Nothing else.`;

/** The kind the name itself says, where the model often errs: a university is no place. */
function settled(kind, name) {
  if (kind === 'no') return kind;
  if (/\bAct$/.test(name)) return 'law';
  return (kind === 'place' || kind === 'work') && BODY.test(name) && !PRINTED.test(name) ? 'organization' : kind;
}

/** @returns {Map<string, string>} key -> kind or 'no'; a line counts only for a phrase that was asked, whatever its number */
function readAnswer(answer, list) {
  const out = new Map();
  const asked = new Map(list.map((p) => [N.flat(p.name), p]));
  for (const line of String(answer || '').split('\n')) {
    const m = /^\s*\|?\s*\d+\s*[.|)]\s*(.*?)\s*\|\s*\**(\w+)\**\s*\|?\s*$/.exec(line);
    const phrase = m && asked.get(N.flat(m[1]));
    const kind = m && m[2].toLowerCase();
    if (!phrase || (kind !== 'no' && !KINDS.includes(kind))) continue;
    out.set(phrase.key, settled(kind, phrase.name));
  }
  return out;
}

/* ---------- a stored book ---------- */

/** Every answer whose passage still exists. */
const answered = (bookId) => getDatabase().prepare(`
  SELECT m.name_key AS key, m.name, m.kind, m.chunk_id AS chunkId FROM name_mentions m
  JOIN semantic_chunks c ON c.id = m.chunk_id WHERE m.book_id = ? ORDER BY m.rowid
`).all(bookId);

const cache = new Map(); // book id -> { stamp, phrases: Promise }

function phrasesOf(bookId) {
  const db = getDatabase();
  const { getNames, stampOf } = require('./nameIndex');
  const stamp = stampOf(bookId);
  if (cache.get(bookId)?.stamp === stamp) return cache.get(bookId).phrases;
  const passages = new Map(db.prepare('SELECT id, text_content AS textContent, section_heading FROM semantic_chunks WHERE book_id = ?').all(bookId).map((p) => [p.id, p]));
  const chapters = db.prepare('SELECT planned_source_section_ids AS ids FROM smart_chapters WHERE book_id = ? ORDER BY sequence').all(bookId).map((c) => {
    let ids = [];
    try { ids = JSON.parse(c.ids || '[]'); } catch { /* no plan */ }
    return (Array.isArray(ids) ? ids : []).map((id) => passages.get(id)).filter(Boolean);
  });
  const phrases = phrasesIn(chapters, getNames(bookId).filter((e) => !e.mentioned));
  if (cache.size >= 8) cache.delete(cache.keys().next().value);
  cache.set(bookId, { stamp, phrases });
  phrases.catch(() => cache.delete(bookId));
  return phrases;
}

async function leftOf(bookId) {
  const phrases = await phrasesOf(bookId);
  const done = new Set(answered(bookId).map((a) => a.key));
  return phrases.filter((p) => !done.has(p.key));
}

/* ---------- collecting ---------- */

const runs = new Map(); // book id -> { running, done, total, startedAt, waited0, stopped, error, stop }

/** @returns {Promise<{ running, stopping, done, total, minutesLeft: number|null, left, collected, error: string|null }>} */
async function status(bookId) {
  const run = runs.get(bookId);
  const collected = getDatabase().prepare("SELECT COUNT(*) AS n FROM name_mentions WHERE book_id = ?").get(bookId).n > 0;
  const error = run?.error ?? null;
  if (!run?.running) return { running: false, stopping: false, done: 0, total: 0, minutesLeft: null, left: (await leftOf(bookId)).length, collected, error };
  const { done, total } = run;
  const worked = Date.now() - run.startedAt - (require('../ai/turnstile').modelWaitedMs() - run.waited0);
  return { running: true, stopping: run.stopped, done, total, left: total - done, collected, error,
    minutesLeft: done > 0 && worked > 0 ? Math.max(1, Math.round(((worked / done) * (total - done)) / 60_000)) : null };
}

/** One call; the answers that could be read. */
async function askFor(title, list) {
  const { text } = await require('../ai/aiService').generateText(askPrompt(title, list), {
    temperature: 0, maxTokens: 200 + 30 * list.length, reasoning: { enabled: false }, longAnswer: true, usageStage: 'names',
  });
  return readAnswer(text, list);
}

async function work(book, run, left) {
  const db = getDatabase();
  const put = db.prepare('INSERT OR REPLACE INTO name_mentions (book_id, name_key, name, kind, chunk_id, created_at) VALUES (?, ?, ?, ?, ?, ?)');
  const exists = db.prepare('SELECT 1 FROM books WHERE id = ?');
  const passage = db.prepare('SELECT 1 FROM semantic_chunks WHERE id = ?');
  let unread = 0; // batches in a row without one answer
  for (let i = 0; i < left.length && !run.stopped; i += SIZE) {
    const list = left.slice(i, i + SIZE);
    const kinds = await askFor(book.title, list);
    // What is missing is asked for once more, in smaller pieces: one odd phrase can spoil a long answer.
    const again = list.filter((p) => !kinds.has(p.key));
    for (let j = 0; j < again.length && !run.stopped; j += 10) {
      for (const [key, kind] of await askFor(book.title, again.slice(j, j + 10))) kinds.set(key, kind);
    }
    unread = kinds.size === 0 ? unread + 1 : 0;
    if (unread === 2) throw new Error('The language model’s answers could not be read. Another model may do better (Settings → AI).');
    if (!exists.get(book.id)) return; // deleted meanwhile
    db.transaction(() => {
      for (const p of list) {
        // Asked twice without an answer: not a name. After Stop it was not asked twice, and stays left.
        const kind = kinds.get(p.key) || (kinds.size > 0 && !run.stopped ? 'no' : null);
        if (kind && passage.get(p.chunkId)) put.run(book.id, p.key, p.name, kind, p.chunkId, new Date().toISOString());
      }
    })();
    run.done += list.length;
  }
}

/**
 * Starts collecting; at once back. Null when the book has nothing left to ask.
 * The promise in `finished` is for tests; it never rejects.
 */
async function start(book) {
  const left = await leftOf(book.id);
  if (runs.get(book.id)?.running) return { finished: runs.get(book.id).finished };
  if (left.length === 0) return null;
  const turnstile = require('../ai/turnstile');
  const run = { running: true, stopped: false, done: 0, total: left.length, startedAt: Date.now(), waited0: turnstile.modelWaitedMs(), error: null, stop: () => {} };
  runs.set(book.id, run);
  run.finished = require('../ai/usageContext').isolated({ bookId: book.id, stage: 'names' }, () => turnstile.atLength(() => turnstile.stoppable(async (stop) => {
    run.stop = stop;
    try {
      await work(book, run, left);
    } catch (err) {
      if (!run.stopped) {
        run.error = err.message;
        console.warn(`[Names] Collecting stopped: ${err.message}`);
      }
    } finally {
      run.running = false;
    }
  })));
  return { finished: run.finished };
}

/** Ends after the call that is going; what was answered stays. */
function stop(bookId) {
  const run = runs.get(bookId);
  if (!run?.running) return;
  run.stopped = true;
  run.stop();
}

module.exports = { phrasesIn, readAnswer, answered, status, start, stop };
