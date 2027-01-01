#!/usr/bin/env node
/**
 * Renders every DunneLens icon file from the generator (build-icon-svg.mjs).
 *
 *   node tools/icon/render-icons.mjs            write the files, sync the mobile projects
 *   node tools/icon/render-icons.mjs --check    fail if any committed file is not this render
 *   ... --export <dir>                          also write the master, rendered/ and a preview
 *                                               there (default: ../dunnecorp-standards/app-icons/dunnelens
 *                                               when that folder exists)
 *
 * Needs rsvg-convert (brew install librsvg), sharp (a dev dependency) and the Baskerville font
 * (bundled with macOS). Guards, as dunnecorp-standards icons.md section 5.1 asks:
 *   - every font the SVGs name resolves to itself (rsvg-convert silently substitutes another);
 *   - the font guard checked at least one font;
 *   - each PNG's pixel size matches what it was rendered for;
 *   - the iOS light icon has no alpha channel;
 *   - --check compares every installed file byte for byte with this run's render.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import { buildIcons } from './build-icon-svg.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const args = process.argv.slice(2);
const CHECK = args.includes('--check');
const exportIdx = args.indexOf('--export');
const DEFAULT_EXPORT = path.resolve(ROOT, '..', 'dunnecorp-standards', 'app-icons', 'dunnelens');
const EXPORT = exportIdx >= 0 ? path.resolve(args[exportIdx + 1]) : (fs.existsSync(DEFAULT_EXPORT) ? DEFAULT_EXPORT : null);

const fail = (msg) => { console.error(`render-icons: ${msg}`); process.exit(1); };

const svgs = buildIcons();

// --- Font guard -------------------------------------------------------------------------
const families = new Set();
for (const svg of Object.values(svgs)) {
  for (const m of svg.matchAll(/font-family="([^"]+)"/g)) families.add(m[1].split(',')[0].trim().replace(/^'|'$/g, ''));
}
if (families.size === 0) fail('the font guard found no fonts to check, so it would check nothing');
for (const fam of families) {
  const got = execFileSync('fc-match', ['-f', '%{family[0]}', fam], { encoding: 'utf8' }).trim();
  if (got !== fam) fail(`font "${fam}" resolves to "${got}"; rsvg-convert would draw the text in the wrong face`);
}

// --- Render into a temporary tree ---------------------------------------------------------
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'dunnelens-icons-'));
const out = {}; // repo-relative path -> absolute temp path
const svgDir = path.join(TMP, 'svg');
fs.mkdirSync(svgDir);
for (const [name, svg] of Object.entries(svgs)) fs.writeFileSync(path.join(svgDir, `${name}.svg`), svg);

function target(rel) {
  const abs = path.join(TMP, 'out', rel);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  out[rel] = abs;
  return abs;
}

// tauri icon writes the .icns chunks in hash-map order, so the bytes differ from run to run.
// Sorting the chunks by type makes the file reproducible; macOS reads them in any order.
function sortIcns(file) {
  const d = fs.readFileSync(file);
  if (d.toString('latin1', 0, 4) !== 'icns') fail(`${file} is not an .icns file`);
  const chunks = [];
  for (let i = 8; i < d.length;) {
    const n = d.readUInt32BE(i + 4);
    if (n < 8) fail(`${file} has a malformed chunk`);
    chunks.push(d.subarray(i, i + n));
    i += n;
  }
  chunks.sort((a, b) => a.toString('latin1', 0, 4).localeCompare(b.toString('latin1', 0, 4)));
  fs.writeFileSync(file, Buffer.concat([d.subarray(0, 8), ...chunks]));
}

async function render(name, size, rel, post) {
  const raw = path.join(TMP, `${name}-${size}.png`);
  if (!fs.existsSync(raw)) execFileSync('rsvg-convert', ['-w', String(size), '-h', String(size), path.join(svgDir, `${name}.svg`), '-o', raw]);
  const dest = target(rel);
  let img = sharp(raw);
  if (post) img = post(img);
  await img.png({ compressionLevel: 9 }).toFile(dest);
  const meta = await sharp(dest).metadata();
  if (meta.width !== size || meta.height !== size) fail(`${rel} is ${meta.width}x${meta.height}, not ${size}`);
  return dest;
}

try {
  // Desktop: the master, its 1024 px raster, and Tauri's desktop set (macOS, Windows, Linux).
  fs.copyFileSync(path.join(svgDir, 'desktop.svg'), target('assets/app-icon.svg'));
  const master1024 = await render('desktop', 1024, 'assets/app-icon-1024.png');
  const tauriDir = path.join(TMP, 'tauri');
  execFileSync('npx', ['tauri', 'icon', master1024, '-o', tauriDir], { cwd: ROOT, stdio: 'ignore' });
  sortIcns(path.join(tauriDir, 'icon.icns'));
  for (const f of fs.readdirSync(tauriDir)) {
    if (fs.statSync(path.join(tauriDir, f)).isFile()) fs.copyFileSync(path.join(tauriDir, f), target(`src-tauri/icons/${f}`));
  }

  // Web: favicons, the splash's SVG, and a 180 px apple-touch-icon (iOS rounds it itself).
  fs.copyFileSync(path.join(tauriDir, '32x32.png'), target('frontend/public/favicon-32.png'));
  fs.copyFileSync(path.join(tauriDir, 'icon.ico'), target('frontend/public/favicon.ico'));
  fs.copyFileSync(path.join(svgDir, 'desktop.svg'), target('frontend/public/app-icon.svg'));
  await render('iosLight', 180, 'frontend/public/apple-touch-icon.png', (i) => i.removeAlpha());

  // iOS: one 1024 px icon per appearance (iOS 17+ builds the sizes itself).
  const IOS = 'src-tauri/icons/ios/AppIcon.appiconset';
  const light = await render('iosLight', 1024, `${IOS}/AppIcon-1024.png`, (i) => i.removeAlpha());
  if ((await sharp(light).metadata()).hasAlpha) fail('the iOS icon must not have an alpha channel');
  await render('iosDark', 1024, `${IOS}/AppIcon-1024-dark.png`);
  await render('iosDark', 1024, `${IOS}/AppIcon-1024-tinted.png`, (i) => i.grayscale());
  fs.writeFileSync(target(`${IOS}/Contents.json`), `${JSON.stringify({
    images: [
      { filename: 'AppIcon-1024.png', idiom: 'universal', platform: 'ios', size: '1024x1024' },
      { appearances: [{ appearance: 'luminosity', value: 'dark' }], filename: 'AppIcon-1024-dark.png', idiom: 'universal', platform: 'ios', size: '1024x1024' },
      { appearances: [{ appearance: 'luminosity', value: 'tinted' }], filename: 'AppIcon-1024-tinted.png', idiom: 'universal', platform: 'ios', size: '1024x1024' },
    ],
    info: { author: 'xcode', version: 1 },
  }, null, 2)}\n`);

  // Android: adaptive layers (108 dp) and the legacy launcher PNGs (48 dp), per density.
  const AND = 'src-tauri/icons/android';
  const DENSITIES = { mdpi: 1, hdpi: 1.5, xhdpi: 2, xxhdpi: 3, xxxhdpi: 4 };
  for (const [d, k] of Object.entries(DENSITIES)) {
    const dir = `${AND}/mipmap-${d}`;
    await render('androidBack', 108 * k, `${dir}/ic_launcher_background.png`, (i) => i.removeAlpha());
    await render('androidFore', 108 * k, `${dir}/ic_launcher_foreground.png`);
    await render('androidMono', 108 * k, `${dir}/ic_launcher_monochrome.png`);
    await render('desktop', 48 * k, `${dir}/ic_launcher.png`);
    await render('round', 48 * k, `${dir}/ic_launcher_round.png`);
  }
  const adaptive = `<?xml version="1.0" encoding="utf-8"?>
<!-- Generated by tools/icon/render-icons.mjs. -->
<adaptive-icon xmlns:android="http://schemas.android.com/apk/res/android">
  <background android:drawable="@mipmap/ic_launcher_background"/>
  <foreground android:drawable="@mipmap/ic_launcher_foreground"/>
  <monochrome android:drawable="@mipmap/ic_launcher_monochrome"/>
</adaptive-icon>
`;
  fs.writeFileSync(target(`${AND}/mipmap-anydpi-v26/ic_launcher.xml`), adaptive);
  fs.writeFileSync(target(`${AND}/mipmap-anydpi-v26/ic_launcher_round.xml`), adaptive);

  // --- Check or write ----------------------------------------------------------------------
  const MANAGED = ['src-tauri/icons/ios', 'src-tauri/icons/android'];
  const listed = (dir) => (fs.existsSync(path.join(ROOT, dir))
    ? fs.readdirSync(path.join(ROOT, dir), { recursive: true }).map((f) => path.join(dir, f)).filter((f) => fs.statSync(path.join(ROOT, f)).isFile())
    : []);

  if (CHECK) {
    const bad = [];
    for (const [rel, abs] of Object.entries(out)) {
      const mine = path.join(ROOT, rel);
      if (!fs.existsSync(mine) || !fs.readFileSync(mine).equals(fs.readFileSync(abs))) bad.push(rel);
    }
    for (const dir of MANAGED) for (const rel of listed(dir)) if (!out[rel]) bad.push(`${rel} (not rendered by this script)`);
    if (EXPORT) {
      const master = path.join(EXPORT, 'dunnelens-icon.svg');
      if (!fs.existsSync(master) || !fs.readFileSync(master).equals(fs.readFileSync(out['assets/app-icon.svg']))) bad.push(`${master} (the standards master)`);
    }
    if (bad.length) fail(`not the current render:\n  ${bad.join('\n  ')}\nRun tools/icon/render-icons.sh to regenerate.`);
    console.log(`render-icons: ${Object.keys(out).length} files match the current render.`);
  } else {
    for (const dir of MANAGED) fs.rmSync(path.join(ROOT, dir), { recursive: true, force: true });
    for (const [rel, abs] of Object.entries(out)) {
      fs.mkdirSync(path.dirname(path.join(ROOT, rel)), { recursive: true });
      fs.copyFileSync(abs, path.join(ROOT, rel));
    }
    console.log(`render-icons: wrote ${Object.keys(out).length} files.`);

    // The generated mobile projects (gitignored) copy icons only when first created.
    const appIcon = path.join(ROOT, 'src-tauri/gen/apple/Assets.xcassets/AppIcon.appiconset');
    if (fs.existsSync(path.dirname(appIcon))) {
      fs.rmSync(appIcon, { recursive: true, force: true });
      fs.cpSync(path.join(ROOT, 'src-tauri/icons/ios/AppIcon.appiconset'), appIcon, { recursive: true });
      console.log('render-icons: synced src-tauri/gen/apple');
    }
    const res = path.join(ROOT, 'src-tauri/gen/android/app/src/main/res');
    if (fs.existsSync(res)) {
      for (const f of fs.readdirSync(path.join(ROOT, AND))) fs.cpSync(path.join(ROOT, AND, f), path.join(res, f), { recursive: true });
      // Tauri's template colour (white) and its round icon reference are not ours.
      fs.rmSync(path.join(res, 'values', 'ic_launcher_background.xml'), { force: true });
      console.log('render-icons: synced src-tauri/gen/android');
    }

    if (EXPORT) {
      fs.mkdirSync(path.join(EXPORT, 'rendered'), { recursive: true });
      fs.copyFileSync(out['assets/app-icon.svg'], path.join(EXPORT, 'dunnelens-icon.svg'));
      fs.copyFileSync(out['assets/app-icon-1024.png'], path.join(EXPORT, 'dunnelens-1024.png'));
      for (const name of Object.keys(svgs)) {
        if (name !== 'desktop') fs.copyFileSync(path.join(svgDir, `${name}.svg`), path.join(EXPORT, 'rendered', `${name}.svg`));
      }
      for (const rel of ['src-tauri/icons/icon.icns', 'src-tauri/icons/icon.ico',
        'src-tauri/icons/ios/AppIcon.appiconset/AppIcon-1024.png', 'src-tauri/icons/ios/AppIcon.appiconset/AppIcon-1024-dark.png',
        'src-tauri/icons/ios/AppIcon.appiconset/AppIcon-1024-tinted.png',
        'src-tauri/icons/android/mipmap-xxxhdpi/ic_launcher_foreground.png', 'src-tauri/icons/android/mipmap-xxxhdpi/ic_launcher_background.png',
        'src-tauri/icons/android/mipmap-xxxhdpi/ic_launcher_monochrome.png']) {
        fs.copyFileSync(out[rel], path.join(EXPORT, 'rendered', path.basename(path.dirname(rel)) === 'mipmap-xxxhdpi' ? `android-${path.basename(rel)}` : path.basename(rel)));
      }
      console.log(`render-icons: exported to ${path.relative(ROOT, EXPORT)}`);
    }
  }
} finally {
  fs.rmSync(TMP, { recursive: true, force: true });
}
