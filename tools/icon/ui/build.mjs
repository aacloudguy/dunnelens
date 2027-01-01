#!/usr/bin/env node
/**
 * Builds the interface icons (shapes.mjs) into committed SVG files, one per icon and look:
 *   frontend/src/components/ui/icons/modelled/<look>/<Name>.svg
 * plus, beside that folder, modelled.generated.css (which files belong to each icon) and
 * glyphs.generated.ts (the modelled names, and the flat marks as path data).
 *
 *   node tools/icon/ui/build.mjs                 write the files
 *   node tools/icon/ui/build.mjs --check         fail if a committed file is not this render
 *   node tools/icon/ui/build.mjs --sheet <png>   also draw the legibility sheet
 *
 * Every run measures each icon at 16, 24 and 32 px and fails below the bars:
 *   edge    median contrast of the icon's outermost pixels against each ground it sits on, 3:1
 *   twin    mean colour difference (CIE76) from the nearest other icon at 24 px, over the pixels either one covers
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import { ICONS, MARKS } from './shapes.mjs';
import { LOOKS, SMALL_CSS, SMALL_PX, paint } from './paint.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const OUT = path.join(ROOT, 'frontend/src/components/ui/icons/modelled');
const SIZES = [16, 24, 32];
const EDGE_BAR = 3;
const TWIN_BAR = 12;
const args = process.argv.slice(2);
const CHECK = args.includes('--check');
const SHEET = args.includes('--sheet') ? args[args.indexOf('--sheet') + 1] : null;
if (args.includes('--sheet') && !SHEET) throw new Error('--sheet needs a file name');

// Grounds from styles/tokens.css, read rather than copied so a token change is measured.
const css = fs.readFileSync(path.join(ROOT, 'frontend/src/styles/tokens.css'), 'utf8');
function token(theme, name) {
  const start = css.indexOf(`[data-theme='${theme}'] {`);
  const m = start >= 0 && css.slice(start, css.indexOf('}', start)).match(new RegExp(`--${name}: (\\d+) (\\d+) (\\d+);`));
  if (!m) throw new Error(`tokens.css: no --${name} for ${theme}`);
  return m.slice(1).map(Number);
}
// Main buttons are not here: icons.css paints the icon in the label's colour on them, which check-contrast.mjs measures.
const GROUNDS = {
  day: { page: token('day', 'bg'), selected: token('day', 'select-wash'), sepia: token('sepia', 'bg') },
  night: { page: token('night', 'bg'), selected: token('night', 'select-wash'), band: token('day', 'chrome') },
  'day-hc': { page: [255, 255, 255], sepia: token('sepia', 'surface') },
  'night-hc': { page: token('night', 'bg') },
};

const lin = (v) => { const x = v / 255; return x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4; };
const lum = (c) => 0.2126 * lin(c[0]) + 0.7152 * lin(c[1]) + 0.0722 * lin(c[2]);
const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
const lab = (c) => {
  const [r, g, b] = c.map(lin);
  const f = (t) => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);
  const X = f((0.4124 * r + 0.3576 * g + 0.1805 * b) / 0.9505), Y = f(0.2126 * r + 0.7152 * g + 0.0722 * b), Z = f((0.0193 * r + 0.1192 * g + 0.9505 * b) / 1.089);
  return [116 * Y - 16, 500 * (X - Y), 200 * (Y - Z)];
};
const median = (xs) => { const s = [...xs].sort((a, b) => a - b); return s[Math.floor(s.length / 2)]; };

/** The icon as the app shows it at this size. */
const atSize = (svg, size) => svg.replace(/<style>.*?<\/style>/, size <= SMALL_PX ? `<style>${SMALL_CSS}</style>` : '');

