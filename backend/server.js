const express = require('express');
const cors = require('cors');
const path = require('path');
const config = require('./config');
const { getDatabase, closeDatabase } = require('./db/database');

const bookRoutes = require('./routes/bookRoutes');
const chapterRoutes = require('./routes/chapterRoutes');
const jobRoutes = require('./routes/jobRoutes');
const aiRoutes = require('./routes/aiRoutes');
const webRoutes = require('./routes/webRoutes');
const semanticRoutes = require('./routes/semanticRoutes');
const synthesisRoutes = require('./routes/synthesisRoutes');
const representationRoutes = require('./routes/representationRoutes');
const chunkRoutes = require('./routes/chunkRoutes');
const smartChapterRoutes = require('./routes/smartChapterRoutes');
const configRoutes = require('./routes/configRoutes');
const settingsRoutes = require('./routes/settingsRoutes');
const importQueueRoutes = require('./routes/importQueueRoutes');
const lifecycleRoutes = require('./routes/lifecycleRoutes');
const resynthesisRoutes = require('./routes/resynthesisRoutes');
const ttsRoutes = require('./routes/ttsRoutes');
const resourceRoutes = require('./routes/resourceRoutes');
const folderRoutes = require('./routes/folderRoutes');
const annotationRoutes = require('./routes/annotationRoutes');
const aiService = require('./services/ai/aiService');
const bookService = require('./services/bookService');
const embeddingService = require('./services/semantic/embeddingService');
const resourceManager = require('./services/resourceManager');
const jobRepository = require('./repositories/jobRepository');
const importQueueService = require('./services/ingestion/importQueueService');

const app = express();

// Outgoing calls to the Python sidecar carry the per-launch token.
require('./utils/sidecarAuth').installSidecarAuth();

// BGE-M3 loads on first need: imports warm it ahead of indexing, and the
// embed client waits for a loading model. Warming it at every start held
// about 2 GB even when the user only opened the app to read (performance pass,
// 2026-11-30). DUNNELENS_WARM_EMBED_AT_BOOT=1 restores the old behaviour; the
// sidecar honours the same switch.
const modelsInstalled = resourceManager.areAllInstalled();
if (process.env.DUNNELENS_WARM_EMBED_AT_BOOT === '1' && modelsInstalled) {
  const t0 = Date.now();
  embeddingService.warmup()
    .then((res) => {
      if (res !== false) {
        console.log(`[Boot] BGE-M3 ready in ${Date.now() - t0}ms`);
      }
    })
    .catch((err) => console.error('[Boot] BGE-M3 warmup failed:', err.message));
} else if (!modelsInstalled) {
  console.log('[Boot] Neural models missing or incomplete. Deferring warmup to Resource Manager.');
}

// Initialize DB schema
getDatabase();

// Middleware
const ALLOWED_ORIGIN_PATTERNS = [
  /^https?:\/\/localhost(:\d+)?$/,
  /^https?:\/\/127\.0\.0\.1(:\d+)?$/,
  /^https?:\/\/\[::1\](:\d+)?$/,
  /^tauri:\/\/localhost$/,
  /^https?:\/\/tauri\.localhost$/,
];

app.use(cors({
  origin: (origin, callback) => {
    // Allow requests without Origin header (local CLI, node test suites, app desktop direct)
    if (!origin) return callback(null, true);
    const isAllowed = ALLOWED_ORIGIN_PATTERNS.some((pattern) => pattern.test(origin));
    if (isAllowed) return callback(null, true);
    return callback(null, false);
  },
  credentials: true,
  // The desktop page (tauri://localhost) is cross-origin to this server, so it can read only
  // headers listed here. Without Content-Disposition, Send to tablet or phone saved every
  // bundle as "book.dunnelens" (frontend/src/lib/bundles.ts reads the title from it).
  exposedHeaders: ['Content-Disposition', 'X-DunneLens-Bundle-Files'],
}));

// Security guards: loopback Host, allowed Origin, per-launch token, JSON-only bodies.
// Installed after cors() so CORS preflights are answered first.
require('./middleware/security').installSecurity(app);

// Security: disable request body logging for sensitive settings routes
app.use('/api/settings', (req, res, next) => {
  req._skipBodyLogging = true;
  next();
});

app.use(express.json({ limit: '50mb' }));

// Someone is waiting for what a request does itself; the long runs it may start say so (atLength).
app.use((req, res, next) => require('./services/ai/turnstile').quickly(next));


// Health check. In a release build the root package.json is copied over
// backend/package.json (scripts/build/build.mjs), so this reads the app version
// in dev and release alike; f_version_sync_test keeps the files in step.
const APP_VERSION = require('./package.json').version;
app.get('/api/health', (req, res) => {
  res.json({
    status: 'ok',
    name: 'DunneLens API',
    version: APP_VERSION,
    aiProvider: config.AI_PROVIDER,
  });
});

