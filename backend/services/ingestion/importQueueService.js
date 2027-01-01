const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const importQueueRepository = require('../../repositories/importQueueRepository');
const importProgress = require('./importProgress');
const turnstile = require('../ai/turnstile');
const usageContext = require('../ai/usageContext');
const { getDatabase } = require('../../db/database');
const appendLogRepository = require('../../repositories/appendLogRepository');
const bookService = require('../bookService');
const webAcquisitionService = require('../web/webAcquisitionService');
const config = require('../../config');

function countWordsFast(str) {
  if (!str) return 0;
  let count = 0;
  let inWord = false;
  for (let i = 0; i < str.length; i++) {
    if (str.charCodeAt(i) <= 32) {
      inWord = false;
    } else if (!inWord) {
      inWord = true;
      count++;
    }
  }
  return count;
}

class ImportQueueService {
  constructor() {
    this.isProcessingCount = 0;
    this._waitingForBackground = false; // see tick(): waiting on services/backgroundWork
    this.currentTaskIds = new Set();
    this.cancellationTokens = new Map(); // taskId -> { cancelled: boolean }
    this.sseClients = new Set();
    this.logNextId = 1;
    this.taskLogs = new Map(); // taskId -> Array<LogEntry>
    this.recentLogs = []; // ring buffer max 250

    // Liveness (UI standard §13): sub-steps noted by the pipeline push an
    // update, so the UI shows what is running and when it last moved.
    importProgress.setUpdateEmitter(() => {
      this.broadcastTelemetry(null);
      this.broadcastQueueUpdate();
    });

    // Hook into repository events for instant SSE telemetry
    importQueueRepository.on('task_created', (task) => {
      this.addLog(task.id, `Queued for processing: "${task.sourceTitle || task.source_title}"`);
      this.broadcastTelemetry(task.id);
      this.broadcastQueueUpdate();
    });

    importQueueRepository.on('task_updated', (task) => {
      if (task.stageLabel && (task.status === 'processing' || task.status === 'initializing')) {
        const stageName = task.stageName || 'Pipeline';
        this.addLog(task.id, `[Stage ${task.currentStage}/5] ${stageName} — ${task.stageLabel}`);
      }
      this.broadcastTelemetry(task.id);
      this.broadcastQueueUpdate();
    });

    // Capture backend pipeline console output for real-time terminal stream
    this._interceptPipelineLogs();
  }