async function raster(svg, size) {
  const { data, info } = await sharp(Buffer.from(atSize(svg, size)), { density: (72 * size) / 24 }).resize(size, size).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  if (info.width !== size || info.channels !== 4) throw new Error('unexpected raster shape');
  return data;
}
const over = (data, i, g) => [0, 1, 2].map((k) => (data[i * 4 + k] * data[i * 4 + 3]) / 255 + g[k] * (1 - data[i * 4 + 3] / 255));

function edgeContrast(data, size, ground) {
  // Half coverage separates the drawing from its soft shadow (30% by day, 55% at night).
  const solid = (x, y) => x >= 0 && y >= 0 && x < size && y < size && data[(y * size + x) * 4 + 3] >= 150;
  const vals = [];
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    if (solid(x, y) && !(solid(x - 1, y) && solid(x + 1, y) && solid(x, y - 1) && solid(x, y + 1))) vals.push(ratio(over(data, y * size + x, ground), ground));
  }
  if (!vals.length) throw new Error('nothing drawn');
  return median(vals);
}
/** Lab colour and coverage of every pixel, worked out once per icon so comparing all pairs stays quick. */
function labs(data, ground) {
  const px = [];
  for (let i = 0; i < data.length / 4; i++) px.push({ seen: data[i * 4 + 3] >= 40, c: lab(over(data, i, ground)) });
  return px;
}
function difference(a, b) {
  let sum = 0, n = 0;
  for (let i = 0; i < a.length; i++) {
    if (!a[i].seen && !b[i].seen) continue;
    const p = a[i].c, q = b[i].c;
    sum += Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]); n++;
  }
  return sum / n;
}

const names = Object.keys(ICONS);
const svgs = Object.fromEntries(LOOKS.map((look) => [look, Object.fromEntries(names.map((n) => [n, paint(n, ICONS[n], look)]))]));
const problems = [];

const t0 = performance.now();
const lap = (what) => { if (process.env.TIMING) console.error(`${what}: ${Math.round(performance.now() - t0)} ms`); };

// --- Files ---
const wanted = new Map(LOOKS.flatMap((look) => names.map((n) => [path.join(OUT, look, `${n}.svg`), svgs[look][n]])));
const twice = Object.keys(MARKS).filter((n) => ICONS[n]);
if (twice.length) throw new Error(`both an icon and a mark: ${twice}`);
const NOTE = 'Generated by tools/icon/ui/build.mjs from shapes.mjs. Do not edit.';
wanted.set(path.join(OUT, '..', 'modelled.generated.css'), `/* ${NOTE} */\n${names.map((n) =>
  `.dl-i-${n} { ${LOOKS.map((look) => `--i-${look}: url('./modelled/${look}/${n}.svg');`).join(' ')} }\n`).join('')}`);
wanted.set(path.join(OUT, '..', 'glyphs.generated.ts'), `// ${NOTE}
/** Modelled icons: drawn by the files in modelled/, chosen by icons.css. */
export const MODELLED = [
${names.map((n) => `  '${n}',\n`).join('')}] as const;

/** Flat marks in the text colour: \`s\` paths are stroked, \`f\` paths filled (even-odd). */
export const MARKS = {
${Object.entries(MARKS).map(([n, parts]) => `  ${n}: [${parts.map((q) => `{ ${Object.entries(q).map(([k, d]) => `${k}: '${d}'`).join(', ')} }`).join(', ')}],\n`).join('')}} as const;
`);
const existing = fs.existsSync(OUT) ? fs.readdirSync(OUT, { recursive: true }).map((f) => path.join(OUT, String(f))).filter((f) => f.endsWith('.svg')) : [];
const stale = existing.filter((f) => !wanted.has(f));
for (const [file, svg] of wanted) {
  if (CHECK) {
    if (!fs.existsSync(file) || fs.readFileSync(file, 'utf8') !== svg) problems.push(`${path.relative(ROOT, file)} is not the current render`);
  } else {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, svg);
  }
}
for (const f of stale) {
  if (CHECK) problems.push(`${path.relative(ROOT, f)} has no source in shapes.mjs`);
  else fs.unlinkSync(f);
}

