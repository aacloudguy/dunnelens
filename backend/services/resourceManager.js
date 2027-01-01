const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const dns = require('dns').promises;
const {
  validateModelEntry,
  assertInstallable,
  downloadVerifiedFile,
} = require('./modelDownloadSecurity');

const { modelDir } = require('../utils/appPaths');

const USER_AGENT = 'DunneLens-ResourceManager/2.0';

const activeManagers = new Set();

/**
 * Which model runtime this install uses, mirroring the sidecar's common.engine():
 * 'onnx' on Intel Macs (the x64 macOS sidecar ships ONNX Runtime and no torch;
 * docs/INTEL_MAC.md) or when DUNNELENS_ENGINE=onnx, else 'torch'.
 */
function activeEngine(env = process.env, platform = process.platform, arch = process.arch) {
  const forced = String(env.DUNNELENS_ENGINE || '').trim().toLowerCase();
  if (forced === 'onnx' || forced === 'torch') return forced;
  return platform === 'darwin' && arch === 'x64' ? 'onnx' : 'torch';
}

/** Manifest entries for one engine: those tagged with it, plus untagged ones. */
function modelsForEngine(models, engine) {
  return (models || []).filter((m) => !m.engine || m.engine === engine);
}

class ResourceManager {
  /**
   * @param {string|null} customModelsDir
   * @param {{ fetchImpl?: typeof fetch }} [options] fetchImpl is injectable for tests; the
   *   URL/host allowlist and hash checks still apply to whatever it returns.
   */
  constructor(customModelsDir = null, options = {}) {
    this.modelsDir = customModelsDir || this._resolveDefaultModelsDir();
    this.fetchImpl = options.fetchImpl || ((...args) => fetch(...args));
    this.manifestPath = path.join(__dirname, '..', 'config', 'models.json');
    this.manifest = this._loadManifest();
    this.lockfilePath = path.join(this.modelsDir, 'manifest.lock.json');
    this.activeDownloads = new Map(); // modelId -> { controller, fileStream, tmpPath }
    this.modelStates = new Map(); // modelId -> { status, bytesDownloaded, progress, speedBps, etaSeconds, error }
    this.sseClients = new Set();
    this.isDownloadingAll = false;
    this.cancelRequested = false;
    // Set while the shell moves the model folder (settingsRoutes): no download
    // may write into a folder that is being copied and then deleted.
    this.downloadsHeld = false;
    activeManagers.add(this);
  }

  /** True while any model download is running. */
  isDownloading() {
    if (this.isDownloadingAll) return true;
    for (const active of this.activeDownloads.values()) {
      if (!active.isDone && !active.controller?.signal?.aborted) return true;
    }
    return false;
  }

  holdDownloads() {
    this.downloadsHeld = true;
  }

  releaseDownloads() {
    this.downloadsHeld = false;
  }

  _resolveDefaultModelsDir() {
    return modelDir();
  }

  _loadManifest() {
    try {
      const raw = fs.readFileSync(this.manifestPath, 'utf8');
      const manifest = JSON.parse(raw);
      // Only this engine's models are listed, downloaded or required.
      manifest.models = modelsForEngine(manifest.models, activeEngine());
      return manifest;
    } catch (err) {
      console.error('[ResourceManager] Failed to load models.json manifest:', err.message);
      return {
        version: '1.0.0',
        minFreeDiskSpaceBytes: 4500000000,
        models: [],
      };
    }
  }

  _loadLockfile() {
    try {
      if (fs.existsSync(this.lockfilePath)) {
        const raw = fs.readFileSync(this.lockfilePath, 'utf8');
        return JSON.parse(raw);
      }
    } catch (err) {
      console.warn('[ResourceManager] Could not read manifest.lock.json:', err.message);
    }
    return {
      manifestVersion: this.manifest.version || '1.0.0',
      lockedAt: new Date().toISOString(),
      models: {},
    };
  }

