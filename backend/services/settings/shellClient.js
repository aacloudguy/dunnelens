'use strict';
/**
 * Requests to the Tauri shell that only the shell can do: the model folder (a folder picker,
 * moving the models, the macOS security-scoped bookmark) and restarting the app.
 * src-tauri/src/model_folder.rs; docs/MODEL_FOLDER.md.
 *
 * Same stdio channel as the keychain bridge (keychainClient.js), with its own sentinel:
 *   request  -> one stdout line: `__DUNNELENS_SHELL__ {"id":1,"op":"model-folder"}`
 *   response <- one stdin line:  `{"id":1,"channel":"shell","ok":true,...}`
 * The keychain client ignores lines that carry a channel, so the two never take each other's
 * replies. Without the shell (npm start, tests) the client is disabled.
 */
const readline = require('readline');

const SENTINEL = '__DUNNELENS_SHELL__';
const OPS = Object.freeze(['model-folder', 'choose-model-folder', 'default-model-folder', 'restart']);
/** A folder picker waits for the user. */
const WAITS_FOR_USER = new Set(['choose-model-folder']);

class ShellError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

class ShellClient {
  /**
   * @param {{ enabled?: boolean, input?: NodeJS.ReadableStream, output?: { write(s: string): unknown }, timeoutMs?: number, userTimeoutMs?: number }} [opts]
   */
  constructor(opts = {}) {
    this.enabled = opts.enabled ?? process.env.DUNNELENS_KEYCHAIN === 'pipe';
    this.input = opts.input || process.stdin;
    this.output = opts.output || process.stdout;
    this.timeoutMs = opts.timeoutMs || 15000;
    this.userTimeoutMs = opts.userTimeoutMs || 15 * 60 * 1000;
    this.nextId = 1;
    this.pending = new Map();
    this.rl = null;
  }

  _ensureReader() {
    if (this.rl) return;
    this.rl = readline.createInterface({ input: this.input, crlfDelay: Infinity });
    this.rl.on('line', (line) => this._onLine(line));
    this.rl.on('close', () => {
      for (const { reject, timer } of this.pending.values()) {
        clearTimeout(timer);
        reject(new ShellError('CHANNEL_CLOSED', 'shell channel closed'));
      }
      this.pending.clear();
    });
  }

  _onLine(line) {
    let msg;
    try {
      msg = JSON.parse(line);
    } catch (_) {
      return;
    }
    if (!msg || msg.channel !== 'shell') return;
    const entry = this.pending.get(msg.id);
    if (!entry) return;
    this.pending.delete(msg.id);
    clearTimeout(entry.timer);
    if (msg.ok) entry.resolve(msg);
    else entry.reject(new ShellError(msg.code || 'UNAVAILABLE', msg.error || 'shell request failed'));
  }

  request(op) {
    if (!this.enabled) return Promise.reject(new ShellError('DISABLED', 'The app shell is not running.'));
    if (!OPS.includes(op)) return Promise.reject(new ShellError('BAD_REQUEST', `unknown shell op: ${op}`));
    this._ensureReader();
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new ShellError('TIMEOUT', `shell ${op} timed out`));
      }, WAITS_FOR_USER.has(op) ? this.userTimeoutMs : this.timeoutMs);
      if (typeof timer.unref === 'function') timer.unref();
      this.pending.set(id, { resolve, reject, timer });
      this.output.write(`${SENTINEL} ${JSON.stringify({ id, op })}\n`);
    });
  }

  close() {
    if (this.rl) this.rl.close();
  }
}

let shared = null;
/** The client the routes use (one reader on stdin). */
function shellClient() {
  if (!shared) shared = new ShellClient();
  return shared;
}

module.exports = { ShellClient, ShellError, SENTINEL, OPS, shellClient };
