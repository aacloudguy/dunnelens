'use strict';
/**
 * Phase 2: shared default app directories (backend/utils/appPaths.js).
 * - T1: per-OS defaults match Tauri's app_local_data_dir() / platformdirs
 * - T2: explicit DUNNELENS_DATA_DIR / DUNNELENS_MODEL_DIR always win
 * - T3: ResourceManager uses the shared model dir (no per-OS guessing of its own)
 */
const assert = require('assert');
const path = require('path');
const { APP_IDENTIFIER, defaultDataDir, dataDir, modelDir } = require('../utils/appPaths');

let failed = 0;
function test(name, fn) {
  try {
    fn();
    console.log(`✓ ${name}`);
  } catch (err) {
    failed++;
    console.error(`✗ ${name}\n  ${err.stack}`);
  }
}

test('T1 per-OS defaults use the bundle identifier', () => {
  assert.strictEqual(APP_IDENTIFIER, require('../../src-tauri/tauri.conf.json').identifier);
  assert.strictEqual(
    defaultDataDir('darwin', {}, '/test-home'),
    '/test-home/Library/Application Support/com.dunnecorp.dunnelens'
  );
  assert.strictEqual(
    defaultDataDir('win32', { LOCALAPPDATA: 'X:\\test-home\\Local' }, 'X:\\test-home'),
    'X:\\test-home\\Local\\com.dunnecorp.dunnelens'
  );
  assert.strictEqual(defaultDataDir('linux', {}, '/test-home'), '/test-home/.local/share/com.dunnecorp.dunnelens');
  assert.strictEqual(defaultDataDir('linux', { XDG_DATA_HOME: '/data/xdg' }, '/test-home'), '/data/xdg/com.dunnecorp.dunnelens');
  // A relative XDG_DATA_HOME is invalid per the spec and ignored.
  assert.strictEqual(defaultDataDir('linux', { XDG_DATA_HOME: 'rel' }, '/test-home'), '/test-home/.local/share/com.dunnecorp.dunnelens');
});

test('T2 explicit directories win', () => {
  const base = path.resolve('/tmp/dunnelens-paths-test');
  assert.strictEqual(dataDir({ DUNNELENS_DATA_DIR: base }), base);
  assert.strictEqual(modelDir({ DUNNELENS_DATA_DIR: base }), path.join(base, 'models'));
  assert.strictEqual(modelDir({ DUNNELENS_DATA_DIR: base, DUNNELENS_MODEL_DIR: '/elsewhere/models' }), path.resolve('/elsewhere/models'));
});

test('T3 ResourceManager defaults to the shared model dir', () => {
  const prev = process.env.DUNNELENS_MODEL_DIR;
  const target = path.resolve('/tmp/dunnelens-paths-test/models');
  process.env.DUNNELENS_MODEL_DIR = target;
  try {
    const ResourceManager = require('../services/resourceManager');
    const Ctor = ResourceManager.ResourceManager || ResourceManager;
    const rm = typeof Ctor === 'function' ? new Ctor() : null;
    if (rm) {
      assert.strictEqual(rm.modelsDir, target);
      if (typeof rm.destroy === 'function') rm.destroy();
    } else {
      assert.strictEqual(require('../utils/appPaths').modelDir(), target);
    }
  } finally {
    if (prev === undefined) delete process.env.DUNNELENS_MODEL_DIR;
    else process.env.DUNNELENS_MODEL_DIR = prev;
  }
});

if (failed) {
  console.error(`\n${failed} test(s) failed`);
  process.exit(1);
}
console.log('\nAll appPaths tests passed.');
process.exit(0);