lap('files');

// --- Measurements ---
for (const look of LOOKS) {
  const at = {};
  await Promise.all(names.flatMap((n) => SIZES.map(async (s) => { (at[n] ??= {})[s] = await raster(svgs[look][n], s); })));
  const colours = Object.fromEntries(names.map((n) => [n, labs(at[n][24], GROUNDS[look].page)]));
  console.log(`\n${look.padEnd(18)}${Object.keys(GROUNDS[look]).map((g) => `${g} 16/24/32`.padEnd(24)).join('')}nearest twin`);
  for (const n of names) {
    const cells = Object.entries(GROUNDS[look]).map(([g, c]) => SIZES.map((s) => {
      const v = edgeContrast(at[n][s], s, c);
      if (v < EDGE_BAR) problems.push(`${look} ${n}: edge ${v.toFixed(2)}:1 on ${g} at ${s} px, below ${EDGE_BAR}:1`);
      return v.toFixed(1);
    }).join(' / ').padEnd(24));
    const [twin, d] = names.filter((m) => m !== n).map((m) => [m, difference(colours[n], colours[m])]).sort((a, b) => a[1] - b[1])[0];
    if (d < TWIN_BAR) problems.push(`${look} ${n}: too like ${twin} (${d.toFixed(1)}, bar ${TWIN_BAR})`);
    console.log(`${n.padEnd(18)}${cells.join('')}${twin} ${d.toFixed(1)}`);
  }
}

lap('measured');

// --- Sheet ---
if (SHEET) {
  const hex = (c) => `rgb(${c.join(',')})`;
  const cols = [['Day', 'day', 'page'], ['Sepia', 'day', 'sepia'], ['Night', 'night', 'page'], ['Navy band', 'night', 'band'], ['Contrast, Day', 'day-hc', 'page'], ['Contrast, Night', 'night-hc', 'page']];
  const X0 = 130, CW = 200, RH = 72, W = X0 + cols.length * CW, H = 40 + names.length * RH;
  // Each icon is rendered by itself at twice its size and composited: one big SVG of them all takes 20 s.
  const spots = cols.flatMap(([, look], c) => names.flatMap((n, r) =>
    [[10, 12, 48], [74, 20, 32], [118, 24, 24], [156, 28, 16]].map(([dx, dy, size]) => ({ svg: svgs[look][n], x: X0 + c * CW + dx, y: 40 + r * RH + dy, size }))));
  const layers = await Promise.all(spots.map(async ({ svg, x, y, size }) => ({
    input: await sharp(Buffer.from(atSize(svg, size)), { density: (72 * size * 2) / 24 }).resize(size * 2, size * 2).png().toBuffer(), left: x * 2, top: y * 2,
  })));
  const back = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" font-family="Helvetica" font-size="13"><path d="M0 0H${W}V${H}H0Z" fill="#fff"/>${
    cols.map(([label, look, g], c) => `<text x="${X0 + c * CW + 10}" y="25" font-weight="bold">${label}</text><rect x="${X0 + c * CW}" y="40" width="${CW}" height="${H - 40}" fill="${hex(GROUNDS[look][g])}"/>`).join('')
  }${names.map((n, r) => `<text x="10" y="${40 + r * RH + 40}">${n}</text>`).join('')}</svg>`;
  await sharp(Buffer.from(back), { density: 144 }).composite(layers).png().toFile(SHEET);
  console.log(`\nsheet: ${SHEET}`);
}

lap('sheet');
if (problems.length) {
  console.error(`\n${problems.length} problem(s):\n${problems.map((p) => `  ${p}`).join('\n')}`);
  process.exit(1);
}
console.log(`\n${names.length} icons in ${LOOKS.length} looks ${CHECK ? 'match their source' : 'written'}; every bar met.`);
