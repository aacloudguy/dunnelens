'use strict';

/**
 * backend/services/modelDownloadSecurity.js
 *
 * Supply-chain guard for neural model downloads (used by resourceManager.js).
 *
 * - Manifest entries must point at https://huggingface.co/<repo>/resolve/<40-hex commit>/<path>
 *   and carry a 64-hex SHA-256 plus an exact byte size. Anything else is refused (fail closed).
 * - Redirects are followed manually; every hop must be https and on HOST_ALLOWLIST
 *   (huggingface.co itself plus HF's own LFS / Xet CDN hosts).
 * - Bytes are hashed while streaming into a `.part` file. The file is only renamed to its
 *   final name after size and SHA-256 match; on any failure the partial file is deleted.
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { once } = require('events');

const HF_ORIGIN_HOST = 'huggingface.co';

// Hosts a download may be redirected to. huggingface.co answers /resolve/ with a 302 to
// its CDN for LFS/Xet files (observed: us.aws.cdn.hf.co, cas-bridge.xethub.hf.co,
// cdn-lfs*.huggingface.co / cdn-lfs*.hf.co) and a relative 307 for small files.
const HOST_ALLOWLIST = [
  /^huggingface\.co$/,
  /^cdn-lfs(?:-[a-z0-9]+)*\.huggingface\.co$/,
  /^cdn-lfs(?:-[a-z0-9]+)*\.hf\.co$/,
  /^cas-bridge\.xethub\.hf\.co$/,
  /^transfer\.xethub\.hf\.co$/,
  /^(?:[a-z0-9-]+\.){0,2}cdn\.hf\.co$/, // e.g. us.aws.cdn.hf.co, eu.gcp.cdn.hf.co
];

const MAX_REDIRECTS = 5;
const SHA256_RE = /^[0-9a-f]{64}$/;
const COMMIT_RE = /^[0-9a-f]{40}$/;
const REPO_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*\/[A-Za-z0-9][A-Za-z0-9._-]*$/;
const PATH_SEGMENT_RE = /^[A-Za-z0-9_][A-Za-z0-9._-]*$/;

function integrityError(message, code = 'INTEGRITY_ERROR') {
  const err = new Error(message);
  err.code = code;
  return err;
}

function isAllowedHost(hostname) {
  const host = String(hostname || '').toLowerCase();
  return HOST_ALLOWLIST.some((re) => re.test(host));
}

function isSafeRelativePath(p) {
  if (typeof p !== 'string' || p.length === 0 || p.length > 512) return false;
  if (p.includes('\\') || p.startsWith('/')) return false;
  return p.split('/').every((seg) => PATH_SEGMENT_RE.test(seg) && seg !== '.' && seg !== '..');
}

function canonicalHfUrl(repo, revision, filePath) {
  return `https://${HF_ORIGIN_HOST}/${repo}/resolve/${revision}/${filePath}`;
}

/**
 * Returns a list of problems with a manifest model entry. An empty list means the
 * entry is installable. Deprecated / file-less entries always produce at least one problem.
 */
function validateModelEntry(model) {
  const problems = [];
  if (!model || typeof model !== 'object') return ['model entry is not an object'];
  const id = model.id || '<unknown>';

  if (model.deprecated) problems.push(`${id}: entry is deprecated and not installable`);
  if (model.format !== 'hf-files') problems.push(`${id}: unsupported format '${model.format}' (only 'hf-files' is installable)`);
  if (!REPO_RE.test(String(model.repo || ''))) problems.push(`${id}: invalid or missing repo`);
  if (!COMMIT_RE.test(String(model.revision || ''))) problems.push(`${id}: revision must be a 40-hex commit sha`);
  if (!isSafeRelativePath(model.targetSubdir)) problems.push(`${id}: unsafe targetSubdir`);
  if (!Array.isArray(model.files) || model.files.length === 0) {
    problems.push(`${id}: no files listed`);
    return problems;
  }

  const seen = new Set();
  for (const f of model.files) {
    const label = `${id}:${f && f.path}`;
    if (!f || !isSafeRelativePath(f.path)) {
      problems.push(`${label}: unsafe path`);
      continue;
    }
    if (seen.has(f.path)) problems.push(`${label}: duplicate path`);
    seen.add(f.path);
    if (!SHA256_RE.test(String(f.sha256 || ''))) problems.push(`${label}: missing or malformed sha256`);
    if (!Number.isSafeInteger(f.size) || f.size <= 0) problems.push(`${label}: missing or invalid size`);
    let parsed = null;
    try {
      parsed = new URL(f.url);
    } catch (_) {
      problems.push(`${label}: invalid url`);
      continue;
    }
    if (parsed.protocol !== 'https:' || parsed.hostname !== HF_ORIGIN_HOST) {
      problems.push(`${label}: url must be https://${HF_ORIGIN_HOST}/`);
    }
    if (f.url !== canonicalHfUrl(model.repo, model.revision, f.path)) {
      problems.push(`${label}: url must equal ${canonicalHfUrl(model.repo, model.revision, f.path)}`);
    }
  }
  return problems;
}

function assertInstallable(model) {
  const problems = validateModelEntry(model);
  if (problems.length > 0) {
    throw integrityError(`Refusing to install model: ${problems.join('; ')}`, 'MANIFEST_REJECTED');
  }
}

