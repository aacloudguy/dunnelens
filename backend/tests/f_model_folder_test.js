'use strict';
/**
 * Model folder setting (docs/MODEL_FOLDER.md; the shell side is src-tauri/src/model_folder.rs).
 *
 * T1 the shell client writes one sentinel line per request and takes only replies on the shell
 *    channel; errors keep the shell's code
 * T2 the keychain client ignores shell replies, even with the same id (one stdin, two clients)
 * T3 without the shell: GET says where the models are and that they cannot be moved; POST is
 *    refused (409), a bad action is 400
 * T4 with a shell: GET/POST pass its answer through; a cancelled picker is not an error; a
 *    refused move is 409; restart is passed on
 */

const path = require('node:path');
process.env.DB_PATH = process.env.DB_PATH || path.join(__dirname, '..', '..', 'storage', 'test-data.db');

const assert = require('node:assert/strict');
const { PassThrough } = require('node:stream');
const shellModule = require('../services/settings/shellClient');
const { ShellClient, ShellError, SENTINEL } = shellModule;
const { KeychainClient } = require('../services/settings/keychainClient');

function fakeChannel() {
  const input = new PassThrough();
  const lines = [];
  const output = { write: (s) => lines.push(s) };
  return { input, output, lines, reply: (obj) => input.write(`${JSON.stringify(obj)}\n`) };
}

const tick = () => new Promise((r) => setImmediate(r));

(async () => {
  // T1
  {
    const ch = fakeChannel();
    const client = new ShellClient({ enabled: true, input: ch.input, output: ch.output });
    const p = client.request('model-folder');
    await tick();
    assert.equal(ch.lines.length, 1);
    assert.ok(ch.lines[0].startsWith(`${SENTINEL} `));
    const sent = JSON.parse(ch.lines[0].slice(SENTINEL.length + 1));
    assert.deepEqual(sent, { id: 1, op: 'model-folder' });
    ch.reply({ id: 1, ok: true, dir: '/not/mine' }); // a keychain reply: no channel
    ch.reply({ id: 1, channel: 'shell', ok: true, dir: '/models' });
    assert.equal((await p).dir, '/models');

    const q = client.request('choose-model-folder');
    await tick();
    ch.reply({ id: 2, channel: 'shell', ok: false, code: 'CANCELLED', error: 'No folder was chosen.' });
    await assert.rejects(q, (e) => e instanceof ShellError && e.code === 'CANCELLED');
    await assert.rejects(client.request('rm -rf'), (e) => e.code === 'BAD_REQUEST');
    await assert.rejects(new ShellClient({ enabled: false }).request('restart'), (e) => e.code === 'DISABLED');
    client.close();
    console.log('T1 ok: the shell client');
  }

  // T2
  {
    const ch = fakeChannel();
    const keychain = new KeychainClient({ enabled: true, input: ch.input, output: ch.output });
    const p = keychain.get('openrouter.apiKey');
    await tick();
    ch.reply({ id: 1, channel: 'shell', ok: true, dir: '/models' });
    ch.reply({ id: 1, ok: true, value: 'sk-test-0000' });
    assert.equal(await p, 'sk-test-0000');
    keychain.close();
    console.log('T2 ok: the keychain client ignores shell replies');
  }

  const app = require('../server');
  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  const post = (url, body) => fetch(`${base}${url}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const realShellClient = shellModule.shellClient;
  try {
    // T3
    {
      const r = await fetch(`${base}/api/settings/model-folder`);
      assert.equal(r.status, 200);
      const body = await r.json();
      assert.equal(body.canChoose, false);
      assert.ok(path.isAbsolute(body.dir) && path.isAbsolute(body.defaultDir), JSON.stringify(body));
      assert.equal(body.source, process.env.DUNNELENS_MODEL_DIR ? 'env' : 'default');
      assert.equal(body.job.state, 'idle');
      assert.equal((await post('/api/settings/model-folder', { action: 'choose' })).status, 409);
      assert.equal((await post('/api/settings/model-folder', { action: 'delete' })).status, 400);
      assert.equal((await post('/api/settings/restart', {})).status, 409);
      console.log('T3 ok: without the shell');
    }

    // T4
    {
      const asked = [];
      const answers = {
        'model-folder': { ok: true, dir: '/Volumes/X/DunneLens Models', source: 'saved', defaultDir: '/data/models', job: { state: 'idle' } },
        'choose-model-folder': new ShellError('CANCELLED', 'No folder was chosen.'),
        'default-model-folder': new ShellError('REFUSED', 'The models are already in that folder.'),
        restart: { ok: true },
      };
      shellModule.shellClient = () => ({
        enabled: true,
        request: async (op) => {
          asked.push(op);
          const a = answers[op];
          if (a instanceof Error) throw a;
          return a;
        },
      });
      const g = await (await fetch(`${base}/api/settings/model-folder`)).json();
      assert.deepEqual(g, { dir: '/Volumes/X/DunneLens Models', source: 'saved', defaultDir: '/data/models', canChoose: true, job: { state: 'idle' } });
      const c = await post('/api/settings/model-folder', { action: 'choose' });
      assert.equal(c.status, 200);
      assert.deepEqual(await c.json(), { cancelled: true });
      const d = await post('/api/settings/model-folder', { action: 'default' });
      assert.equal(d.status, 409);
      assert.match((await d.json()).error, /already in that folder/);
      assert.equal((await post('/api/settings/restart', {})).status, 200);
      assert.deepEqual(asked, ['model-folder', 'choose-model-folder', 'default-model-folder', 'restart']);

      answers['model-folder'] = { ...answers['model-folder'], source: 'env' };
      assert.equal((await (await fetch(`${base}/api/settings/model-folder`)).json()).canChoose, false, 'env cannot be changed');
      console.log('T4 ok: with a shell');
    }
  } finally {
    shellModule.shellClient = realShellClient;
    server.close();
  }
  console.log('f_model_folder_test: all passed');
  process.exit(0);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