  _saveLockfile(lockdata) {
    try {
      fs.mkdirSync(path.dirname(this.lockfilePath), { recursive: true });
      fs.writeFileSync(this.lockfilePath, JSON.stringify(lockdata, null, 2), 'utf8');
    } catch (err) {
      console.error('[ResourceManager] Failed to write manifest.lock.json:', err.message);
    }
  }

  recordLockedHash(modelId, sha256, sizeBytes, extra = {}) {
    const lockdata = this._loadLockfile();
    if (!lockdata.models) lockdata.models = {};
    lockdata.models[modelId] = {
      sha256,
      sizeBytes,
      ...extra,
      installedAt: new Date().toISOString(),
    };
    lockdata.lockedAt = new Date().toISOString();
    this._saveLockfile(lockdata);
  }

  async isOnline() {
    if (process.env.OFFLINE === '1' || process.env.OFFLINE === 'true') {
      return false;
    }
    const checkHost = (host) => {
      return new Promise((resolve) => {
        let settled = false;
        let timer = null;

        const onAbort = () => {
          if (!settled) {
            settled = true;
            if (timer) clearTimeout(timer);
            resolve(false);
          }
        };

        let signal = null;
        try {
          signal = AbortSignal.timeout(2000);
          signal.addEventListener('abort', onAbort, { once: true });
        } catch (_) {}

        timer = setTimeout(onAbort, 2000);

        dns.lookup(host)
          .then(() => {
            if (!settled) {
              settled = true;
              if (timer) clearTimeout(timer);
              resolve(true);
            }
          })
          .catch(() => {
            if (!settled) {
              settled = true;
              if (timer) clearTimeout(timer);
              resolve(false);
            }
          });
      });
    };

    try {
      const overallSignal = AbortSignal.timeout(2000);
      const pingPromise = Promise.any([
        checkHost('huggingface.co').then((ok) => (ok ? true : Promise.reject())),
        checkHost('github.com').then((ok) => (ok ? true : Promise.reject())),
      ]).catch(() => false);

      let overallTimer = null;
      const timeoutPromise = new Promise((resolve) => {
        overallSignal.addEventListener('abort', () => {
          if (overallTimer) clearTimeout(overallTimer);
          resolve(false);
        }, { once: true });
        overallTimer = setTimeout(() => resolve(false), 2000);
      });

      const result = await Promise.race([pingPromise, timeoutPromise]);
      if (overallTimer) clearTimeout(overallTimer);
      return result;
    } catch (_) {
      return false;
    }
  }

  async getDiskSpace() {
    let curr = path.resolve(this.modelsDir);
    while (!fs.existsSync(curr)) {
      const parent = path.dirname(curr);
      if (parent === curr) break;
      curr = parent;
    }
    try {
      const stats = await fs.promises.statfs(curr);
      const bavail = BigInt(stats.bavail);
      const bsize = BigInt(stats.bsize);
      const freeBytes = Number(bavail * bsize);
      return {
        availableBytes: freeBytes,
        path: curr,
      };
    } catch (err) {
      console.warn('[ResourceManager] statfs check failed, fallback to 100GB:', err.message);
      return {
        availableBytes: 100 * 1024 * 1024 * 1024,
        path: curr,
      };
    }
  }

  async checkDiskSpace(requiredBytes = null) {
    const { availableBytes } = await this.getDiskSpace();
    const needed = requiredBytes !== null ? requiredBytes : (this.manifest.minFreeDiskSpaceBytes || 4500000000);
    return {
      availableBytes,
      requiredBytes: needed,
      hasSpace: availableBytes >= needed,
    };
  }

