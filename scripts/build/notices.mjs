#!/usr/bin/env node
/**
 * The third-party notices of DunneLens: every package that ships in an installer, its version
 * and its licence.
 *
 *   node scripts/build/notices.mjs          # rewrites THIRD_PARTY_NOTICES.md (the list, no texts)
 *
 * The release build calls writeFullNotices() instead: the list for that platform with the full
 * licence texts, shipped beside the backend. It is made from what is really bundled: the npm
 * packages by lockfile (without dev), the Rust crates by `cargo metadata`, and the Python
 * packages by walking the requirements of the sidecar inside its own venv.
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const IS_WIN = process.platform === 'win32';
const LICENSE_FILE = /^(licen[cs]e|copying|notice|copyright|unlicense|ofl)/i;

function capture(cmd, args, opts = {}) {
  const r = spawnSync(cmd, args, { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, ...opts });
  if (r.error) throw r.error;
  if (r.status !== 0) throw new Error(`${cmd} ${args[0]} failed (${r.status}):\n${r.stderr}`);
  return r.stdout;
}

/** The licence files at the top of a package folder. */
function textsIn(dir) {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true })
    .filter((e) => e.isFile() && LICENSE_FILE.test(e.name) && !/\.(js|ts|json|rs|py)$/.test(e.name))
    .map((e) => fs.readFileSync(path.join(dir, e.name), 'utf8'));
}

function npmPackages(lockDir, modulesDir = lockDir) {
  const lock = JSON.parse(fs.readFileSync(path.join(lockDir, 'package-lock.json'), 'utf8'));
  const out = [];
  for (const [key, entry] of Object.entries(lock.packages)) {
    if (!key || entry.dev || entry.devOptional) continue;
    if (key.includes('@napi-rs/canvas')) continue; // removed by build.mjs, pruneBackendModules
    const dir = path.join(modulesDir, key);
    // Not installed (another platform's optional package) or removed by the build.
    if (!fs.existsSync(path.join(dir, 'package.json'))) continue;
    const pkg = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
    const license = typeof pkg.license === 'string' ? pkg.license : pkg.license?.type || (pkg.licenses || []).map((l) => l.type).join(' OR ');
    out.push({ name: pkg.name, version: pkg.version, license: license || entry.license || '', texts: textsIn(dir) });
  }
  return out;
}

function cargoPackages(crateDir, target) {
  const meta = JSON.parse(capture('cargo', ['metadata', '--format-version', '1', '--locked', '--filter-platform', target], { cwd: crateDir }));
  const byId = new Map(meta.packages.map((p) => [p.id, p]));
  const nodes = new Map(meta.resolve.nodes.map((n) => [n.id, n]));
  const seen = new Set();
  const queue = [meta.resolve.root];
  while (queue.length) {
    const id = queue.pop();
    if (seen.has(id)) continue;
    seen.add(id);
    // Only what is linked into the program: not the build scripts' and the tests' crates.
    for (const d of nodes.get(id).deps) if (d.dep_kinds.some((k) => k.kind === null)) queue.push(d.pkg);
  }
  seen.delete(meta.resolve.root);
  return [...seen].map((id) => byId.get(id)).map((p) => ({
    name: p.name, version: p.version, license: p.license || '', texts: textsIn(path.dirname(p.manifest_path)),
  }));
}

