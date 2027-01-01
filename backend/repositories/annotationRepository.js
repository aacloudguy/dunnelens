'use strict';

/**
 * Highlights and notes on the Lens Reading (schema v6: annotations). Rows only; validation and
 * anchoring live in services/annotations/annotationService.js.
 */

const { getDatabase } = require('../db/database');

function fromRow(row) {
  if (!row) return null;
  let ranges = [];
  try { ranges = JSON.parse(row.ranges_json); } catch { ranges = []; }
  return {
    id: row.id,
    bookId: row.book_id,
    smartChapterId: row.smart_chapter_id,
    ranges: Array.isArray(ranges) ? ranges : [],
    quote: row.quote_exact,
    prefix: row.quote_prefix,
    suffix: row.quote_suffix,
    colour: row.colour,
    font: row.font,
    note: row.note,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

class AnnotationRepository {
  listByBook(bookId) {
    return getDatabase()
      .prepare('SELECT * FROM annotations WHERE book_id = ? ORDER BY created_at ASC, id ASC')
      .all(bookId)
      .map(fromRow);
  }

  getById(id) {
    return fromRow(getDatabase().prepare('SELECT * FROM annotations WHERE id = ?').get(id));
  }

  insert(a) {
    getDatabase().prepare(`
      INSERT INTO annotations (id, book_id, smart_chapter_id, ranges_json, quote_exact, quote_prefix,
        quote_suffix, colour, font, note, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(a.id, a.bookId, a.smartChapterId, JSON.stringify(a.ranges), a.quote, a.prefix, a.suffix,
      a.colour, a.font, a.note, a.createdAt, a.updatedAt);
    return this.getById(a.id);
  }

  /** Colour, font and note. Returns the row, or null when there is no such annotation. */
  updateStyle(id, { colour, font, note }) {
    const info = getDatabase()
      .prepare('UPDATE annotations SET colour = ?, font = ?, note = ?, updated_at = ? WHERE id = ?')
      .run(colour, font, note, new Date().toISOString(), id);
    return info.changes ? this.getById(id) : null;
  }

  /** The reader chose other words for the highlight ("Change words"). Colour, typeface and note stay. */
  updateWords(id, { smartChapterId, ranges, quote, prefix, suffix }) {
    const info = getDatabase()
      .prepare(`UPDATE annotations SET smart_chapter_id = ?, ranges_json = ?, quote_exact = ?, quote_prefix = ?,
        quote_suffix = ?, updated_at = ? WHERE id = ?`)
      .run(smartChapterId, JSON.stringify(ranges), quote, prefix, suffix, new Date().toISOString(), id);
    return info.changes ? this.getById(id) : null;
  }

  /** Where a moved annotation now is. Not a reader's change, so updated_at stays. */
  updatePlace(id, smartChapterId, ranges) {
    getDatabase()
      .prepare('UPDATE annotations SET smart_chapter_id = ?, ranges_json = ? WHERE id = ?')
      .run(smartChapterId, JSON.stringify(ranges), id);
  }

  remove(id) {
    return getDatabase().prepare('DELETE FROM annotations WHERE id = ?').run(id).changes > 0;
  }
}

module.exports = new AnnotationRepository();
