'use strict';
/**
 * Highlights and notes on the Lens Reading (chunk 4b, docs/LENS_EDITING_AND_ANNOTATIONS.md).
 *
 * An annotation covers one or more ranges of a Lens chapter's plain text (anchor.js), has a
 * colour, a typeface and an optional note. It is stored apart from the Lens text: editing or
 * re-synthesising a chapter never deletes one. Each read resolves where it now sits; one whose
 * words are gone is "orphaned" and stays until the reader deletes it or erases the book.
 */

const crypto = require('crypto');
const annotationRepository = require('../../repositories/annotationRepository');
const smartChapterRepository = require('../../repositories/smartChapterRepository');
const { getDatabase } = require('../../db/database');
const { resolveAnnotations, unitsOf, chapterBlocks, PREFIX_LEN } = require('./anchor');

const COLOURS = ['yellow', 'green', 'blue', 'pink', 'purple'];
const FONTS = ['reading', 'italic', 'sans', 'display', 'mono'];
const MAX_RANGES = 200;
const MAX_RANGE_TEXT = 20000;
const MAX_NOTE = 10000;

class AnnotationError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

function checkColour(c) {
  if (!COLOURS.includes(c)) throw new AnnotationError(`Colour must be one of ${COLOURS.join(', ')}.`);
  return c;
}
function checkFont(f) {
  if (!FONTS.includes(f)) throw new AnnotationError(`Font must be one of ${FONTS.join(', ')}.`);
  return f;
}
function checkNote(n) {
  if (n == null) return '';
  if (typeof n !== 'string') throw new AnnotationError('A note is text.');
  const note = n.replace(/\r\n?/g, '\n').trim();
  if (note.length > MAX_NOTE) throw new AnnotationError(`A note can be at most ${MAX_NOTE} characters.`);
  return note;
}

function checkRanges(ranges) {
  if (!Array.isArray(ranges) || ranges.length === 0) throw new AnnotationError('An annotation needs at least one range of text.');
  if (ranges.length > MAX_RANGES) throw new AnnotationError('That selection spans too many paragraphs.');
  return ranges.map((r) => {
    const ok = r && typeof r.blockId === 'string' && r.blockId && Number.isInteger(r.start) && Number.isInteger(r.end)
      && r.start >= 0 && r.end > r.start && typeof r.text === 'string' && r.text.length === r.end - r.start
      && r.text.length <= MAX_RANGE_TEXT && r.text.trim();
    if (!ok) throw new AnnotationError('Each range needs blockId, start, end and the text between them.');
    return { blockId: r.blockId, start: r.start, end: r.end, text: r.text };
  });
}

const bookExists = (bookId) => Boolean(getDatabase().prepare('SELECT 1 FROM books WHERE id = ?').get(bookId));

/** Smart chapters of the book in reading order. */
const bookChapters = (bookId) => smartChapterRepository.getByBookId(bookId) || [];

/** Reading-order key of a resolved annotation: chapter, unit, offset. */
function orderKeys(resolved, chapters) {
  const seq = new Map(chapters.map((c, i) => [c.id, i]));
  const unitIndex = new Map();
  for (const c of chapters) {
    unitsOf(chapterBlocks(c)).forEach((u, i) => unitIndex.set(`${c.id}\u0000${u.key}`, i));
  }
  return (a) => {
    const r = a.ranges[0] || {};
    return [
      a.status === 'orphaned' ? 1 : 0,
      seq.has(a.smartChapterId) ? seq.get(a.smartChapterId) : Number.MAX_SAFE_INTEGER,
      unitIndex.get(`${a.smartChapterId}\u0000${r.blockId}`) ?? Number.MAX_SAFE_INTEGER,
      r.start ?? 0,
    ];
  };
}

/**
 * Every annotation of the book, resolved, in reading order (orphans last). Moved ones are
 * written back so the next read finds them at once.
 */
