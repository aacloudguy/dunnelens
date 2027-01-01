'use strict';
/**
 * The distilled version of a Lens chapter: short facts, at most half as long as the Lens Reading,
 * made only when the user asks (one chapter in the Reader, or the whole book).
 *
 * The Lens sentences are numbered and every fact names the ones it comes from, so a fact leads to
 * its Lens sentence and from there to the original. A fact without a valid number is not kept. The
 * number of facts is capped, not only the words: a model does not keep to a word limit (trial of
 * 2026-12-29). When the answer is still too long, the model names the facts that can go and code
 * takes them out; what stays is never rewritten.
 *
 * The Lens Reading itself is never changed here, and it still has no length limit of its own.
 */
const crypto = require('crypto');
const { getDatabase } = require('../../db/database');
const smartChapterRepository = require('../../repositories/smartChapterRepository');
const { storedBlocks, blocksWithIds } = require('./lensEditService');
const { splitIntoSentences } = require('../semantic/provenanceResolver');
const { countWords } = require('../../utils/wordCount');
const F = require('../synthesis/fidelity');

const STORY_TYPES = new Set(['novel', 'fiction', 'narrative']);
/** A chapter shorter than this has nothing to distill. */
const MIN_WORDS = 80;
const TAG = /\[\s*S\s*\d+(?:\s*(?:,|;|and|&|-|–)\s*S?\s*\d+)*\s*\]/g;

/* ---------- the chapter, numbered ---------- */

const itemText = (item) => (typeof item === 'string' ? item : item?.text ?? '');

/**
 * The chapter with a number before every sentence, list item and table. The reader's own text is
 * left out: it is not the book's. `list[n - 1]` is sentence n; `k` counts sentences or items in its
 * block, and is null for a table.
 */
function numbered(smart) {
  const list = [];
  const out = [];
  const add = (block, k, text) => {
    list.push({ block: block.id, k, text });
    return `[S${list.length}] ${text}`;
  };
  for (const b of blocksWithIds(storedBlocks(smart))) {
    if (!b || b.origin === 'yours') continue;
    if (b.type === 'heading') out.push(`## ${b.text}`);
    else if (b.type === 'list') out.push((b.items || []).map((item, k) => `- ${add(b, k, itemText(item))}`).join('\n'));
    else if (b.type === 'table') out.push(add(b, null, [b.headers, ...(b.rows || [])].filter(Boolean).map((r) => r.join(' | ')).join('\n')));
    else if (['paragraph', 'quote', 'callout'].includes(b.type)) out.push(splitIntoSentences(b.text).map((s, k) => add(b, k, s)).join(' '));
  }
  const text = out.filter(Boolean).join('\n\n');
  return { text, list, words: countWords(text.replace(TAG, '')), hash: crypto.createHash('sha256').update(text).digest('hex') };
}

/* ---------- asking and reading ---------- */

const mostFacts = (words) => Math.max(2, Math.round((words * 0.4) / 20));

function factsPrompt(title, { text, words }, story) {
  return `Below is a chapter, "${title}", already compressed once. Every sentence has a number. Distill it: write what a reader must know who reads nothing else. It has ${words} words; write at most ${Math.round(words * 0.4)}.

This is a choice, not a retelling: write at most ${mostFacts(words)} facts in all, about 20 words each or fewer. First decide which points carry the whole chapter, from its beginning to its end; the rest is left out. Points that belong together become one fact. Do not go through the chapter sentence by sentence.

KEEP
${story ? `- The events that change something: decisions, discoveries, turning points, and why they happen.
- Who does, learns or decides it, and what changes between the characters.
- How the chapter ends.` : `- The main claims, conclusions, recommendations and rules.
- The key terms, each with its meaning in a few words.
- The figures that decide something.
- A list as one sentence with the names of its items only.`}
LEAVE OUT
${story ? '- Scenery, technical detail, minor characters, and anything that changes nothing later.' : '- Examples, evidence, background, minor names, secondary figures, and everything said twice.'}

ALWAYS
- State only what the numbered sentences say. Add nothing and conclude nothing.
- Keep what kind of statement it is. A guess, a condition, an opinion or a recommendation stays one: say whose it is ("The authors want ...").
- Keep the words that limit a statement, such as "unless", "only if", "up to", "about", "some" and "sometimes".
- Copy numbers, units and formulas exactly.

FORM: short facts.
- Group them under 2 to 6 short topic lines, each starting with "## ". A topic line names the subject, nothing more.
- Under each topic one line for each fact, starting with "- ". One fact is one short, complete sentence that can be understood alone: name its subject, no "it" or "this" that points to another line.
- End every fact with the numbers of the sentences it comes from: [S4] or [S4, S7].

CHAPTER
${text}

Write only the distilled text. No list of terms, names or items at the end.`;
}

