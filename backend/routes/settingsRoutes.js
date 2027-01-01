const express = require('express');
const settingsService = require('../services/settings/settingsService');
const { scrubSecret, isMaskedSecret, toPublicSettings } = settingsService;
const { publicError } = require('../utils/plainError');

const router = express.Router();

// GET /api/settings - retrieve current settings from memory cache
router.get('/', (req, res) => {
  try {
    const settings = settingsService.get();
    res.json(toPublicSettings(settings));
  } catch (err) {
    res.status(500).json({ error: publicError(err) });
  }
});

// GET /api/settings/model-memory - what the "Unload search models after"
// setting acts on, measured on this machine: each model's state, how long its
// recent loads took (median of the last 10), and the idle limit in force.
// The Settings page shows the load time so the user can weigh the trade-off.
router.get('/model-memory', async (req, res) => {
  const { resolveBaseUrl } = require('../services/ai/sidecarBase');
  const pick = (m) => (m ? {
    state: m.state ?? null,
    typicalLoadSeconds: typeof m.typical_load_seconds === 'number' ? m.typical_load_seconds : null,
    loadCount: typeof m.load_count === 'number' ? m.load_count : 0,
    idleTtlSec: m.idle_ttl_sec === undefined ? null : m.idle_ttl_sec,
  } : null);
  try {
    const r = await fetch(`${resolveBaseUrl()}/v1/lifecycle/status`, { signal: AbortSignal.timeout(2000) });
    if (!r.ok) return res.json({ sidecar: 'unavailable', models: {} });
    const body = await r.json();
    const models = body?.models || {};
    res.json({ sidecar: 'up', models: { embed: pick(models.embed), reranker: pick(models.reranker) } });
  } catch (_) {
    res.json({ sidecar: 'unavailable', models: {} });
  }
});

// ── Model folder (docs/MODEL_FOLDER.md) ─────────────────────────────────────
// Where the reading models live. Only the Tauri shell can change it (a folder picker, the macOS
// security-scoped bookmark, moving the models), so these routes ask the shell over stdio
// (services/settings/shellClient.js). A change takes effect after a restart.
// Job states in which the models folder is being (or has been) moved until restart.
const MOVE_UNDER_WAY = new Set(['moving', 'done']);

function modelFolderView(r, shellRunning) {
  return {
    dir: r.dir,
    source: r.source,
    defaultDir: r.defaultDir,
    canChoose: shellRunning && r.source !== 'env',
    job: r.job || { state: 'idle' },
  };
}

function shellFailure(res, err) {
  const status = err.code === 'REFUSED' || err.code === 'BUSY' || err.code === 'DISABLED' ? 409 : 503;
  return res.status(status).json({ error: err.message, code: err.code || 'UNAVAILABLE' });
}

// GET /api/settings/model-folder - the folder in use, where it comes from, and any move under way
router.get('/model-folder', async (req, res) => {
  const { shellClient } = require('../services/settings/shellClient');
  const client = shellClient();
  if (!client.enabled) {
    const path = require('path');
    const { modelDir, dataDir } = require('../utils/appPaths');
    return res.json(modelFolderView({
      dir: modelDir(),
      source: process.env.DUNNELENS_MODEL_DIR ? 'env' : 'default',
      defaultDir: path.join(dataDir(), 'models'),
    }, false));
  }
  try {
    const view = modelFolderView(await client.request('model-folder'), true);
    // A move that failed (or never started) no longer holds downloads back.
    if (!MOVE_UNDER_WAY.has(view.job.state)) require('../services/resourceManager').releaseDownloads();
    res.json(view);
  } catch (err) {
    shellFailure(res, err);
  }
});

// POST /api/settings/model-folder {"action":"choose"|"default"} - pick a folder (the shell shows
// the picker) or go back to the default; either moves the models already downloaded.
router.post('/model-folder', async (req, res) => {
  const action = req.body?.action;
  const op = action === 'choose' ? 'choose-model-folder' : action === 'default' ? 'default-model-folder' : null;
  if (!op) return res.status(400).json({ error: 'action must be "choose" or "default"' });
  const { shellClient } = require('../services/settings/shellClient');
  const resourceManager = require('../services/resourceManager');
  const client = shellClient();
  // The move copies the folder and then deletes the old copies: a download
  // writing into it meanwhile would be lost or left half-copied.
  if (resourceManager.isDownloading()) {
    return res.status(409).json({
      code: 'DOWNLOADING',
      error: 'A model download is running. Wait for it to finish, or stop it, then change the folder.',
    });
  }
  resourceManager.holdDownloads();
  try {
    const view = modelFolderView(await client.request(op), true);
    if (!MOVE_UNDER_WAY.has(view.job.state)) resourceManager.releaseDownloads();
    res.json(view);
  } catch (err) {
    resourceManager.releaseDownloads();
    if (err.code === 'CANCELLED') return res.json({ cancelled: true });
    shellFailure(res, err);
  }
});