// Modular API Routes
app.use('/api/books', bookRoutes);
app.use('/api/chapters', chapterRoutes);
app.use('/api/jobs', jobRoutes);
app.use('/api/import/queue', importQueueRoutes);
app.use('/api/ai', aiRoutes);
app.use('/api/web', webRoutes);
app.use('/api/semantic', semanticRoutes);
app.use('/api/synthesis', synthesisRoutes);
app.use('/api/representations', representationRoutes);
app.use('/api/chunks', chunkRoutes);
app.use('/api/smart-chapters', smartChapterRoutes);
app.use('/api/config', configRoutes);
app.use('/api/settings', settingsRoutes);
app.use('/api/lifecycle', lifecycleRoutes);
app.use('/api/resynthesis', resynthesisRoutes);
app.use('/api/tts', ttsRoutes);
app.use('/api/resources', resourceRoutes);
app.use('/api/folders', folderRoutes);
app.use('/api/annotations', annotationRoutes);

// Catch unhandled /api requests and guarantee JSON response (never HTML)
app.use('/api', (req, res) => {
  res.status(404).json({
    error: `API route not found: ${req.method} ${req.originalUrl || req.url}`,
  });
});


// Centralized error handling (MUST be the last middleware in the chain)
app.use((err, req, res, next) => {
  if (req.originalUrl && req.originalUrl.startsWith('/api/settings')) {
    const { scrubSecret } = require('./services/settings/settingsService');
    const safeMsg = scrubSecret(err.message || 'Internal Server Error', req.body?.openrouter?.apiKey || req.body?.apiKey);
    console.error(`[API Error] ${req.method} ${req.originalUrl}:`, safeMsg);
    const status = err.status || err.statusCode || (err.name === 'MulterError' ? 400 : 500);
    return res.status(status).json({
      error: safeMsg,
      code: err.code || undefined,
    });
  } else {
    console.error('[API Error]:', err);
  }
  const status = err.status || err.statusCode || (err.name === 'MulterError' ? 400 : 500);
  res.status(status).json({
    error: require('./utils/plainError').publicError(err),
    code: err.code || undefined,
  });
});

// Boot-time zombie job reconciliation (synchronous sweep before listening)
try {
  const staleCount = jobRepository.markStaleJobsInterrupted();
  console.log(`[Boot] Marked ${staleCount} stale jobs as INTERRUPTED.`);
  const releasedChapters = require('./repositories/smartChapterRepository').releaseStaleClaims();
  console.log(`[Boot] Released ${releasedChapters} Lens chapters left mid-compression.`);
  importQueueService.recoverOnBoot();
} catch (err) {
  console.error('[Boot] Stale job reconciliation failed:', err.message);
}

// Clean shutdown handler (courtesy for SIGINT / SIGTERM; kill -9 / OOM bypasses it,
// so the boot-time sweep above serves as the primary resilience safety net).
function gracefulShutdown(reason) {
  console.log(`[Shutdown] Received ${reason}. Performing clean shutdown...`);
  try {
    const count = jobRepository.markStaleJobsInterrupted();
    if (count > 0) {
      console.log(`[Shutdown] Marked ${count} in-flight jobs as INTERRUPTED.`);
    }
  } catch (err) {
    console.error('[Shutdown] Failed to mark jobs interrupted:', err.message);
  }
  // Give a turn on a shared computer back, but never hold up quitting (the shell waits 2 s).
  const released = require('./services/ai/turnstile').releaseAll();
  Promise.race([released, new Promise((r) => { setTimeout(r, 1000); })]).finally(() => {
    try {
      closeDatabase();
    } catch (err) {
      console.error('[Shutdown] Failed to close database:', err.message);
    }
    process.exit(0);
  });
}

process.on('SIGINT', () => gracefulShutdown('SIGINT'));
process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));

if (require.main === module) {
  require('./utils/redact').installConsoleRedaction();
  const turnstile = require('./services/ai/turnstile');
  turnstile.setOnChange(() => require('./services/ingestion/importProgress').turnChanged());
  turnstile.enable();
  // Exit if the Tauri shell dies without stopping us (see parentWatchdog.js).
  require('./utils/parentWatchdog').startParentWatchdog({
    onOrphaned: () => gracefulShutdown('supervisor exit'),
  });
  // Parse optional --port <N> CLI argument; fallback to config.PORT or 3000 if falsy
  const args = process.argv.slice(2);
  const portArgIndex = args.indexOf('--port');
  let requestedPort = config.PORT || 3000;
  if (portArgIndex !== -1 && args[portArgIndex + 1] !== undefined) {
    const parsed = parseInt(args[portArgIndex + 1], 10);
    if (!isNaN(parsed)) {
      requestedPort = parsed;
    }
  }

  // Loopback only, always. The API is for this machine's desktop shell, never the network.
  const host = '127.0.0.1';

  // Connect to the OS keychain (when launched by the shell) before announcing
  // the port, so settings writes already go to the right place. Reading the
  // keys themselves may wait on an OS access prompt, so that finishes in the
  // background instead of delaying startup.
  require('./services/settings/settingsService')
    .loadSecrets()
    .then(({ ready }) => {
      ready.catch((err) => console.warn('[Settings] Keychain load failed:', err.message));
    })
    .catch((err) => console.warn('[Settings] Keychain load failed:', err.message))
    .finally(() => {
      const server = app.listen(requestedPort, host, () => {
        const actualPort = server.address().port;
        console.log(`__DUNNELENS_BOOT__ node-backend port=${actualPort}`);
        console.log(`DunneLens backend running on http://${host}:${actualPort}`);
        require('./services/semantic/sourceCheckCatchUp').scheduleCatchUp();
      });
    });
}

module.exports = app;

