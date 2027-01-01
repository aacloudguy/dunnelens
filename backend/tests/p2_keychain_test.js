'use strict';
/**
 * Phase 2: API keys in the OS keychain via the shell's stdio bridge.
 * A fake shell answers on the other end of the pipe (same protocol as
 * handle_keychain_request in src-tauri/src/lib.rs).
 * - T1: disabled bridge (npm start / tests) -> file mode, nothing changes
 * - T2: key in settings.json is moved into the keychain and removed from the file
 * - T3: next start loads the key from the keychain into memory
 * - T4: update() writes the new key to the keychain, never to the file; GET stays masked
 * - T5: keychain unavailable -> file mode, key kept in the file (never lost)
 * - T6: reset() deletes keychain entries
 * - T7: a slow item read (OS prompt) does not delay loadSecrets; the key arrives later
 * - T8: a key saved while the read is pending is not overwritten by the late read
 * - T9: a denied read keeps keychain mode and leaves the key unused (not lost)
 * - T10: a save during a pending migration keeps the key in the file; a denied
 *        migration then leaves it there
 * - T11: a key whose keychain save failed stays in the file through a later
 *        save of another setting, and moves to the keychain once a save works
 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { PassThrough } = require('stream');
const { KeychainClient, SENTINEL } = require('../services/settings/keychainClient');
const { SettingsService, toPublicSettings } = require('../services/settings/settingsService');

const KEY = 'sk-test-0000-keychain';
const KEY2 = 'sk-test-0000-rotated';

function fakeShell({ broken = false, getDelayMs = 0, denyGet = false, setDelayMs = 0, denySet = false } = {}) {
  const store = new Map();
  const toNode = new PassThrough();
  const output = {
    lines: [],
    write(line) {
      this.lines.push(line);
      assert.ok(line.startsWith(`${SENTINEL} `), 'requests must carry the sentinel');
      const req = JSON.parse(line.slice(SENTINEL.length + 1));
      let res;
      if (req.op === 'ping') res = { id: req.id, ok: true };
      else if (broken) res = { id: req.id, ok: false, code: 'UNAVAILABLE', error: 'no secret service' };
      else if (req.op === 'set' && (typeof denySet === 'function' ? denySet() : denySet)) res = { id: req.id, ok: false, code: 'UNAVAILABLE', error: 'user denied access' };
      else if (req.op === 'get' && denyGet) res = { id: req.id, ok: false, code: 'UNAVAILABLE', error: 'user denied access' };
      else if (req.op === 'get') res = { id: req.id, ok: true, value: store.get(req.account) ?? null };
      else if (req.op === 'set') { store.set(req.account, req.value); res = { id: req.id, ok: true }; }
      else if (req.op === 'delete') { store.delete(req.account); res = { id: req.id, ok: true }; }
      const send = () => toNode.write(`${JSON.stringify(res)}\n`);
      if (req.op === 'get' && getDelayMs) setTimeout(send, getDelayMs);
      else if (req.op === 'set' && setDelayMs) setTimeout(send, setDelayMs);
      else setImmediate(send);
      return true;
    },
  };
  // A get slower than the ping timeout must still succeed (item ops wait on prompts).
  const client = new KeychainClient({ enabled: true, input: toNode, output, timeoutMs: 100, itemTimeoutMs: 5000 });
  return { store, client, output };
}

function service(file) {
  const s = Object.create(SettingsService.prototype);
  s.secretMode = 'file';
  s.keychain = null;
  s.migratingSecrets = false;
  s.secretsHeldInFile = new Set();
  s.savedRaw = null;
  s.cachedSettings = null;
  s.sequence = 0;
  s.writePromise = Promise.resolve();
  s.storagePath = file;
  s.init({ filePath: file });
  return s;
}

const readFile = (f) => JSON.parse(fs.readFileSync(f, 'utf8'));

(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dl-keychain-'));
  const file = path.join(dir, 'settings.json');
  try {
    // T1
    fs.writeFileSync(file, JSON.stringify({ openrouter: { apiKey: KEY, model: 'm' } }));
    let svc = service(file);
    const r1 = await svc.loadSecrets(new KeychainClient({ enabled: false }));
    assert.strictEqual(r1.mode, 'file');
    assert.strictEqual(readFile(file).openrouter.apiKey, KEY, 'disabled bridge must not touch the file');
    console.log('✓ T1 disabled bridge keeps file mode');

    // T2
    const shell = fakeShell();
    svc = service(file);
    const r2 = await (await svc.loadSecrets(shell.client)).ready;
    assert.deepStrictEqual(r2, { mode: 'keychain', migrated: ['openrouter.apiKey'] });
    assert.strictEqual(shell.store.get('openrouter.apiKey'), KEY);
    assert.ok(!('apiKey' in (readFile(file).openrouter || {})), 'key must be removed from settings.json');
    assert.ok(!fs.readFileSync(file, 'utf8').includes(KEY));
    assert.strictEqual(svc.get().openrouter.apiKey, KEY, 'key still usable in memory');
    console.log('✓ T2 file key migrated into the keychain and scrubbed from disk');

    // T3
    svc = service(file);
    await (await svc.loadSecrets(shell.client)).ready;
    assert.strictEqual(svc.get().openrouter.apiKey, KEY);
    console.log('✓ T3 key loaded from the keychain on next start');

    // T4
    svc.update({ openrouter: { apiKey: KEY2 } });
    await svc.writePromise;
    assert.strictEqual(shell.store.get('openrouter.apiKey'), KEY2);
    assert.ok(!fs.readFileSync(file, 'utf8').includes(KEY2), 'rotated key must not hit the file');
    assert.ok(!toPublicSettings(svc.get()).openrouter.apiKey.includes('rotated'), 'public view stays masked');
    console.log('✓ T4 update goes to the keychain only');

    // T4b: the token DunneTurnstile gave for a code is kept there too, bound to its address and certificate
    const PRINT = 'ab'.repeat(32);
    svc.keepTurnstileDevice({ token: 'sk-test-0000-turns', url: 'https://10.1.2.3:7790', fingerprint: PRINT });
    await svc.writePromise;
    assert.strictEqual(shell.store.get('turnstile.token'), 'sk-test-0000-turns');
    assert.ok(!fs.readFileSync(file, 'utf8').includes('sk-test-0000-turns'));
    assert.deepStrictEqual([readFile(file).turnstile.tokenUrl, readFile(file).turnstile.tokenFingerprint], ['https://10.1.2.3:7790', PRINT]);
    assert.ok(!JSON.stringify(toPublicSettings(svc.get())).includes('sk-test-0000-turns'), 'not in the public view');
    const again = service(file);
    await (await again.loadSecrets(shell.client)).ready;
    assert.strictEqual(again.get().turnstile.token, 'sk-test-0000-turns');

    // T4c: a token from before DunneTurnstile 0.2 (no fingerprint) is removed, from the keychain and from a file
    for (const inFile of [false, true]) {
      const oldFile = path.join(path.dirname(file), `old-turns-${inFile}.json`);
      const oldShell = fakeShell();
      if (!inFile) oldShell.store.set('turnstile.token', 'sk-test-0000-old');
      fs.writeFileSync(oldFile, JSON.stringify({ turnstile: { tokenUrl: 'http://10.1.2.3:7790', ...(inFile ? { token: 'sk-test-0000-old' } : {}) } }));
      const old = service(oldFile);
      assert.deepStrictEqual([old.get().turnstile.token, old.get().turnstile.tokenUrl, old.get().turnstile.addAgain], ['', '', true]);
      await (await old.loadSecrets(oldShell.client)).ready;
      assert.strictEqual(old.get().turnstile.token, '');
      assert.ok(!oldShell.store.has('turnstile.token'), 'gone from the keychain');
      assert.ok(!fs.readFileSync(oldFile, 'utf8').includes('sk-test-0000-old'), 'gone from the file');
      old.keepTurnstileDevice({ token: 'sk-test-0000-new', url: 'https://10.1.2.3:7790', fingerprint: PRINT });
      await old.writePromise;
      assert.deepStrictEqual([old.get().turnstile.addAgain, oldShell.store.get('turnstile.token')], [false, 'sk-test-0000-new']);
    }
    console.log('✓ T4b the DunneTurnstile token goes to the keychain');

    // T6
    svc.reset();
    await svc.writePromise;
    assert.ok(!shell.store.has('openrouter.apiKey'), 'reset clears keychain entries');
    console.log('✓ T6 reset clears keychain entries');

    // T5
    fs.writeFileSync(file, JSON.stringify({ local: { apiKey: KEY, baseUrl: 'http://127.0.0.1:11434' } }));
    const broken = fakeShell({ broken: true });
    svc = service(file);
    const r5 = await (await svc.loadSecrets(broken.client)).ready;
    assert.strictEqual(r5.mode, 'file');
    assert.strictEqual(readFile(file).local.apiKey, KEY, 'key must survive a keychain failure');
    assert.strictEqual(svc.get().local.apiKey, KEY);
    console.log('✓ T5 unavailable keychain falls back to file mode without losing the key');

    // T7
    fs.writeFileSync(file, JSON.stringify({ openrouter: { model: 'm' } }));
    const slow = fakeShell({ getDelayMs: 400 });
    slow.store.set('openrouter.apiKey', KEY);
    svc = service(file);
    const t0 = Date.now();
    const conn = await svc.loadSecrets(slow.client);
    assert.strictEqual(conn.mode, 'keychain');
    assert.ok(Date.now() - t0 < 300, 'loadSecrets must not wait for the item read');
    assert.strictEqual(svc.get().openrouter.apiKey, '', 'key not loaded yet');
    await conn.ready;
    assert.strictEqual(svc.get().openrouter.apiKey, KEY, 'key arrives after the slow read (longer than the ping timeout)');
    console.log('✓ T7 slow keychain prompt does not delay startup; key loads afterwards');

    // T8
    svc = service(file);
    const conn8 = await svc.loadSecrets(slow.client);
    svc.update({ openrouter: { apiKey: KEY2 } });
    await conn8.ready;
    await svc.writePromise;
    assert.strictEqual(svc.get().openrouter.apiKey, KEY2, 'late read must not overwrite a newer key');
    assert.strictEqual(slow.store.get('openrouter.apiKey'), KEY2);
    console.log('✓ T8 key saved during a pending read wins over the late read');

    // T9
    const denied = fakeShell({ denyGet: true });
    denied.store.set('openrouter.apiKey', KEY);
    svc = service(file);
    const r9 = await (await svc.loadSecrets(denied.client)).ready;
    assert.strictEqual(r9.mode, 'keychain');
    assert.strictEqual(svc.get().openrouter.apiKey, '');
    assert.strictEqual(denied.store.get('openrouter.apiKey'), KEY, 'denied read leaves the key in the keychain');
    assert.ok(!fs.readFileSync(file, 'utf8').includes(KEY));
    console.log('✓ T9 denied read keeps keychain mode without losing the key');

    // T10
    fs.writeFileSync(file, JSON.stringify({ openrouter: { apiKey: KEY, model: 'm' } }));
    const pendingDeny = fakeShell({ setDelayMs: 300, denySet: true });
    svc = service(file);
    const conn10 = await svc.loadSecrets(pendingDeny.client);
    svc.update({ openrouter: { model: 'other-model' } }); // unrelated save mid-migration
    await svc.writePromise;
    assert.strictEqual(readFile(file).openrouter.apiKey, KEY, 'file keeps the key while migration is pending');
    const r10 = await conn10.ready;
    assert.strictEqual(r10.mode, 'file');
    assert.strictEqual(readFile(file).openrouter.apiKey, KEY, 'denied migration leaves the key in the file');
    assert.strictEqual(readFile(file).openrouter.model, 'other-model');
    console.log('✓ T10 save during a pending migration cannot lose the key');

    // T11
    fs.writeFileSync(file, JSON.stringify({ openrouter: { model: 'm' } }));
    let deny11 = false;
    const flaky = fakeShell({ denySet: () => deny11 });
    svc = service(file);
    await (await svc.loadSecrets(flaky.client)).ready;
    deny11 = true;
    svc.update({ openrouter: { apiKey: KEY2 } });
    await svc.writePromise;
    assert.strictEqual(readFile(file).openrouter.apiKey, KEY2, 'failed keychain save keeps the key in the file');
    svc.update({ openrouter: { model: 'third-model' } }); // unrelated save, keychain still refusing
    await svc.writePromise;
    assert.strictEqual(readFile(file).openrouter.apiKey, KEY2, 'an unrelated save must not drop a key the keychain lacks');
    deny11 = false;
    svc.update({ openrouter: { model: 'fourth-model' } }); // keychain works again
    await svc.writePromise;
    assert.strictEqual(flaky.store.get('openrouter.apiKey'), KEY2, 'held key is retried into the keychain');
    assert.ok(!fs.readFileSync(file, 'utf8').includes(KEY2), 'file drops the key once the keychain has it');
    console.log('✓ T11 a failed keychain save is retried and never lost');

    console.log('\nAll keychain tests passed.');
    process.exit(0);
  } catch (err) {
    console.error('✗ keychain test failed:', err);
    process.exit(1);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
})();