const PYTHON_LIST = String.raw`
import importlib.metadata as m, json, os, re, sys, sysconfig
from packaging.requirements import Requirement
norm = lambda s: re.sub(r'[-_.]+', '-', s).lower()
def wanted(path):
    for line in open(path, encoding='utf-8'):
        line = line.split(' #')[0].strip()
        if line.startswith('-r '):
            yield from wanted(os.path.join(os.path.dirname(path), line[3:].strip()))
        elif line and not line.startswith(('#', '-')):
            yield line
queue = [(Requirement(l).name, tuple(Requirement(l).extras)) for l in wanted(sys.argv[1])]
seen, out = set(), []
while queue:
    name, extras = queue.pop()
    if (norm(name), extras) in seen: continue
    seen.add((norm(name), extras))
    try: d = m.distribution(name)
    except m.PackageNotFoundError: continue
    for r in d.requires or []:
        r = Requirement(r)
        if r.marker is None or any(r.marker.evaluate({'extra': e}) for e in (extras or ('',))): queue.append((r.name, tuple(r.extras)))
    if any(norm(o['name']) == norm(name) for o in out): continue
    md = d.metadata
    lic = md.get('License-Expression') or '; '.join(c.split('::')[-1].strip() for c in md.get_all('Classifier') or [] if c.startswith('License ::') and c.count('::') > 1) or (md.get('License') or '').strip().split('\n')[0][:80]
    texts = []
    for f in d.files or []:
        if '.dist-info' in str(f) and re.match(r'(licen[cs]e|copying|notice|copyright|authors)', f.name, re.I):
            try: texts.append(f.locate().read_text(encoding='utf-8', errors='replace'))
            except OSError: pass
    out.append({'name': md['Name'], 'version': d.version, 'license': lic, 'texts': texts})
lib = sysconfig.get_path('stdlib')
psf = [p for p in (os.path.join(lib, 'LICENSE.txt'), os.path.join(sys.base_prefix, 'LICENSE.txt'), os.path.join(sys.base_prefix, 'LICENSE')) if os.path.exists(p)]
out.append({'name': 'Python', 'version': sys.version.split()[0], 'license': 'PSF-2.0', 'texts': [open(p, encoding='utf-8', errors='replace').read() for p in psf[:1]]})
json.dump(out, sys.stdout)
`;

function pythonPackages(venv, requirements, archPrefix = []) {
  const python = path.join(venv, IS_WIN ? 'Scripts' : 'bin', IS_WIN ? 'python.exe' : 'python');
  const [cmd, ...pre] = [...archPrefix, python];
  return JSON.parse(capture(cmd, [...pre, '-c', PYTHON_LIST, requirements], { env: { ...process.env, PYTHONIOENCODING: 'utf-8' } }));
}

/** What the lists above cannot see, or say too little about. */
const LICENSE_FIXES = {
  addict: 'MIT',
  'espeakng-loader': 'MIT; it carries the eSpeak NG library and data, GPL-3.0-or-later',
  'phonemizer-fork': 'GPL-3.0-or-later',
  num2words: 'LGPL-2.1-or-later',
  pymupdf: 'AGPL-3.0-only (or a commercial licence from Artifex)',
  isodate: 'BSD-3-Clause',
  numpy: 'BSD-3-Clause',
  scipy: 'BSD-3-Clause',
};
const EXTRA = [
  { name: 'pdfmath', version: '0.1.0', license: 'MIT', texts: () => textsIn(path.join(ROOT, 'sidecars', 'python', 'pdfmath')) },
  { name: 'Manrope and Montserrat (fonts)', version: '', license: 'OFL-1.1', texts: () => textsIn(path.join(ROOT, 'frontend', 'src', 'assets', 'fonts')) },
];

function nodeRuntime(nodeBin) {
  const version = capture(nodeBin, ['-p', 'process.versions.node']).trim();
  const real = fs.realpathSync(nodeBin);
  const file = [path.dirname(real), path.join(path.dirname(real), '..')].map((d) => path.join(d, 'LICENSE')).find((f) => fs.existsSync(f));
  return { name: 'Node.js', version, license: 'MIT, and the licences of the libraries it contains', texts: file ? [fs.readFileSync(file, 'utf8')] : [], textUrl: `https://github.com/nodejs/node/blob/v${version}/LICENSE` };
}

export function collect({ venv, requirements, target, nodeBin = process.execPath, backendModules = ROOT, archPrefix = [] }) {
  const sections = [
    ['Interface (npm)', npmPackages(path.join(ROOT, 'frontend'))],
    ['Library service (npm)', [...npmPackages(ROOT, backendModules), nodeRuntime(nodeBin)]],
    ['Desktop shell and DunneNote exporter (Rust)', [...cargoPackages(path.join(ROOT, 'src-tauri'), target), ...cargoPackages(path.join(ROOT, 'tools', 'dunnenote-export'), target)]],
    ['Model helper (Python)', pythonPackages(venv, requirements, archPrefix)],
    ['Also included', EXTRA.map((e) => ({ ...e, texts: e.texts() }))],
  ];
  return sections.map(([title, list]) => {
    const unique = new Map(list.map((p) => [`${p.name}@${p.version}`, { ...p, license: LICENSE_FIXES[p.name.toLowerCase()] || p.license }]));
    return [title, [...unique.values()].sort((a, b) => (a.name.toLowerCase() < b.name.toLowerCase() ? -1 : 1))];
  });
}

