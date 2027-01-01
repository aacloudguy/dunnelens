#!/usr/bin/env node
/**
 * Release build for DunneLens on macOS, Windows and Linux. Replaces the old
 * build-sidecar.ps1 / build-installers.ps1.
 *
 *   node scripts/build/build.mjs                 # every stage
 *   node scripts/build/build.mjs --only node,backend,bundle
 *   node scripts/build/build.mjs --skip sidecar  # reuse dist-sidecar/
 *
 * Stages (in order):
 *   sidecar  PyInstaller onedir from sidecars/python/sidecar.spec -> dist-sidecar/
 *   backend  backend/ (no tests) + `npm ci --omit=dev` -> build/staging/backend
 *   notebook the DunneNote exporter (tools/dunnenote-export, its own pinned Rust toolchain)
 *            -> build/staging/backend/bin/dunnelens-notebook; runs after `backend`, which
 *            replaces build/staging/backend; also LICENSE, NOTICE.md and THIRD_PARTY_NOTICES.txt
 *   node     this Node binary (must match .nvmrc) -> build/staging/node
 *   verify   staged node loads the staged better-sqlite3 (native ABI check)
 *   sign     macOS: codesign every Mach-O in staging with entitlements.plist
 *   bundle   `tauri build --config` mapping the staged dirs as resources.
 *            macOS: Tauri builds only the .app; the sidecar is then copied in
 *            with `ditto` (Tauri would flatten its ~100 symlinks, +500 MB), the
 *            bundle is sealed/signed and verified, and the DMG is made with
 *            hdiutil. Windows: 7z archives first (NSIS 2 GB limit).
 *
 * Env: APPLE_SIGNING_IDENTITY (macOS, default "-" = ad-hoc),
 *      APPLE_NOTARY_PROFILE, or APPLE_ID + APPLE_TEAM_ID + APPLE_PASSWORD
 *        (macOS, optional: notarize and staple the .app and the DMG; needs a
 *        Developer ID identity),
 *      SEVEN_ZIP (Windows, path to 7z.exe if not on PATH),
 *      TAURI_VERBOSE=1 (pass --verbose to tauri build: the bundlers' own output).
 *
 * Intel Mac build from an Apple silicon Mac (docs/INTEL_MAC.md):
 *   --arch x64     x86_64 app and DMG; the models run on ONNX Runtime (no torch for Intel Macs).
 *                  Env: DUNNELENS_NODE_X64 (an x86_64 node binary, the .nvmrc version; it ships
 *                  in the app and runs npm ci and the verify checks under Rosetta),
 *                  DUNNELENS_SIDECAR_VENV (a venv made with an x86_64 Python 3.11/3.12 and
 *                  requirements/intel-mac.txt + build.txt; PyInstaller runs under arch -x86_64).
 *                  Rust builds with --target x86_64-apple-darwin. Uses dist-sidecar-x64/,
 *                  build-sidecar-x64/ and build/staging-x64/, so the arm64 build output stays put.
 *   DUNNELENS_SIDECAR_VENV also overrides the venv for a native build (default sidecars/python/.venv).
 *
 * Mac App Store / TestFlight (macOS, `bundle` and `sign` change; no DMG, no notarization):
 *   --mas          App Sandbox build signed for the store, packaged as a .pkg for Transporter.
 *                  Env: MAS_APP_IDENTITY ("Apple Distribution: …"), MAS_INSTALLER_IDENTITY
 *                  ("3rd Party Mac Developer Installer: …"), MAS_PROVISION_PROFILE (path to the
 *                  Mac App Store .provisionprofile; the app and team identifiers are read from it).
 *   --mas-local    The same sandboxed app signed with MAS_LOCAL_IDENTITY ("Apple Development: …"),
 *                  to test the sandbox on this Mac (a store-signed app only runs once installed
 *                  from TestFlight; an ad-hoc sandboxed app hangs before main).
 *   --build-number N   CFBundleVersion (default: the version); raise it to re-upload a version.
 *   Both use src-tauri/tauri.mas.conf.json and the Cargo feature `mas` (no private macOS API),
 *   entitlements.mas.plist for the app and entitlements.mas-child.plist for every executable
 *   it launches. They overwrite target/release/bundle/macos/DunneLens.app.
 * Layout the shell expects (src-tauri/src/lib.rs, resolve_node_paths /
 * resolve_bundled_sidecar_exe): <resources>/node/node, <resources>/backend/server.js,
 * <resources>/sidecar/dunnelens-sidecar; on Windows sidecar.7z, node.7z, backend.7z.
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { writeFullNotices } from './notices.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
// Set in main(): --arch x64 builds into separate *-x64 folders.
let STAGING = path.join(ROOT, 'build', 'staging');
let SIDECAR_ROOT = path.join(ROOT, 'dist-sidecar');
let SIDECAR_DIST = path.join(SIDECAR_ROOT, 'dunnelens-sidecar');
let SIDECAR_WORK = path.join(ROOT, 'build-sidecar');
const IS_MAC = process.platform === 'darwin';
const IS_WIN = process.platform === 'win32';
const EXE = IS_WIN ? '.exe' : '';
const STAGES = ['sidecar', 'backend', 'notebook', 'node', 'verify', 'sign', 'bundle'];
const NOTEBOOK_BIN = `dunnelens-notebook${EXE}`;
// Set from the CLI: null (Developer ID/ad-hoc), 'store' (--mas) or 'local' (--mas-local).
let MAS = null;
let BUILD_NUMBER = null;
// Target architecture (Node naming) and, when it is not this Node's, the cross-build settings.
let ARCH = process.arch;
let CROSS = null; // { node, npmCli, rustTarget }

// ── CLI ──────────────────────────────────────────────────────────────────────
function parseArgs(argv) {
  const opts = { only: null, skip: new Set(), mas: null, buildNumber: null, arch: null };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    const list = (v) => (v || '').split(',').map((s) => s.trim()).filter(Boolean);
    if (a === '--only') opts.only = new Set(list(argv[++i]));
    else if (a === '--skip') list(argv[++i]).forEach((s) => opts.skip.add(s));
    else if (a === '--mas') opts.mas = 'store';
    else if (a === '--mas-local') opts.mas = 'local';
    else if (a === '--build-number') {
      opts.buildNumber = argv[++i];
      if (!/^\d+(\.\d+){0,2}$/.test(opts.buildNumber || '')) throw new Error('--build-number takes up to three dot-separated integers');
    }
    else if (a === '--arch') opts.arch = argv[++i];
    else if (a === '-h' || a === '--help') opts.help = true;
    else throw new Error(`Unknown argument: ${a}`);
  }
  for (const s of [...(opts.only || []), ...opts.skip]) {
    if (!STAGES.includes(s)) throw new Error(`Unknown stage "${s}". Stages: ${STAGES.join(', ')}`);
  }
  return opts;
}

// ── helpers ──────────────────────────────────────────────────────────────────
const log = (msg) => console.log(`\n[build] ${msg}`);

function run(cmd, args, opts = {}) {
  console.log(`  $ ${[cmd, ...args].join(' ')}`);
  const r = spawnSync(cmd, args, { stdio: 'inherit', shell: IS_WIN && /\.(cmd|bat)$/i.test(cmd), ...opts });
  if (r.error) throw r.error;
  if (r.status !== 0) throw new Error(`${cmd} exited with ${r.status}`);
}

function capture(cmd, args, opts = {}) {
  const r = spawnSync(cmd, args, { encoding: 'utf8', ...opts });
  return { status: r.status, out: `${r.stdout || ''}${r.stderr || ''}` };
}

function rmrf(p) {
  // Finder can write a .DS_Store into a folder while it is being deleted (seen on the
  // external build disk), which fails the rmdir with ENOTEMPTY. rmSync retries that case.
  fs.rmSync(p, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
}

function dirSizeMB(dir) {
  let total = 0;
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isSymbolicLink()) continue;
      if (e.isDirectory()) walk(p);
      else total += fs.statSync(p).size;
    }
  };
  walk(dir);
  return (total / 1024 / 1024).toFixed(1);
}

function* walkFiles(dir) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isSymbolicLink()) continue;
    if (e.isDirectory()) yield* walkFiles(p);
    else if (e.isFile()) yield p;
  }
}

const MACHO_MAGICS = new Set([0xfeedface, 0xfeedfacf, 0xcefaedfe, 0xcffaedfe, 0xcafebabe, 0xbebafeca]);
function isMachO(file) {
  const fd = fs.openSync(file, 'r');
  try {
    const buf = Buffer.alloc(4);
    if (fs.readSync(fd, buf, 0, 4, 0) < 4) return false;
    return MACHO_MAGICS.has(buf.readUInt32BE(0));
  } finally {
    fs.closeSync(fd);
  }
}

// ── stages ───────────────────────────────────────────────────────────────────
function stageSidecar() {
  log('sidecar: PyInstaller onedir (10-20 min)');
  const venv = process.env.DUNNELENS_SIDECAR_VENV || path.join(ROOT, 'sidecars', 'python', '.venv');
  const venvBin = path.join(venv, IS_WIN ? 'Scripts' : 'bin');
  const pyinstaller = path.join(venvBin, `pyinstaller${EXE}`);
  if (!fs.existsSync(pyinstaller)) {
    throw new Error(`PyInstaller not found at ${pyinstaller}. Install it with: `
      + `${path.join(venvBin, `pip${EXE}`)} install -r sidecars/python/requirements/build.txt`);
  }
  const pyArgs = [
    '--distpath', SIDECAR_ROOT,
    '--workpath', SIDECAR_WORK,
    '--clean', '--noconfirm',
    path.join(ROOT, 'sidecars', 'python', 'sidecar.spec'),
  ];
  if (CROSS) {
    // A universal python would start as arm64; force the venv's interpreter to x86_64.
    const python = path.join(venvBin, 'python');
    const m = capture('arch', ['-x86_64', python, '-c', 'import platform; print(platform.machine())']);
    if (m.status !== 0 || m.out.trim() !== 'x86_64') throw new Error(`${python} does not run as x86_64:\n${m.out}`);
    const t = capture('arch', ['-x86_64', python, '-c', 'import importlib.util as u; print(bool(u.find_spec("torch")))']);
    if (t.out.trim() !== 'False') throw new Error(`The x64 venv has torch installed; use requirements/intel-mac.txt (no torch). ${t.out}`);
    // pip has installed arm64-only wheels into this venv (cryptography 51, which dropped Intel
    // Macs; see requirements/intel-mac.txt). Name them here, before a 20-minute PyInstaller run.
    const wrong = [];
    for (const f of walkFiles(path.join(venv, 'lib'))) {
      if (/\.(so|dylib)$/.test(f) && isMachO(f) && !machOArchs(f).includes('x64')) wrong.push(path.relative(venv, f));
    }
    if (wrong.length) throw new Error(`The x64 venv has ${wrong.length} binary file(s) without x86_64 (pin an older release with Intel Mac wheels in requirements/intel-mac.txt):\n  ${wrong.slice(0, 20).join('\n  ')}`);
    run('arch', ['-x86_64', python, '-m', 'PyInstaller', ...pyArgs], { cwd: ROOT });
  } else {
    run(pyinstaller, pyArgs, { cwd: ROOT });
  }
  const exe = path.join(SIDECAR_DIST, `dunnelens-sidecar${EXE}`);
  if (!fs.existsSync(exe)) throw new Error(`PyInstaller did not produce ${exe}`);
  console.log(`  sidecar bundle: ${dirSizeMB(SIDECAR_DIST)} MB`);
}

function stageBackend() {
  log('backend: production-only runtime');
  const dest = path.join(STAGING, 'backend');
  rmrf(dest);
  fs.mkdirSync(dest, { recursive: true });
  fs.cpSync(path.join(ROOT, 'backend'), dest, {
    recursive: true,
    filter: (src) => {
      const rel = path.relative(path.join(ROOT, 'backend'), src);
      return !(rel === 'tests' || rel.startsWith(`tests${path.sep}`) || path.basename(src) === '.DS_Store');
    },
  });
  for (const f of ['package.json', 'package-lock.json']) fs.copyFileSync(path.join(ROOT, f), path.join(dest, f));
  // npm ci: exact lockfile versions; native addons (better-sqlite3) are fetched
  // or built for THIS Node's ABI, which is the binary the node stage ships.
  if (CROSS) run(CROSS.node, [CROSS.npmCli, 'ci', '--omit=dev', '--no-audit', '--no-fund'], { cwd: dest });
  else run(IS_WIN ? 'npm.cmd' : 'npm', ['ci', '--omit=dev', '--no-audit', '--no-fund'], { cwd: dest });
  pruneBackendModules(path.join(dest, 'node_modules'));
  console.log(`  backend runtime: ${dirSizeMB(dest)} MB`);
}

/**
 * Drops files the packaged backend never loads (about 75 MB on macOS arm64).
 * The verify stage parses a PDF and opens SQLite with the result, so a prune
 * that goes too far fails the build instead of shipping.
 *
 * - better-sqlite3 ships prebuilt addons for every platform plus the SQLite and
 *   C++ sources; only this platform's addon is loaded (lib/binding.js).
 * - pdfjs-dist: the backend imports only legacy/build/pdf.mjs, for text. The
 *   modern build, viewer, typings, image decoders and source maps go, and so
 *   does @napi-rs/canvas, which pdfjs uses only to render pages. Without it
 *   pdfjs logs three "Cannot polyfill" warnings at load; text extraction is
 *   unaffected (output checked identical on the stress fixtures).
 */