// POST /api/settings/restart - restart DunneLens (to use a new model folder)
router.post('/restart', async (req, res) => {
  const { shellClient } = require('../services/settings/shellClient');
  try {
    await shellClient().request('restart');
    res.json({ ok: true });
  } catch (err) {
    shellFailure(res, err);
  }
});

// PUT /api/settings - update settings in memory cache & async save to disk
router.put('/', (req, res) => {
  try {
    if (!req.body || typeof req.body !== 'object' || Array.isArray(req.body)) {
      return res.status(400).json({ error: 'Request body must be a JSON object' });
    }
    const updated = toPublicSettings(settingsService.update(req.body));
    if (req.body.matchSentencesInBackground === true) void require('../services/semantic/sentenceLinkCatchUp').startMatching();
    res.json({
      success: true,
      ...updated,
      settings: updated,
    });
  } catch (err) {
    const rawSecret = req.body?.openrouter?.apiKey || req.body?.local?.apiKey;
    res.status(400).json({ error: scrubSecret(err.message, rawSecret) });
  }
});

// POST /api/settings/test-connection - test provider connectivity with key scrubbing
router.post('/test-connection', async (req, res) => {
  const currentSettings = settingsService.get();
  const provider = String(req.body?.provider || currentSettings.aiProvider || 'openrouter').toLowerCase().trim();
  const OPENROUTER_BASE = 'https://openrouter.ai/api/v1';
  const savedKey = (provider === 'openrouter' ? currentSettings.openrouter?.apiKey : currentSettings.local?.apiKey) || '';
  const savedBaseUrl = provider === 'openrouter'
    ? OPENROUTER_BASE
    : (currentSettings.local?.baseUrl || 'http://127.0.0.1:11434/v1');
  const model = req.body?.model !== undefined
    ? String(req.body.model).trim()
    : (provider === 'openrouter' ? currentSettings.openrouter?.model : currentSettings.local?.model) || '';
  // OpenRouter always uses its own endpoint; only local providers take a caller-supplied URL.
  const requestedBaseUrl = (req.body?.baseUrl !== undefined && req.body.baseUrl !== null && String(req.body.baseUrl).trim())
    ? String(req.body.baseUrl).trim()
    : '';
  const baseUrl = provider === 'openrouter' ? OPENROUTER_BASE : (requestedBaseUrl || savedBaseUrl);

  // The saved key is only ever sent to the URL it was saved for. A caller testing a
  // different URL must supply its own key in the same request (security: a request must
  // not be able to make the backend send the stored key to an arbitrary host).
  const sameAsSaved = (() => {
    try { return new URL(baseUrl).href.replace(/\/+$/, '') === new URL(savedBaseUrl).href.replace(/\/+$/, ''); } catch (_) { return false; }
  })();
  const bodyKey = req.body?.apiKey;
  let apiKey;
  if (bodyKey === undefined || isMaskedSecret(bodyKey)) {
    apiKey = sameAsSaved ? savedKey : '';
  } else {
    apiKey = bodyKey === null ? '' : String(bodyKey).trim();
  }

  // OpenRouter requires an API key for live inference
  if (provider === 'openrouter' && !apiKey) {
    return res.json({
      success: false,
      latencyMs: 0,
      message: 'API key is required for OpenRouter',
    });
  }

  // Validate baseUrl protocol and security boundaries
  try {
    const parsed = new URL(baseUrl);
    if (!['http:', 'https:'].includes(parsed.protocol)) {
      return res.json({
        success: false,
        latencyMs: 0,
        message: 'Invalid base URL: must use http or https protocol',
      });
    }

    const host = parsed.hostname.toLowerCase();
    if (
      host === '169.254.169.254' ||
      host.startsWith('169.254.') ||
      host === 'metadata.google.internal' ||
      host.endsWith('.metadata.google.internal') ||
      host === 'metadata'
    ) {
      return res.json({
        success: false,
        latencyMs: 0,
        message: 'Access to cloud metadata services is restricted for security',
      });
    }
  } catch (_) {
    return res.json({
      success: false,
      latencyMs: 0,
      message: 'Invalid base URL',
    });
  }

  const start = Date.now();
  let probeUrl = '';
  const headers = {};

  if (provider === 'openrouter') {
    probeUrl = baseUrl.includes('/models')
      ? baseUrl
      : `${baseUrl.replace(/\/+$/, '')}/models`;
    if (apiKey) {
      headers['Authorization'] = `Bearer ${apiKey}`;
    }
  } else {
    // local / ollama
    const cleanBase = baseUrl.replace(/\/+$/, '');
    if (cleanBase.endsWith('/v1')) {
      probeUrl = `${cleanBase}/models`;
    } else {
      probeUrl = `${cleanBase}/v1/models`;
    }
    if (apiKey) {
      headers['Authorization'] = `Bearer ${apiKey}`;
    }
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 4000);

  try {
    // For OpenRouter with apiKey, first validate key authorization via /auth/key
    if (provider === 'openrouter' && apiKey) {
      const authUrl = baseUrl.includes('/v1')
        ? `${baseUrl.replace(/\/models$/, '').replace(/\/+$/, '')}/auth/key`
        : 'https://openrouter.ai/api/v1/auth/key';

      const authRes = await fetch(authUrl, {
        method: 'GET',
        headers,
        redirect: 'error',
        signal: controller.signal,
      });

      if (!authRes.ok) {
        const errBody = await authRes.text().catch(() => '');
        throw new Error(`OpenRouter authorization failed (HTTP ${authRes.status}): ${errBody || authRes.statusText}`);
      }
    }

    let response = await fetch(probeUrl, {
      method: 'GET',
      headers,
      redirect: 'error',
      signal: controller.signal,
    });

    // Fallback for native Ollama without /v1/models
    if (!response.ok && (provider === 'ollama' || provider === 'local') && response.status === 404) {
      const tagsUrl = `${baseUrl.replace(/\/+$/, '').replace(/\/v1$/, '')}/api/tags`;
      const fallbackRes = await fetch(tagsUrl, {
        method: 'GET',
        signal: controller.signal,
      }).catch(() => null);
      if (fallbackRes && fallbackRes.ok) {
        response = fallbackRes;
      }
    }

    clearTimeout(timer);

    const latencyMs = Date.now() - start;

    if (!response.ok) {
      const errBody = await response.text().catch(() => '');
      throw new Error(`Probe returned HTTP ${response.status}: ${errBody || response.statusText}`);
    }

    const data = await response.json().catch(() => ({}));
    const modelList = Array.isArray(data.data)
      ? data.data.map((m) => m.id || m.name)
      : Array.isArray(data.models)
        ? data.models.map((m) => m.name || m.id)
        : [];

    const modelFound = model ? modelList.some((m) => m === model || String(m).startsWith(model)) : true;

    return res.json({
      success: true,
      latencyMs,
      modelFound,
      message: modelFound ? `Connected (${latencyMs}ms)` : `Connected (${latencyMs}ms), target model not in available list`,
      modelsCount: modelList.length,
    });
  } catch (err) {
    clearTimeout(timer);
    const latencyMs = Date.now() - start;
    let rawMsg = err.message || 'Connection test failed';
    if (err.name === 'AbortError') {
      rawMsg = 'Connection timed out after 4000ms';
    } else if (rawMsg === 'fetch failed') {
      // undici's bare "fetch failed": say what went wrong, from its cause (code only).
      let where = baseUrl;
      try { where = new URL(baseUrl).host; } catch (_) {}
      const code = err.cause?.code || err.cause?.errors?.[0]?.code || '';
      rawMsg = code === 'ECONNREFUSED'
        ? `Nothing is answering at ${where}. Check that the server is running and listening on that address and port.`
        : code === 'ENOTFOUND' || code === 'EAI_AGAIN'
          ? `The name in ${where} could not be found. Check the address.`
          : code === 'ETIMEDOUT' || code === 'EHOSTUNREACH' || code === 'ENETUNREACH'
            ? `${where} could not be reached from this computer. Check the address and the network.`
            : `Could not connect to ${where}${code ? ` (${code})` : ''}.`;
    }

    let scrubbedMessage = scrubSecret(rawMsg, apiKey);
    if (currentSettings.openrouter?.apiKey) {
      scrubbedMessage = scrubSecret(scrubbedMessage, currentSettings.openrouter.apiKey);
    }
    if (currentSettings.local?.apiKey) {
      scrubbedMessage = scrubSecret(scrubbedMessage, currentSettings.local.apiKey);
    }
    if (process.env.OPENROUTER_API_KEY) {
      scrubbedMessage = scrubSecret(scrubbedMessage, process.env.OPENROUTER_API_KEY);
    }
    if (process.env.LOCAL_API_KEY) {
      scrubbedMessage = scrubSecret(scrubbedMessage, process.env.LOCAL_API_KEY);
    }
    if (req.body?.apiKey) {
      scrubbedMessage = scrubSecret(scrubbedMessage, req.body.apiKey);
    }

    return res.json({
      success: false,
      latencyMs,
      message: scrubbedMessage,
    });
  }
});

// POST /api/settings/reset - clear overrides and reset to .env defaults
router.post('/reset', (req, res) => {
  try {
    const defaults = toPublicSettings(settingsService.reset());
    res.json({
      success: true,
      ...defaults,
      settings: defaults,
    });
  } catch (err) {
    res.status(500).json({ error: publicError(err) });
  }
});

module.exports = router;
module.exports.scrubSecret = scrubSecret;
