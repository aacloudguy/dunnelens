/**
 * Words for what the language model is doing (GET /api/ai/activity), shown on every page: in the
 * sidebar, or in the top band while the sidebar is hidden. Help: "model-activity".
 */

export interface ModelCall {
  state: 'queued' | 'sent' | 'answered' | 'failed';
  stage: string | null;
  bookId: string | null;
  bookTitle: string | null;
  /** On another computer or with a provider, not on this computer. */
  remote: boolean;
  /** The provider's name, or the other computer's address. */
  name: string | null;
  since: string | null;
}

/** Why a shared computer does not let DunneLens in: it asks for a code, got too many wrong ones, shows another certificate, or is from before 0.2. */
export type NotLetIn = 'code' | 'too_many' | 'certificate' | 'outdated';

/** A shared computer where DunneLens waits for its turn, is not let in (`needs_token`, with `why`), or was stopped by its owner (turnstile.js). */
export interface TurnHold {
  state: 'waiting' | 'paused' | 'needs_token';
  why?: NotLetIn;
  /** "Waiting for a turn on studio, 2nd in line" */
  text: string;
  /** Who has the computer now, or why the owner stopped DunneLens. */
  reason: string | null;
  since: string;
}

const GOES_ON: Record<NotLetIn, string> = {
  code: 'it goes on when you enter the code',
  too_many: 'it goes on by itself',
  certificate: 'it goes on when you enter a new code',
  outdated: 'it goes on when that computer is updated and you enter its code',
};

export interface ModelActivitySnapshot {
  call: ModelCall | null;
  sent: number;
  queued: number;
  recent: ModelCall | null;
  /** Source checks, and chapters whose sentences are being matched for Compare. */
  checks: Array<{ kind?: 'sources' | 'sentences'; bookId: string; bookTitle: string | null; done: number; total: number; since: string | null }>;
  waiting: {
    reason: 'soon' | 'busy' | 'unavailable';
    chapters: number;
    books: Array<{ bookId: string; bookTitle: string | null }>;
  } | null;
  holds?: TurnHold[];
}

export interface ModelActivityText {
  /** `working`: going on now. `done` / `failed`: the last request just ended. `waiting`: not started. */
  tone: 'working' | 'done' | 'failed' | 'waiting';
  title: string;
  /** What it is doing, and for which book. */
  task: string | null;
  /** How long so far, what else waits, or why it waits. */
  notes: string[];
  bookId: string | null;
  /** Stopped by the owner of a shared computer: goes on only when the user says so. */
  paused?: boolean;
  /** A shared computer does not let DunneLens in: Sharing computers says what to do. */
  stopped?: boolean;
  /** It asks for a code: goes on when it is entered. The words of the link to the field. */
  enterCode?: string;
}

/** Stages of the cost ledger (usageContext.js), in the words of the import's steps. */
const STAGE_WORDS: Record<string, string> = {
  synthesis: 'Writing a chapter',
  classify: 'Sorting sections',
  outline: 'Planning chapters',
  synopsis: 'Writing the synopsis',
  summary: 'Writing a summary',
  question: 'Answering a question',
  bibliography: 'Reading the book’s details',
  attribution: 'Checking sources',
  names: 'Collecting names',
  distill: 'Distilling a chapter',
};

function duration(totalSeconds: number): string {
  const s = Math.max(0, Math.round(totalSeconds));
  if (s < 60) return `${s} s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m} min`;
  return `${Math.floor(m / 60)} h ${m % 60} min`;
}

const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
const withBook = (words: string, title: string | null) => (title ? `${words}: ${title}` : words);
const where = (call: ModelCall) =>
  call.remote ? `Language model on ${call.name ?? 'another computer'}` : 'Language model on this computer';

function waitingNote(waiting: NonNullable<ModelActivitySnapshot['waiting']>): string {
  return `${count(waiting.chapters, 'chapter waits', 'chapters wait')} for a source check`;
}