function pruneBackendModules(nm) {
  const before = dirSizeMB(nm);
  const sqlite = path.join(nm, 'better-sqlite3');
  for (const d of ['deps', 'src', 'binding.gyp']) rmrf(path.join(sqlite, d));
  // Only this platform's addon. Not the linuxmusl one on Linux: the app needs glibc (WebKitGTK),
  // and linuxdeploy fails the AppImage on an addon that links musl libc.
  const keep = new Set([`${process.platform}-${ARCH}.node`]);
  const prebuilds = path.join(sqlite, 'prebuilds');
  if (fs.existsSync(prebuilds)) {
    for (const f of fs.readdirSync(prebuilds)) if (!keep.has(f)) rmrf(path.join(prebuilds, f));
  }

  const pdfjs = path.join(nm, 'pdfjs-dist');
  for (const d of ['build', 'web', 'types', 'image_decoders']) rmrf(path.join(pdfjs, d));
  for (const f of walkFiles(pdfjs)) if (f.endsWith('.map')) fs.rmSync(f);
  // npm may nest the canvas packages under pdfjs-dist or hoist them to the top.
  for (const base of [path.join(pdfjs, 'node_modules'), nm]) {
    const scope = path.join(base, '@napi-rs');
    if (!fs.existsSync(scope)) continue;
    for (const pkg of fs.readdirSync(scope)) if (pkg === 'canvas' || pkg.startsWith('canvas-')) rmrf(path.join(scope, pkg));
  }
  console.log(`  pruned node_modules: ${before} MB -> ${dirSizeMB(nm)} MB`);
}

