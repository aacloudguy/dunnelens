'use strict';
/**
 * .dunnelens bundles (Phase 5.1; docs/BUNDLE_FORMAT.md): one book, ready to read on the iPad/iPhone
 * reader companion, which cannot run the desktop pipeline.
 *
 * A bundle is a zip of JSON snapshots of the read endpoints the Reader uses, taken by calling this
 * server over loopback, so each snapshot is byte-for-byte what the API returns. The companion serves
 * them back by path. That keeps one contract (the API) instead of a second schema in Rust.
 *
 * Privacy: fields that hold local file-system paths are dropped and the home directory is replaced
 * by "~" everywhere. Settings, keys, usage and queue data are never fetched.
 */

const crypto = require('node:crypto');
const os = require('node:os');
const AdmZip = require('adm-zip');
const { safeTitle } = require('./exportPaths');
const pkg = require('../../package.json'); // backend/package.json: the root one in release builds (build.mjs), kept in step by f_version_sync_test

const FORMAT = 'dunnelens-bundle';
const FORMAT_VERSION = 1;
/** Keys whose values are local paths on this computer, at any depth. */
const PATH_KEY = /(^|_)(path|file_?path|source_?path|storage_?path|cover_?path|local_?path|dir|directory)$|Path$|Dir$/i;
const MAX_REQUESTS = 5000;

class BundleError extends Error {
  constructor(message, status = 500, code = 'BUNDLE_FAILED') {
    super(message);
    this.status = status;
    this.code = code;
  }
}