/** Null when nothing runs, has just ended, or waits. */
export function describeModelActivity(data: ModelActivitySnapshot, now: number): ModelActivityText | null {
  const hold = data.holds?.[0];
  const text = describeWork(data, now);
  if (!hold) return text;
  // A request at work on the other computer comes first; the wait here is a note to it.
  if (hold.state === 'waiting' && data.call?.state === 'sent') return { ...text!, notes: [...text!.notes, hold.text] };
  const working = data.call || data.checks.length > 0 ? text : null;
  return {
    tone: 'waiting',
    title: hold.text,
    task: working?.task ?? null,
    notes: [
      ...(hold.state === 'paused' ? ['nothing is lost', 'resume when you want it to go on']
        : hold.state === 'needs_token' ? ['nothing is lost', GOES_ON[hold.why ?? 'code']] : [`waiting ${duration((now - Date.parse(hold.since)) / 1000)} so far`]),
      ...(hold.reason ? [hold.reason] : []),
    ],
    bookId: working?.bookId ?? null,
    ...(hold.state === 'paused' ? { paused: true } : {}),
    ...(hold.state === 'needs_token' ? { stopped: true } : {}),
    ...(hold.state === 'needs_token' && hold.why !== 'outdated' && hold.why !== 'too_many'
      ? { enterCode: hold.why === 'certificate' ? 'Enter a new code' : 'Enter the code' }
      : {}),
  };
}

function describeWork(data: ModelActivitySnapshot, now: number): ModelActivityText | null {
  const { call, recent, waiting } = data;
  const check = data.checks.find((c) => c.kind !== 'sentences') ?? data.checks[0] ?? null;

  if (call) {
    const checking = call.stage === 'attribution' ? data.checks.find((c) => c.kind !== 'sentences' && c.bookId === call.bookId) : undefined;
    const words = checking
      ? `Checking sources, ${checking.done} of ${checking.total} chapters done`
      : (call.stage && STAGE_WORDS[call.stage]) || 'Working';
    const notes: string[] = [];
    if (call.state === 'sent') {
      const secs = call.since ? (now - Date.parse(call.since)) / 1000 : 0;
      notes.push(secs >= 5 ? `waiting ${duration(secs)} so far` : 'request sent');
      if (data.sent > 1) notes.push(`${count(data.sent - 1, 'other request', 'other requests')} at work`);
      if (data.queued > 0) notes.push(`${count(data.queued, 'request', 'requests')} next in line`);
    } else {
      notes.push(`${count(data.queued, 'request waits', 'requests wait')} for ${data.queued === 1 ? 'its' : 'their'} turn`);
    }
    if (waiting) notes.push(waitingNote(waiting));
    return {
      tone: call.state === 'sent' ? 'working' : 'waiting',
      title: where(call),
      task: withBook(words, call.bookTitle),
      notes,
      bookId: call.bookId,
    };
  }

  if (check) {
    return {
      tone: 'working',
      title: check.kind === 'sentences' ? 'Matching sentences' : 'Checking sources',
      task: withBook(`${check.done} of ${check.total} chapters done`, check.bookTitle),
      notes: waiting ? [waitingNote(waiting)] : [],
      bookId: check.bookId,
    };
  }

  if (recent) {
    const failed = recent.state === 'failed';
    return {
      tone: failed ? 'failed' : 'done',
      title: where(recent),
      task: withBook((recent.stage && STAGE_WORDS[recent.stage]) || 'Request', recent.bookTitle),
      notes: [failed ? 'no usable answer' : 'answered', ...(waiting ? [waitingNote(waiting)] : [])],
      bookId: recent.bookId,
    };
  }

  if (waiting) {
    const one = waiting.books.length === 1 ? waiting.books[0] : null;
    const why = {
      soon: 'starts about 2 minutes after DunneLens opens',
      busy: 'starts when nothing else is running',
      unavailable: 'the models did not answer: tries again the next time DunneLens opens',
    }[waiting.reason];
    return {
      tone: 'waiting',
      title: 'Source check waiting',
      task: withBook(count(waiting.chapters, 'chapter', 'chapters'), one ? one.bookTitle : `${waiting.books.length} books`),
      notes: [why],
      bookId: one ? one.bookId : null,
    };
  }
  return null;
}