function stageNotebook() {
  log('notebook: DunneNote exporter (docs/DUNNENOTE_EXPORT.md)');
  const crate = path.join(ROOT, 'tools', 'dunnenote-export');
  // cwd, not --manifest-path: rustup picks the toolchain from the crate's rust-toolchain.toml.
  const targetArgs = CROSS ? ['--target', CROSS.rustTarget] : [];
  run('cargo', ['build', '--release', '--locked', ...targetArgs], { cwd: crate });
  const destDir = path.join(STAGING, 'backend', 'bin');
  if (!fs.existsSync(path.join(STAGING, 'backend'))) throw new Error('Run the backend stage before the notebook stage.');
  fs.mkdirSync(destDir, { recursive: true });
  const dest = path.join(destDir, NOTEBOOK_BIN);
  fs.copyFileSync(path.join(crate, 'target', ...(CROSS ? [CROSS.rustTarget] : []), 'release', NOTEBOOK_BIN), dest);
  if (!IS_WIN) fs.chmodSync(dest, 0o755);
  console.log(`  ${NOTEBOOK_BIN}: ${(fs.statSync(dest).size / 1048576).toFixed(1)} MB`);
  stageLicences();
}

/** The licence, the attribution and the third-party notices (with texts) ship beside the backend. */
function stageLicences() {
  const dest = path.join(STAGING, 'backend');
  for (const f of ['LICENSE', 'NOTICE.md']) fs.copyFileSync(path.join(ROOT, f), path.join(dest, f));
  const venv = process.env.DUNNELENS_SIDECAR_VENV || path.join(ROOT, 'sidecars', 'python', '.venv');
  const python = path.join(venv, IS_WIN ? 'Scripts' : 'bin', `python${EXE}`);
  const hasTorch = capture(python, ['-c', 'import importlib.metadata as m; print(m.version("torch"))']);
  let req = 'cpu.txt';
  if (IS_MAC) req = CROSS || process.arch === 'x64' ? 'intel-mac.txt' : 'macos.txt';
  else if (/\+cu/.test(hasTorch.out)) req = 'cuda.txt';
  const target = CROSS ? CROSS.rustTarget : capture('rustc', ['-vV']).out.match(/^host: (.+)$/m)[1].trim();
  const r = writeFullNotices(path.join(dest, 'THIRD_PARTY_NOTICES.txt'), {
    venv, target, nodeBin: targetNode(), backendModules: dest,
    requirements: path.join(ROOT, 'sidecars', 'python', 'requirements', req),
    archPrefix: CROSS ? ['arch', '-x86_64'] : [],
  });
  console.log(`  licences: ${r.packages} packages, ${r.texts} texts, ${r.missing.length} without a file of their own`);
}