function listForBook(bookId) {
  if (!bookExists(bookId)) throw new AnnotationError('Book not found.', 404);
  const stored = annotationRepository.listByBook(bookId);
  if (!stored.length) return [];
  const chapters = bookChapters(bookId);
  const byId = new Map(chapters.map((c) => [c.id, c]));
  const resolved = resolveAnnotations(stored, (id) => byId.get(id) || null, chapters);
  for (const a of resolved) {
    if (a.changed) annotationRepository.updatePlace(a.id, a.smartChapterId, a.ranges);
  }
  const key = orderKeys(resolved, chapters);
  const keyed = resolved.map((a) => ({ a, k: key(a) }));
  keyed.sort((x, y) => {
    for (let i = 0; i < x.k.length; i++) if (x.k[i] !== y.k[i]) return x.k[i] - y.k[i];
    return x.a.createdAt.localeCompare(y.a.createdAt);
  });
  return keyed.map(({ a }) => {
    const { changed, bookId: _b, ...out } = a;
    return out;
  });
}

function create(body) {
  const bookId = typeof body?.bookId === 'string' ? body.bookId : '';
  const smartChapterId = typeof body?.smartChapterId === 'string' ? body.smartChapterId : '';
  if (!bookId || !bookExists(bookId)) throw new AnnotationError('Book not found.', 404);
  const chapter = smartChapterId && smartChapterRepository.getById(smartChapterId);
  if (!chapter || (chapter.book_id ?? chapter.bookId) !== bookId) throw new AnnotationError('No such chapter in this book.', 404);
  const ranges = checkRanges(body.ranges);
  const now = new Date().toISOString();
  const str = (v) => (typeof v === 'string' ? v : '');
  const created = annotationRepository.insert({
    id: `ann-${crypto.randomUUID()}`,
    bookId,
    smartChapterId,
    ranges,
    quote: ranges.map((r) => r.text).join('\n'),
    prefix: str(body.prefix).slice(-PREFIX_LEN),
    suffix: str(body.suffix).slice(0, PREFIX_LEN),
    colour: checkColour(body.colour ?? 'yellow'),
    font: checkFont(body.font ?? 'reading'),
    note: checkNote(body.note),
    createdAt: now,
    updatedAt: now,
  });
  return listForBook(bookId).find((a) => a.id === created.id);
}

/**
 * Changes a highlight's colour, typeface or note, and/or its words ("Change words": new ranges,
 * with prefix and suffix, in the same book; smartChapterId defaults to the current one).
 */
function update(id, body) {
  const current = annotationRepository.getById(id);
  if (!current) throw new AnnotationError('No such annotation.', 404);
  // Everything is checked before anything is written, and both writes go in one transaction, so
  // a bad colour never leaves new words saved with the old style.
  let words = null;
  if (body?.ranges !== undefined) {
    const ranges = checkRanges(body.ranges);
    const smartChapterId = typeof body.smartChapterId === 'string' && body.smartChapterId ? body.smartChapterId : current.smartChapterId;
    const chapter = smartChapterRepository.getById(smartChapterId);
    if (!chapter || (chapter.book_id ?? chapter.bookId) !== current.bookId) throw new AnnotationError('No such chapter in this book.', 404);
    const str = (v) => (typeof v === 'string' ? v : '');
    words = {
      smartChapterId,
      ranges,
      quote: ranges.map((r) => r.text).join('\n'),
      prefix: str(body.prefix).slice(-PREFIX_LEN),
      suffix: str(body.suffix).slice(0, PREFIX_LEN),
    };
  }
  const style = {
    colour: body?.colour === undefined ? current.colour : checkColour(body.colour),
    font: body?.font === undefined ? current.font : checkFont(body.font),
    note: body?.note === undefined ? current.note : checkNote(body.note),
  };
  getDatabase().transaction(() => {
    if (words) annotationRepository.updateWords(id, words);
    annotationRepository.updateStyle(id, style);
  })();
  return listForBook(current.bookId).find((a) => a.id === id);
}

function remove(id) {
  if (!annotationRepository.remove(id)) throw new AnnotationError('No such annotation.', 404);
  return { deleted: true, id };
}

module.exports = { listForBook, create, update, remove, AnnotationError, COLOURS, FONTS };