function assertUrlAllowed(urlString, { originOnly = false } = {}) {
  let parsed;
  try {
    parsed = new URL(urlString);
  } catch (_) {
    throw integrityError(`Refusing download: invalid URL '${urlString}'`, 'URL_REJECTED');
  }
  if (parsed.protocol !== 'https:') {
    throw integrityError(`Refusing download: non-https URL '${parsed.origin}'`, 'URL_REJECTED');
  }
  if (parsed.username || parsed.password || (parsed.port && parsed.port !== '443')) {
    throw integrityError(`Refusing download: URL carries credentials or a non-default port`, 'URL_REJECTED');
  }
  const ok = originOnly ? parsed.hostname === HF_ORIGIN_HOST : isAllowedHost(parsed.hostname);
  if (!ok) {
    throw integrityError(`Refusing download from non-allowlisted host '${parsed.hostname}'`, 'URL_REJECTED');
  }
  return parsed;
}

/**
 * fetch() with manual redirect handling. The first URL must be on huggingface.co; every
 * redirect target must be https and on HOST_ALLOWLIST.
 */
async function fetchAllowlisted(urlString, { fetchImpl = fetch, signal, headers = {} } = {}) {
  let current = assertUrlAllowed(urlString, { originOnly: true });
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const response = await fetchImpl(current.toString(), {
      signal,
      redirect: 'manual',
      headers,
    });
    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get('location');
      try { await response.body?.cancel(); } catch (_) {}
      if (!location) throw integrityError(`Redirect without Location from ${current.hostname}`, 'URL_REJECTED');
      current = assertUrlAllowed(new URL(location, current).toString());
      continue;
    }
    return response;
  }
  throw integrityError(`Too many redirects for ${urlString}`, 'URL_REJECTED');
}

/**
 * Streams `url` into `<destPath>.part`, hashing as it goes. Renames to destPath only after
 * the byte count and SHA-256 match. Deletes the partial file on any failure.
 *
 * onChunk(bytes) is called for progress; registerTmp(path) lets the caller track the
 * partial file for cancellation cleanup.
 */
async function downloadVerifiedFile({
  url,
  destPath,
  expectedSha256,
  expectedSize,
  signal,
  fetchImpl = fetch,
  headers = {},
  onChunk = () => {},
  registerTmp = () => {},
  isCanceled = () => false,
}) {
  if (!SHA256_RE.test(String(expectedSha256 || ''))) {
    throw integrityError(`Refusing download of ${path.basename(destPath)}: no pinned sha256`, 'MANIFEST_REJECTED');
  }
  if (!Number.isSafeInteger(expectedSize) || expectedSize <= 0) {
    throw integrityError(`Refusing download of ${path.basename(destPath)}: no pinned size`, 'MANIFEST_REJECTED');
  }

  const partPath = `${destPath}.part`;
  await fs.promises.mkdir(path.dirname(destPath), { recursive: true });
  registerTmp(partPath);

  let fileStream = null;
  let fileStreamError = null;
  try {
    const response = await fetchAllowlisted(url, { fetchImpl, signal, headers });
    if (!response.ok) {
      throw new Error(`HTTP ${response.status}: ${response.statusText || ''}`.trim());
    }
    const declared = response.headers.get('content-length');
    if (declared !== null && declared !== '' && Number(declared) !== expectedSize) {
      try { await response.body?.cancel(); } catch (_) {}
      throw integrityError(
        `Size mismatch for ${path.basename(destPath)}: server declared ${declared} bytes, expected ${expectedSize}`,
        'INTEGRITY_MISMATCH'
      );
    }

    fileStream = fs.createWriteStream(partPath, { highWaterMark: 1024 * 1024 });
    fileStream.on('error', (err) => { fileStreamError = err; });
    const hash = crypto.createHash('sha256');
    let received = 0;
    const reader = response.body.getReader();
    try {
      while (true) {
        if ((signal && signal.aborted) || isCanceled()) {
          const abortErr = new Error('AbortError');
          abortErr.name = 'AbortError';
          throw abortErr;
        }
        if (fileStreamError) throw fileStreamError;
        const { done, value } = await reader.read();
        if (done) break;
        received += value.length;
        if (received > expectedSize) {
          throw integrityError(
            `Size mismatch for ${path.basename(destPath)}: received more than the pinned ${expectedSize} bytes`,
            'INTEGRITY_MISMATCH'
          );
        }
        hash.update(value);
        if (!fileStream.write(value)) await once(fileStream, 'drain');
        onChunk(value.length);
      }
    } finally {
      try { reader.releaseLock(); } catch (_) {}
    }

    const closed = once(fileStream, 'close');
    fileStream.end();
    await closed;
    if (fileStreamError) throw fileStreamError;

    const actual = hash.digest('hex');
    if (received !== expectedSize) {
      throw integrityError(
        `Size mismatch for ${path.basename(destPath)}: expected ${expectedSize} bytes, got ${received}`,
        'INTEGRITY_MISMATCH'
      );
    }
    if (actual !== expectedSha256) {
      throw integrityError(
        `Checksum mismatch for ${path.basename(destPath)}: expected ${expectedSha256}, got ${actual}`,
        'INTEGRITY_MISMATCH'
      );
    }

    await fs.promises.rename(partPath, destPath);
    return { sha256: actual, size: received };
  } catch (err) {
    if (fileStream && !fileStream.destroyed) {
      try { fileStream.destroy(); } catch (_) {}
    }
    try { fs.rmSync(partPath, { force: true }); } catch (_) {}
    throw err;
  }
}

module.exports = {
  HF_ORIGIN_HOST,
  HOST_ALLOWLIST,
  MAX_REDIRECTS,
  isAllowedHost,
  isSafeRelativePath,
  canonicalHfUrl,
  validateModelEntry,
  assertInstallable,
  assertUrlAllowed,
  fetchAllowlisted,
  downloadVerifiedFile,
};