  isModelInstalled(model) {
    if (!model) return false;
    const targetDir = path.join(this.modelsDir, model.targetSubdir);

    // Pinned Hugging Face models: every manifest file must be present at its exact size.
    // (Full SHA-256 verification happens at download time and again in the sidecar's
    // security/integrity.py before deserialisation; this is the cheap status probe.)
    if (Array.isArray(model.files) && model.files.length > 0) {
      for (const f of model.files) {
        try {
          const st = fs.statSync(path.join(targetDir, ...String(f.path).split('/')));
          if (!st.isFile() || st.size !== f.size) return false;
        } catch (_) {
          return false;
        }
      }
      return true;
    }

    if (!fs.existsSync(targetDir)) {
      return false;
    }

    if (Array.isArray(model.markerFiles) && model.markerFiles.length > 0) {
      for (const marker of model.markerFiles) {
        const markerPath = path.join(targetDir, marker);
        const flatMarkerPath = path.join(targetDir, path.basename(marker));
        if (!fs.existsSync(markerPath) && !fs.existsSync(flatMarkerPath)) {
          return false;
        }
      }
    }

    return true;
  }

  areAllInstalled() {
    for (const model of this.manifest.models) {
      if (model.required && !this.isModelInstalled(model)) {
        return false;
      }
    }
    return true;
  }

  async getStatus() {
    let isOnline = false;
    try {
      const statusSignal = AbortSignal.timeout(2000);
      const pingPromise = this.isOnline();
      let timer = null;
      const timeoutPromise = new Promise((resolve) => {
        statusSignal.addEventListener('abort', () => {
          if (timer) clearTimeout(timer);
          resolve(false);
        }, { once: true });
        timer = setTimeout(() => resolve(false), 2000);
      });
      isOnline = await Promise.race([pingPromise, timeoutPromise]);
      if (timer) clearTimeout(timer);
    } catch (_) {
      isOnline = false;
    }
    const { availableBytes } = await this.getDiskSpace();
    const lockdata = this._loadLockfile();

    let totalSizeBytes = 0;
    let totalDownloadedBytes = 0;

    const modelsStatus = this.manifest.models.map((model) => {
      const installed = this.isModelInstalled(model);
      const activeState = this.modelStates.get(model.id) || {};
      totalSizeBytes += model.sizeBytes || 0;

      let status = 'missing';
      let bytesDownloaded = 0;
      let progress = 0.0;
      let error = activeState.error || null;

      if (installed) {
        status = 'installed';
        bytesDownloaded = model.sizeBytes || 0;
        progress = 100.0;
        totalDownloadedBytes += bytesDownloaded;
      } else if (activeState.status) {
        status = activeState.status;
        bytesDownloaded = activeState.bytesDownloaded || 0;
        progress = activeState.progress || 0.0;
        totalDownloadedBytes += bytesDownloaded;
      }

      return {
        id: model.id,
        name: model.name,
        description: model.description,
        version: model.version,
        format: model.format,
        status,
        sizeBytes: model.sizeBytes,
        bytesDownloaded,
        progress,
        speedBps: activeState.speedBps || 0,
        etaSeconds: activeState.etaSeconds || 0,
        error,
        required: !!model.required,
        deprecated: !!model.deprecated,
        installable: validateModelEntry(model).length === 0,
        revision: model.revision || null,
        lockedSha256: lockdata.models?.[model.id]?.sha256 || null,
      };
    });

    const allInstalled = modelsStatus.every((m) => !m.required || m.status === 'installed');
    const overallProgress = totalSizeBytes > 0
      ? Number(((totalDownloadedBytes / totalSizeBytes) * 100).toFixed(1))
      : 0.0;

    return {
      allInstalled,
      isOffline: !isOnline,
      freeDiskSpaceBytes: availableBytes,
      requiredDiskSpaceBytes: this.manifest.minFreeDiskSpaceBytes || 4500000000,
      totalSizeBytes,
      totalDownloadedBytes,
      overallProgress,
      models: modelsStatus,
    };
  }

  addSSEClient(res) {
    this.sseClients.add(res);
  }

  removeSSEClient(res) {
    this.sseClients.delete(res);
  }

