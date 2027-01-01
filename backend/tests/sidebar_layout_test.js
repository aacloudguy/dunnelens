'use strict';
/**
 * The window layout kept on this device: frontend/src/store/useLayoutStore.ts, loaded through
 * Node's type stripping (like lens_blocks_layout_test.js).
 *
 * S1 a layout saved before the names settings existed opens with names on; wrong types are ignored
 * S2 names follow the setting of the look on screen, each on its own; the reader app always has them
 * S3 each switch changes only itself, and hiding the sidebar keeps its width
 */
const path = require('node:path');
const assert = require('node:assert/strict');
const { pathToFileURL } = require('node:url');

const store = pathToFileURL(path.join(__dirname, '..', '..', 'frontend', 'src', 'store', 'useLayoutStore.ts')).href;

async function run() {
  console.log('=== sidebar_layout_test.js ===');
  const saved = new Map();
  globalThis.window = {};
  globalThis.localStorage = { getItem: (k) => saved.get(k) ?? null, setItem: (k, v) => saved.set(k, v) };
  const { parseLayout, sidebarNamesShown, useLayoutStore, LAYOUT_STORAGE_KEY } = await import(store);

  const old = parseLayout(JSON.stringify({ sidebarWidth: 300, sidebarCollapsed: true }));
  assert.deepEqual([old.sidebarWidth, old.sidebarCollapsed, old.sidebarNames, old.sidebarNamesContrast], [300, true, true, true]);
  const odd = parseLayout(JSON.stringify({ sidebarNames: 'no', sidebarNamesContrast: 0 }));
  assert.deepEqual([odd.sidebarNames, odd.sidebarNamesContrast], [true, true]);
  console.log('  PASS S1 saved layouts');

  const only = { sidebarNames: false, sidebarNamesContrast: true };
  assert.equal(sidebarNamesShown(only, false, false), false);
  assert.equal(sidebarNamesShown(only, true, false), true);
  assert.equal(sidebarNamesShown({ sidebarNames: true, sidebarNamesContrast: false }, true, false), false);
  assert.equal(sidebarNamesShown({ sidebarNames: false, sidebarNamesContrast: false }, true, true), true);
  console.log('  PASS S2 names per look');

  const now = () => parseLayout(saved.get(LAYOUT_STORAGE_KEY));
  useLayoutStore.getState().setSidebarWidth(280);
  useLayoutStore.getState().setSidebarNames(false);
  assert.deepEqual([now().sidebarNames, now().sidebarNamesContrast], [false, true]);
  useLayoutStore.getState().setSidebarNamesContrast(false);
  useLayoutStore.getState().setSidebarNames(true);
  assert.deepEqual([now().sidebarNames, now().sidebarNamesContrast], [true, false]);
  useLayoutStore.getState().setSidebarCollapsed(true);
  assert.deepEqual([now().sidebarCollapsed, now().sidebarWidth], [true, 280]);
  console.log('  PASS S3 independent switches');
  console.log('ALL 3 sidebar layout checks PASS');
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
