'use strict';

/**
 * Library folders (schema v4: folders, book_folders). A book is in at most one folder.
 * Names are trimmed, 1-80 characters and unique regardless of case (idx_folders_name).
 * Deleting a folder unfiles its books; it never deletes a book.
 */

const crypto = require('crypto');
const { getDatabase } = require('../db/database');

const MAX_NAME_LENGTH = 80;

// Books the Library shows (not failed, not archived or Research-only: bookRepository.getAll).
const BOOK_COUNT = `(SELECT COUNT(*) FROM book_folders bf
          JOIN books b ON b.id = bf.book_id
          LEFT JOIN book_lifecycle lc ON lc.book_id = b.id
          WHERE bf.folder_id = f.id AND b.status != 'failed' AND (lc.book_id IS NULL OR lc.in_library = 1))`;

class FolderError extends Error {
  constructor(message, status) {
    super(message);
    this.status = status;
  }
}

/** The trimmed name (inner runs of white space become one space), or a 400 FolderError. */
function cleanName(name) {
  const clean = typeof name === 'string' ? name.replace(/\s+/g, ' ').trim() : '';
  if (!clean) throw new FolderError('A folder needs a name.', 400);
  if (clean.length > MAX_NAME_LENGTH) {
    throw new FolderError(`A folder name can be at most ${MAX_NAME_LENGTH} characters.`, 400);
  }
  return clean;
}

function isNameTaken(err) {
  return err && err.code === 'SQLITE_CONSTRAINT_UNIQUE';
}

class FolderRepository {
  /** Every folder, A to Z, with how many Library books it holds. */
  list() {
    const rows = getDatabase().prepare(`
      SELECT f.id, f.name, f.created_at, f.updated_at,
        ${BOOK_COUNT} as book_count
      FROM folders f
    `).all();
    return rows.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base', numeric: true }));
  }

  getById(id) {
    return getDatabase().prepare(`
      SELECT f.id, f.name, f.created_at, f.updated_at,
        ${BOOK_COUNT} as book_count
      FROM folders f WHERE f.id = ?
    `).get(id) || null;
  }

  create(name) {
    const clean = cleanName(name);
    const now = new Date().toISOString();
    const id = `fld-${crypto.randomUUID()}`;
    try {
      getDatabase()
        .prepare('INSERT INTO folders (id, name, created_at, updated_at) VALUES (?, ?, ?, ?)')
        .run(id, clean, now, now);
    } catch (err) {
      if (isNameTaken(err)) throw new FolderError(`There is already a folder named "${clean}".`, 409);
      throw err;
    }
    return this.getById(id);
  }

  rename(id, name) {
    const clean = cleanName(name);
    let info;
    try {
      info = getDatabase()
        .prepare('UPDATE folders SET name = ?, updated_at = ? WHERE id = ?')
        .run(clean, new Date().toISOString(), id);
    } catch (err) {
      if (isNameTaken(err)) throw new FolderError(`There is already a folder named "${clean}".`, 409);
      throw err;
    }
    if (info.changes === 0) throw new FolderError('No such folder.', 404);
    return this.getById(id);
  }

  /** Deletes the folder; its books stay in the Library, unfiled (ON DELETE CASCADE on the links). */
  remove(id) {
    const db = getDatabase();
    const unfiled = db.prepare('SELECT COUNT(*) as n FROM book_folders WHERE folder_id = ?').get(id).n;
    const info = db.prepare('DELETE FROM folders WHERE id = ?').run(id);
    if (info.changes === 0) throw new FolderError('No such folder.', 404);
    return { deleted: true, unfiledCount: unfiled };
  }

  /**
   * Puts the books in the folder (a book leaves its previous folder), or unfiles them when
   * folderId is null. One transaction. Ids that are not books are skipped and reported.
   */
  assign(bookIds, folderId) {
    const db = getDatabase();
    if (folderId != null && !db.prepare('SELECT 1 FROM folders WHERE id = ?').get(folderId)) {
      throw new FolderError('No such folder.', 404);
    }
    const ids = [...new Set((bookIds || []).filter((id) => typeof id === 'string' && id))];
    const isBook = db.prepare('SELECT 1 FROM books WHERE id = ?');
    const unfile = db.prepare('DELETE FROM book_folders WHERE book_id = ?');
    const file = db.prepare(`
      INSERT INTO book_folders (book_id, folder_id, created_at) VALUES (?, ?, ?)
      ON CONFLICT(book_id) DO UPDATE SET folder_id = excluded.folder_id, created_at = excluded.created_at
    `);
    const moved = [];
    const missing = [];
    db.transaction(() => {
      const now = new Date().toISOString();
      for (const id of ids) {
        if (!isBook.get(id)) { missing.push(id); continue; }
        if (folderId == null) unfile.run(id);
        else file.run(id, folderId, now);
        moved.push(id);
      }
    })();
    return { movedIds: moved, missingIds: missing, folderId: folderId ?? null };
  }
}

module.exports = new FolderRepository();
module.exports.FolderError = FolderError;
module.exports.MAX_NAME_LENGTH = MAX_NAME_LENGTH;