const INTRO = 'DunneLens is AGPL-3.0-only (LICENSE) and a modified version of an earlier project (NOTICE.md). '
  + 'Its installers also contain the packages below, each under its own licence. The models are not in the '
  + 'installers: DunneLens downloads them from Hugging Face on first launch. BGE-M3 (BAAI/bge-m3) is under the MIT '
  + 'licence; BGE Reranker v2 (BAAI/bge-reranker-v2-m3) and Kokoro-82M (hexgrad/Kokoro-82M), also in the ONNX '
  + 'versions used on Intel Macs (onnx-community), are under Apache-2.0. The PP-OCRv4 text recognition models '
  + '(PaddleOCR, Apache-2.0) are inside the rapidocr-onnxruntime package.';

export function writeFullNotices(file, options) {
  const sections = collect(options);
  const out = ['THIRD-PARTY NOTICES OF DUNNELENS', '', INTRO, ''];
  const texts = new Map(); // text -> packages
  const missing = [];
  for (const [title, list] of sections) {
    out.push('', title.toUpperCase(), '');
    for (const p of list) {
      out.push(`${p.name} ${p.version}: ${p.license || 'see its own notice'}`.trim());
      if (!p.texts.length) missing.push(`${p.name} ${p.version}: ${p.license}${p.textUrl ? `, ${p.textUrl}` : ''}`);
      for (const t of p.texts) {
        const key = t.replace(/\r\n/g, '\n').trim();
        texts.set(key, [...(texts.get(key) || []), `${p.name} ${p.version}`]);
      }
    }
  }
  if (missing.length) out.push('', 'PACKAGES THAT COME WITHOUT A LICENCE FILE', '', 'The licence each one names is given here; its standard text is at https://spdx.org/licenses/.', '', ...missing);
  out.push('', 'LICENCE TEXTS');
  for (const [text, users] of texts) out.push('', '='.repeat(80), users.join(', '), '='.repeat(80), '', text);
  fs.writeFileSync(file, `${out.join('\n')}\n`);
  return { packages: sections.reduce((n, [, l]) => n + l.length, 0), texts: texts.size, missing };
}

function writeList() {
  const target = capture('rustc', ['-vV']).match(/^host: (.+)$/m)[1];
  const venv = process.env.DUNNELENS_SIDECAR_VENV || path.join(ROOT, 'sidecars', 'python', '.venv');
  const req = { darwin: 'macos.txt', win32: 'cuda.txt' }[process.platform] || 'cpu.txt';
  const sections = collect({ venv, requirements: path.join(ROOT, 'sidecars', 'python', 'requirements', req), target });
  const cell = (s) => String(s).replace(/\|/g, '\\|');
  const out = ['# Third-party notices', '', INTRO, '',
    'This list was made on macOS with `node scripts/build/notices.mjs`. Windows and Linux bundle a few other packages '
    + '(WebView2 or WebKitGTK bindings in place of the macOS ones, and on Windows the NVIDIA CUDA libraries inside PyTorch, under '
    + 'the NVIDIA CUDA Toolkit licence). **Every installer carries the exact list for its platform with the full licence '
    + 'texts**: `THIRD_PARTY_NOTICES.txt` in its `backend` folder.', ''];
  for (const [title, list] of sections) {
    out.push(`## ${title}`, '', '| Package | Version | Licence |', '| :--- | :--- | :--- |');
    for (const p of list) out.push(`| ${cell(p.name)} | ${cell(p.version)} | ${cell(p.license || 'see its own notice')} |`);
    out.push('');
  }
  fs.writeFileSync(path.join(ROOT, 'THIRD_PARTY_NOTICES.md'), `${out.join('\n').trimEnd()}\n`);
  console.log(`THIRD_PARTY_NOTICES.md: ${sections.map(([t, l]) => `${t} ${l.length}`).join(', ')}`);
  const unknown = sections.flatMap(([, l]) => l).filter((p) => !p.license || /unknown/i.test(p.license));
  if (unknown.length) console.log(`Without a licence name: ${unknown.map((p) => p.name).join(', ')}`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) writeList();
