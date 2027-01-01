const fs = require('fs');
const path = require('path');

const ROOT_DIR = path.resolve(__dirname, '..');

// Lightweight .env loader if present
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

const STORAGE_DIR = process.env.STORAGE_DIR || path.join(ROOT_DIR, 'storage');

// Safe provider identifier resolver (gemini | ollama)
// Safe provider identifier resolver (gemini | ollama | openrouter)
function resolveSafeProvider(raw) {
  const str = String(raw || '').trim().toLowerCase();
  if (str.includes('ollama') || str === 'local') return 'ollama';
  if (str.includes('openrouter')) return 'openrouter';
  return 'gemini';
}

// Import size cap resolver (50-200 MB, default 50 MB)
function resolveImportMaxSizeMB() {
  const raw = process.env.IMPORT_MAX_SIZE_MB;
  if (raw === undefined || raw === '') {
    const val = 50;
    console.log(`[Config] Import size cap: ${val} MB`);
    return val;
  }

  const parsed = parseInt(raw, 10);
  if (isNaN(parsed) || parsed < 50) {
    console.warn(`[Config] IMPORT_MAX_SIZE_MB=${raw} is outside 50-200 MB range. Falling back to 50.`);
    console.log(`[Config] Import size cap: 50 MB`);
    return 50;
  }

  if (parsed > 200) {
    console.warn(`[Config] IMPORT_MAX_SIZE_MB=${raw} exceeds v1.0 ceiling of 200. Clamping to 200. Streaming upload required for larger files (v1.5).`);
    console.log(`[Config] Import size cap: 200 MB`);
    return 200;
  }

  console.log(`[Config] Import size cap: ${parsed} MB`);
  return parsed;
}

function resolveUsePythonEmbedder() {
  if (process.env.USE_PYTHON_EMBEDDER === 'false') {
    console.warn('[Config] USE_PYTHON_EMBEDDER=false is no longer supported (the in-process Node embedder was removed); using the Python sidecar.');
  }
  return true;
}

const settingsService = require('./services/settings/settingsService');

module.exports = {
  PORT: 3000,
  ROOT_DIR,
  STORAGE_DIR,
  get IMPORT_MAX_SIZE_MB() {
    return settingsService.get().importMaxSizeMB;
  },
  BOOKS_DIR: path.join(STORAGE_DIR, 'books'),
  COVERS_DIR: path.join(STORAGE_DIR, 'covers'),
  PAGES_DIR: path.join(STORAGE_DIR, 'pages'),
  GENERATED_DIR: path.join(STORAGE_DIR, 'generated'),
  STAGING_DIR: path.join(STORAGE_DIR, 'staging'),
  DB_PATH: process.env.DB_PATH || path.join(__dirname, '..', 'storage', 'data.db'),
  
  // AI Provider Configuration (strictly safe identifier, never secrets)
  get AI_PROVIDER() {
    return resolveSafeProvider(settingsService.get().aiProvider);
  },
  get OLLAMA_BASE_URL() {
    const raw = settingsService.get().local?.baseUrl || process.env.OLLAMA_BASE_URL || 'http://127.0.0.1:11434';
    return typeof raw === 'string' ? raw.trim().replace(/\/+$/, '').replace(/\/v1$/, '') : raw;
  },
  get OLLAMA_MODEL() {
    return settingsService.get().local?.model || process.env.OLLAMA_MODEL || 'llama3';
  },
  get OLLAMA_NUM_CTX_MAX() {
    const raw = parseInt(process.env.OLLAMA_NUM_CTX_MAX || '32768', 10);
    return Number.isFinite(raw) && raw > 0 ? raw : 32768;
  },
  get OLLAMA_TIMEOUT_MS() {
    return parseInt(settingsService.get().local?.timeoutMs || process.env.OLLAMA_TIMEOUT_MS || '180000', 10);
  },
  get OPENROUTER_API_KEY() {
    return settingsService.get().openrouter?.apiKey ?? (process.env.OPENROUTER_API_KEY || '');
  },
  get OPENROUTER_MODEL() {
    return settingsService.get().openrouter?.model || process.env.OPENROUTER_MODEL || 'deepseek/deepseek-v4-flash';
  },
  get OPENROUTER_TIMEOUT_MS() {
    return parseInt(settingsService.get().openrouter?.timeoutMs || process.env.OPENROUTER_TIMEOUT_MS || '30000', 10);
  },

  // Synthesis Validation & Refine Loops (Phase 5.6)
  MIN_SOURCE_CHUNK_WORDS: parseInt(process.env.MIN_SOURCE_CHUNK_WORDS || '75', 10),
  AUTO_RESYNTHESIZE_ON_VIOLATION: process.env.AUTO_RESYNTHESIZE_ON_VIOLATION !== undefined
    ? process.env.AUTO_RESYNTHESIZE_ON_VIOLATION === 'true'
    : true,
  MAX_AUTO_RESYNTHESIZE_ATTEMPTS: parseInt(process.env.MAX_AUTO_RESYNTHESIZE_ATTEMPTS || '2', 10),

  // How long checking one new chapter's figures may take (synthesis/figureCheck.js); 0 turns it off.
  FIGURE_CHECK_MAX_MS: Number.isFinite(parseInt(process.env.FIGURE_CHECK_MAX_MS, 10))
    ? parseInt(process.env.FIGURE_CHECK_MAX_MS, 10)
    : 180000,

  // Python Sidecar OCR Configuration (Phase 5.7.1)
  PYTHON_SIDECAR_URL: process.env.PYTHON_SIDECAR_URL || (process.env.DUNNELENS_SIDECAR_PORT ? `http://127.0.0.1:${process.env.DUNNELENS_SIDECAR_PORT}` : 'http://127.0.0.1:8765'),
  // Base timeout for sidecar requests (300s base to tolerate cold-start frozen PyInstaller on first boot).
  PYTHON_SIDECAR_TIMEOUT_MS: parseInt(process.env.PYTHON_SIDECAR_TIMEOUT_MS, 10) || 300000,

  // Python Sidecar Embedding Configuration (Phase 5.7.2 / F37)
  // Always true: BGE-M3 embeddings come only from the Python sidecar, which loads
  // the pinned, hash-verified local copy. The old in-process Node fallback
  // (@huggingface/transformers, Xenova/bge-m3) fetched unpinned weights from the
  // Hugging Face Hub at runtime and was removed in Phase 2. USE_PYTHON_EMBEDDER=false
  // is ignored with a warning (see resolveUsePythonEmbedder).
  USE_PYTHON_EMBEDDER: resolveUsePythonEmbedder(),
  get usePythonEmbedder() {
    return this.USE_PYTHON_EMBEDDER;
  },

  // Python Sidecar Parse Configuration (Phase 5.7.3)
  USE_PYTHON_PARSER: process.env.USE_PYTHON_PARSER !== 'false',

  // Parallel synthesis concurrency (Phase 5.7.2)
  // Conservative default of 2. Empirical diagnostic (Session 3b-2)
  // may justify raising it. Raise via env for higher tiers.
  OPENROUTER_CONCURRENCY: parseInt(process.env.OPENROUTER_CONCURRENCY, 10) || 2,

  // Exponential backoff base for synthesis retries (Phase 5.7.2).
  // Derived from Phase-5.7.2-Decision-Record.md §2.2's 2s/4s/8s
  // heuristic. Actual wait = base * 2^attempt + jitter.
  SYNTHESIS_BACKOFF_BASE_MS: parseInt(process.env.SYNTHESIS_BACKOFF_BASE_MS, 10) || 2000
};