  broadcastSSE(event, data) {
    const payload = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const client of this.sseClients) {
      try {
        client.write(payload);
      } catch (_) {
        this.sseClients.delete(client);
      }
    }
  }

  cancelDownload(modelId = null) {
    if (modelId) {
      const active = this.activeDownloads.get(modelId);
      if (active && !active.isDone && !active.controller.signal.aborted) {
        try {
          active.controller.abort();
        } catch (_) {}
      }
      this.modelStates.set(modelId, {
        status: 'missing',
        bytesDownloaded: 0,
        progress: 0.0,
        error: 'Download canceled by user',
      });
      this.broadcastSSE('progress', {
        modelId,
        status: 'canceled',
        message: 'Download canceled by user',
      });
    } else {
      this.cancelRequested = true;
      for (const [id, active] of this.activeDownloads.entries()) {
        if (!active.isDone && !active.controller.signal.aborted) {
          try {
            active.controller.abort();
          } catch (_) {}
        }
        this.modelStates.set(id, {
          status: 'missing',
          bytesDownloaded: 0,
          progress: 0.0,
          error: 'Download canceled by user',
        });
      }
      this.activeDownloads.clear();
      this.broadcastSSE('all_canceled', { message: 'All active downloads canceled' });
    }
  }

  _setState(modelId, state) {
    this.modelStates.set(modelId, state);
  }

  /**
   * Downloads every file of a pinned Hugging Face model into a private staging directory,
   * verifying size + SHA-256 of each file while it streams. Only after *all* files verify
   * is the staging directory moved into place (replacing any previous install). Nothing
   * unverified ever lands in the target directory.
   */
  async downloadModel(model, overallContext = { totalBytes: 0, priorDownloaded: 0 }) {
    if (this.isModelInstalled(model)) {
      this._setState(model.id, { status: 'installed', progress: 100.0, bytesDownloaded: model.sizeBytes });
      return;
    }

    const controller = new AbortController();
    const stagingBase = path.join(this.modelsDir, '.staging');
    const stagingDir = path.join(stagingBase, `${model.id}-${process.pid}-${crypto.randomBytes(6).toString('hex')}`);
    const active = { controller, fileStream: null, tmpPath: null, stagingDir, isDone: false };
    let downloadedBytes = 0;

    try {
      // Fail closed: no pinned commit / sha256 / HF URL -> no download at all.
      assertInstallable(model);

      const destinationDir = path.join(this.modelsDir, model.targetSubdir);
      const rel = path.relative(this.modelsDir, destinationDir);
      if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) {
        throw Object.assign(new Error(`Refusing install outside models dir: ${model.targetSubdir}`), { code: 'MANIFEST_REJECTED' });
      }

      await fs.promises.mkdir(stagingDir, { recursive: true });
      this.activeDownloads.set(model.id, active);

      const totalBytes = model.files.reduce((sum, f) => sum + f.size, 0);
      this._setState(model.id, {
        status: 'downloading', bytesDownloaded: 0, totalBytes, progress: 0.0, speedBps: 0, etaSeconds: 0, error: null,
      });

      let lastTime = Date.now();
      let lastBytes = 0;
      let speedBps = 0;
      let etaSeconds = 0;

      const emitProgress = (force = false) => {
        const now = Date.now();
        const deltaMs = now - lastTime;
        if (!force && deltaMs < 200) return;
        if (deltaMs > 0) {
          speedBps = Math.round(((downloadedBytes - lastBytes) / deltaMs) * 1000);
          etaSeconds = speedBps > 0 ? Math.round(Math.max(0, totalBytes - downloadedBytes) / speedBps) : 0;
        }
        lastTime = now;
        lastBytes = downloadedBytes;
        const progress = totalBytes > 0 ? Number(((downloadedBytes / totalBytes) * 100).toFixed(1)) : 100.0;
        const overallDownloaded = (overallContext.priorDownloaded || 0) + downloadedBytes;
        const overallTotal = overallContext.totalBytes || totalBytes;
        const overallProgress = overallTotal > 0 ? Number(((overallDownloaded / overallTotal) * 100).toFixed(1)) : 100.0;
        this._setState(model.id, {
          status: 'downloading', bytesDownloaded: downloadedBytes, totalBytes, progress, speedBps, etaSeconds, error: null,
        });
        this.broadcastSSE('progress', {
          modelId: model.id,
          status: 'downloading',
          bytesDownloaded: downloadedBytes,
          totalBytes,
          progress,
          speedBps,
          etaSeconds,
          overallBytesDownloaded: overallDownloaded,
          overallTotalBytes: overallTotal,
          overallProgress,
        });
      };

      const verifiedFiles = [];
      for (const f of model.files) {
        const destPath = path.join(stagingDir, ...f.path.split('/'));
        const result = await downloadVerifiedFile({
          url: f.url,
          destPath,
          expectedSha256: f.sha256,
          expectedSize: f.size,
          signal: controller.signal,
          fetchImpl: this.fetchImpl,
          headers: { 'User-Agent': USER_AGENT },
          isCanceled: () => this.cancelRequested,
          registerTmp: (p) => { active.tmpPath = p; },
          onChunk: (n) => { downloadedBytes += n; emitProgress(false); },
        });
        verifiedFiles.push({ path: f.path, sha256: result.sha256, size: result.size });
      }
      active.isDone = true;
      active.tmpPath = null;
      emitProgress(true);

      this._setState(model.id, {
        status: 'verifying', bytesDownloaded: downloadedBytes, totalBytes, progress: 100.0, speedBps: 0, etaSeconds: 0, error: null,
      });
      this.broadcastSSE('verifying', {
        modelId: model.id,
        status: 'verifying',
        message: 'All files verified (SHA-256). Installing...',
      });

      await this._promoteStaging(stagingDir, destinationDir);

      const primary = verifiedFiles.reduce((a, b) => (b.size > a.size ? b : a));
      this.recordLockedHash(model.id, primary.sha256, downloadedBytes, {
        repo: model.repo,
        revision: model.revision,
        files: verifiedFiles,
      });

      this._setState(model.id, {
        status: 'installed', bytesDownloaded: downloadedBytes, totalBytes, progress: 100.0, error: null,
      });
      this.broadcastSSE('model_complete', { modelId: model.id, status: 'installed' });
    } catch (err) {
      const isAborted = this.cancelRequested || err.name === 'AbortError' || err.message === 'AbortError' || controller.signal.aborted;
      if (!controller.signal.aborted) {
        try { controller.abort(); } catch (_) {}
      }

      if (isAborted) {
        this._setState(model.id, { status: 'missing', bytesDownloaded: 0, progress: 0.0, error: 'Download canceled' });
        const abortErr = new Error('AbortError');
        abortErr.name = 'AbortError';
        throw abortErr;
      }

      this._setState(model.id, { status: 'error', bytesDownloaded: 0, progress: 0.0, error: err.message });
      this.broadcastSSE('error', {
        modelId: model.id,
        code: err.code === 'INTEGRITY_MISMATCH' || err.code === 'MANIFEST_REJECTED' || err.code === 'URL_REJECTED'
          ? err.code
          : 'DOWNLOAD_FAILED',
        error: err.message,
      });
      throw err;
    } finally {
      // Partial or unpromoted files never survive: the staging dir is removed on every path.
      try { fs.rmSync(stagingDir, { recursive: true, force: true }); } catch (_) {}
      this.activeDownloads.delete(model.id);
    }
  }

  async _promoteStaging(stagingDir, destinationDir) {
    await fs.promises.mkdir(path.dirname(destinationDir), { recursive: true });
    const backupDir = `${stagingDir}.previous`;
    let movedOld = false;
    if (fs.existsSync(destinationDir)) {
      await fs.promises.rename(destinationDir, backupDir);
      movedOld = true;
    }
    try {
      await fs.promises.rename(stagingDir, destinationDir);
    } catch (err) {
      if (movedOld) {
        try { await fs.promises.rename(backupDir, destinationDir); } catch (_) {}
      }
      throw err;
    }
    if (movedOld) {
      try { fs.rmSync(backupDir, { recursive: true, force: true }); } catch (_) {}
    }
  }

  async startDownloads(modelIds = null) {
    if (this.downloadsHeld) {
      const err = new Error('The models are being moved to another folder. Restart DunneLens when the move is done, then download.');
      err.code = 'MODELS_MOVING';
      throw err;
    }
    if (this.isDownloadingAll) {
      const activeTargets = this.manifest.models.filter((m) => {
        if (modelIds && modelIds.length > 0) return modelIds.includes(m.id);
        return m.required && !this.isModelInstalled(m);
      });
      return {
        success: true,
        queue: activeTargets.map((m) => m.id),
        message: 'Downloads already in progress.',
      };
    }

    this.isDownloadingAll = true;
    this.cancelRequested = false;

    try {
      const isOnline = await this.isOnline();
      if (!isOnline) {
        const err = new Error('Cannot download models without an active internet connection.');
        err.code = 'OFFLINE';
        throw err;
      }

      const targets = this.manifest.models.filter((m) => {
        if (modelIds && modelIds.length > 0) {
          return modelIds.includes(m.id);
        }
        return m.required && !m.deprecated && !this.isModelInstalled(m);
      });

      const deprecatedTargets = targets.filter((m) => m.deprecated);
      if (deprecatedTargets.length > 0) {
        const err = new Error(
          `Refusing to install deprecated model(s) without pinned hashes: ${deprecatedTargets.map((m) => m.id).join(', ')}`
        );
        err.code = 'MANIFEST_REJECTED';
        throw err;
      }

      if (targets.length === 0) {
        this.isDownloadingAll = false;
        return { success: true, queue: [], message: 'No missing models to download.' };
      }

      let requiredBytes = 0;
      for (const m of targets) {
        requiredBytes += m.sizeBytes || 0;
      }

      const { hasSpace, availableBytes } = await this.checkDiskSpace(requiredBytes + 500 * 1024 * 1024);
      if (!hasSpace) {
        const err = new Error(
          `Insufficient disk space. Required: ${Math.round(requiredBytes / 1e9 * 10) / 10} GB, Available: ${Math.round(availableBytes / 1e9 * 10) / 10} GB`
        );
        err.code = 'INSUFFICIENT_DISK_SPACE';
        err.requiredBytes = requiredBytes;
        err.availableBytes = availableBytes;
        throw err;
      }

      const queue = targets.map((m) => m.id);

    (async () => {
      try {
        let priorDownloaded = 0;
        const overallContext = { totalBytes: requiredBytes, priorDownloaded: 0 };

        for (const model of targets) {
          if (this.cancelRequested) {
            console.log('[ResourceManager] Queue processing aborted by cancel request.');
            return;
          }

          try {
            await this.downloadModel(model, overallContext);
            if (this.cancelRequested) {
              console.log('[ResourceManager] Queue processing aborted by cancel request.');
              return;
            }
            priorDownloaded += model.sizeBytes || 0;
            overallContext.priorDownloaded = priorDownloaded;
          } catch (downloadErr) {
            if (downloadErr.name === 'AbortError' || this.cancelRequested) {
              console.log(`[ResourceManager] Download of ${model.id} was aborted.`);
              return;
            }
            console.error(`[ResourceManager] Error downloading model ${model.id}:`, downloadErr.message);
            return;
          }
        }

        if (!this.cancelRequested && this.areAllInstalled()) {
          this.broadcastSSE('all_complete', {
            allInstalled: true,
            message: 'All requested models ready.',
          });

          this._triggerSidecarWarmup();
        }
      } catch (queueErr) {
        console.error('[ResourceManager] Unexpected queue error:', queueErr.message);
        const activeTarget = targets.find((t) => this.modelStates.get(t.id)?.status === 'downloading');
        const activeId = activeTarget ? activeTarget.id : (targets[0] ? targets[0].id : null);
        this.broadcastSSE('error', {
          modelId: activeId,
          code: 'DOWNLOAD_FAILED',
          error: queueErr.message || 'Unexpected download error',
        });
      } finally {
        this.isDownloadingAll = false;
        this.cancelRequested = false;
      }
    })();

    return {
      success: true,
      message: 'Model downloads initiated.',
      queue,
    };
  } catch (err) {
    this.isDownloadingAll = false;
    throw err;
  }
}

  async _triggerSidecarWarmup() {
    try {
      let sidecarUrl = process.env.PYTHON_SIDECAR_URL;
      if (!sidecarUrl) {
        try {
          const config = require('../config');
          sidecarUrl = config.PYTHON_SIDECAR_URL;
        } catch (_) {}
      }
      if (!sidecarUrl) {
        sidecarUrl = process.env.DUNNELENS_SIDECAR_PORT
          ? `http://127.0.0.1:${process.env.DUNNELENS_SIDECAR_PORT}`
          : 'http://127.0.0.1:8765';
      }
      const response = await fetch(`${sidecarUrl}/v1/lifecycle/warm?model=embed`, {
        method: 'POST',
      });
      if (response.ok) {
        console.log('[ResourceManager] Post-download warmup triggered for embed model.');
      }
    } catch (_) {
      // Non-blocking; sidecar may not be running yet or in test environment
    }
  }
}

