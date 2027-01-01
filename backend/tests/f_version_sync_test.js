/**
 * Version sync: every manifest carries the app version, and /api/health reports it.
 *
 * The app version lives in several files (root and backend package.json, the
 * frontend package.json and lockfile, tauri.conf.json, Cargo.toml). They drifted
 * once: /api/health reported 1.1.0 while the app was 1.1.2. This suite fails
 * if any of them disagree with tauri.conf.json, which names the bundle.
 */
'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');

const ROOT = path.join(__dirname, '..', '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const json = (rel) => JSON.parse(read(rel));

const expected = json('src-tauri/tauri.conf.json').version;
const cargo = read('src-tauri/Cargo.toml').match(/^\[package\][\s\S]*?^version\s*=\s*"([^"]+)"/m);
const frontendLock = json('frontend/package-lock.json');

const versions = {
  'package.json': json('package.json').version,
  'package-lock.json': json('package-lock.json').version,
  'backend/package.json': json('backend/package.json').version,
  'frontend/package.json': json('frontend/package.json').version,
  'frontend/package-lock.json': frontendLock.version,
  'frontend/package-lock.json packages[""]': frontendLock.packages[''].version,
  'src-tauri/Cargo.toml': cargo && cargo[1],
};

let failures = 0;
function check(name, fn) {
  return Promise.resolve()
    .then(fn)
    .then(() => console.log(`  ok   ${name}`))
    .catch((err) => {
      failures++;
      console.error(`  FAIL ${name}\n       ${err.message}`);
    });
}

(async () => {
  console.log(`Version sync (tauri.conf.json = ${expected})`);
  for (const [file, v] of Object.entries(versions)) {
    await check(`${file} is ${expected}`, () => assert.equal(v, expected, `${file} has ${v}`));
  }

  // A release ships backend/ alone (scripts/build/build.mjs), so a require that climbs out of it
  // works in dev and fails in the app. The bundle and notebook exports once read the root
  // package.json this way and answered MODULE_NOT_FOUND in release builds.
  await check('no backend module requires a file outside backend/', () => {
    const backend = path.join(ROOT, 'backend');
    const escapes = [];
    (function walk(dir) {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, e.name);
        if (e.isDirectory()) {
          if (!['node_modules', 'tests', 'bin'].includes(e.name)) walk(p);
        } else if (p.endsWith('.js')) {
          const src = fs.readFileSync(p, 'utf8');
          for (const m of src.matchAll(/require\(\s*['"](\.{1,2}\/[^'"]+)['"]\s*\)/g)) {
            const target = path.resolve(path.dirname(p), m[1]);
            if (!target.startsWith(backend + path.sep)) escapes.push(`${path.relative(ROOT, p)} -> ${m[1]}`);
          }
        }
      }
    })(backend);
    assert.deepEqual(escapes, []);
  });

  await check('/api/health reports the app version', async () => {
    const app = require('../server');
    const server = app.listen(0, '127.0.0.1');
    await new Promise((r) => server.once('listening', r));
    try {
      const { port } = server.address();
      const body = await new Promise((resolve, reject) => {
        http.get({ host: '127.0.0.1', port, path: '/api/health', headers: { Host: `127.0.0.1:${port}` } }, (res) => {
          let data = '';
          res.on('data', (c) => (data += c));
          res.on('end', () => resolve({ status: res.statusCode, data }));
        }).on('error', reject);
      });
      assert.equal(body.status, 200);
      assert.equal(JSON.parse(body.data).version, expected);
    } finally {
      await new Promise((r) => server.close(r));
    }
  });

  if (failures) {
    console.error(`\n${failures} failure(s)`);
    process.exit(1);
  }
  console.log('\nAll version-sync checks passed.');
  process.exit(0);
})();
