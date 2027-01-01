'use strict';
/**
 * The file a book was imported from, kept as it came: STORAGE_DIR/books/<book id>/source.<ext>,
 * and the pictures of a PDF's figures: figures/<hash>.png or .jpg. They go when the book's original text goes (bookLifecycleService, operations B, C and D).
 */

const fs = require('fs');
const path = require('path');
const config = require('../config');

/** A book's own folder, or null for an id that is not a plain name. */
function folderOf(bookId) {
  return /^[\w-]{1,100}$/.test(String(bookId || '')) ? path.join(config.BOOKS_DIR, bookId) : null;
}

/**
 * Keeps an imported file. A full disk must not lose the import: it says so and goes on.
 * @returns {string|null} the file's name in the book's folder
 */
function keepSource(bookId, buffer, originalFilename) {
  const folder = folderOf(bookId);
  if (!folder || !buffer?.length) return null;
  const ext = (path.extname(originalFilename || '').toLowerCase().match(/^\.[a-z0-9]{1,10}$/) || ['.bin'])[0];
  const name = `source${ext}`;
  try {
    fs.mkdirSync(folder, { recursive: true });
    // Whole or not at all: a half-written file must not pass for the book's own.
    fs.writeFileSync(path.join(folder, `${name}.part`), buffer);
    fs.renameSync(path.join(folder, `${name}.part`), path.join(folder, name));
    return name;
  } catch (err) {
    console.warn(`[BookFiles] Could not keep the file of ${bookId}: ${err.message}`);
    removeFiles(bookId);
    return null;
  }
}

/** The kept file's path, or null. */
function sourcePath(bookId) {
  const folder = folderOf(bookId);
  if (!folder || !fs.existsSync(folder)) return null;
  const name = fs.readdirSync(folder).find((n) => /^source\.[a-z0-9]+$/.test(n));
  return name ? path.join(folder, name) : null;
}

const FIGURE_NAME = /^[0-9a-f]{24}\.(png|jpg)$/;

/** @param {Array<{name: string, data: Buffer}>} figures */
function keepFigures(bookId, figures) {
  const folder = folderOf(bookId);
  if (!folder || !figures?.length) return;
  try {
    fs.mkdirSync(path.join(folder, 'figures'), { recursive: true });
    for (const { name, data } of figures) {
      if (FIGURE_NAME.test(name)) fs.writeFileSync(path.join(folder, 'figures', name), data);
    }
  } catch (err) {
    console.warn(`[BookFiles] Could not keep the figures of ${bookId}: ${err.message}`);
  }
}

/** A figure's picture as a data URL, or null. */
function figureUrl(bookId, name) {
  const folder = folderOf(bookId);
  const type = FIGURE_NAME.exec(String(name || ''))?.[1];
  if (!folder || !type) return null;
  const file = path.join(folder, 'figures', name);
  if (!fs.existsSync(file)) return null;
  return `data:image/${type === 'png' ? 'png' : 'jpeg'};base64,${fs.readFileSync(file).toString('base64')}`;
}

function removeFiles(bookId) {
  const folder = folderOf(bookId);
  if (!folder) return;
  try {
    fs.rmSync(folder, { recursive: true, force: true });
  } catch (err) {
    console.warn(`[BookFiles] Could not remove the files of ${bookId}: ${err.message}`);
  }
}

module.exports = { keepSource, sourcePath, keepFigures, figureUrl, removeFiles };