const dropPrompt = (title, facts, k) => `This is a distilled version of the chapter "${title}", one statement on each line. It is too long: ${k} statements must go.

${facts.map((f, i) => `${i + 1}. ${f.text}`).join('\n')}

Which ${k} can a reader miss most easily? Choose details, examples, exceptions to small points and what another statement nearly says. Never choose the chapter's main claims, and leave no statement that needs a chosen one to be understood.
Answer with the ${k} numbers only, the least important first, separated by commas.`;

const figurePrompt = (wrong, list) => `Each fact below has a figure that its source does not have. Write each fact again from its source alone, in one short sentence, with the source's own figures or none.

${wrong.map((f, i) => `${i + 1}. FACT: ${f.text}\n   SOURCE: ${f.from.map((n) => list[n - 1].text).join(' ')}`).join('\n')}

Answer with one line for each: its number, a full stop, and the new fact.`;

/** "S4, S7-S9" as numbers. */
function numbersOf(tag) {
  const out = [];
  for (const m of tag.matchAll(/(\d+)\s*[-–]\s*S?\s*(\d+)|(\d+)/g)) {
    if (m[3]) out.push(Number(m[3]));
    else for (let n = Number(m[1]); n <= Number(m[2]) && n - m[1] < 40; n += 1) out.push(n);
  }
  return out;
}