const defaultManager = new ResourceManager();

if (typeof process !== 'undefined' && !process._dunnelensUndiciHandlerInstalled) {
  process._dunnelensUndiciHandlerInstalled = true;
  process.on('uncaughtException', (err) => {
    const isUndiciAssert = err && (
      (typeof err.message === 'string' && err.message.includes('assert(!this.paused)')) ||
      (err.code === 'ERR_ASSERTION' && String(err.stack).includes('undici'))
    );

    if (isUndiciAssert) {
      console.error('[ResourceManager] Intercepted undici stream assertion cleanly:', err.message);

      let hadActive = false;
      for (const mgr of activeManagers) {
        for (const [id, active] of mgr.activeDownloads.entries()) {
          hadActive = true;
          try {
            if (active.fileStream && !active.fileStream.destroyed) {
              active.fileStream.destroy();
            }
          } catch (_) {}
          try {
            if (active.tmpPath && fs.existsSync(active.tmpPath)) {
              fs.rmSync(active.tmpPath, { force: true });
            }
            if (active.stagingDir) {
              fs.rmSync(active.stagingDir, { recursive: true, force: true });
            }
          } catch (_) {}
          try { active.controller.abort(); } catch (_) {}

          mgr.modelStates.set(id, {
            status: 'error',
            bytesDownloaded: 0,
            progress: 0.0,
            error: 'Network stream terminated unexpectedly. Please retry.',
          });

          mgr.broadcastSSE('error', {
            modelId: id,
            code: 'STREAM_ERROR',
            error: 'Network stream terminated unexpectedly. Please retry.',
          });
        }

        mgr.activeDownloads.clear();
        mgr.isDownloadingAll = false;
        mgr.cancelRequested = false;
      }

      if (!hadActive) {
        defaultManager.broadcastSSE('error', {
          code: 'STREAM_ERROR',
          error: 'Network stream terminated unexpectedly. Please retry.',
        });
      }
      return;
    }

    console.error('[Process] Uncaught exception:', err);
    process.exit(1);
  });
}

module.exports = defaultManager;
module.exports.ResourceManager = ResourceManager;
module.exports.activeEngine = activeEngine;
module.exports.modelsForEngine = modelsForEngine;

