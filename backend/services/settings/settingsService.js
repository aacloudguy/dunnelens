const fs = require('fs');
const path = require('path');
const { registerSecret, scrubSecret } = require('../../utils/redact');

const ROOT_DIR = path.resolve(__dirname, '..', '..', '..');
const STORAGE_DIR = process.env.STORAGE_DIR || path.join(ROOT_DIR, 'storage');

const TTS_VOICE_WHITELIST = ['af_heart', 'am_adam', 'bf_alice', 'bm_george'];

// Lightweight .env loader if process.env was not populated yet
const envPath = path.join(ROOT_DIR, '.env');
if (fs.existsSync(envPath)) {
  try {
    const envContent = fs.readFileSync(envPath, 'utf8');
    for (const line of envContent.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      const eqIdx = trimmed.indexOf('=');
      if (eqIdx !== -1) {
        const key = trimmed.slice(0, eqIdx).trim();
        const val = trimmed.slice(eqIdx + 1).trim().replace(/^["']|["']$/g, '');
        if (key && !(key in process.env)) {
          process.env[key] = val;
        }
      }
    }
  } catch (_) {}
}

// API keys never leave the backend in full. GET/PUT responses carry a mask such as
// "sk-o…3f9a"; the "…" (U+2026) never occurs in a real key, so a client that sends the
// mask back is asking to keep the stored key.
const MASK_CHAR = '\u2026';

function maskSecret(value) {
  if (!value) return '';
  const v = String(value);
  if (v.length <= 8) return MASK_CHAR;
  return `${v.slice(0, 4)}${MASK_CHAR}${v.slice(-4)}`;
}

function isMaskedSecret(value) {
  return typeof value === 'string' && value.includes(MASK_CHAR);
}

function toPublicSettings(settings) {
  if (!settings || typeof settings !== 'object') return settings;
  const out = JSON.parse(JSON.stringify(settings));
  // Read-only: has the user set up a language model? (start page step 3)
  out.aiConfigured = Boolean(out.aiChosen || out.openrouter?.apiKey);
  delete out.aiChosen;
  for (const section of ['openrouter', 'local']) {
    if (out[section] && typeof out[section] === 'object' && 'apiKey' in out[section]) {
      out[section].apiKeySet = Boolean(out[section].apiKey);
      out[section].apiKey = maskSecret(out[section].apiKey);
    }
  }
  if (out.turnstile && typeof out.turnstile === 'object') {
    // The token is this device's alone and is never shown, masked or not.
    out.turnstile.tokenSet = Boolean(out.turnstile.token);
    delete out.turnstile.token;
  }
  for (const flat of ['openrouterApiKey', 'localApiKey', 'geminiApiKey']) {
    if (flat in out) out[flat] = maskSecret(out[flat]);
  }
  return out;
}

for (const k of ['OPENROUTER_API_KEY', 'LOCAL_API_KEY', 'GEMINI_API_KEY']) registerSecret(process.env[k]);

function getEnvDefaults() {
  const envAiProvider = String(process.env.AI_PROVIDER || 'ollama').toLowerCase().trim();
  let defaultProvider = 'ollama';
  if (envAiProvider.includes('openrouter')) {
    defaultProvider = 'openrouter';
  } else if (envAiProvider.includes('ollama') || envAiProvider === 'local') {
    defaultProvider = envAiProvider === 'local' ? 'local' : 'ollama';
  }

  const rawImportSize = parseInt(process.env.IMPORT_MAX_SIZE_MB || '50', 10);
  const clampedImportSize = isNaN(rawImportSize) ? 50 : Math.min(200, Math.max(50, rawImportSize));

  return {
    version: SETTINGS_VERSION,
    updatedAt: new Date().toISOString(),
    aiProvider: defaultProvider,
    openrouter: {
      apiKey: process.env.OPENROUTER_API_KEY || '',
      model: process.env.OPENROUTER_MODEL || 'deepseek/deepseek-v4-flash',
      timeoutMs: parseInt(process.env.OPENROUTER_TIMEOUT_MS || '30000', 10),
    },
    local: {
      preset: 'ollama',
      baseUrl: process.env.OLLAMA_BASE_URL || 'http://127.0.0.1:11434',
      model: process.env.OLLAMA_MODEL || 'llama3',
      apiKey: process.env.LOCAL_API_KEY || '',
      timeoutMs: process.env.OLLAMA_TIMEOUT_MS ? clampLocalTimeout(process.env.OLLAMA_TIMEOUT_MS) : LOCAL_TIMEOUT_DEFAULT_MS,
    },
    importMaxSizeMB: clampedImportSize,
    parallelBookSynthesis: false,
    // Find ruled tables in PDFs on import (roadmap 5b, docs/MATHS_AND_TABLES.md).
    pdfTableDetection: true,
    // Read formulas in PDFs as a layer (roadmap 5c): off unless ENABLE_MATH_EXTRACTION=true.
    pdfMathExtraction: process.env.ENABLE_MATH_EXTRACTION === 'true',
    // Copied original text goes near its source in the Lens Reading, else at the end (lensEditService).
    placeQuotesNearSource: true,
    // Match the sentences of older chapters while nothing else runs (sentenceLinkCatchUp).
    matchSentencesInBackground: true,
    tts: {
      enabled: true,
      defaultVoice: 'af_heart',
      defaultSpeed: 1.0,
      autoScroll: true,
      cacheMaxMB: 500,
      keepLoaded: false,
    },
    // How long the search and attribution models (BGE-M3, reranker) stay
    // loaded when idle. Read by the sidecar (model_memory.py). Help item
    // "model-memory" explains the choices.
    models: {
      unloadAfter: 'auto',
    },
    // Turns on shared computers through DunneTurnstile, where it runs (services/ai/turnstile.js).
    // Help item "sharing-computers" explains the choices. The token is what another computer's
    // service gave this device for a code. It goes only to tokenUrl, and only after that computer
    // has shown the certificate with tokenFingerprint (SHA-256, hex). addAgain: a token from before
    // DunneTurnstile 0.2 was removed, so the page says why a code is asked for.
    turnstile: {
      enabled: true,
      minutes: TURN_MINUTES_DEFAULT,
      modelUrl: '',
      token: '',
      tokenUrl: '',
      tokenFingerprint: '',
      addAgain: false,
    },
  };
}

// How long DunneLens keeps a shared computer before letting others in, in minutes.
const TURN_MINUTES_CHOICES = [2, 5, 10, 20, 30, 60];
const TURN_MINUTES_DEFAULT = 5;

// Settings file format. v2: the local model's wait went from 30 s to 3 min (see migrateSaved).
const SETTINGS_VERSION = 2;
// How long a local model may take to answer one request (Settings → Language model).
// A local model writing a long chapter needs well over 30 s (5000 tokens at ~100 tokens/s).
const LOCAL_TIMEOUT_DEFAULT_MS = 180000;
const LOCAL_TIMEOUT_MIN_MS = 30000;
const LOCAL_TIMEOUT_MAX_MS = 1800000;

function clampLocalTimeout(value) {
  const ms = parseInt(value, 10);
  if (!Number.isFinite(ms) || ms <= 0) return LOCAL_TIMEOUT_DEFAULT_MS;
  return Math.min(LOCAL_TIMEOUT_MAX_MS, Math.max(LOCAL_TIMEOUT_MIN_MS, ms));
}

/**
 * Brings a settings file written by an older version up to date.
 * v1 → v2: v1 wrote the old 30 s local wait into every file, and no control could change
 * it, so a stored 30000 is that default, not a choice: it becomes the new default.
 */
function migrateSaved(saved) {
  if ((saved.version || 1) >= 2) return saved;
  const out = { ...saved, version: SETTINGS_VERSION };
  if (saved.local && Number(saved.local.timeoutMs) === 30000) {
    out.local = { ...saved.local, timeoutMs: LOCAL_TIMEOUT_DEFAULT_MS };
  }
  return out;
}

// 'auto' keeps the sidecar's per-machine defaults; minutes otherwise; 'never'
// keeps them loaded until DunneLens quits. Mirrors model_memory.UNLOAD_AFTER_CHOICES.
const UNLOAD_AFTER_CHOICES = ['auto', '2', '10', '30', 'never'];

function mergeWithDefaults(saved, defaults) {
  return {
    version: saved.version || defaults.version,
    updatedAt: saved.updatedAt || defaults.updatedAt,
    aiProvider: saved.aiProvider || defaults.aiProvider,
    // Set once the user saves a language-model connection (start page or
    // Settings). The defaults always hold an aiProvider and a local address,
    // so neither can tell a choice from a fresh install.
    ...(saved.aiChosen === true ? { aiChosen: true } : {}),
    openrouter: {
      ...defaults.openrouter,
      ...(saved.openrouter || {}),
    },
    local: {
      ...defaults.local,
      ...(saved.local || {}),
      timeoutMs: saved.local?.timeoutMs !== undefined ? clampLocalTimeout(saved.local.timeoutMs) : defaults.local.timeoutMs,
    },
    importMaxSizeMB: typeof saved.importMaxSizeMB === 'number'
      ? Math.min(200, Math.max(50, saved.importMaxSizeMB))
      : defaults.importMaxSizeMB,
    parallelBookSynthesis: typeof saved.parallelBookSynthesis === 'boolean'
      ? saved.parallelBookSynthesis
      : (defaults.parallelBookSynthesis ?? false),
    pdfTableDetection: typeof saved.pdfTableDetection === 'boolean'
      ? saved.pdfTableDetection
      : (defaults.pdfTableDetection ?? true),
    pdfMathExtraction: typeof saved.pdfMathExtraction === 'boolean'
      ? saved.pdfMathExtraction
      : (defaults.pdfMathExtraction ?? false),
    placeQuotesNearSource: typeof saved.placeQuotesNearSource === 'boolean'
      ? saved.placeQuotesNearSource
      : (defaults.placeQuotesNearSource ?? true),
    matchSentencesInBackground: typeof saved.matchSentencesInBackground === 'boolean'
      ? saved.matchSentencesInBackground
      : (defaults.matchSentencesInBackground ?? true),
    tts: {
      enabled: typeof saved.tts?.enabled === 'boolean'
        ? saved.tts.enabled
        : defaults.tts.enabled,
      defaultVoice: (saved.tts?.defaultVoice && TTS_VOICE_WHITELIST.includes(saved.tts.defaultVoice))
        ? saved.tts.defaultVoice
        : defaults.tts.defaultVoice,
      defaultSpeed: (typeof saved.tts?.defaultSpeed === 'number' && saved.tts.defaultSpeed >= 0.5 && saved.tts.defaultSpeed <= 2.0)
        ? saved.tts.defaultSpeed
        : defaults.tts.defaultSpeed,
      autoScroll: typeof saved.tts?.autoScroll === 'boolean'
        ? saved.tts.autoScroll
        : defaults.tts.autoScroll,
      cacheMaxMB: (typeof saved.tts?.cacheMaxMB === 'number' && saved.tts.cacheMaxMB >= 100 && saved.tts.cacheMaxMB <= 5000)
        ? saved.tts.cacheMaxMB
        : defaults.tts.cacheMaxMB,
      keepLoaded: typeof saved.tts?.keepLoaded === 'boolean'
        ? saved.tts.keepLoaded
        : (defaults.tts.keepLoaded ?? false),
    },
    models: {
      unloadAfter: UNLOAD_AFTER_CHOICES.includes(String(saved.models?.unloadAfter))
        ? String(saved.models.unloadAfter)
        : defaults.models.unloadAfter,
    },
    turnstile: {
      enabled: saved.turnstile?.enabled !== false,
      minutes: TURN_MINUTES_CHOICES.includes(saved.turnstile?.minutes) ? saved.turnstile.minutes : defaults.turnstile.minutes,
      ...turnstileDevice(saved.turnstile || {}),
    },
  };
}

/**
 * The saved address and device of DunneTurnstile. A token without its certificate's fingerprint is
 * from before DunneTurnstile 0.2, which no longer knows it: it is dropped (the keychain's copy in
 * _loadSecretItemsInner), and addAgain remembers to say why a code is asked for.
 */
function turnstileDevice(saved) {
  const text = (k) => (typeof saved[k] === 'string' ? saved[k] : '');
  const paired = /^[0-9a-f]{64}$/.test(text('tokenFingerprint')) && Boolean(text('tokenUrl'));
  return {
    modelUrl: text('modelUrl'),
    token: paired ? text('token') : '',
    tokenUrl: paired ? text('tokenUrl') : '',
    tokenFingerprint: paired ? text('tokenFingerprint') : '',
    addAgain: !paired && (saved.addAgain === true || Boolean(text('token') || text('tokenUrl'))),
  };
}

function cleanOllamaBaseUrl(url) {
  if (!url || typeof url !== 'string') return url;
  return url.trim().replace(/\/+$/, '').replace(/\/v1$/, '');
}

function notifyAiProviders(settings) {
  registerSecret(settings?.openrouter?.apiKey);
  registerSecret(settings?.local?.apiKey);
  registerSecret(settings?.turnstile?.token);
  try {
    require('../ai/turnstile').forget();
    const aiService = require('../ai/aiService');
    if (aiService && aiService.providers) {
      const ollama = aiService.providers.get('ollama');
      if (ollama) {
        if (settings.local?.baseUrl) ollama.baseUrl = cleanOllamaBaseUrl(settings.local.baseUrl);
        if (settings.local?.model) ollama.model = settings.local.model;
        if (settings.local?.timeoutMs) ollama.timeoutMs = settings.local.timeoutMs;
      }
      const openrouter = aiService.providers.get('openrouter');
      if (openrouter) {
        if (settings.openrouter?.apiKey !== undefined) openrouter.apiKey = settings.openrouter.apiKey;
        if (settings.openrouter?.model) openrouter.model = settings.openrouter.model;
        if (settings.openrouter?.timeoutMs) openrouter.timeoutMs = settings.openrouter.timeoutMs;
      }
      if (settings.aiProvider) {
        const resolved = aiService.resolveModeToProvider(settings.aiProvider);
        if (aiService.providers.has(resolved)) {
          aiService.activeProviderName = resolved;
          if (resolved === 'openrouter' || resolved === 'gemini') {
            aiService.activeCloudProvider = resolved;
          }
        }
      }
    }
  } catch (_) {
    // aiService may not be loaded yet or running in isolated unit test
  }
}


function sweepOrphanedTempFiles(storageDir) {
  try {
    const targetDir = storageDir || STORAGE_DIR;
    if (!fs.existsSync(targetDir)) return 0;
    let removed = 0;
    for (const name of fs.readdirSync(targetDir)) {
      if (/^settings\.json\.tmp\./.test(name)) {
        try {
          fs.unlinkSync(path.join(targetDir, name));
          removed++;
        } catch (_) {}
      }
    }
    if (removed > 0) {
      console.log(`[SettingsService] Swept ${removed} orphaned temp file(s)`);
    }
    return removed;
  } catch (_) {
    return 0;
  }
}

function writeAtomicSync(filePath, data) {
  const content = JSON.stringify(data, null, 2);
  const tempFile = `${filePath}.tmp.${Date.now()}`;
  try {
    // Owner read/write only: the file may hold API keys. (Mode is ignored on Windows,
    // where the per-user AppData directory provides the isolation.)
    fs.writeFileSync(tempFile, content, { encoding: 'utf8', mode: 0o600 });
    try {
      fs.renameSync(tempFile, filePath);
    } catch (_) {
      // Fallback on Windows if atomic rename is blocked
      fs.writeFileSync(filePath, content, { encoding: 'utf8', mode: 0o600 });
    }
    try { fs.chmodSync(filePath, 0o600); } catch (_) {}
  } catch (err) {
    console.error('[Settings] Failed to write settings.json:', err.message);
  } finally {
    try {
      if (fs.existsSync(tempFile)) fs.unlinkSync(tempFile);
    } catch (_) {}
  }
}

// Secrets that move to the OS keychain when the Tauri shell provides the bridge
// (keychainClient.js). [section, field, keychain account]
const SECRET_FIELDS = [
  ['openrouter', 'apiKey', 'openrouter.apiKey'],
  ['local', 'apiKey', 'local.apiKey'],
  ['turnstile', 'token', 'turnstile.token'],
];

/** Copy of `settings` without the keychain-held secrets (what goes to disk). */
function withoutSecrets(settings) {
  const out = { ...settings };
  for (const [section, field] of SECRET_FIELDS) {
    if (out[section] && typeof out[section] === 'object') {
      out[section] = { ...out[section] };
      delete out[section][field];
    }
  }
  return out;
}

class SettingsService {
  constructor() {
    // 'file': keys live in settings.json (0600). 'keychain': keys live in the OS
    // keychain and settings.json holds only non-secret values.
    this.secretMode = 'file';
    this.keychain = null;
    this.migratingSecrets = false;
    // Keychain accounts whose last write failed: kept in settings.json, retried.
    this.secretsHeldInFile = new Set();
    this.savedRaw = null;
    this.storagePath = process.env.SETTINGS_FILE_PATH || path.join(STORAGE_DIR, 'settings.json');
    this.cachedSettings = null;
    this.sequence = 0;
    this.writePromise = Promise.resolve();
    this.init();
  }

  getFilePath() {
    return this.storagePath;
  }

  setFilePath(filePath) {
    this.storagePath = filePath;
  }

  init(options = {}) {
    if (options.filePath) {
      this.storagePath = options.filePath;
    }

    const dir = path.dirname(this.storagePath);
    sweepOrphanedTempFiles(dir);

    if (!fs.existsSync(dir)) {
      try {
        fs.mkdirSync(dir, { recursive: true });
      } catch (_) {}
    }

    const defaults = getEnvDefaults();

    if (!fs.existsSync(this.storagePath) || options.force) {
      this.cachedSettings = defaults;
      writeAtomicSync(this.storagePath, defaults);
    } else {
      try {
        const raw = fs.readFileSync(this.storagePath, 'utf8');
        const parsed = JSON.parse(raw);
        this.savedRaw = parsed;
        this.cachedSettings = mergeWithDefaults(migrateSaved(parsed), defaults);
      } catch (err) {
        console.warn('[Settings] Failed to parse settings.json, falling back to defaults:', err.message);
        this.cachedSettings = defaults;
      }
    }

    return this.cachedSettings;
  }

  /**
   * Moves API keys into the OS keychain when the shell's bridge is available.
   * Two phases, so an OS access prompt never delays or breaks startup:
   * 1. `ping` (fast, never prompts) decides the mode; this call resolves then.
   * 2. `ready` loads the items, which may wait minutes on a prompt:
   *    - a key still in settings.json (older install, or a previous keychain
   *      failure) is written to the keychain, then removed from the file;
   *    - otherwise a key found in the keychain is loaded into memory, unless
   *      the user saved a different key while the read was pending.
   * A failed migration returns to file mode with the key kept in the file, and
   * a failed read leaves the key in the keychain, so a key is never lost.
   * @param {import('./keychainClient').KeychainClient} [client]
   * @returns {Promise<{ mode: 'file' | 'keychain', ready: Promise<{ mode: 'file' | 'keychain', migrated: string[] }> }>}
   */
  async loadSecrets(client) {
    const { KeychainClient } = require('./keychainClient');
    const keychain = client || new KeychainClient();
    const fileMode = () => {
      this.secretMode = 'file';
      this.keychain = null;
      const result = { mode: 'file', migrated: [] };
      return { mode: 'file', ready: Promise.resolve(result) };
    };
    if (!keychain.enabled) return fileMode();
    if (!this.cachedSettings) this.init();
    try {
      await keychain.ping();
    } catch (err) {
      console.warn(`[Settings] OS keychain unavailable (${err.code || err.message}); API keys stay in settings.json.`);
      return fileMode();
    }
    this.keychain = keychain;
    this.secretMode = 'keychain';
    const ready = this._loadSecretItems(keychain);
    return { mode: 'keychain', ready };
  }

  /** Phase 2 of loadSecrets: per-item migration and reads (may wait on prompts). */
  async _loadSecretItems(keychain) {
    const migrated = [];
    // While a key from settings.json is being moved, saves keep secrets in the
    // file as well (see _persistSecrets), so a denied prompt cannot lose it.
    this.migratingSecrets = SECRET_FIELDS.some(([section, field]) => {
      const v = this.savedRaw?.[section]?.[field];
      return typeof v === 'string' && v.trim();
    });
    try {
      return await this._loadSecretItemsInner(keychain, migrated);
    } finally {
      this.migratingSecrets = false;
    }
  }

  async _loadSecretItemsInner(keychain, migrated) {
    let dropped = false;
    for (const [section, field, account] of SECRET_FIELDS) {
      const fromFile = this.savedRaw?.[section]?.[field];
      if (account === 'turnstile.token' && !this.cachedSettings.turnstile?.tokenFingerprint && !this.cachedSettings.turnstile?.token) {
        // No device is kept, so a token there is from before DunneTurnstile 0.2 (turnstileDevice).
        if (this.cachedSettings.turnstile?.addAgain) await keychain.delete(account).catch(() => {});
        dropped = dropped || Boolean(typeof fromFile === 'string' && fromFile.trim());
        continue;
      }
      if (typeof fromFile === 'string' && fromFile.trim()) {
        try {
          await keychain.set(account, fromFile.trim());
          migrated.push(account);
        } catch (err) {
          console.warn(`[Settings] Moving an API key into the OS keychain failed (${err.code || err.message}); API keys stay in settings.json.`);
          this.secretMode = 'file';
          this.keychain = null;
          // Keys already moved stay in the file too (it is rewritten only below).
          return { mode: 'file', migrated: [] };
        }
        continue;
      }
      const before = this.cachedSettings[section]?.[field] || '';
      let stored;
      try {
        stored = await keychain.get(account);
      } catch (err) {
        console.warn(`[Settings] Reading ${account} from the OS keychain failed (${err.code || err.message}); it stays in the keychain, unused this session.`);
        continue;
      }
      const now = this.cachedSettings[section]?.[field] || '';
      if (stored && now === before) {
        this.cachedSettings[section] = { ...this.cachedSettings[section], [field]: stored };
      }
    }
    if (migrated.length || dropped) {
      writeAtomicSync(this.storagePath, withoutSecrets(this.cachedSettings));
      this.savedRaw = withoutSecrets(this.cachedSettings);
      if (migrated.length) console.log(`[Settings] Moved ${migrated.length} API key(s) from settings.json into the OS keychain.`);
    }
    notifyAiProviders(this.cachedSettings);
    return { mode: this.secretMode, migrated };
  }

  /**
   * Writes changed secrets to the keychain; returns false if any is not there.
   * A key whose keychain write failed is held in settings.json and retried on
   * every later save, even when it did not change, so a save of some other
   * setting can never drop it from the file while the keychain lacks it.
   */
  async _persistSecrets(previous, next) {
    if (this.secretMode !== 'keychain' || !this.keychain) return false;
    let allInKeychain = true;
    for (const [section, field, account] of SECRET_FIELDS) {
      const before = previous?.[section]?.[field] || '';
      const after = next?.[section]?.[field] || '';
      if (before === after && !this.secretsHeldInFile.has(account)) continue;
      try {
        if (after) await this.keychain.set(account, after);
        else await this.keychain.delete(account);
        this.secretsHeldInFile.delete(account);
      } catch (err) {
        this.secretsHeldInFile.add(account);
        allInKeychain = false;
        console.error(`[Settings] Saving API key to the OS keychain failed (${err.code || err.message}); keeping it in settings.json.`);
      }
    }
    // Mid-migration the file must keep its copy until the move has succeeded.
    return allInKeychain && !this.migratingSecrets;
  }

  get() {
    if (!this.cachedSettings) {
      this.init();
    }
    return {
      ...this.cachedSettings,
      openrouter: { ...(this.cachedSettings.openrouter || {}) },
      local: { ...(this.cachedSettings.local || {}) },
      tts: { ...(this.cachedSettings.tts || {}) },
      turnstile: { ...(this.cachedSettings.turnstile || {}) },
    };
  }

  /**
   * Keeps what another computer's DunneTurnstile gave this device for a code (turnstile.pair):
   * the token, the address it is for and the fingerprint of the certificate it was given under.
   * @param {{ token: string, url: string, fingerprint: string }} device
   */
  keepTurnstileDevice(device) {
    return this.update({}, { turnstileDevice: device });
  }

  update(payload = {}, { turnstileDevice: device = null } = {}) {
    if (!this.cachedSettings) {
      this.init();
    }

    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
      throw new Error('Payload must be a JSON object');
    }

    // Validation
    if (payload.aiProvider !== undefined) {
      const provider = String(payload.aiProvider).trim().toLowerCase();
      if (!['openrouter', 'ollama', 'local'].includes(provider)) {
        throw new Error("Invalid aiProvider. Must be one of: 'openrouter', 'ollama', 'local'");
      }
    }

    if (payload.openrouter !== undefined) {
      if (typeof payload.openrouter !== 'object' || payload.openrouter === null || Array.isArray(payload.openrouter)) {
        throw new Error('openrouter must be an object');
      }
      if (payload.openrouter.model !== undefined) {
        if (typeof payload.openrouter.model !== 'string' || !payload.openrouter.model.trim()) {
          throw new Error('openrouter.model must be a non-empty string');
        }
      }
    }

    if (payload.local !== undefined) {
      if (typeof payload.local !== 'object' || payload.local === null || Array.isArray(payload.local)) {
        throw new Error('local must be an object');
      }
      if (payload.local.baseUrl !== undefined) {
        if (typeof payload.local.baseUrl !== 'string' || !payload.local.baseUrl.trim()) {
          throw new Error('local.baseUrl must be a valid URL string');
        }
        try {
          const parsed = new URL(payload.local.baseUrl.trim());
          if (!['http:', 'https:'].includes(parsed.protocol)) {
            throw new Error('local.baseUrl must use http or https protocol');
          }
        } catch (e) {
          throw new Error('local.baseUrl must be a valid URL');
        }
      }
    }

    if (payload.parallelBookSynthesis !== undefined) {
      if (typeof payload.parallelBookSynthesis !== 'boolean') {
        throw new Error('parallelBookSynthesis must be a boolean');
      }
    }

    if (payload.pdfTableDetection !== undefined && typeof payload.pdfTableDetection !== 'boolean') {
      throw new Error('pdfTableDetection must be a boolean');
    }
    if (payload.matchSentencesInBackground !== undefined && typeof payload.matchSentencesInBackground !== 'boolean') {
      throw new Error('matchSentencesInBackground must be a boolean');
    }
    if (payload.placeQuotesNearSource !== undefined && typeof payload.placeQuotesNearSource !== 'boolean') {
      throw new Error('placeQuotesNearSource must be a boolean');
    }
    if (payload.pdfMathExtraction !== undefined && typeof payload.pdfMathExtraction !== 'boolean') {
      throw new Error('pdfMathExtraction must be a boolean');
    }

    if (payload.tts !== undefined) {
      if (typeof payload.tts !== 'object' || payload.tts === null || Array.isArray(payload.tts)) {
        throw new Error('tts must be an object');
      }
      if (payload.tts.enabled !== undefined && typeof payload.tts.enabled !== 'boolean') {
        throw new Error('tts.enabled must be a boolean');
      }
      if (payload.tts.defaultVoice !== undefined) {
        const voice = String(payload.tts.defaultVoice).trim().toLowerCase();
        if (!TTS_VOICE_WHITELIST.includes(voice)) {
          throw new Error("Invalid tts.defaultVoice. Must be one of: 'af_heart', 'am_adam', 'bf_alice', 'bm_george'");
        }
      }
      if (payload.tts.defaultSpeed !== undefined) {
        const speed = Number(payload.tts.defaultSpeed);
        if (isNaN(speed) || speed < 0.5 || speed > 2.0) {
          throw new Error('tts.defaultSpeed must be a number between 0.5 and 2.0');
        }
      }
      if (payload.tts.autoScroll !== undefined && typeof payload.tts.autoScroll !== 'boolean') {
        throw new Error('tts.autoScroll must be a boolean');
      }
      if (payload.tts.cacheMaxMB !== undefined) {
        const cacheMax = Number(payload.tts.cacheMaxMB);
        if (isNaN(cacheMax) || cacheMax < 100 || cacheMax > 5000) {
          throw new Error('tts.cacheMaxMB must be a number between 100 and 5000');
        }
      }
      if (payload.tts.keepLoaded !== undefined && typeof payload.tts.keepLoaded !== 'boolean') {
        throw new Error('tts.keepLoaded must be a boolean');
      }
    }

    if (payload.models !== undefined) {
      if (!payload.models || typeof payload.models !== 'object') {
        throw new Error('models must be an object');
      }
      if (payload.models.unloadAfter !== undefined && !UNLOAD_AFTER_CHOICES.includes(String(payload.models.unloadAfter))) {
        throw new Error(`models.unloadAfter must be one of: ${UNLOAD_AFTER_CHOICES.join(', ')}`);
      }
    }

    const turns = payload.turnstile ?? (device ? {} : undefined);
    if (turns !== undefined) {
      if (!turns || typeof turns !== 'object' || Array.isArray(turns)) {
        throw new Error('turnstile must be an object');
      }
      if (turns.enabled !== undefined && typeof turns.enabled !== 'boolean') {
        throw new Error('turnstile.enabled must be a boolean');
      }
      if (turns.minutes !== undefined && !TURN_MINUTES_CHOICES.includes(turns.minutes)) {
        throw new Error(`turnstile.minutes must be one of: ${TURN_MINUTES_CHOICES.join(', ')}`);
      }
      if (turns.modelUrl !== undefined && turns.modelUrl !== '' && !/^https?:\/\/[^/]/i.test(String(turns.modelUrl).trim())) {
        throw new Error('The address must start with http:// or https://');
      }
      if (turns.modelUrl) {
        try {
          new URL(String(turns.modelUrl).trim());
        } catch {
          throw new Error('That address is not complete, for example https://192.168.1.20:7790');
        }
        if (!require('../ai/turnstile').serviceOrigin(turns.modelUrl)) {
          throw new Error('DunneTurnstile answers only on your own network, so DunneLens asks no address outside it');
        }
      }
      // A token comes from a code (turnstile.pair), never from a page: here it can only be removed.
      if (turns.token !== undefined && turns.token !== '') {
        throw new Error('A token can no longer be entered: enter a code from that computer instead');
      }
    }

    const updated = {
      ...this.cachedSettings,
      version: SETTINGS_VERSION,
      updatedAt: new Date().toISOString(),
    };

    if (payload.aiProvider !== undefined) {
      updated.aiProvider = String(payload.aiProvider).trim().toLowerCase();
      updated.aiChosen = true;
    }

    if (payload.parallelBookSynthesis !== undefined) {
      updated.parallelBookSynthesis = Boolean(payload.parallelBookSynthesis);
    }

    if (payload.pdfTableDetection !== undefined) {
      updated.pdfTableDetection = payload.pdfTableDetection;
    }
    if (payload.pdfMathExtraction !== undefined) {
      updated.pdfMathExtraction = payload.pdfMathExtraction;
    }
    if (payload.placeQuotesNearSource !== undefined) {
      updated.placeQuotesNearSource = payload.placeQuotesNearSource;
    }
    if (payload.matchSentencesInBackground !== undefined) {
      updated.matchSentencesInBackground = payload.matchSentencesInBackground;
    }

    if (payload.importMaxSizeMB !== undefined) {
      const parsed = parseInt(payload.importMaxSizeMB, 10);
      if (isNaN(parsed)) {
        updated.importMaxSizeMB = this.cachedSettings.importMaxSizeMB || 50;
      } else {
        updated.importMaxSizeMB = Math.min(200, Math.max(50, parsed));
      }
    }

    if (payload.openrouter) {
      updated.openrouter = {
        ...this.cachedSettings.openrouter,
        ...payload.openrouter,
      };
      if (payload.openrouter.model !== undefined) {
        updated.openrouter.model = String(payload.openrouter.model).trim();
      }
      if (payload.openrouter.apiKey !== undefined) {
        // A masked key (as returned by GET) means "keep the stored key".
        updated.openrouter.apiKey = isMaskedSecret(payload.openrouter.apiKey)
          ? (this.cachedSettings.openrouter?.apiKey || '')
          : (payload.openrouter.apiKey === null ? '' : String(payload.openrouter.apiKey).trim());
      }
      if (payload.openrouter.timeoutMs !== undefined) {
        updated.openrouter.timeoutMs = parseInt(payload.openrouter.timeoutMs, 10) || 30000;
      }
    }

    if (payload.local) {
      updated.local = {
        ...this.cachedSettings.local,
        ...payload.local,
      };
      if (payload.local.baseUrl !== undefined) {
        updated.local.baseUrl = String(payload.local.baseUrl).trim();
      }
      if (payload.local.apiKey !== undefined) {
        // A masked key (as returned by GET) means "keep the stored key".
        updated.local.apiKey = isMaskedSecret(payload.local.apiKey)
          ? (this.cachedSettings.local?.apiKey || '')
          : (payload.local.apiKey === null ? '' : String(payload.local.apiKey).trim());
      }
      if (payload.local.timeoutMs !== undefined) {
        updated.local.timeoutMs = clampLocalTimeout(payload.local.timeoutMs);
      }
    }

    if (payload.tts) {
      updated.tts = {
        ...this.cachedSettings.tts,
        ...payload.tts,
      };
      if (payload.tts.enabled !== undefined) {
        updated.tts.enabled = Boolean(payload.tts.enabled);
      }
      if (payload.tts.defaultVoice !== undefined) {
        updated.tts.defaultVoice = String(payload.tts.defaultVoice).trim().toLowerCase();
      }
      if (payload.tts.defaultSpeed !== undefined) {
        updated.tts.defaultSpeed = Number(payload.tts.defaultSpeed);
      }
      if (payload.tts.autoScroll !== undefined) {
        updated.tts.autoScroll = Boolean(payload.tts.autoScroll);
      }
      if (payload.tts.cacheMaxMB !== undefined) {
        updated.tts.cacheMaxMB = Number(payload.tts.cacheMaxMB);
      }
      if (payload.tts.keepLoaded !== undefined) {
        updated.tts.keepLoaded = Boolean(payload.tts.keepLoaded);
      }
    }

    if (payload.models && payload.models.unloadAfter !== undefined) {
      updated.models = {
        ...(this.cachedSettings.models || {}),
        unloadAfter: String(payload.models.unloadAfter),
      };
    }

    if (turns) {
      const next = { ...this.cachedSettings.turnstile };
      if (turns.enabled !== undefined) next.enabled = turns.enabled;
      if (turns.minutes !== undefined) next.minutes = turns.minutes;
      // https for another computer, whatever was typed; port 7790 unless one is given.
      if (turns.modelUrl !== undefined) next.modelUrl = turns.modelUrl === '' ? '' : require('../ai/turnstile').serviceOrigin(turns.modelUrl);
      if (turns.token === '') Object.assign(next, { token: '', tokenUrl: '', tokenFingerprint: '', addAgain: false });
      if (device) Object.assign(next, { token: device.token, tokenUrl: device.url, tokenFingerprint: device.fingerprint, addAgain: false });
      updated.turnstile = next;
    }

    // 1. Immediately update in-memory cache (Zero-I/O runtime read path)
    const previous = this.cachedSettings;
    this.cachedSettings = updated;
    this.sequence += 1;
    const currentSeq = this.sequence;

    // 2. Notify AI providers synchronously
    notifyAiProviders(this.cachedSettings);

    // 3. Persist asynchronously to disk with atomic write and sequence protection
    const filePath = this.storagePath;
    const tempFile = `${filePath}.tmp.${Date.now()}.${Math.random().toString(36).slice(2, 6)}`;

    this.writePromise = this.writePromise
      .then(async () => {
        // In keychain mode secrets go to the keychain and the file holds none;
        // if the keychain write fails the key is kept in the file instead.
        const secretsInKeychain = await this._persistSecrets(previous, updated);
        if (this.sequence !== currentSeq) {
          // Newer write has superseded this one
          return;
        }
        const content = JSON.stringify(secretsInKeychain ? withoutSecrets(updated) : updated, null, 2);
        try {
          await fs.promises.writeFile(tempFile, content, { encoding: 'utf8', mode: 0o600 });
          if (this.sequence !== currentSeq) {
            return;
          }
          try {
            await fs.promises.rename(tempFile, filePath);
          } catch (_) {
            // Windows fallback if rename is blocked
            await fs.promises.writeFile(filePath, content, { encoding: 'utf8', mode: 0o600 });
            await fs.promises.chmod(filePath, 0o600).catch(() => {});
          }
        } catch (err) {
          console.error('[Settings] Asynchronous save to settings.json failed:', err.message);
        } finally {
          try {
            if (fs.existsSync(tempFile)) await fs.promises.unlink(tempFile);
          } catch (_) {}
        }
      })
      .catch(() => {});

    return this.get();
  }

  reset() {
    const defaults = getEnvDefaults();
    const previous = this.cachedSettings;
    this.cachedSettings = defaults;
    this.sequence += 1;

    notifyAiProviders(this.cachedSettings);
    if (this.secretMode === 'keychain') {
      writeAtomicSync(this.storagePath, withoutSecrets(defaults));
      this.writePromise = this.writePromise.then(() => this._persistSecrets(previous, defaults)).catch(() => {});
    } else {
      writeAtomicSync(this.storagePath, defaults);
    }

    return this.get();
  }
}

const instance = new SettingsService();

module.exports = instance;
module.exports.SettingsService = SettingsService;
module.exports.scrubSecret = scrubSecret;
module.exports.maskSecret = maskSecret;
module.exports.isMaskedSecret = isMaskedSecret;
module.exports.toPublicSettings = toPublicSettings;
module.exports.getEnvDefaults = getEnvDefaults;
module.exports.withoutSecrets = withoutSecrets;

module.exports.migrateSaved = migrateSaved;
module.exports.clampLocalTimeout = clampLocalTimeout;