const ended = (text) => text.replace(/([^.!?:$”"'’)\]])$/, '$1.');

/** The facts of an answer: { topic, text, from: sentence numbers }. A line that names no sentence of the chapter is dropped. */
function readFacts(answer, count) {
  const facts = [];
  let topic = '';
  for (const raw of String(answer || '').split('\n')) {
    const line = raw.trim();
    if (/^#+\s/.test(line)) {
      topic = line.replace(/^#+\s*/, '').replace(TAG, '').trim();
      continue;
    }
    const from = [...new Set((line.match(TAG) || []).flatMap(numbersOf))].filter((n) => n >= 1 && n <= count);
    const text = line.replace(TAG, '').replace(/^(?:[-*•]|\d+[.)])\s+/, '').replace(/\s+([.,;:!?])/g, '$1').replace(/([.!?])\1+$/, '$1').trim();
    if (text && from.length) facts.push({ topic, text: ended(text), from });
  }
  return facts;
}

/** Whether a figure of the fact is in none of the sentences it names. */
function strangeFigure(fact, list) {
  const have = F.numbersIn(F.withoutFormulas(fact.from.map((n) => list[n - 1].text).join(' ')));
  return [...F.numbersIn(F.withoutFormulas(fact.text))].some((n) => !have.has(n));
}

const wordsOf = (facts) => countWords(facts.map((f) => f.text).join('\n'));

async function ask(prompt, maxTokens, temperature = 0.2) {
  return require('../ai/aiService').generateText(prompt, {
    temperature, maxTokens, reasoning: { enabled: false }, longAnswer: true, usageStage: 'distill',
  });
}

/** Distills one chapter. Null when no fact could be read from two answers. */
async function distill(title, chapter, story) {
  const { list, words } = chapter;
  let facts = [];
  let model = null;
  for (let go = 0; go < 2 && facts.length === 0; go += 1) {
    const answer = await ask(factsPrompt(title, chapter, story), 3000);
    model = answer.model || null;
    facts = readFacts(answer.text, list.length);
  }
  if (facts.length === 0) return null;

  const wrong = facts.filter((f) => strangeFigure(f, list));
  if (wrong.length) {
    const { text } = await ask(figurePrompt(wrong, list), 100 + 80 * wrong.length, 0);
    for (const m of text.matchAll(/^\s*(\d+)\.\s+(?:FACT:\s*)?(.+)$/gm)) {
      const fact = wrong[Number(m[1]) - 1];
      if (fact) fact.text = ended(m[2].replace(TAG, '').trim());
    }
    facts = facts.filter((f) => !strangeFigure(f, list));
  }

  for (let go = 0; go < 2 && facts.length > 2 && wordsOf(facts) > words * 0.48; go += 1) {
    const over = wordsOf(facts) - words * 0.45;
    const k = Math.min(facts.length - 2, Math.ceil(over / (wordsOf(facts) / facts.length)));
    const { text } = await ask(dropPrompt(title, facts, k), 20 + 8 * k);
    const gone = new Set();
    let left = wordsOf(facts);
    for (const n of (text.match(/\d+/g) || []).map(Number)) {
      if (left <= words * 0.45 || gone.size >= facts.length - 2) break;
      if (n < 1 || n > facts.length || gone.has(n - 1)) continue;
      if (story && n === facts.length) continue; // how it ends
      gone.add(n - 1);
      left -= countWords(facts[n - 1].text);
    }
    facts = facts.filter((_, i) => !gone.has(i));
  }
  if (facts.length === 0) return null;
  return { model, words: wordsOf(facts), items: facts.map((f) => ({ topic: f.topic, text: f.text, from: f.from.map((n) => ({ block: list[n - 1].block, k: list[n - 1].k })) })) };
}

/** Whether the book tells a story. A book that could not be classified is called a novel too, so people must speak in it. */
function tellsStory(book) {
  if (!STORY_TYPES.has(book.content_type)) return false;
  const chunks = getDatabase().prepare('SELECT text_content FROM semantic_chunks WHERE book_id = ?').all(book.id);
  return require('../synthesis/synthesisService')._test.hasDialogue(chunks);
}

/* ---------- what is stored ---------- */

const rowOf = (chapterId) => getDatabase().prepare('SELECT * FROM distillations WHERE smart_chapter_id = ?').get(chapterId);

/** 'none' | 'ready' | 'stale' (the Lens Reading has changed since) | 'short' | 'unwritten' (no Lens Reading yet) */
function stateOf(smart, row, chapter = numbered(smart)) {
  if (smart.status !== 'generated') return 'unwritten';
  if (row) return row.source_hash === chapter.hash ? 'ready' : 'stale';
  return chapter.words < MIN_WORDS ? 'short' : 'none';
}

/** For the Reader. Null when there is no such Lens chapter. */
function getDistilled(chapterId) {
  const smart = smartChapterRepository.getById(chapterId);
  if (!smart) return null;
  const row = rowOf(chapterId);
  const run = runs.get(smart.book_id);
  return {
    available: true,
    smart_chapter_id: chapterId,
    state: stateOf(smart, row),
    running: !!run?.running && (run.current === chapterId || run.queue.includes(chapterId)),
    error: run?.failed.get(chapterId) ?? null,
    distilled: row ? { items: JSON.parse(row.items_json), words: row.words, lens_words: row.lens_words, model: row.model, created_at: row.created_at } : null,
  };
}

/** The chapters of a book that have no distilled version, or an old one, in order. */
function leftOf(bookId) {
  return smartChapterRepository.getByBookId(bookId)
    .filter((c) => ['none', 'stale'].includes(stateOf(c, rowOf(c.id)))).map((c) => c.id);
}

/* ---------- making them ---------- */

const runs = new Map(); // book id -> { running, stopped, queue, current, done, startedAt, waited0, error, failed, stop }

/** Seconds a chapter took on this computer, from the last ones made; null before the first. */
function usualSeconds() {
  return getDatabase().prepare('SELECT AVG(seconds) AS s FROM (SELECT seconds FROM distillations WHERE seconds IS NOT NULL ORDER BY created_at DESC LIMIT 20)').get().s;
}

const minutes = (seconds) => (seconds === null ? null : Math.max(1, Math.round(seconds / 60)));

/** For the book page: how many chapters have one, how many are left, and how a run is going. */
function status(bookId) {
  const run = runs.get(bookId);
  const states = smartChapterRepository.getByBookId(bookId).map((c) => stateOf(c, rowOf(c.id)));
  const count = (s) => states.filter((x) => x === s).length;
  const running = !!run?.running;
  const left = count('none') + count('stale');
  const togo = running ? run.queue.length + (run.current ? 1 : 0) : left;
  const each = usualSeconds();
  return {
    running, stopping: running && run.stopped, done: running ? run.done : 0, total: running ? run.done + togo : 0,
    ready: count('ready'), stale: count('stale'), left, short: count('short'),
    minutesLeft: togo > 0 ? minutes(each === null ? null : each * togo) : null,
    error: run?.error ?? null, failed: run ? run.failed.size : 0,
  };
}

async function work(book, run) {
  const db = getDatabase();
  const { stopwatchNow } = run;
  const story = tellsStory(book);
  let unread = 0; // chapters in a row without a readable answer
  while (run.queue.length > 0 && !run.stopped) {
    const id = run.queue.shift();
    run.current = id;
    const smart = smartChapterRepository.getById(id);
    if (smart?.status === 'generated') {
      const chapter = numbered(smart);
      const from = stopwatchNow();
      const made = await distill(smart.title || '', chapter, story);
      if (made) {
        unread = 0;
        run.failed.delete(id);
        if (smartChapterRepository.getById(id)) { // not deleted meanwhile
          db.prepare(`INSERT OR REPLACE INTO distillations
            (smart_chapter_id, book_id, items_json, words, lens_words, source_hash, model, seconds, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
            .run(id, book.id, JSON.stringify(made.items), made.words, chapter.words, chapter.hash, made.model, (stopwatchNow() - from) / 1000, new Date().toISOString());
        }
      } else {
        unread += 1;
        run.failed.set(id, 'The language model’s answer could not be read. Try again, or choose another model (Settings → AI).');
        if (unread === 2) throw new Error('The language model’s answers could not be read. Another model may do better (Settings → AI).');
      }
    }
    run.current = null;
    run.done += 1;
  }
}

/**
 * Starts distilling, or adds a chapter to the run that is going; at once back. With a chapter: that
 * one, even when it has a distilled version. Without: every chapter that has none or an old one.
 * Null when there is nothing to do. The promise in `finished` is for tests; it never rejects.
 */
function start(book, chapterId = null) {
  const going = runs.get(book.id);
  if (going?.running && !going.stopped) {
    if (!chapterId) going.queue.push(...leftOf(book.id).filter((id) => id !== going.current && !going.queue.includes(id)));
    else if (chapterId !== going.current) going.queue = [chapterId, ...going.queue.filter((id) => id !== chapterId)]; // comes next
    return { finished: going.finished };
  }
  if (going?.running) return { finished: going.finished }; // stopping: ask again when it has ended
  const queue = chapterId ? [chapterId] : leftOf(book.id);
  if (queue.length === 0) return null;
  const turnstile = require('../ai/turnstile');
  const run = { running: true, stopped: false, queue, current: null, done: 0, error: null, failed: new Map(), stop: () => {},
    stopwatchNow: () => Date.now() - turnstile.modelWaitedMs() };
  runs.set(book.id, run);
  run.finished = require('../ai/usageContext').isolated({ bookId: book.id, stage: 'distill' }, () => turnstile.atLength(() => turnstile.stoppable(async (stop) => {
    run.stop = stop;
    try {
      await work(book, run);
    } catch (err) {
      if (!run.stopped) {
        run.error = err.message;
        if (run.current) run.failed.set(run.current, err.message);
        console.warn(`[Distill] Stopped: ${err.message}`);
      }
    } finally {
      run.running = false;
      run.current = null;
      run.queue = [];
    }
  })));
  return { finished: run.finished };
}

/** Ends after the chapter that is being distilled; what was made stays. */
function stop(bookId) {
  const run = runs.get(bookId);
  if (!run?.running) return;
  run.stopped = true;
  run.stop();
}

module.exports = { numbered, readFacts, distill, tellsStory, getDistilled, status, start, stop };