function stageNode() {
  log('node: runtime binary');
  const want = fs.readFileSync(path.join(ROOT, '.nvmrc'), 'utf8').trim().replace(/^v/, '');
  const have = CROSS ? capture(CROSS.node, ['-p', 'process.versions.node']).out.trim() : process.versions.node;
  if (have.split('.')[0] !== want.split('.')[0] || (want.includes('.') && !have.startsWith(want))) {
    throw new Error(`Run the build with the Node from .nvmrc (${want}); this is ${have}.`);
  }
  const destDir = path.join(STAGING, 'node');
  rmrf(destDir);
  fs.mkdirSync(destDir, { recursive: true });
  const dest = path.join(destDir, `node${EXE}`);
  fs.copyFileSync(targetNode(), dest);
  if (!IS_WIN) fs.chmodSync(dest, 0o755);
  console.log(`  node ${have} (${ARCH}) from ${targetNode()}`);
}

const VERIFY_PAGES = 5;
const VERIFY_LINES = 40;
const verifyLine = (page, line) => `Page ${page} line ${line}: DunneLens checks that the packaged PDF reader still extracts every line of text.`;

/** A plain text PDF (Helvetica, one line per row) for the verify stage. */
function makeTextPdf(pages, lines) {
  const objs = ['<< /Type /Catalog /Pages 2 0 R >>', null, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'];
  const kids = [];
  for (let p = 1; p <= pages; p += 1) {
    const rows = [];
    for (let l = 1; l <= lines; l += 1) rows.push(`BT /F1 9 Tf 40 ${800 - l * 19} Td (${verifyLine(p, l)}) Tj ET`);
    const stream = rows.join('\n');
    objs.push(`<< /Length ${Buffer.byteLength(stream)} >>\nstream\n${stream}\nendstream`);
    objs.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 842] /Resources << /Font << /F1 3 0 R >> >> /Contents ${objs.length} 0 R >>`);
    kids.push(`${objs.length} 0 R`);
  }
  objs[1] = `<< /Type /Pages /Kids [${kids.join(' ')}] /Count ${pages} >>`;
  let out = '%PDF-1.4\n';
  const offsets = objs.map((body, i) => {
    const at = Buffer.byteLength(out);
    out += `${i + 1} 0 obj\n${body}\nendobj\n`;
    return at;
  });
  const xref = Buffer.byteLength(out);
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}`;
  out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return out;
}

function stageVerify() {
  log('verify: staged node loads the staged native modules');
  const node = path.join(STAGING, 'node', `node${EXE}`);
  const backend = path.join(STAGING, 'backend');
  const script = "const D=require('better-sqlite3');const db=new D(':memory:');"
    + "console.log('better-sqlite3 ok, sqlite', db.prepare('select sqlite_version() v').get().v)";
  const r = capture(node, ['-e', script], { cwd: backend });
  process.stdout.write(`  ${r.out}`);
  if (r.status !== 0) {
    // Seen on Windows: Node 22.13 crashed (0xC0000005, no output) loading better-sqlite3 13's
    // prebuilt addon, which works on 22.23. Hence the exact .nvmrc.
    throw new Error(`Staged node cannot load better-sqlite3 (exit ${r.status}; native ABI mismatch or a Node too old for the prebuilt addon?)`);
  }
  // The pruned pdfjs-dist must still extract text (see pruneBackendModules). The PDF is made
  // here, so a clean checkout can build (the stress fixtures are git-ignored).
  const pdf = path.join(STAGING, 'verify-text.pdf');
  fs.writeFileSync(pdf, makeTextPdf(VERIFY_PAGES, VERIFY_LINES));
  // A line mid-page on the last page: the parser drops page-margin lines as running headers/footers.
  const last = verifyLine(VERIFY_PAGES, VERIFY_LINES / 2);
  const parse = `require('./services/ingestion/parsers/pdfjsParser.js').parse(require('fs').readFileSync(${JSON.stringify(pdf)}), {})`
    + `.then((r) => { const s = JSON.stringify(r); if (!s.includes(${JSON.stringify(last)})) throw new Error('the last line is missing (' + s.length + ' chars)'); console.log('pdfjs ok, parsed', s.length, 'chars'); })`
    + `.catch((e) => { console.error('pdfjs FAILED:', e.message); process.exit(1); })`;
  const pr = capture(node, ['-e', parse], { cwd: backend });
  process.stdout.write(`  ${pr.out.split('\n').filter((l) => l.startsWith('pdfjs')).join('\n  ')}\n`);
  if (pr.status !== 0) throw new Error(`Staged backend cannot parse a PDF:\n${pr.out}`);
  const notebookBin = path.join(backend, 'bin', NOTEBOOK_BIN);
  for (const p of [node, path.join(SIDECAR_DIST, `dunnelens-sidecar${EXE}`), notebookBin]) {
    if (!fs.existsSync(p)) throw new Error(`Missing ${p}`);
    if (!IS_WIN && (fs.statSync(p).mode & 0o111) === 0) throw new Error(`${p} is not executable`);
  }
  const nv = capture(notebookBin, ['--version']);
  if (nv.status !== 0) throw new Error(`The DunneNote exporter does not run:\n${nv.out}`);
  console.log(`  ${nv.out.trim()}`);
  if (IS_MAC) {
    // Every shipped executable and library must be built for the target architecture.
    const wrong = [];
    let count = 0;
    for (const dir of [path.join(STAGING, 'node'), path.join(backend, 'node_modules'), path.join(backend, 'bin'), SIDECAR_DIST]) {
      for (const f of walkFiles(dir)) {
        if (!isMachO(f)) continue;
        count += 1;
        if (!machOArchs(f).includes(ARCH)) wrong.push(`${path.relative(ROOT, f)} (${machOArchs(f).join(',')})`);
      }
    }
    if (wrong.length) throw new Error(`${wrong.length} Mach-O file(s) without ${ARCH}:\n  ${wrong.slice(0, 20).join('\n  ')}`);
    console.log(`  ${count} Mach-O files contain ${ARCH}`);
  }
}

function stageSign() {
  if (!IS_MAC) {
    log('sign: skipped (macOS only)');
    return;
  }
  if (MAS) return stageSignMas();
  const identity = process.env.APPLE_SIGNING_IDENTITY || '-';
  log(`sign: codesign with ${identity === '-' ? 'ad-hoc identity' : 'APPLE_SIGNING_IDENTITY'}`);
  const entitlements = path.join(ROOT, 'src-tauri', 'entitlements.plist');
  const files = [];
  for (const dir of [path.join(STAGING, 'node'), path.join(STAGING, 'backend', 'node_modules'), path.join(STAGING, 'backend', 'bin'), SIDECAR_DIST]) {
    for (const f of walkFiles(dir)) if (isMachO(f)) files.push(f);
  }
  // Libraries first, main executables last (a signature covers nothing nested
  // here, but this order also suits a future framework layout).
  const mains = new Set([path.join(STAGING, 'node', 'node'), path.join(SIDECAR_DIST, 'dunnelens-sidecar')]);
  files.sort((a, b) => Number(mains.has(a)) - Number(mains.has(b)));
  const base = ['--force', '--timestamp=none', '--sign', identity];
  if (identity !== '-') base.splice(1, 1, '--timestamp');
  for (const f of files) {
    const args = mains.has(f)
      ? [...base, '--options', 'runtime', '--entitlements', entitlements, f]
      : [...base, '--options', 'runtime', f];
    const r = capture('codesign', args);
    if (r.status !== 0) throw new Error(`codesign failed for ${f}:\n${r.out}`);
  }
  console.log(`  signed ${files.length} Mach-O files`);
  for (const f of mains) {
    const r = capture('codesign', ['--verify', '--strict', f]);
    if (r.status !== 0) throw new Error(`codesign --verify failed for ${f}:\n${r.out}`);
  }
}

/**
 * Signing identity for the Mac App Store flavours: Apple Distribution for --mas; for
 * --mas-local an Apple Development identity (MAS_LOCAL_IDENTITY). macOS will not start a
 * sandboxed app signed ad hoc (amfid rejects it and the process hangs before main).
 */
function masIdentity() {
  return MAS === 'store' ? process.env.MAS_APP_IDENTITY : process.env.MAS_LOCAL_IDENTITY;
}

/** A Mach-O that is run as a program (not a library or a Node addon). */
function isExecutableMachO(f) {
  return !/\.(so|dylib|node)$/.test(f) && (fs.statSync(f).mode & 0o111) !== 0 && !f.includes('.framework/');
}

/**
 * --mas / --mas-local: libraries get a plain signature; every executable the app launches
 * gets entitlements.mas-child.plist (sandbox + inherit, nothing else, as Apple requires).
 * No hardened runtime: the store does not require it, and the sandbox is the boundary.
 */
function stageSignMas() {
  const identity = masIdentity();
  log(`sign: Mac App Store ${MAS === 'store' ? 'with MAS_APP_IDENTITY' : 'layout with MAS_LOCAL_IDENTITY (local sandbox test)'}`);
  const child = path.join(ROOT, 'src-tauri', 'entitlements.mas-child.plist');
  const files = [];
  for (const dir of [path.join(STAGING, 'node'), path.join(STAGING, 'backend', 'node_modules'), path.join(STAGING, 'backend', 'bin'), SIDECAR_DIST]) {
    for (const f of walkFiles(dir)) if (isMachO(f)) files.push(f);
  }
  const exes = new Set(files.filter(isExecutableMachO));
  files.sort((a, b) => Number(exes.has(a)) - Number(exes.has(b)));
  // A secure timestamp only matters for what is uploaded; the local test skips the round trips.
  const base = ['--force', MAS === 'store' ? '--timestamp' : '--timestamp=none', '--sign', identity];
  for (const f of files) {
    const r = capture('codesign', exes.has(f) ? [...base, '--entitlements', child, f] : [...base, f]);
    if (r.status !== 0) throw new Error(`codesign failed for ${f}:\n${r.out}`);
  }
  console.log(`  signed ${files.length} Mach-O files, ${exes.size} of them executables with the sandbox-inherit entitlements:`);
  for (const f of exes) console.log(`    ${path.relative(ROOT, f)}`);
}

function sevenZip() {
  const candidates = [process.env.SEVEN_ZIP, '7z', 'C:\\Program Files\\7-Zip\\7z.exe', 'C:\\Program Files (x86)\\7-Zip\\7z.exe'].filter(Boolean);
  for (const c of candidates) if (capture(c, ['i']).status === 0) return c;
  throw new Error('7-Zip is required on Windows (install it or set SEVEN_ZIP).');
}

/** Architectures in a Mach-O file, in Node naming (lipo says x86_64/arm64). */
function machOArchs(file) {
  const r = capture('lipo', ['-archs', file]);
  if (r.status !== 0) throw new Error(`lipo -archs failed for ${file}:\n${r.out}`);
  return r.out.trim().split(/\s+/).map((a) => (a === 'x86_64' ? 'x64' : a));
}

/** The node that runs target-architecture JavaScript tools: this one, or the x64 one under Rosetta. */
function targetNode() {
  return CROSS ? CROSS.node : process.execPath;
}

function resourcesConfig() {
  // Map form: source -> path inside the bundle's resource dir.
  const rel = (p) => path.relative(path.join(ROOT, 'src-tauri'), p).split(path.sep).join('/');
  if (IS_WIN) {
    const sz = sevenZip();
    const out = path.join(STAGING, 'archives');
    rmrf(out);
    fs.mkdirSync(out, { recursive: true });
    const pack = (name, dir) => run(sz, ['a', '-t7z', '-mx=5', path.join(out, name), '*'], { cwd: dir });
    pack('sidecar.7z', SIDECAR_DIST);
    pack('node.7z', path.join(STAGING, 'node'));
    pack('backend.7z', path.join(STAGING, 'backend'));
    return Object.fromEntries(['sidecar.7z', 'node.7z', 'backend.7z'].map((n) => [rel(path.join(out, n)), n]));
  }
  const res = {
    [`${rel(path.join(STAGING, 'node'))}/`]: 'node/',
    [`${rel(path.join(STAGING, 'backend'))}/`]: 'backend/',
  };
  // Tauri copies resources by following symlinks. The PyInstaller onedir on
  // macOS relies on ~100 of them (about +500 MB if flattened), so there the
  // sidecar is copied in with `ditto` after the app is built (finishMacApp).
  if (!IS_MAC) res[`${rel(SIDECAR_DIST)}/`] = 'sidecar/';
  return res;
}

/**
 * notarytool credentials from the environment, or null when notarization is
 * not configured. Preferred: APPLE_NOTARY_PROFILE, a Keychain profile made once
 * with `xcrun notarytool store-credentials` (no secret in the environment).
 * Also accepted: APPLE_ID + APPLE_TEAM_ID + APPLE_PASSWORD (app-specific
 * password), the variables Tauri uses.
 */
function notaryArgs(identity) {
  const { APPLE_NOTARY_PROFILE: profile, APPLE_ID: appleId, APPLE_TEAM_ID: team, APPLE_PASSWORD: password } = process.env;
  let args = null;
  if (profile) args = ['--keychain-profile', profile];
  else if (appleId || team || password) {
    if (!(appleId && team && password)) throw new Error('Notarization needs all of APPLE_ID, APPLE_TEAM_ID and APPLE_PASSWORD (or APPLE_NOTARY_PROFILE).');
    args = ['--apple-id', appleId, '--team-id', team, '--password', password];
  }
  if (args && identity === '-') {
    throw new Error('Notarization needs a Developer ID: set APPLE_SIGNING_IDENTITY (e.g. "Developer ID Application: Name (TEAMID)").');
  }
  return args;
}

/** Submits a zip or dmg, waits for Apple's verdict, and fails with the log on rejection. */
function notarize(file, notary) {
  console.log(`  notarizing ${path.basename(file)} (usually a few minutes)`);
  // Not via run(): the argument list may hold an app-specific password.
  const r = capture('xcrun', ['notarytool', 'submit', file, ...notary, '--wait', '--output-format', 'json']);
  let res = {};
  try { res = JSON.parse(r.out.slice(r.out.indexOf('{'))); } catch (_) { /* reported below */ }
  if (r.status !== 0 || res.status !== 'Accepted') {
    let detail = '';
    if (res.id) detail = capture('xcrun', ['notarytool', 'log', res.id, ...notary]).out;
    throw new Error(`Notarization of ${path.basename(file)} failed (${res.status || `exit ${r.status}`}):\n${detail || r.out}`);
  }
  console.log(`  notarized: ${res.id}`);
}

/**
 * macOS: put the sidecar into the built .app (keeping symlinks), seal and sign
 * the bundle, verify it, then build the DMG. Tauri's own signing is not used
 * because the bundle changes after Tauri finishes.
 */
function finishMacApp(bundleDir) {
  if (MAS) return finishMasApp(bundleDir);
  const identity = process.env.APPLE_SIGNING_IDENTITY || '-';
  const app = path.join(bundleDir, 'macos', 'DunneLens.app');
  const sidecarDest = path.join(app, 'Contents', 'Resources', 'sidecar');
  rmrf(sidecarDest);
  run('ditto', [SIDECAR_DIST, sidecarDest]);
  const entitlements = path.join(ROOT, 'src-tauri', 'entitlements.plist');
  const ts = identity === '-' ? '--timestamp=none' : '--timestamp';
  // Nested code (node, sidecar, native addons) was signed in the sign stage;
  // this signs the main executable and seals Resources.
  run('codesign', ['--force', ts, '--options', 'runtime', '--entitlements', entitlements, '--sign', identity, app]);
  const v = capture('codesign', ['--verify', '--deep', '--strict', '--verbose=1', app]);
  if (v.status !== 0) throw new Error(`codesign --verify failed for ${app}:\n${v.out}`);
  console.log(`  ${v.out.trim().split('\n').pop()}`);
  const notary = notaryArgs(identity);
  if (notary) {
    // notarytool takes a zip/dmg/pkg, not a bare .app.
    const zip = path.join(STAGING, 'DunneLens-notarize.zip');
    rmrf(zip);
    run('ditto', ['-c', '-k', '--keepParent', app, zip]);
    notarize(zip, notary);
    rmrf(zip);
    run('xcrun', ['stapler', 'staple', app]);
  }

  const version = JSON.parse(fs.readFileSync(path.join(ROOT, 'src-tauri', 'tauri.conf.json'), 'utf8')).version;
  const arch = ARCH === 'arm64' ? 'aarch64' : ARCH;
  const dmgDir = path.join(bundleDir, 'dmg');
  const dmg = path.join(dmgDir, `DunneLens_${version}_${arch}.dmg`);
  const src = path.join(STAGING, 'dmg-root');
  rmrf(src);
  fs.mkdirSync(src, { recursive: true });
  run('ditto', [app, path.join(src, 'DunneLens.app')]);
  fs.symlinkSync('/Applications', path.join(src, 'Applications'));
  fs.mkdirSync(dmgDir, { recursive: true });
  rmrf(dmg);
  run('hdiutil', ['create', '-volname', 'DunneLens', '-srcfolder', src, '-ov', '-format', 'UDZO', dmg]);
  rmrf(src);
  if (identity !== '-') run('codesign', ['--force', '--timestamp', '--sign', identity, dmg]);
  if (notary) {
    notarize(dmg, notary);
    run('xcrun', ['stapler', 'staple', dmg]);
    const g = capture('spctl', ['--assess', '--type', 'open', '--context', 'context:primary-signature', '--verbose', dmg]);
    console.log(`  Gatekeeper: ${g.out.trim()}`);
  }
  console.log(`  app ${dirSizeMB(app)} MB, dmg ${(fs.statSync(dmg).size / 1024 / 1024).toFixed(1)} MB`);
  console.log(`  ${app}\n  ${dmg}`);
}

/** The Mac App Store profile's entitlements (application and team identifiers). */
function profileEntitlements(profile) {
  const r = capture('security', ['cms', '-D', '-i', profile]);
  if (r.status !== 0) throw new Error(`Cannot read the provisioning profile ${profile}:\n${r.out}`);
  const plist = r.out.slice(r.out.indexOf('<?xml'));
  // Only the Entitlements dict: the whole profile holds dates and data, which have no JSON form.
  const j = spawnSync('plutil', ['-extract', 'Entitlements', 'json', '-o', '-', '-'], { input: plist, encoding: 'utf8' });
  if (j.status !== 0) throw new Error(`Cannot parse the provisioning profile:\n${j.stderr}`);
  const ent = JSON.parse(j.stdout);
  const appId = ent['com.apple.application-identifier'];
  const team = ent['com.apple.developer.team-identifier'];
  if (!appId || !team || !appId.endsWith('.com.dunnecorp.dunnelens')) {
    throw new Error('MAS_PROVISION_PROFILE is not a Mac App Store profile for com.dunnecorp.dunnelens');
  }
  return { appId, team };
}

/**
 * --mas / --mas-local: sidecar in (keeping symlinks), unused torch build tools out, profile
 * embedded, the app signed with the sandbox entitlements; for --mas also the store .pkg.
 */
function finishMasApp(bundleDir) {
  const identity = masIdentity();
  const app = path.join(bundleDir, 'macos', 'DunneLens.app');
  const sidecarDest = path.join(app, 'Contents', 'Resources', 'sidecar');
  rmrf(sidecarDest);
  run('ditto', [SIDECAR_DIST, sidecarDest]);
  // protoc is a build tool shipped in the torch wheel; nothing runs it, and the store
  // rejects executables that carry no sandbox entitlements.
  for (const f of walkFiles(sidecarDest)) if (/\/torch\/bin\/protoc[^/]*$/.test(f)) fs.rmSync(f);

  let entitlements = path.join(ROOT, 'src-tauri', 'entitlements.mas.plist');
  if (MAS === 'store') {
    const profile = process.env.MAS_PROVISION_PROFILE;
    const { appId, team } = profileEntitlements(profile);
    fs.copyFileSync(profile, path.join(app, 'Contents', 'embedded.provisionprofile'));
    // The identifiers come from the profile into a staging copy, never into the repo.
    entitlements = path.join(STAGING, 'entitlements.mas.signed.plist');
    fs.copyFileSync(path.join(ROOT, 'src-tauri', 'entitlements.mas.plist'), entitlements);
    // capture(), not run(): run() echoes the command, and the team ID stays out of build logs.
    for (const [key, value] of [['com\\.apple\\.application-identifier', appId], ['com\\.apple\\.developer\\.team-identifier', team]]) {
      const r = capture('plutil', ['-insert', key, '-string', value, entitlements]);
      if (r.status !== 0) throw new Error(`plutil could not add ${key.replace(/\\/g, '')}:\n${r.out}`);
    }
  }
  const ts = MAS === 'store' ? '--timestamp' : '--timestamp=none';
  run('codesign', ['--force', ts, '--entitlements', entitlements, '--sign', identity, app]);
  if (MAS === 'store') rmrf(entitlements);
  const v = capture('codesign', ['--verify', '--deep', '--strict', '--verbose=1', app]);
  if (v.status !== 0) throw new Error(`codesign --verify failed for ${app}:\n${v.out}`);
  console.log(`  ${v.out.trim().split('\n').pop()}`);
  if (MAS === 'local') {
    console.log(`  sandboxed test app (Apple Development): ${app}`);
    return;
  }
  const version = JSON.parse(fs.readFileSync(path.join(ROOT, 'src-tauri', 'tauri.conf.json'), 'utf8')).version;
  const pkgDir = path.join(bundleDir, 'mas');
  const pkg = path.join(pkgDir, `DunneLens_${version}_${BUILD_NUMBER || version}_mas.pkg`);
  fs.mkdirSync(pkgDir, { recursive: true });
  rmrf(pkg);
  run('productbuild', ['--component', app, '/Applications', '--sign', process.env.MAS_INSTALLER_IDENTITY, pkg]);
  const c = capture('pkgutil', ['--check-signature', pkg]);
  if (c.status !== 0) throw new Error(`pkgutil --check-signature failed:\n${c.out}`);
  console.log(`  app ${dirSizeMB(app)} MB, pkg ${(fs.statSync(pkg).size / 1024 / 1024).toFixed(1)} MB`);
  console.log(`  ${pkg}\n  Upload it with Transporter.`);
}

/** Runs fn, then puts Cargo.toml and Cargo.lock back (the Tauri CLI rewrites Tauri's features to match the config). */
function withCargoManifestRestored(fn) {
  const files = ['Cargo.toml', 'Cargo.lock'].map((n) => path.join(ROOT, 'src-tauri', n));
  const saved = files.map((f) => fs.readFileSync(f));
  try {
    return fn();
  } finally {
    files.forEach((f, i) => { if (!fs.readFileSync(f).equals(saved[i])) fs.writeFileSync(f, saved[i]); });
  }
}

function stageBundle() {
  log('bundle: tauri build');
  const config = { bundle: { resources: resourcesConfig() } };
  if (BUILD_NUMBER) config.bundle.macOS = { bundleVersion: BUILD_NUMBER };
  const cfgFile = path.join(STAGING, 'tauri.resources.json');
  fs.writeFileSync(cfgFile, `${JSON.stringify(config, null, 2)}\n`);
  console.log(`  resources: ${JSON.stringify(config.bundle.resources)}`);
  const bundleDir = path.join(ROOT, 'src-tauri', 'target', ...(CROSS ? [CROSS.rustTarget] : []), 'release', 'bundle');
  // Tauri copies resources into an existing AppDir without removing what is no longer staged,
  // so a file pruned since the last build would still ship. Start the Linux bundles clean.
  if (!IS_MAC && !IS_WIN) for (const d of ['appimage', 'appimage_deb', 'deb']) rmrf(path.join(bundleDir, d));
  const tauri = path.join(ROOT, 'node_modules', '.bin', IS_WIN ? 'tauri.cmd' : 'tauri');
  const args = ['build', '--config', cfgFile];
  if (process.env.TAURI_VERBOSE === '1') args.push('--verbose'); // shows linuxdeploy/makensis output
  if (IS_MAC) args.push('--bundles', 'app'); // the DMG is built by finishMacApp
  if (CROSS) args.push('--target', CROSS.rustTarget);
  if (MAS) args.push('--config', path.join(ROOT, 'src-tauri', 'tauri.mas.conf.json'), '--features', 'mas');
  if (MAS) withCargoManifestRestored(() => run(tauri, args, { cwd: ROOT }));
  else run(tauri, args, { cwd: ROOT });
  if (IS_MAC) finishMacApp(bundleDir);
  else if (fs.existsSync(bundleDir)) console.log(`  output: ${bundleDir}`);
}

// ── main ─────────────────────────────────────────────────────────────────────
/** --arch x64 on an Apple silicon Mac: check the x64 tools and switch to the *-x64 folders. */
function setUpCross(arch) {
  if (!(IS_MAC && arch === 'x64' && process.arch === 'arm64')) {
    throw new Error(`--arch ${arch} is only supported as x64 on an Apple silicon Mac (this is ${process.platform}-${process.arch})`);
  }
  if (MAS) throw new Error('--arch x64 is for the Developer ID build; the Mac App Store build is arm64 only');
  const node = process.env.DUNNELENS_NODE_X64;
  if (!node || !path.isAbsolute(node) || !fs.existsSync(node)) {
    throw new Error('--arch x64 needs DUNNELENS_NODE_X64: the absolute path of an x86_64 node binary (nodejs.org darwin-x64, the .nvmrc version)');
  }
  if (!machOArchs(node).includes('x64')) throw new Error(`${node} is not an x86_64 binary`);
  const r = capture(node, ['-p', 'process.arch']);
  if (r.status !== 0 || r.out.trim() !== 'x64') throw new Error(`${node} does not run as x64 (is Rosetta installed? softwareupdate --install-rosetta):\n${r.out}`);
  const npmCli = path.join(path.dirname(node), '..', 'lib', 'node_modules', 'npm', 'bin', 'npm-cli.js');
  if (!fs.existsSync(npmCli)) throw new Error(`npm not found next to ${node} (${npmCli})`);
  if (!process.env.DUNNELENS_SIDECAR_VENV) throw new Error('--arch x64 needs DUNNELENS_SIDECAR_VENV: a venv with requirements/intel-mac.txt and build.txt');
  ARCH = 'x64';
  CROSS = { node, npmCli, rustTarget: 'x86_64-apple-darwin' };
  STAGING = path.join(ROOT, 'build', 'staging-x64');
  SIDECAR_ROOT = path.join(ROOT, 'dist-sidecar-x64');
  SIDECAR_DIST = path.join(SIDECAR_ROOT, 'dunnelens-sidecar');
  SIDECAR_WORK = path.join(ROOT, 'build-sidecar-x64');
  log(`cross build: x64 (node ${node}, venv ${process.env.DUNNELENS_SIDECAR_VENV})`);
}

const RUNNERS = { sidecar: stageSidecar, backend: stageBackend, notebook: stageNotebook, node: stageNode, verify: stageVerify, sign: stageSign, bundle: stageBundle };

function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    console.log(fs.readFileSync(fileURLToPath(import.meta.url), 'utf8').split('*/')[0]);
    return;
  }
  const started = Date.now();
  const willRun = (stage) => !((opts.only && !opts.only.has(stage)) || opts.skip.has(stage));
  MAS = opts.mas;
  BUILD_NUMBER = opts.buildNumber;
  if (MAS && !IS_MAC) throw new Error('--mas and --mas-local are macOS only');
  if (opts.arch && opts.arch !== process.arch) setUpCross(opts.arch);
  if (MAS && opts.only?.has('bundle') && !opts.only.has('sign')) {
    throw new Error('A Mac App Store bundle needs the sign stage too (nested code must carry the sandbox entitlements)');
  }
  // Fail on bad signing/notary settings now, not after a 20-minute build.
  if (MAS === 'store') {
    for (const k of ['MAS_APP_IDENTITY', 'MAS_INSTALLER_IDENTITY', 'MAS_PROVISION_PROFILE']) {
      if (!process.env[k]) throw new Error(`--mas needs ${k}`);
    }
    profileEntitlements(process.env.MAS_PROVISION_PROFILE);
  } else if (MAS === 'local' && !process.env.MAS_LOCAL_IDENTITY) {
    throw new Error('--mas-local needs MAS_LOCAL_IDENTITY (an "Apple Development: …" identity; ad-hoc sandboxed apps do not start)');
  } else if (IS_MAC && willRun('bundle') && !MAS) notaryArgs(process.env.APPLE_SIGNING_IDENTITY || '-');
  for (const stage of STAGES) {
    if ((opts.only && !opts.only.has(stage)) || opts.skip.has(stage)) continue;
    RUNNERS[stage]();
  }
  log(`done in ${((Date.now() - started) / 60000).toFixed(1)} min`);
}

try {
  main();
} catch (err) {
  console.error(`\n[build] FAILED: ${err.message}`);
  process.exit(1);
}
