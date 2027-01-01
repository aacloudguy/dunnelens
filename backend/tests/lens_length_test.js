'use strict';
/**
 * "about 1/2 the length" compares the written Lens chapters with the text they were written from.
 * Chapters not written yet count on neither side: 3 of 11 chapters written is not "1/18".
 */
const path = require('node:path');
process.env.DB_PATH = process.env.DB_PATH || path.join(__dirname, '..', '..', 'storage', 'test-data.db');

const assert = require('node:assert/strict');
const { getDatabase } = require('../db/database');
const bookService = require('../services/bookService');

const id = `book-lens-length-${Date.now()}`;
const words = (n) => 'word '.repeat(n).trim();
const now = new Date().toISOString();
let n = 0;
const chapter = (status, content, source) => getDatabase().prepare(`
  INSERT INTO smart_chapters (id, book_id, sequence, title, status, content, metadata_json, created_at, updated_at)
  VALUES (?, ?, ?, 'T', ?, ?, ?, ?, ?)`)
  .run(`${id}-${n += 1}`, id, n, status, content, JSON.stringify(source ? { source_word_count: source } : {}), now, now);

try {
  bookService.createBook({ id, title: 'Lens length', author: 'A', content_type: 'novel', status: 'active' });
  assert.equal(bookService.getLensLength(id), null, 'nothing written');
  chapter('generated', words(100), 200);
  chapter('generated', words(50), 100);
  chapter('pending', null, 0);
  assert.deepEqual(bookService.getLensLength(id), { source_words: 300, lens_words: 150 }, 'unwritten chapters are left out');
  assert.equal(bookService.getBook(id).lens_word_count, 150, 'real words');
  getDatabase().prepare('UPDATE smart_chapters SET content = ? WHERE id = ?').run('internationalisation '.repeat(100), `${id}-1`);
  assert.equal(bookService.getBook(id).lens_word_count, 150, 'long words do not make a longer reading time');
  chapter('generated', words(10), 0);
  assert.equal(bookService.getLensLength(id), null, 'unknown rather than wrong');
  console.log('lens_length_test: passed');
} finally {
  getDatabase().prepare('DELETE FROM smart_chapters WHERE book_id = ?').run(id);
  getDatabase().prepare('DELETE FROM books WHERE id = ?').run(id);
}
