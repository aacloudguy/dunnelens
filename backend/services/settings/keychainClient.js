'use strict';
/**
 * Client for the Tauri shell's OS keychain bridge (src-tauri/src/lib.rs,
 * "OS keychain bridge"). When the shell launches the backend it sets
 * DUNNELENS_KEYCHAIN=pipe and owns our stdio:
 *   request  -> one stdout line: `__DUNNELENS_KEYCHAIN__ {"id":1,"op":"get","account":"..."}`
 *   response <- one stdin line:  `{"id":1,"ok":true,"value":"..."}`
 * The shell consumes request lines (they never reach node.log). Requests are
 * written with process.stdout.write, not console.*, so log redaction cannot
 * alter the payload of a `set`.
 *
 * Without the shell (npm start, tests) the client is disabled and the settings
 * service keeps keys in its 0600 settings.json as before.
 */
const readline = require('readline');

const SENTINEL = '__DUNNELENS_KEYCHAIN__';
const ACCOUNTS = Object.freeze(['openrouter.apiKey', 'local.apiKey', 'turnstile.token']);

class KeychainError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

class KeychainClient {
  /**
   * @param {{ enabled?: boolean, input?: NodeJS.ReadableStream, output?: { write(s: string): unknown }, timeoutMs?: number, itemTimeoutMs?: number }} [opts]
   *   timeoutMs: for `ping`, which only checks the bridge and never prompts.
   *   itemTimeoutMs: for get/set/delete, which may wait on an OS access prompt
   *   (macOS asks again for every newly signed binary) until the user answers.
   */
  constructor(opts = {}) {
    this.enabled = opts.enabled ?? process.env.DUNNELENS_KEYCHAIN === 'pipe';
    this.input = opts.input || process.stdin;
    this.output = opts.output || process.stdout;
    this.timeoutMs = opts.timeoutMs || 15000;
    this.itemTimeoutMs = opts.itemTimeoutMs || 5 * 60 * 1000;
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
        reject(new KeychainError('CHANNEL_CLOSED', 'keychain channel closed'));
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
    // Replies to shell requests (shellClient.js) share the channel and carry `channel`.
    if (!msg || msg.channel) return;
    const entry = this.pending.get(msg.id);
    if (!entry) return;
    this.pending.delete(msg.id);
    clearTimeout(entry.timer);
    if (msg.ok) entry.resolve(msg);
    else entry.reject(new KeychainError(msg.code || 'UNAVAILABLE', msg.error || 'keychain request failed'));
  }

  request(op, account, value) {
    if (!this.enabled) {
      return Promise.reject(new KeychainError('DISABLED', 'keychain bridge not available'));
    }
    if (op !== 'ping' && !ACCOUNTS.includes(account)) {
      return Promise.reject(new KeychainError('ACCOUNT_NOT_ALLOWED', `keychain account not allowed: ${account}`));
    }
    this._ensureReader();
    const id = this.nextId++;
    const body = { id, op };
    if (account) body.account = account;
    if (value !== undefined) body.value = value;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new KeychainError('TIMEOUT', `keychain ${op} timed out`));
      }, op === 'ping' ? this.timeoutMs : this.itemTimeoutMs);
      if (typeof timer.unref === 'function') timer.unref();
      this.pending.set(id, { resolve, reject, timer });
      this.output.write(`${SENTINEL} ${JSON.stringify(body)}\n`);
    });
  }

  async ping() {
    await this.request('ping');
    return true;
  }

  async get(account) {
    const res = await this.request('get', account);
    return typeof res.value === 'string' ? res.value : null;
  }

  async set(account, value) {
    await this.request('set', account, value);
  }

  async delete(account) {
    await this.request('delete', account);
  }

  close() {
    if (this.rl) this.rl.close();
  }
}

module.exports = { KeychainClient, KeychainError, SENTINEL, ACCOUNTS };
