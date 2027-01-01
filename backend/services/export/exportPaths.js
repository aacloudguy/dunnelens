'use strict';
/** Where exported files go, and free names for them (the DunneNote and Lens Reading exports). */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

/** The folder exports go to: DUNNELENS_EXPORT_DIR, else Downloads, else the home folder. */
function exportDir() {
  if (process.env.DUNNELENS_EXPORT_DIR) return process.env.DUNNELENS_EXPORT_DIR;
  const downloads = path.join(os.homedir(), 'Downloads');
  return fs.existsSync(downloads) ? downloads : os.homedir();
}

function safeTitle(title) {
  return String(title || '').replace(/[^\p{L}\p{N} ._-]+/gu, '').replace(/\s+/g, ' ').trim().slice(0, 80).replace(/^[.\s]+/, '') || 'Book';
}

/**
 * `<dir>/<base><ext>`, or `<base> (2)<ext>`, … : never an existing name. Null after 999 tries.
 * @param {string} base  already safe (safeTitle)
 * @param {string} ext   with its dot
 */
function freeExportPath(dir, base, ext) {
  for (let i = 1; i < 1000; i += 1) {
    const p = path.join(dir, i === 1 ? `${base}${ext}` : `${base} (${i})${ext}`);
    if (!fs.existsSync(p)) return p;
  }
  return null;
}

/**
 * Saves `data` in the export folder under a free name. Written beside the target and renamed, so a
 * failed write never leaves half a file.
 * @param {(message: string, status: number, code: 'NAME_TAKEN'|'WRITE') => Error} fail  the caller's error
 * @returns {{path: string, name: string, folder: string, bytes: number}}
 */
function saveExport(base, ext, data, fail) {
  const dir = exportDir();
  const outPath = freeExportPath(dir, base, ext);
  if (!outPath) throw fail('Too many exports of this book in the folder already.', 409, 'NAME_TAKEN');
  const tmp = path.join(dir, `.${path.basename(outPath)}.${process.pid}.part`);
  try {
    fs.rmSync(tmp, { force: true });
    fs.writeFileSync(tmp, data);
    fs.renameSync(tmp, outPath);
  } catch (err) {
    fs.rmSync(tmp, { force: true });
    throw fail(`Could not save the file: ${err.message}`, 500, 'WRITE');
  }
  return { path: outPath, name: path.basename(outPath), folder: dir, bytes: data.length };
}

module.exports = { exportDir, safeTitle, freeExportPath, saveExport };
