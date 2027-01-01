'use strict';
/**
 * Phase 2: the backend exits when the Tauri shell that launched it is gone
 * (backend/utils/parentWatchdog.js). Unit cases use injected PIDs; the last case
 * orphans a real child process and checks that it exits on its own.
 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { startParentWatchdog, SUPERVISOR_PID_ENV } = require('../utils/parentWatchdog');

let passed = 0;
async function test(name, fn) {
  await fn();
  passed += 1;
  console.log(`  ok  ${name}`);
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  console.log('p2_parent_watchdog_test');

  await test('inactive without the env var, on Windows, or with a bad PID', () => {
    const onOrphaned = () => assert.fail('must not fire');
    assert.strictEqual(startParentWatchdog({ onOrphaned, env: {} }), null);
    assert.strictEqual(startParentWatchdog({ onOrphaned, env: { [SUPERVISOR_PID_ENV]: '4242' }, platform: 'win32' }), null);
    for (const bad of ['', 'abc', '0', '1', '-5']) {
      assert.strictEqual(startParentWatchdog({ onOrphaned, env: { [SUPERVISOR_PID_ENV]: bad } }), null, bad);
    }
  });

  await test('stays quiet while the parent PID matches', async () => {
    let fired = 0;
    const timer = startParentWatchdog({
      onOrphaned: () => { fired += 1; },
      env: { [SUPERVISOR_PID_ENV]: '4242' },
      getPpid: () => 4242,
      platform: 'darwin',
      intervalMs: 10,
    });
    assert.ok(timer);
    await sleep(60);
    clearInterval(timer);
    assert.strictEqual(fired, 0);
  });

  await test('fires exactly once when the process is re-parented', async () => {
    let ppid = 4242;
    let fired = 0;
    startParentWatchdog({
      onOrphaned: () => { fired += 1; },
      env: { [SUPERVISOR_PID_ENV]: '4242' },
      getPpid: () => ppid,
      platform: 'linux',
      intervalMs: 10,
    });
    await sleep(30);
    assert.strictEqual(fired, 0);
    ppid = 1;
    await sleep(60);
    assert.strictEqual(fired, 1);
  });

  await test('fires immediately if the parent is already gone', () => {
    let fired = 0;
    startParentWatchdog({
      onOrphaned: () => { fired += 1; },
      env: { [SUPERVISOR_PID_ENV]: '4242' },
      getPpid: () => 1,
      platform: 'darwin',
      intervalMs: 10_000,
    });
    assert.strictEqual(fired, 1);
  });

  if (process.platform !== 'win32') {
    await test('a real orphaned child exits on its own', async () => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dl-watchdog-'));
      const marker = path.join(dir, 'exited');
      const child = path.join(dir, 'child.js');
      fs.writeFileSync(child, `
        const fs = require('fs');
        require(${JSON.stringify(path.resolve(__dirname, '../utils/parentWatchdog'))})
          .startParentWatchdog({ intervalMs: 50, onOrphaned: () => { fs.writeFileSync(${JSON.stringify(marker)}, 'x'); process.exit(0); } });
        setInterval(() => {}, 1000); // keep running until the watchdog fires
      `);
      // sh starts the watcher as its own child, tells it sh's PID, prints the
      // child PID and exits at once, orphaning it.
      const r = spawnSync('/bin/sh', ['-c', `${SUPERVISOR_PID_ENV}=$$ "$0" "$1" >/dev/null 2>&1 & echo $!`, process.execPath, child], { encoding: 'utf8' });
      const childPid = Number.parseInt(r.stdout.trim(), 10);
      assert.ok(childPid > 1, `child pid from: ${r.stdout} ${r.stderr}`);
      const deadline = Date.now() + 5000;
      while (!fs.existsSync(marker) && Date.now() < deadline) await sleep(50);
      let alive = true;
      for (let i = 0; i < 20 && alive; i += 1) {
        try { process.kill(childPid, 0); await sleep(50); } catch (_) { alive = false; }
      }
      if (alive) { try { process.kill(childPid, 'SIGKILL'); } catch (_) {} }
      fs.rmSync(dir, { recursive: true, force: true });
      assert.ok(!alive, 'orphaned child should have exited');
    });
  }

  console.log(`p2_parent_watchdog_test: ${passed} passed`);
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
