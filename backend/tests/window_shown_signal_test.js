'use strict';
/**
 * The page's "DunneLens could not start" limit counts from when the window appears, not from page
 * load: the main window is loaded hidden, and the first Windows launch unpacks for minutes first.
 * Runs the shell's own script (MAIN_SHOWN_SCRIPT, src-tauri/src/desktop.rs) against the page's
 * helper (whenWindowShown, frontend/src/lib/shell.ts), so the two cannot drift apart.
 *
 * T1 nothing is called before the shell's message; exactly once after it, even if it is sent twice
 * T2 a page that subscribes after the message is called at once
 * T3 cleanup before the message: never called
 * T4 App.tsx starts its limit inside whenWindowShown; the shell sends the message at show() and
 *    again when the page loads after start-up
 */

const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const assert = require('node:assert/strict');
const { pathToFileURL } = require('node:url');

const root = path.join(__dirname, '..', '..');
const read = (...p) => fs.readFileSync(path.join(root, ...p), 'utf8');

async function run() {
  console.log('=== window_shown_signal_test.js ===');
  const desktop = read('src-tauri', 'src', 'desktop.rs');
  const script = desktop.match(/const MAIN_SHOWN_SCRIPT: &str = "([^"]+)";/)?.[1];
  assert.ok(script, 'desktop.rs defines MAIN_SHOWN_SCRIPT');
  const { whenWindowShown } = await import(pathToFileURL(path.join(root, 'frontend', 'src', 'lib', 'shell.ts')).href);

  const previous = globalThis.window;
  const freshWindow = () => { globalThis.window = new EventTarget(); };
  const shellSends = () => vm.runInNewContext(script, { window: globalThis.window, CustomEvent });
  try {
    console.log('T1: called once, and only after the message');
    freshWindow();
    let calls = 0;
    whenWindowShown(() => { calls += 1; });
    assert.equal(calls, 0);
    shellSends();
    shellSends();
    assert.equal(calls, 1);

    console.log('T2: a late subscriber is called at once');
    whenWindowShown(() => { calls += 1; });
    assert.equal(calls, 2);

    console.log('T3: cleanup');
    freshWindow();
    whenWindowShown(() => { calls += 1; })();
    shellSends();
    assert.equal(calls, 2);
  } finally {
    if (previous === undefined) delete globalThis.window;
    else globalThis.window = previous;
  }

  console.log('T4: both ends use it');
  assert.match(read('frontend', 'src', 'App.tsx'), /whenWindowShown\(\(\) => \{\s*timer = setTimeout\(\(\) => setHasTimeout\(true\)/);
  assert.match(desktop, /main\.show\(\);[\s\S]{0,120}main\.eval\(MAIN_SHOWN_SCRIPT\)/);
  assert.match(desktop, /try_state::<DynamicPorts>\(\)\.is_some\(\) \{\s*let _ = webview\.eval\(MAIN_SHOWN_SCRIPT\)/);
  console.log('ALL window_shown_signal_test.js PASS');
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
