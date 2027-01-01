'use strict';

const path = require('path');

/**
 * Resolves `relPath` against `baseDir` and returns the absolute path only if it stays
 * inside `baseDir`. Absolute inputs, `..` escapes and empty paths return null.
 */
function resolveInside(baseDir, relPath) {
  if (typeof relPath !== 'string' || relPath.trim() === '' || path.isAbsolute(relPath) || /^[A-Za-z]:/.test(relPath)) {
    return null;
  }
  const base = path.resolve(baseDir);
  const full = path.resolve(base, relPath);
  const rel = path.relative(base, full);
  if (rel === '' || rel.startsWith('..') || path.isAbsolute(rel)) return null;
  return full;
}

const COVER_FILE = /^covers\/[A-Za-z0-9][A-Za-z0-9._-]{0,200}$/;
const DATA_IMAGE = /^data:image\/(png|jpe?g|webp|gif);base64,[A-Za-z0-9+/=]+$/;

/**
 * Book cover references are either a file under STORAGE_DIR/covers/ or an inline
 * data:image URI. Anything else (absolute paths, traversal, other schemes) becomes ''.
 */
function sanitizeCoverPath(value) {
  if (typeof value !== 'string') return '';
  const v = value.trim();
  if (COVER_FILE.test(v) && !v.includes('..')) return v;
  if (DATA_IMAGE.test(v)) return v;
  return '';
}

module.exports = { resolveInside, sanitizeCoverPath };