  _interceptPipelineLogs() {
    const origLog = console.log.bind(console);
    const origWarn = console.warn.bind(console);
    const origError = console.error.bind(console);

    console.log = (...args) => {
      origLog(...args);
      try {
        const msg = args.map((a) => (typeof a === 'string' ? a : typeof a === 'object' ? JSON.stringify(a) : String(a))).join(' ');
        if (msg.startsWith('[Import') || msg.startsWith('[Pipeline') || msg.startsWith('[Ingestion') || msg.startsWith('[SemanticChunker]') || msg.startsWith('[BookClassifier]')) {
          this.addLog(null, msg, 'info');
        }
      } catch (_) {}
    };

    console.warn = (...args) => {
      origWarn(...args);
      try {
        const msg = args.map((a) => (typeof a === 'string' ? a : typeof a === 'object' ? JSON.stringify(a) : String(a))).join(' ');
        if (msg.startsWith('[Import') || msg.startsWith('[Pipeline') || msg.startsWith('[Ingestion') || msg.startsWith('[SemanticChunker]') || msg.startsWith('[BookClassifier]')) {
          this.addLog(null, msg, 'warn');
        }
      } catch (_) {}
    };

    console.error = (...args) => {
      origError(...args);
      try {
        const msg = args.map((a) => (typeof a === 'string' ? a : typeof a === 'object' ? JSON.stringify(a) : String(a))).join(' ');
        if (msg.startsWith('[Import') || msg.startsWith('[Pipeline') || msg.startsWith('[Ingestion') || msg.startsWith('[SemanticChunker]') || msg.startsWith('[BookClassifier]')) {
          this.addLog(null, msg, 'error');
        }
      } catch (_) {}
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

  broadcastTelemetry(taskId) {
    const task = taskId ? (this.getTaskById(taskId) || importQueueRepository.getById(taskId)) : importQueueRepository.getActiveTask();
    if (!task) return;
    const telemetry = {
      taskId: task.id,
      currentStage: task.currentStage,
      stageName: task.stageName,
      progressPercentage: task.progressPercentage,
      status: task.status,
      stage: task.stage,
      stageLabel: task.stageLabel,
      bookId: task.bookId || task.book_id || null,
      progressInfo: task.progressInfo || null,
      timestamp: new Date().toISOString(),
    };
    this.broadcastSSE('telemetry', telemetry);
  }

  broadcastQueueUpdate() {
    try {
      const queue = this.getQueueStatus();
      this.broadcastSSE('queue', queue);
    } catch (_) {}
  }

  addLog(taskId, message, level = 'info') {
    const entry = {
      id: this.logNextId++,
      taskId: taskId || this.currentTaskId || null,
      timestamp: new Date().toISOString(),
      level,
      message: String(message),
    };

    this.recentLogs.push(entry);
    if (this.recentLogs.length > 250) {
      this.recentLogs.shift();
    }

    if (entry.taskId) {
      if (!this.taskLogs.has(entry.taskId)) {
        this.taskLogs.set(entry.taskId, []);
      }
      const list = this.taskLogs.get(entry.taskId);
      list.push(entry);
      if (list.length > 250) {
        list.shift();
      }
    }

    this.broadcastSSE('log', entry);
  }

  getLogs(taskId = null, limit = 100) {
    if (taskId && this.taskLogs.has(taskId)) {
      return this.taskLogs.get(taskId).slice(-limit);
    }
    return this.recentLogs.slice(-limit);
  }

  get isProcessing() {
    return this.isProcessingCount > 0;
  }

  get currentTaskId() {
    return this.currentTaskIds.values().next().value || null;
  }

  /**
   * Returns current queue state: active task, queued tasks, history
   */
  getQueueStatus() {
    return importQueueRepository.getQueue();
  }

  getTaskById(id) {
    return importQueueRepository.getById(id);
  }

  /**
   * Enqueue one or more uploaded files
   */
  async enqueueFile({ file, metadata = {} }) {
    if (!file) throw new Error('No file was received. Choose the file again.');

    // Save uploaded file into staging directory
    const ext = path.extname(file.originalname || file.name || '') || '.bin';
    const stagingFilename = `stage-${Date.now()}-${Math.random().toString(36).substring(2, 7)}${ext}`;
    const stagingPath = path.join(config.STAGING_DIR, stagingFilename);

    if (file.buffer) {
      await fs.promises.writeFile(stagingPath, file.buffer);
    } else if (file.path && fs.existsSync(file.path)) {
      const os = require('node:os');
      const resolvedSrc = path.resolve(file.path);
      const allowedRoots = [
        path.resolve(config.STAGING_DIR),
        path.resolve(os.tmpdir()),
        path.resolve(path.join(__dirname, '..', '..', '..', 'storage')),
      ];
      let sanitizedSrc = null;
      for (const root of allowedRoots) {
        const prefix = root.endsWith(path.sep) ? root : root + path.sep;
        if (resolvedSrc.startsWith(prefix) || resolvedSrc === root) {
          const rel = path.relative(root, resolvedSrc);
          if (!rel.startsWith('..') && !path.isAbsolute(rel)) {
            sanitizedSrc = path.join(root, rel);
            break;
          }
        }
      }
      if (!sanitizedSrc) {
        throw new Error(`Access denied: file path "${file.path}" is outside permitted temporary directories.`);
      }
      await fs.promises.copyFile(sanitizedSrc, stagingPath);
    } else {
      throw new Error('File buffer or path is invalid.');
    }

    const title = metadata.title || path.basename(file.originalname, ext).replace(/[_-]/g, ' ');
    const resolvedDossierId = metadata.targetDossierId || metadata.dossierId || null;

    const task = importQueueRepository.create({
      type: 'file',
      source_title: title,
      source_meta: {
        stagingPath,
        originalFilename: file.originalname,
        size: file.size,
        mimetype: file.mimetype,
        title,
        titleFromFile: !metadata.title,
        author: metadata.author || '',
        dossierId: resolvedDossierId,
        targetDossierId: resolvedDossierId,
        contentType: metadata.contentType || 'novel',
        // Replace in the duplicate-book dialog: importBook removes the old copy once this succeeds.
        replace: Boolean(metadata.replace),
      },
      status: 'queued',
      stage: 'preparing',
      stage_label: 'Waiting for the imports before it',
      progress: 0,
    });

    // Asynchronously kick worker loop
    setImmediate(() => this.tick());

    return task;
  }

  /**
   * Enqueue one or more files (alias / helper for single or multiple files)
   */
  async enqueueFiles(args = {}) {
    if (args.file) {
      return this.enqueueFile({ file: args.file, metadata: args.metadata || {} });
    }
    if (Array.isArray(args.files) && args.files.length > 0) {
      const tasks = [];
      for (const f of args.files) {
        tasks.push(await this.enqueueFile({ file: f, metadata: args.metadata || {} }));
      }
      return tasks[0];
    }
    throw new Error('No file was received. Choose the file again.');
  }

  /**
   * Enqueue pasted text with required destination dossier
   */
  async enqueuePaste({
    title,
    author,
    text,
    dossierId,
    targetDossierId,
    dossierTitle,
    isNewDossier,
    replacesBookId,
  }) {
    if (!text || text.trim().length === 0) {
      throw new Error('Pasted text content is required.');
    }

    const trimmedText = text.trim();
    const docTitle = (title && title.trim()) || 'Pasted Research Document';
    const resolvedDossierTitle = dossierTitle ? dossierTitle.trim() : (isNewDossier ? docTitle : null);
    const resolvedDossierId = targetDossierId || dossierId || null;

    const task = importQueueRepository.create({
      type: 'paste',
      source_title: docTitle,
      source_meta: {
        title: docTitle,
        author: (author && author.trim()) || 'Unknown Author',
        text: trimmedText,
        charCount: trimmedText.length,
        wordCount: countWordsFast(trimmedText),
        dossierId: resolvedDossierId,
        targetDossierId: resolvedDossierId,
        dossierTitle: resolvedDossierTitle,
        isNewDossier: isNewDossier !== undefined ? Boolean(isNewDossier) : undefined,
        replacesBookId: replacesBookId || null,
      },
      status: 'queued',
      stage: 'preparing',
      stage_label: 'Waiting for the imports before it',
      progress: 0,
    });

    setImmediate(() => this.tick());

    return task;
  }

  /**
   * Enqueue single web source
   */
  async enqueueWeb({ url, title, author, dossierId, targetDossierId, description, contentType }) {
    if (!url || !url.trim()) {
      throw new Error('A valid URL is required for web import.');
    }

    const cleanUrl = url.trim();
    const resolvedTitle = (title && title.trim()) || cleanUrl;
    const resolvedDossierId = targetDossierId || dossierId || null;

    const task = importQueueRepository.create({
      type: 'web',
      source_title: resolvedTitle,
      source_meta: {
        url: cleanUrl,
        title: resolvedTitle,
        author: author || '',
        dossierId: resolvedDossierId,
        targetDossierId: resolvedDossierId,
        description: description || '',
        contentType: contentType || 'web',
      },
      status: 'queued',
      stage: 'preparing',
      stage_label: 'Waiting for the imports before it',
      progress: 0,
    });

    setImmediate(() => this.tick());

    return task;
  }

  /**
   * Enqueue multiple web sources
   */
  async enqueueWebMulti({ sources, title, dossierId, description, contentType }) {
    if (!Array.isArray(sources) || sources.length === 0) {
      throw new Error('At least one web source is required.');
    }

    const dossierName = (title && title.trim()) || `Web Research Dossier (${sources.length} Sources)`;

    const task = importQueueRepository.create({
      type: 'web_multi',
      source_title: dossierName,
      source_meta: {
        sources,
        title: dossierName,
        dossierId: dossierId || null,
        description: description || '',
        contentType: contentType || 'research',
      },
      status: 'queued',
      stage: 'preparing',
      stage_label: 'Waiting for the imports before it',
      progress: 0,
    });

    setImmediate(() => this.tick());

    return task;
  }

  /**
   * Enqueue Lens Reading re-synthesis from Research Dossier (F52 / 5.8f)
   */
  async enqueueResynthesis({ dossierId, bookId, title, contentType, mode = null }) {
    if (!dossierId) throw new Error('Dossier ID is required for re-synthesis.');
    const resolvedTitle = (title && title.trim()) || 'Lens Reading Re-synthesis';
    // mode 'add_new': a dossier's later sources added to its Lens Reading (dossierLensService).
    const addNew = mode === 'add_new';

    const task = importQueueRepository.create({
      type: 'resynthesis',
      source_title: resolvedTitle,
      source_meta: {
        dossierId,
        bookId: bookId || null,
        title: resolvedTitle,
        contentType: contentType || 'lens',
        ...(addNew ? { mode: 'add_new' } : {}),
      },
      status: 'queued',
      stage: 'preparing',
      stage_label: addNew ? 'Waiting to add the new sources' : 'Waiting to compress again',
      progress: 0,
      book_id: bookId || null,
    });

    setImmediate(() => this.tick());

    return task;
  }

  /**
   * Main sequential queue tick processor.
   * Ensures strictly sequential execution: one task at a time.
   */
  tick() {
    // Each task gets its own cost-ledger scope (usageContext), so two tasks
    // running side by side never charge each other's model calls.
    return usageContext.isolated({ stage: 'import' }, () => turnstile.atLength(() => turnstile.stoppable((stop) => this._tick(stop))));
  }

  /** @param {() => void} stopWaiting makes this task's calls that wait for a turn give up */
  async _tick(stopWaiting = () => {}) {
    const settingsService = require('../settings/settingsService');
    const parallelOptIn = Boolean(settingsService.get()?.parallelBookSynthesis);
    const maxParallel = parallelOptIn ? 2 : 1;

    if (this.isProcessingCount >= maxParallel) return;

    const nextTask = importQueueRepository.getNextQueued();
    if (!nextTask) return;

    // Sequential mode: let the previous book's background work (circular
    // synopsis refresh) finish first, so the two books don't compete for the
    // sidecar's single device lock (see services/backgroundWork.js).
    const backgroundWork = require('../backgroundWork');
    if (!parallelOptIn && backgroundWork.pendingCount() > 0) {
      if (this._waitingForBackground) return;
      this._waitingForBackground = true;
      console.log(`[ImportQueue] Waiting for background work (${backgroundWork.pendingLabels().join(', ')}) before starting "${nextTask.source_title}".`);
      backgroundWork.whenIdle().then((idle) => {
        if (!idle) console.warn('[ImportQueue] Background work still running after 30 min; starting the next import anyway.');
      }).finally(() => {
        this._waitingForBackground = false;
        setImmediate(() => this.tick());
      });
      return;
    }

    this.isProcessingCount++;
    this.currentTaskIds.add(nextTask.id);
    // A cancelled import need not wait for its turn on a shared computer, if it makes a book of its
    // own: that is erased. What is added to an existing dossier stays, so it is finished properly.
    this.cancellationTokens.set(nextTask.id, {
      cancelled: false,
      stopWaiting: this._makesOwnBook(nextTask) ? stopWaiting : () => {},
    });

    if (this.isProcessingCount < maxParallel) {
      setImmediate(() => this.tick());
    }

    console.log(`[ImportQueue] Starting task ${nextTask.id} (${nextTask.type}: "${nextTask.source_title}") [active: ${this.isProcessingCount}/${maxParallel}]`);
    this.addLog(nextTask.id, `Starting task: "${nextTask.source_title}" (${nextTask.type})`);

    let bookId = null;
    let replacedFileBookId = null;
    let resumed = false; // going on with the book an earlier run of this task saved
    const makesBook = this._makesOwnBook(nextTask);
    // The book this task makes is noted on it at once: cancelling, or trying again after the app
    // was closed, must find it (it used to be known only when the whole import had finished).
    const onBookCreated = (id, replacesBookId = null) => {
      bookId = id;
      replacedFileBookId = replacesBookId;
      importQueueRepository.update(nextTask.id, {
        book_id: id,
        ...(replacesBookId ? { source_meta: { ...nextTask.source_meta, replacesBookId } } : {}),
      });
    };
    importProgress.resetActivity();

    try {
      const initialStages = [
        { stage: 'ingest', status: 'running', started_at: new Date().toISOString(), completed_at: null, waited_before_ms: turnstile.waitedMs() },
        { stage: 'semantic_index', status: 'pending', started_at: null, completed_at: null },
        { stage: 'classify', status: 'pending', started_at: null, completed_at: null },
        { stage: 'outline', status: 'pending', started_at: null, completed_at: null },
        { stage: 'synopsis', status: 'pending', started_at: null, completed_at: null },
        { stage: 'synthesis', status: 'pending', started_at: null, completed_at: null },
        { stage: 'attribution', status: 'pending', started_at: null, completed_at: null },
      ];

      importQueueRepository.update(nextTask.id, {
        status: 'processing',
        stage: 'preparing',
        stage_label: 'Starting…',
        progress: 5,
        started_at: new Date().toISOString(),
        stages_json: initialStages,
      });

      if (this._isCancelled(nextTask.id)) {
        throw new Error('Task cancelled by user');
      }

      const earlier = makesBook ? this._bookFromEarlierRun(nextTask) : null;
      if (earlier && !earlier.import_completed_at) {
        // Its text was never fully saved: start again without it.
        this._eraseMadeBook(nextTask.id, earlier.id);
      } else if (earlier) {
        resumed = true;
      }

      // ── AN EARLIER RUN SAVED THE BOOK: go on from there ─────────────────────
      if (resumed) {
        bookId = earlier.id;
        replacedFileBookId = nextTask.source_meta?.replacesBookId || null;
        this.addLog(nextTask.id, 'The text was already saved. Going on from there.');
        await bookService.resumeImport(bookId, nextTask.id);
        if (this._isCancelled(nextTask.id)) {
          throw new Error('Task cancelled by user');
        }
        const staged = nextTask.source_meta?.stagingPath;
        if (staged) await fs.promises.unlink(staged).catch(() => {});
      }

      // ── TYPE: FILE ──────────────────────────────────────────────────────────
      else if (nextTask.type === 'file') {
        const meta = nextTask.source_meta || {};
        const stagingPath = meta.stagingPath;
        const targetDossierId = meta.targetDossierId || meta.dossierId;

        if (!stagingPath || !fs.existsSync(stagingPath)) {
          throw new Error('The uploaded copy of this file is gone. Import the file again.');
        }

        importQueueRepository.update(nextTask.id, {
          stage: 'acquiring',
          stage_label: `Reading ${meta.originalFilename}…`,
          progress: 5,
        });

        const fileBuffer = await fs.promises.readFile(stagingPath);

        if (this._isCancelled(nextTask.id)) {
          throw new Error('Task cancelled by user');
        }

        importQueueRepository.update(nextTask.id, {
          stage: 'extracting',
          stage_label: 'Reading the source…',
          progress: 10,
        });

        if (targetDossierId) {
          bookId = targetDossierId;
          // A Retry after a cancel that arrived while this was being added: it is already there.
          if (!appendLogRepository.getBySourceId(targetDossierId, `file-${nextTask.id}`)) {
            // F79b: Append chapters to the existing dossier book (not create a new book)
            const appendResult = await bookService.addContentToDossier(targetDossierId, {
              title: meta.title,
              titleFromFile: Boolean(meta.titleFromFile),
              author: meta.author,
              fileBuffer,
              originalFilename: meta.originalFilename,
              addId: `file-${nextTask.id}`,
            });

            const sourceTitle = appendResult?.sourceTitle || meta.title;
            importQueueRepository.update(nextTask.id, { source_title: sourceTitle });

            // Record append log (F79b / F52)
            const fileHash = crypto.createHash('sha256').update(fileBuffer).digest('hex');
            appendLogRepository.recordAppend({
              dossier_id: targetDossierId,
              book_id: targetDossierId,
              source_id: `file-${nextTask.id}`,
              source_type: 'file',
              file_name: meta.originalFilename,
              file_hash: fileHash,
              file_size: fileBuffer.length,
              char_count: 0,
              word_count: appendResult?.addedWords || 0,
              appended_at: new Date().toISOString(),
              metadata_json: {
                title: sourceTitle,
                originalFilename: meta.originalFilename,
                taskId: nextTask.id,
              },
            });
          }

          importQueueRepository.updateStage(nextTask.id, 'ingest', 'done');
          importQueueRepository.updateStage(nextTask.id, 'semantic_index', 'done');
          importQueueRepository.updateStage(nextTask.id, 'classify', 'skipped');
          importQueueRepository.updateStage(nextTask.id, 'outline', 'skipped');
          importQueueRepository.updateStage(nextTask.id, 'synopsis', 'skipped');
          importQueueRepository.updateStage(nextTask.id, 'synthesis', 'skipped');
          importQueueRepository.updateStage(nextTask.id, 'attribution', 'skipped');

          importQueueRepository.update(nextTask.id, {
            stage: 'structuring',
            stage_label: 'Chapters and sections saved to the dossier.',
            progress: 15,
            book_id: bookId,
          });
        } else {
          // Run through full BookService pipeline
          const importResult = await bookService.importBook({
            title: meta.title,
            titleFromFile: Boolean(meta.titleFromFile),
            author: meta.author,
            contentType: meta.contentType || 'novel',
            fileBuffer,
            originalFilename: meta.originalFilename,
            taskId: nextTask.id,
            replace: Boolean(meta.replace),
            removeReplaced: false,
            onBookCreated,
          });

          bookId = importResult.book?.id;
          replacedFileBookId = importResult.replacedBookId || null;
          importQueueRepository.update(nextTask.id, {
            book_id: bookId,
            // The queue calls the book what the Library calls it.
            source_title: importResult.book?.title || nextTask.source_title,
          });
        }

        if (this._isCancelled(nextTask.id)) {
          throw new Error('Task cancelled by user');
        }

        // Cleanup staging file
        try {
          await fs.promises.unlink(stagingPath);
        } catch (_) {}
      }

      // ── TYPE: PASTE ─────────────────────────────────────────────────────────
      else if (nextTask.type === 'paste') {
        const meta = nextTask.source_meta || {};

        importQueueRepository.update(nextTask.id, {
          stage: 'extracting',
          stage_label: `Reading the pasted text (${meta.charCount?.toLocaleString() || 0} chars)…`,
          progress: 10,
        });

        if (this._isCancelled(nextTask.id)) {
          throw new Error('Task cancelled by user');
        }

        let targetDossierId = meta.targetDossierId || meta.dossierId;
        // A Retry reuses the dossier this task made before it was cancelled, if it still exists.
        const madeEarlier = meta.createdDossierId
          && bookService.getAllDossiers().some((d) => d.id === meta.createdDossierId);

        // F58.1: Dossier dedup by ID instead of title
        if (targetDossierId) {
          // Rule 1: If client sends dossierId -> use directly (no lookup)
        } else if (madeEarlier) {
          targetDossierId = meta.createdDossierId;
        } else if (meta.isNewDossier === true) {
          // Rule 2: If client sends isNewDossier=true -> always create new (no dedup)
          const candidateTitle = (meta.dossierTitle || meta.title || 'Research Dossier').trim();
          importQueueRepository.update(nextTask.id, {
            stage: 'structuring',
            stage_label: `Creating research dossier "${candidateTitle}"…`,
            progress: 15,
          });

          if (this._isCancelled(nextTask.id)) {
            throw new Error('Task cancelled by user');
          }

          const createdDossier = bookService.createDossier({
            title: candidateTitle,
            author: meta.author || 'Research Notes',
            description: `Dossier containing research on ${meta.title}.`,
          });
          targetDossierId = createdDossier.id;
          this._rememberCreatedDossier(nextTask.id, meta, createdDossier.id);
        } else {
          // Rule 3: Only fall back to title match if neither is provided AND log a console.warn about the ambiguity
          const candidateTitle = (meta.dossierTitle || meta.title || 'Research Dossier').trim();
          console.warn(`[ImportQueue] Ambiguous dossier destination for paste import: neither dossierId nor isNewDossier was specified. Falling back to title matching for "${candidateTitle}".`);

          const existingDossier = bookService.getAllDossiers().find(
            (d) => (d.title || '').trim().toLowerCase() === candidateTitle.toLowerCase()
          );

          if (existingDossier) {
            targetDossierId = existingDossier.id;
          } else {
            importQueueRepository.update(nextTask.id, {
              stage: 'structuring',
              stage_label: `Creating research dossier "${candidateTitle}"…`,
              progress: 15,
            });

            if (this._isCancelled(nextTask.id)) {
              throw new Error('Task cancelled by user');
            }

            const createdDossier = bookService.createDossier({
              title: candidateTitle,
              author: meta.author || 'Research Notes',
              description: `Dossier containing research on ${meta.title}.`,
            });
            targetDossierId = createdDossier.id;
            this._rememberCreatedDossier(nextTask.id, meta, createdDossier.id);
          }
        }

        if (this._isCancelled(nextTask.id)) {
          throw new Error('Task cancelled by user');
        }

        // Add content into destination dossier
        importQueueRepository.update(nextTask.id, {
          stage: 'structuring',
          stage_label: 'Adding the file to the dossier…',
          progress: 15,
          book_id: targetDossierId,
        });

        importQueueRepository.updateStage(nextTask.id, 'ingest', 'done');
        // A Retry after a cancel that arrived while this was being added: it is already there.
        if (!appendLogRepository.getBySourceId(targetDossierId, `paste-${nextTask.id}`)) {
          const appendResult = await bookService.addContentToDossier(targetDossierId, {
            title: meta.title,
            author: meta.author,
            text: meta.text,
            addId: `paste-${nextTask.id}`,
          });

          // Record append log (F79b / F52)
          const fileHash = crypto.createHash('sha256').update(meta.text).digest('hex');
          appendLogRepository.recordAppend({
            dossier_id: targetDossierId,
            book_id: targetDossierId,
            source_id: `paste-${nextTask.id}`,
            source_type: 'paste',
            file_name: meta.title || 'Pasted Research Document',
            file_hash: fileHash,
            file_size: Buffer.byteLength(meta.text, 'utf8'),
            char_count: meta.text.length,
            word_count: appendResult?.addedWords ?? meta.wordCount ?? countWordsFast(meta.text),
            appended_at: new Date().toISOString(),
            metadata_json: {
              title: meta.title,
              author: meta.author,
              taskId: nextTask.id,
            },
          });
        }

        importQueueRepository.updateStage(nextTask.id, 'ingest', 'done');
        importQueueRepository.updateStage(nextTask.id, 'semantic_index', 'done');
        importQueueRepository.updateStage(nextTask.id, 'classify', 'skipped');
        importQueueRepository.updateStage(nextTask.id, 'outline', 'skipped');
        importQueueRepository.updateStage(nextTask.id, 'synopsis', 'skipped');
        importQueueRepository.updateStage(nextTask.id, 'synthesis', 'skipped');
        importQueueRepository.updateStage(nextTask.id, 'attribution', 'skipped');

        if (this._isCancelled(nextTask.id)) {
          throw new Error('Task cancelled by user');
        }

        bookId = targetDossierId;

        importQueueRepository.update(nextTask.id, {
          stage: 'indexing',
          stage_label: 'Passages indexed.',
          progress: 85,
          book_id: bookId,
        });
      }

      // ── TYPE: WEB ───────────────────────────────────────────────────────────
      else if (nextTask.type === 'web') {
        const meta = nextTask.source_meta || {};
        const targetDossierId = meta.targetDossierId || meta.dossierId;

        importQueueRepository.update(nextTask.id, {
          stage: 'acquiring',
          stage_label: `Fetching web content from ${meta.url}…`,
          progress: 5,
        });

        if (this._isCancelled(nextTask.id)) {
          throw new Error('Task cancelled by user');
        }

        importQueueRepository.update(nextTask.id, {
          stage: 'extracting',
          stage_label: 'Reading the page…',
          progress: 10,
        });

        if (targetDossierId) {
          bookId = targetDossierId;
          // A Retry after a cancel that arrived while this was being added: it is already there.
          if (!appendLogRepository.getBySourceId(targetDossierId, `web-${nextTask.id}`)) {
            // F79b: Append chapters to existing dossier book
            const appendResult = await bookService.addContentToDossier(targetDossierId, {
              url: meta.url,
              title: meta.title,
              author: meta.author,
              description: meta.description,
              addId: `web-${nextTask.id}`,
            });

            // Record append log (F79b / F52)
            const fileHash = crypto.createHash('sha256').update(meta.url).digest('hex');
            appendLogRepository.recordAppend({
              dossier_id: targetDossierId,
              book_id: targetDossierId,
              source_id: `web-${nextTask.id}`,
              source_type: 'web',
              file_name: meta.url,
              source_url: meta.url,
              file_hash: fileHash,
              file_size: 0,
              char_count: 0,
              word_count: appendResult?.addedWords || 0,
              appended_at: new Date().toISOString(),
              metadata_json: {
                url: meta.url,
                title: meta.title,
                taskId: nextTask.id,
              },
            });
          }

          importQueueRepository.updateStage(nextTask.id, 'ingest', 'done');
          importQueueRepository.updateStage(nextTask.id, 'semantic_index', 'done');
          importQueueRepository.updateStage(nextTask.id, 'classify', 'skipped');
          importQueueRepository.updateStage(nextTask.id, 'outline', 'skipped');
          importQueueRepository.updateStage(nextTask.id, 'synopsis', 'skipped');
          importQueueRepository.updateStage(nextTask.id, 'synthesis', 'skipped');
          importQueueRepository.updateStage(nextTask.id, 'attribution', 'skipped');

          importQueueRepository.update(nextTask.id, {
            stage: 'indexing',
            stage_label: 'Passages indexed.',
            progress: 30,
            book_id: bookId,
          });
        } else {
          const webResult = await webAcquisitionService.importSingle({
            url: meta.url,
            customTitle: meta.title,
            customAuthor: meta.author,
            contentType: meta.contentType,
            description: meta.description,
            taskId: nextTask.id,
            onBookCreated,
          });

          bookId = webResult.book?.id;
          importQueueRepository.update(nextTask.id, {
            book_id: bookId,
          });
        }

        if (this._isCancelled(nextTask.id)) {
          throw new Error('Task cancelled by user');
        }
      }

      // ── TYPE: WEB MULTI ─────────────────────────────────────────────────────
      else if (nextTask.type === 'web_multi') {
        const meta = nextTask.source_meta || {};

        importQueueRepository.update(nextTask.id, {
          stage: 'acquiring',
          stage_label: `Fetching ${meta.sources?.length || 1} web sources…`,
          progress: 20,
        });

        if (this._isCancelled(nextTask.id)) {
          throw new Error('Task cancelled by user');
        }

        const multiResult = await webAcquisitionService.importMulti({
          sources: meta.sources,
          title: meta.title,
          contentType: meta.contentType,
          description: meta.description,
          taskId: nextTask.id,
          onBookCreated,
        });

        if (this._isCancelled(nextTask.id)) {
          throw new Error('Task cancelled by user');
        }

        bookId = multiResult.book?.id;

        importQueueRepository.update(nextTask.id, {
          stage: 'indexing',
          stage_label: 'Indexing passages…',
          progress: 80,
          book_id: bookId,
        });
      }

      // ── TYPE: RESYNTHESIS (F52 / 5.8f) ─────────────────────────────────────
      else if (nextTask.type === 'resynthesis') {
        const meta = nextTask.source_meta || {};
        bookId = meta.bookId || nextTask.book_id;

        importQueueRepository.updateStage(nextTask.id, 'ingest', 'done');

        importQueueRepository.update(nextTask.id, {
          stage: 'synthesis',
          stage_label: 'Writing the Lens Reading…',
          progress: 50,
          book_id: bookId,
        });

        if (this._isCancelled(nextTask.id)) {
          throw new Error('Task cancelled by user');
        }

        if (meta.mode === 'add_new') {
          const dossierLensService = require('../lens/dossierLensService');
          const labels = {
            copy: ['ingest', 'Bringing in the new sources…'],
            index: ['semantic_index', 'Indexing the new sources…'],
            plan: ['outline', 'Planning chapters for the new sources…'],
            synthesis: ['synthesis', 'Writing the new chapters…'],
            attribution: ['attribution', 'Linking sentences to their sources…'],
          };
          const order = ['copy', 'index', 'plan', 'synthesis', 'attribution'];
          let previous = null;
          const onStage = (step, { previousFailed = false } = {}) => {
            if (previous) importQueueRepository.updateStage(nextTask.id, labels[previous][0], previousFailed ? 'failed' : 'done');
            previous = step;
            const [stageName, label] = labels[step];
            importQueueRepository.updateStage(nextTask.id, stageName, 'running');
            importQueueRepository.update(nextTask.id, {
              stage: stageName,
              stage_label: label,
              progress: 50 + Math.round((order.indexOf(step) / order.length) * 45),
            });
          };
          importQueueRepository.updateStage(nextTask.id, 'classify', 'skipped');
          importQueueRepository.updateStage(nextTask.id, 'synopsis', 'skipped');
          const added = await usageContext.withBook(bookId, () => dossierLensService.addNewSourcesToLens(bookId, {
            onStage,
            shouldStop: () => this._isCancelled(nextTask.id),
          }), 'synthesis');
          if (previous) {
            importQueueRepository.updateStage(nextTask.id, labels[previous][0], added?.sourcesChecked === false ? 'failed' : 'done');
          }
        } else {
          await bookService.runPipelineForBook(bookId, nextTask.id);
        }

        const editorialService = require('../synthesis/editorialService');
        try {
          editorialService.reconcileReadingProgress(bookId);
        } catch (_) {}

        importQueueRepository.update(nextTask.id, {
          stage: 'ready',
          stage_label: 'Lens Reading written',
          progress: 95,
          book_id: bookId,
        });
      }

      // Final check for cancellation before marking completed
      if (this._isCancelled(nextTask.id)) {
        throw new Error('Task cancelled by user');
      }

      // Ensure all stages are properly updated on completion
      const currentTask = importQueueRepository.getById(nextTask.id);
      const currentStages = Array.isArray(currentTask?.stages) ? currentTask.stages : [];
      const completedStages = currentStages.map((s) => ({
        ...s,
        status: s.status === 'skipped' ? 'skipped' : s.status === 'failed' ? 'failed' : 'done',
        completed_at: s.completed_at || new Date().toISOString(),
      }));

      // Ensure lifecycle reflects in_library = 1 if smart chapters exist
      if (bookId) {
        try {
          const bookLifecycleRepository = require('../../repositories/bookLifecycleRepository');
          const db = require('../../db/database').getDatabase();
          const hasSmart = db.prepare("SELECT 1 FROM smart_chapters WHERE book_id = ? LIMIT 1").get(bookId);
          if (hasSmart) {
            const curLc = bookLifecycleRepository.getByBookId(bookId);
            if (curLc && !curLc.deleted_at && curLc.in_library !== 1) {
              bookLifecycleRepository.update(bookId, {
                in_library: 1,
                lifecycle_state: curLc.in_research ? 'active' : 'library_only',
                synthesis_count: Math.max(curLc.synthesis_count || 0, 1),
              });
            } else if (!curLc) {
              const bookLifecycleService = require('../lifecycle/bookLifecycleService');
              bookLifecycleService.ensureLifecycle(bookId, { in_library: 1 });
            }
          }
        } catch (_) {}
      }

      // Replace in the duplicate-book dialog: the old copy goes only now, after the last cancel
      // check, so cancelling a replacement keeps the old copy (the cancel path deletes the new one).
      const replacesBookId = nextTask.type === 'paste' ? nextTask.source_meta?.replacesBookId : replacedFileBookId;
      if (replacesBookId && replacesBookId !== bookId) {
        try {
          require('../lifecycle/bookLifecycleService').removeReplacedBook(replacesBookId, bookId);
        } catch (e) {
          console.warn(`[ImportQueue] Could not remove the replaced book ${replacesBookId}:`, e.message);
        }
      }

      // Mark Complete. Its stage times now count towards later estimates.
      importProgress.resetActivity();
      importProgress.invalidateHistory();
      importQueueRepository.update(nextTask.id, {
        status: 'completed',
        stage: 'ready',
        stage_label: 'Ready to read',
        progress: 100,
        book_id: bookId,
        stages_json: completedStages,
        completed_at: new Date().toISOString(),
      });

      console.log(`[ImportQueue] Completed task ${nextTask.id} successfully. Linked book: ${bookId}`);
      this.addLog(nextTask.id, `Completed task successfully. Ready in library.`);
    } catch (err) {
      const isCancelled = this._isCancelled(nextTask.id) || (err.message && err.message.includes('cancelled'));
      const currentTask = importQueueRepository.getById(nextTask.id);
      const currentStages = Array.isArray(currentTask?.stages) ? currentTask.stages : [];
      const terminalStages = currentStages.map((s) => ({
        ...s,
        status: s.status === 'running' ? 'failed' : s.status,
        completed_at: s.status === 'running' ? new Date().toISOString() : s.completed_at,
      }));

      if (isCancelled) {
        // Erase the partial book of a cancelled import. (deleteBook's default, operation B,
        // only takes it out of the Library, which left it in Research.) The cost ledger is kept.
        // Only a book this task made: a source added to a dossier has bookId = the dossier, which
        // must never be erased (its other sources would go with it). A book saved by an earlier
        // run stays too: it was in the library, perhaps read and marked, before this run.
        if (bookId && makesBook && !resumed) this._eraseMadeBook(nextTask.id, bookId);
        // The uploaded file stays in staging so Retry can run it again; removing the task or
        // Clear finished deletes it (removeTask, importQueueRepository.clearCompleted).

        importQueueRepository.update(nextTask.id, {
          status: 'cancelled',
          stage_label: 'Import cancelled',
          stages_json: terminalStages,
          completed_at: new Date().toISOString(),
        });
        console.log(`[ImportQueue] Task ${nextTask.id} marked as cancelled.`);
        this.addLog(nextTask.id, `Task cancelled by user.`);
      } else {
        const shownError = require('../../utils/plainError').publicError(err, 'The import stopped because of a fault in DunneLens. Try again.');
        importQueueRepository.update(nextTask.id, {
          status: 'failed',
          stage_label: 'Processing failed',
          // Shown in the queue: said plainly (utils/plainError), the log keeps the original.
          error: shownError,
          stages_json: terminalStages,
          completed_at: new Date().toISOString(),
        });
        console.error(`[ImportQueue] Task ${nextTask.id} failed:`, err.message);
        this.addLog(nextTask.id, `Task failed: ${shownError}`, 'error');
      }
    } finally {
      // Cost ledger: model calls made before the book existed (while parsing)
      // are charged to it now; a cancelled or failed import has no book to charge.
      try {
        const stillThere = bookId && getDatabase().prepare('SELECT 1 FROM books WHERE id = ?').get(bookId);
        usageContext.settle(stillThere ? bookId : null);
      } catch (_) { /* telemetry never breaks the queue */ }
      this.cancellationTokens.delete(nextTask.id);
      this.currentTaskIds.delete(nextTask.id);
      this.isProcessingCount = Math.max(0, this.isProcessingCount - 1);

      // Automatically advance to the next task in queue order!
      setImmediate(() => this.tick());
    }
  }

  cancelTask(id) {
    const task = importQueueRepository.getById(id);
    if (!task) return false;

    if (task.status === 'queued') {
      importQueueRepository.update(id, {
        status: 'cancelled',
        stage_label: 'Cancelled while queued',
        completed_at: new Date().toISOString(),
      });
      return true;
    }

    if (task.status === 'processing' || task.status === 'initializing') {
      const token = this.cancellationTokens.get(id);
      if (token) {
        token.cancelled = true;
        token.stopWaiting();
      }
      importQueueRepository.update(id, {
        status: 'cancelled',
        stage_label: 'Cancelling active import…',
        completed_at: new Date().toISOString(),
      });
      return true;
    }

    return false;
  }

  /** Whether a task makes a book of its own, rather than adding to a dossier or a known book. */
  _makesOwnBook(task) {
    if (task.type === 'web_multi') return true;
    const meta = task.source_meta || {};
    return (task.type === 'file' || task.type === 'web') && !(meta.targetDossierId || meta.dossierId);
  }

  /** The book an earlier run of this task made, unless the reader has deleted it since. */
  _bookFromEarlierRun(task) {
    if (!task.book_id) return null;
    return getDatabase().prepare(`
      SELECT id, import_completed_at FROM books
      WHERE id = ? AND id NOT IN (SELECT book_id FROM book_lifecycle WHERE lifecycle_state = 'archived')
    `).get(task.book_id) || null;
  }

  _eraseMadeBook(taskId, bookId) {
    try {
      // Erasing a book also deletes its queue rows; detach this task so it stays listed.
      importQueueRepository.update(taskId, { book_id: null });
      require('../lifecycle/bookLifecycleService').removeReplacedBook(bookId);
    } catch (e) {
      console.warn(`[ImportQueue] Could not remove the unfinished import ${bookId}:`, e.message);
    }
  }

  // Keep the id of a dossier a paste task made, so a Retry after a cancel reuses it instead of
  // leaving an empty one behind and making another.
  _rememberCreatedDossier(taskId, meta, dossierId) {
    try {
      importQueueRepository.update(taskId, { source_meta: { ...meta, createdDossierId: dossierId } });
    } catch (err) {
      console.warn('[ImportQueue] Could not note the new dossier on the task:', err.message);
    }
  }

  retryTask(id) {
    const task = importQueueRepository.getById(id);
    if (!task) return null;

    if (task.type === 'file') {
      const stagingPath = task.source_meta?.stagingPath;
      if (!stagingPath || !fs.existsSync(stagingPath)) {
        throw new Error('The uploaded copy of this file is gone, so it cannot be tried again. Import the file again.');
      }
    }

    const nextOrder = importQueueRepository.getNextQueueOrder();

    const updated = importQueueRepository.update(id, {
      status: 'queued',
      stage: 'preparing',
      stage_label: 'Waiting to try again',
      queue_order: nextOrder,
      progress: 0,
      error: null,
      completed_at: null,
    });

    setImmediate(() => this.tick());
    return updated;
  }

  reorderTasks(taskIds) {
    importQueueRepository.reorder(taskIds);
    return importQueueRepository.getQueue();
  }

  removeTask(id) {
    const task = importQueueRepository.getById(id);
    if (!task) return false;

    if (task.status === 'processing' || task.status === 'initializing') {
      this.cancelTask(id);
    }

    // If file staging path exists, clean it up
    try {
      const stagingPath = task.source_meta?.stagingPath;
      if (stagingPath && fs.existsSync(stagingPath)) {
        fs.unlinkSync(stagingPath);
      }
    } catch (_) {}

    return importQueueRepository.delete(id);
  }

  clearCompleted() {
    return importQueueRepository.clearCompleted();
  }

  recoverOnBoot() {
    const staleCount = importQueueRepository.markStaleTasksInterrupted();
    if (staleCount > 0) {
      console.log(`[Boot] Marked ${staleCount} interrupted queue tasks.`);
    }

    // If there are pending queued tasks, kick processing
    const nextQueued = importQueueRepository.getNextQueued();
    if (nextQueued) {
      console.log(`[Boot] Resuming pending import queue (${nextQueued.id})...`);
      setImmediate(() => this.tick());
    }
  }

  _isCancelled(taskId) {
    const token = this.cancellationTokens.get(taskId);
    return token?.cancelled === true;
  }
}

module.exports = new ImportQueueService();