function sha256(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function homePattern() {
  const home = os.homedir();
  if (!home || home.length < 3) return null;
  const variants = [...new Set([home, home.replace(/\\/g, '/'), home.replace(/\//g, '\\')])];
  return new RegExp(variants.map((v) => v.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|'), process.platform === 'win32' ? 'gi' : 'g');
}

/** Removes local-path fields and the home directory from a JSON value (pure; returns a copy). */
function scrubValue(value, home = homePattern()) {
  if (typeof value === 'string') return home ? value.replace(home, '~') : value;
  if (Array.isArray(value)) return value.map((v) => scrubValue(v, home));
  if (value && typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      if (PATH_KEY.test(k) && (typeof v === 'string' || v === null)) continue;
      out[k] = scrubValue(v, home);
    }
    return out;
  }
  return value;
}

/** Collects chunk ids mentioned anywhere in a provenance document. */
function collectChunkIds(value, into = new Set()) {
  if (Array.isArray(value)) value.forEach((v) => collectChunkIds(v, into));
  else if (value && typeof value === 'object') {
    for (const [k, v] of Object.entries(value)) {
      if ((k === 'chunkId' || k === 'chunk_id') && (typeof v === 'string' || typeof v === 'number')) into.add(String(v));
      // source_chunk_ids: all that an edited paragraph keeps of its sources (lensEditService).
      else if ((k === 'chunkIds' || k === 'chunk_ids' || k === 'source_chunk_ids') && Array.isArray(v)) v.forEach((x) => into.add(String(x)));
      else collectChunkIds(v, into);
    }
  }
  return into;
}

/**
 * A GET against this server over loopback, as the Reader would call it (with the launch token
 * when there is one). Both exports read the book this way, so they carry exactly what the API says.
 * @param {{port: number, token?: string}} opts
 * @returns {(path: string) => Promise<{status: number, body: any}>}
 */
function loopbackGet({ port, token }) {
  const http = require('node:http');
  return (path) =>
    new Promise((resolve, reject) => {
      const r = http.request(
        { host: '127.0.0.1', port, path, method: 'GET', headers: { Accept: 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) } },
        (resp) => {
          const parts = [];
          resp.on('data', (c) => parts.push(c));
          resp.on('end', () => {
            let body = null;
            try { body = JSON.parse(Buffer.concat(parts).toString('utf8') || 'null'); } catch { body = null; }
            resolve({ status: resp.statusCode || 500, body });
          });
        },
      );
      r.on('error', reject);
      r.end();
    });
}

/** The pictures a chapter's original text shows. */
function figureNames(chapter) {
  let blocks = chapter?.canonical_content ?? chapter?.canonicalContent ?? [];
  if (typeof blocks === 'string') {
    try { blocks = JSON.parse(blocks); } catch { return []; }
  }
  return (Array.isArray(blocks) ? blocks : []).filter((b) => b?.type === 'figure' && b.image).map((b) => b.image);
}

/**
 * Collects the read-endpoint snapshots for one book: the same data the Reader shows. Shared by the
 * bundle and the DunneNote export (notebookExportService.js). Values are scrubbed.
 * @param {object} opts
 * @param {string} opts.bookId
 * @param {(path: string) => Promise<{status: number, body: any}>} opts.get  GET against this server
 * @param {boolean} [opts.chunks=true]  also what only the companion asks for: license texts, each Lens
 *   chapter's source coverage and key terms, and each source chunk (/api/chunks/:id), which its Research view opens; the file exports read only the provenance's own chunks and leave them out,
 *   so a long book does not reach MAX_REQUESTS
 * @param {boolean} [opts.distilled=chunks]  each chapter's distilled version (a file export asks for it on its own)
 * @returns {Promise<{book: object, snapshots: Map<string, any>}>}
 */
async function collectSnapshots({ bookId, get, chunks = true, distilled = chunks }) {
  const snapshots = new Map();
  let requests = 0;
  const fetchJson = async (path, { optional = false } = {}) => {
    if (++requests > MAX_REQUESTS) throw new BundleError('This book has too many parts to bundle.', 413, 'BUNDLE_TOO_LARGE');
    const { status, body } = await get(path);
    if (status >= 200 && status < 300) {
      snapshots.set(path, scrubValue(body));
      return body;
    }
    if (optional) return null;
    throw new BundleError(status === 404 ? 'Book not found.' : `Could not read ${path} (${status}).`, status === 404 ? 404 : 502);
  };

  const id = encodeURIComponent(bookId);
  const bookRes = await fetchJson(`/api/books/${id}`);
  const book = bookRes?.book ?? bookRes;
  await fetchJson(`/api/books/${id}/summary`, { optional: true });
  await fetchJson(`/api/books/${id}/synopsis`, { optional: true });
  if (chunks) { // the companion's Book page; the file exports do not use it
    for (const license of book?.metadata?.licenses ?? []) {
      if (license?.hasText) await fetchJson(`/api/books/${id}/licenses/${encodeURIComponent(license.id)}`, { optional: true });
    }
  }

  const chaptersRes = await fetchJson(`/api/books/${id}/chapters`, { optional: true });
  const chapters = chaptersRes?.chapters ?? (Array.isArray(chaptersRes) ? chaptersRes : []);
  for (const ch of chapters) {
    if (!ch || ch.id == null) continue;
    const chapter = await fetchJson(`/api/chapters/${encodeURIComponent(ch.id)}`, { optional: true });
    if (chunks) {
      for (const name of figureNames(chapter?.chapter ?? chapter)) await fetchJson(`/api/books/${id}/figures/${name}`, { optional: true });
    }
  }

  const smartRes = await fetchJson(`/api/smart-chapters/book/${id}`, { optional: true });
  const smart = smartRes?.smartChapters ?? smartRes?.chapters ?? (Array.isArray(smartRes) ? smartRes : []);
  const chunkIds = new Set();
  for (const sc of smart) {
    if (!sc || sc.id == null) continue;
    const sid = encodeURIComponent(sc.id);
    await fetchJson(`/api/smart-chapters/${sid}`, { optional: true });
    const prov = await fetchJson(`/api/smart-chapters/${sid}/provenance?expand=chunks`, { optional: true });
    if (prov) collectChunkIds(prov, chunkIds);
    // The companion's Compare pane marks unlinked passages from this; the file exports do not use it.
    if (chunks) await fetchJson(`/api/smart-chapters/${sid}/source-coverage`, { optional: true });
    // The distilled version, if there is one: read there, never made there. What is going on here
    // while the copy is taken (being made, or failed) is not part of the book.
    const facts = distilled ? await fetchJson(`/api/smart-chapters/${sid}/distilled`, { optional: true }) : null;
    if (facts) snapshots.set(`/api/smart-chapters/${sid}/distilled`, scrubValue({ ...facts, running: false, error: null }));
    // Key terms and figures under the chapter, and the passages they open.
    const keyItems = chunks ? await fetchJson(`/api/smart-chapters/${sid}/key-items`, { optional: true }) : null;
    for (const item of [...(keyItems?.terms ?? []), ...(keyItems?.figures ?? [])]) chunkIds.add(item.chunkId);
  }
  if (chunks) {
    // The Glossary on the companion's Book page, and the passages its links open.
    const glossary = await fetchJson(`/api/books/${id}/glossary`, { optional: true });
    for (const entry of glossary?.entries ?? []) for (const m of entry.meanings) chunkIds.add(m.chunkId);
    // The Names list, likewise.
    const names = await fetchJson(`/api/books/${id}/names`, { optional: true });
    for (const entry of names?.entries ?? []) for (const c of [entry.chunkId, ...entry.says.map((s) => s.chunkId)]) chunkIds.add(c);
    // The References list, likewise.
    const references = await fetchJson(`/api/books/${id}/references`, { optional: true });
    for (const entry of references?.entries ?? []) for (const c of [entry.chunkId, ...entry.cites.map((x) => x.chunkId)]) chunkIds.add(c);
    for (const cid of chunkIds) await fetchJson(`/api/chunks/${encodeURIComponent(cid)}`, { optional: true });
  }
  // Highlights and notes (chunk 4b), resolved against this Lens text. Optional: a companion
  // given an older bundle answers it with none (src-tauri/src/mobile/mod.rs).
  await fetchJson(`/api/books/${id}/annotations`, { optional: true });

  // The companion's library list is built from each bundle's entry.
  snapshots.set('/api/books', scrubValue({ books: [book] }));
  return { book, snapshots };
}

/**
 * Builds the bundle for one book.
 * @param {object} opts
 * @param {string} opts.bookId
 * @param {(path: string) => Promise<{status: number, body: any}>} opts.get  GET against this server
 * @returns {Promise<{buffer: Buffer, manifest: object, fileName: string}>}
 */
async function buildBundle({ bookId, get }) {
  const { book, snapshots } = await collectSnapshots({ bookId, get });

  const zip = new AdmZip();
  const files = [];
  const paths = {};
  let n = 0;
  for (const [path, body] of [...snapshots.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    const name = `api/${String(++n).padStart(5, '0')}.json`;
    const buf = Buffer.from(JSON.stringify(body), 'utf8');
    zip.addFile(name, buf);
    files.push({ name, bytes: buf.length, sha256: sha256(buf) });
    paths[path] = name;
  }

  const manifest = {
    format: FORMAT,
    formatVersion: FORMAT_VERSION,
    appVersion: pkg.version,
    createdAt: new Date().toISOString(),
    book: { id: String(book?.id ?? bookId), title: book?.title ?? 'Untitled', author: book?.author ?? null },
    paths,
    files,
  };
  zip.addFile('manifest.json', Buffer.from(JSON.stringify(manifest, null, 2), 'utf8'));

  // Never a name that starts with a dot (a hidden file, or ".." on its own).
  return { buffer: zip.toBuffer(), manifest, fileName: `${safeTitle(manifest.book.title)}.dunnelens` };
}

/** Checks a bundle as the companion will: format, hashes, and that every path maps to a file. */
function verifyBundle(buffer) {
  const zip = new AdmZip(buffer);
  const entry = zip.getEntry('manifest.json');
  if (!entry) throw new BundleError('Not a DunneLens bundle: no manifest.', 400, 'BUNDLE_INVALID');
  const manifest = JSON.parse(entry.getData().toString('utf8'));
  if (manifest.format !== FORMAT) throw new BundleError('Not a DunneLens bundle.', 400, 'BUNDLE_INVALID');
  if (manifest.formatVersion !== FORMAT_VERSION) throw new BundleError(`Unsupported bundle version ${manifest.formatVersion}.`, 400, 'BUNDLE_VERSION');
  const names = new Set();
  for (const f of manifest.files) {
    if (!/^api\/\d{5}\.json$/.test(f.name)) throw new BundleError(`Unexpected file name ${f.name}.`, 400, 'BUNDLE_INVALID');
    const e = zip.getEntry(f.name);
    if (!e) throw new BundleError(`Missing ${f.name}.`, 400, 'BUNDLE_INVALID');
    if (sha256(e.getData()) !== f.sha256) throw new BundleError(`${f.name} does not match its hash.`, 400, 'BUNDLE_HASH');
    names.add(f.name);
  }
  for (const [p, name] of Object.entries(manifest.paths)) {
    if (!p.startsWith('/api/') || !names.has(name)) throw new BundleError(`Path ${p} has no file.`, 400, 'BUNDLE_INVALID');
  }
  return manifest;
}

module.exports = { buildBundle, collectSnapshots, loopbackGet, verifyBundle, scrubValue, collectChunkIds, BundleError, FORMAT, FORMAT_VERSION };
