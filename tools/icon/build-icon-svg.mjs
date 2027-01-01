#!/usr/bin/env node
/**
 * Generates the DunneLens app icon source: a brass magnifying lens over an open
 * Victorian book. The colours come from the emir palette (night navy, gold, steel blue).
 *
 *   node tools/icon/build-icon-svg.mjs            -> assets/app-icon.svg (the master)
 *   tools/icon/render-icons.sh [--check]          -> every platform file (render-icons.mjs)
 *
 * buildIcons() also returns the platform variants, all drawn from the same subject:
 *   desktop          the master: the family tile (dunnecorp-standards ui.md section 1)
 *   iosLight         full bleed and opaque; iOS rounds the corners itself
 *   iosDark          the subject alone on transparency; iOS supplies the dark ground
 *   androidBack      the adaptive icon's background layer (the navy ground, 108 dp)
 *   androidFore      the adaptive icon's foreground layer (the subject inside the 66 dp safe zone)
 *   androidMono      the themed-icon layer: a drawn silhouette with cut-outs, because the
 *                    bare silhouette loses the lens inside the book (icon-rule-decision.md section 3)
 *   round            the legacy round launcher icon
 *
 * The page text is set in Baskerville (bundled with macOS). The PNGs are rendered
 * once and committed, so other platforms never need the font.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const OUT = path.join(ROOT, 'assets', 'app-icon.svg');

// emir tokens
const C = {
  navyTop: '#12233D', navyBottom: '#060E1C',
  steel: '#2B6BB8', steelDeep: '#1F5FA8', steelEdge: '#123E73',
  gold: '#F2C766', goldDeep: '#D39A2C', goldEdge: '#8F6312',
  paper: '#F7EEDB', paperShade: '#E6D6B4', ink: '#12233D',
};

// Short phrases in the manner of a Victorian detective story (no quotation of any modern text).
const LEFT = [
  'The fog lay thick upon', 'the street, and the gas', 'lamps burned yellow in', 'the gloom. My friend', 'said nothing, but took', 'up his hat and stick,', 'and we went out into',
];
const RIGHT = [
  'the night together.', 'At the corner the cab', 'stopped short. “Quick,', 'Watson!” he cried, and', 'he ran', 'down the narrow lane', 'toward the old house.',
];

// Page geometry: the top and bottom edges of each page sag toward the spine.
const SPINE_X = 512, OUTER = 300;            // half-width of a page
const TOP_Y = 452, BOTTOM_Y = 752, SAG = 34;  // sag at the spine
const pageEdgeY = (x, base) => base + SAG * Math.pow(1 - Math.abs(x - SPINE_X) / OUTER, 2) * (base === TOP_Y ? 1 : 0.6);

function pagePath(side) {
  const s = side === 'L' ? -1 : 1;
  const xo = SPINE_X + s * OUTER;
  return [
    `M ${SPINE_X} ${TOP_Y + SAG}`,
    `C ${SPINE_X + s * 90} ${TOP_Y - 6}, ${SPINE_X + s * 200} ${TOP_Y - 14}, ${xo} ${TOP_Y - 4}`,
    `L ${xo} ${BOTTOM_Y - 8}`,
    `C ${SPINE_X + s * 200} ${BOTTOM_Y - 16}, ${SPINE_X + s * 90} ${BOTTOM_Y - 4}, ${SPINE_X} ${BOTTOM_Y + SAG * 0.6}`,
    'Z',
  ].join(' ');
}

function textLines(lines, side) {
  const s = side === 'L' ? -1 : 1;
  const x0 = side === 'L' ? SPINE_X - OUTER + 30 : SPINE_X + 34;
  return lines.map((t, i) => {
    const y = 510 + i * 33;
    // Follow the page curve: lines near the spine dip slightly.
    const tilt = s * -1.6;
    return `<text x="${x0}" y="${y}" transform="rotate(${tilt} ${SPINE_X} ${y})" font-size="21">${t}</text>`;
  }).join('\n      ');
}

// Lens: centre over the right-hand page where "he ran" sits.
const LX = 618, LY = 600, LR = 150, RIM = 28;
const handleAngle = Math.PI / 4; // down and to the right
const hx0 = LX + (LR + RIM / 2) * Math.cos(handleAngle);
const hy0 = LY + (LR + RIM / 2) * Math.sin(handleAngle);
const HANDLE_LEN = 140;
const hx1 = hx0 + HANDLE_LEN * Math.cos(handleAngle);
const hy1 = hy0 + HANDLE_LEN * Math.sin(handleAngle);


function coverPath() {
  return `M ${SPINE_X - OUTER - 22} ${TOP_Y + 8} L ${SPINE_X - OUTER - 22} ${BOTTOM_Y + 22}
             C ${SPINE_X - 200} ${BOTTOM_Y + 12}, ${SPINE_X - 90} ${BOTTOM_Y + 26}, ${SPINE_X} ${BOTTOM_Y + 50}
             C ${SPINE_X + 90} ${BOTTOM_Y + 26}, ${SPINE_X + 200} ${BOTTOM_Y + 12}, ${SPINE_X + OUTER + 22} ${BOTTOM_Y + 22}
             L ${SPINE_X + OUTER + 22} ${TOP_Y + 8} Z`;
}
const RIBBON = `M ${SPINE_X - 6} ${BOTTOM_Y + 30} L ${SPINE_X - 6} ${BOTTOM_Y + 92} L ${SPINE_X + 6} ${BOTTOM_Y + 80} L ${SPINE_X + 18} ${BOTTOM_Y + 92} L ${SPINE_X + 18} ${BOTTOM_Y + 34} Z`;
const GLINT = `M ${LX - 112} ${LY - 64} A ${LR - 26} ${LR - 26} 0 0 1 ${LX - 30} ${LY - 120}`;

// The handle: brass ferrule, wooden grip, gold collar. widen() lets the monochrome layer
// draw the same lines wider (its gap) or in plain white.
function handleLines(widen, plain = false) {
  const at = (d) => [(hx0 + d * Math.cos(handleAngle)).toFixed(1), (hy0 + d * Math.sin(handleAngle)).toFixed(1)];
  const [a0x, a0y] = at(0), [a34x, a34y] = at(34), [a30x, a30y] = at(30), [a42x, a42y] = at(42);
  const paint = (p) => (plain ? '' : ` stroke="${p}"`);
  return [
    `<line x1="${a0x}" y1="${a0y}" x2="${a34x}" y2="${a34y}"${paint('url(#brass)')} stroke-width="${widen(40)}" stroke-linecap="${plain ? 'round' : 'butt'}"/>`,
    `<line x1="${a30x}" y1="${a30y}" x2="${hx1.toFixed(1)}" y2="${hy1.toFixed(1)}"${paint('url(#handle)')} stroke-width="${widen(46)}" stroke-linecap="round"/>`,
    `<line x1="${a34x}" y1="${a34y}" x2="${a42x}" y2="${a42y}"${paint(C.goldDeep)} stroke-width="${widen(50)}"/>`,
  ].join('\n    ');
}

// Lines of text on the monochrome pages: bars where the words are, following the tilt.
function monoTextBars() {
  const bars = [];
  for (const side of ['L', 'R']) {
    const s = side === 'L' ? -1 : 1;
    const x0 = side === 'L' ? SPINE_X - OUTER + 30 : SPINE_X + 34;
    for (let i = 0; i < 7; i += 1) {
      const y = 510 + i * 33;
      const w = i === 6 ? 150 : 228;
      bars.push(`<rect x="${x0}" y="${y - 9}" width="${w}" height="9" rx="4" transform="rotate(${s * -1.6} ${SPINE_X} ${y})"/>`);
    }
  }
  return bars.join('');
}

const DEFS = `
    <linearGradient id="bg" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="${C.navyTop}"/>
      <stop offset="1" stop-color="${C.navyBottom}"/>
    </linearGradient>
    <radialGradient id="glow" cx="0.5" cy="0.42" r="0.6">
      <stop offset="0" stop-color="${C.steel}" stop-opacity="0.35"/>
      <stop offset="1" stop-color="${C.steel}" stop-opacity="0"/>
    </radialGradient>
    <linearGradient id="cover" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="${C.steelDeep}"/>
      <stop offset="1" stop-color="${C.steelEdge}"/>
    </linearGradient>
    <linearGradient id="pageL" x1="0" y1="0" x2="1" y2="0">
      <stop offset="0" stop-color="${C.paper}"/>
      <stop offset="0.82" stop-color="${C.paper}"/>
      <stop offset="1" stop-color="${C.paperShade}"/>
    </linearGradient>
    <linearGradient id="pageR" x1="1" y1="0" x2="0" y2="0">
      <stop offset="0" stop-color="${C.paper}"/>
      <stop offset="0.82" stop-color="${C.paper}"/>
      <stop offset="1" stop-color="${C.paperShade}"/>
    </linearGradient>
    <linearGradient id="brass" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="${C.gold}"/>
      <stop offset="0.55" stop-color="${C.goldDeep}"/>
      <stop offset="1" stop-color="${C.goldEdge}"/>
    </linearGradient>
    <linearGradient id="handle" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="#3A2614"/>
      <stop offset="0.5" stop-color="#5C3B1E"/>
      <stop offset="1" stop-color="#2A1A0C"/>
    </linearGradient>
    <radialGradient id="glass" cx="0.35" cy="0.3" r="0.8">
      <stop offset="0" stop-color="#FFFFFF" stop-opacity="0.10"/>
      <stop offset="1" stop-color="${C.steel}" stop-opacity="0.10"/>
    </radialGradient>
    <clipPath id="squircle"><rect x="100" y="100" width="824" height="824" rx="185"/></clipPath>
    <clipPath id="lens"><circle cx="${LX}" cy="${LY}" r="${LR}"/></clipPath>
    <filter id="drop" x="-20%" y="-20%" width="140%" height="140%">
      <feDropShadow dx="0" dy="14" stdDeviation="16" flood-color="#000" flood-opacity="0.45"/>
    </filter>`;

// The subject sits in this frame on the desktop tile.
const SUBJECT_FRAME = 'translate(512 512) scale(1.06) translate(-512 -612)';

const SUBJECT = `
  <!-- Book: cover, page block, open pages -->
  <g filter="url(#drop)">
    <path d="${coverPath()}" fill="url(#cover)"/>
    <path d="M ${SPINE_X - OUTER - 22} ${BOTTOM_Y + 22}
             C ${SPINE_X - 200} ${BOTTOM_Y + 12}, ${SPINE_X - 90} ${BOTTOM_Y + 26}, ${SPINE_X} ${BOTTOM_Y + 50}
             C ${SPINE_X + 90} ${BOTTOM_Y + 26}, ${SPINE_X + 200} ${BOTTOM_Y + 12}, ${SPINE_X + OUTER + 22} ${BOTTOM_Y + 22}"
          fill="none" stroke="${C.goldDeep}" stroke-width="4" stroke-opacity="0.9"/>
    <!-- page block edges -->
    <g fill="${C.paperShade}">
      <path transform="translate(-8 12)" d="${pagePath('L')}"/>
      <path transform="translate(8 12)" d="${pagePath('R')}"/>
      <path transform="translate(-4 6)" d="${pagePath('L')}" fill="#EFE2C6"/>
      <path transform="translate(4 6)" d="${pagePath('R')}" fill="#EFE2C6"/>
    </g>
    <path d="${pagePath('L')}" fill="url(#pageL)"/>
    <path d="${pagePath('R')}" fill="url(#pageR)"/>
    <path d="M ${SPINE_X} ${TOP_Y + SAG} L ${SPINE_X} ${BOTTOM_Y + SAG * 0.6}" stroke="#C9B68E" stroke-width="2"/>
  </g>

  <!-- Ribbon bookmark -->
  <path d="${RIBBON}" fill="url(#brass)"/>

  <!-- Page text -->
  <g font-family="Baskerville, 'Libre Baskerville', Georgia, serif" fill="${C.ink}" fill-opacity="0.55">
      ${textLines(LEFT, 'L')}
      ${textLines(RIGHT, 'R')}
  </g>
  <!-- Ornament: a small gold rule at the head of each page -->
  <g stroke="${C.goldDeep}" stroke-width="3" stroke-linecap="round">
    <line x1="${SPINE_X - 230}" y1="478" x2="${SPINE_X - 100}" y2="482"/>
    <line x1="${SPINE_X + 100}" y1="482" x2="${SPINE_X + 230}" y2="478"/>
  </g>

  <!-- Magnified view inside the lens -->
  <g clip-path="url(#lens)">
    <rect x="${LX - LR}" y="${LY - LR}" width="${LR * 2}" height="${LR * 2}" fill="${C.paper}"/>
    <g font-family="Baskerville, 'Libre Baskerville', Georgia, serif" fill="${C.ink}">
      <text x="${LX - 175}" y="${LY - 62}" font-size="44" fill-opacity="0.45" transform="rotate(-1.6 ${LX} ${LY})">Watson!” he cri</text>
      <text x="${LX - 112}" y="${LY + 22}" font-size="76" font-style="italic" font-weight="600" transform="rotate(-1.6 ${LX} ${LY})">he ran</text>
      <text x="${LX - 160}" y="${LY + 96}" font-size="44" fill-opacity="0.45" transform="rotate(-1.6 ${LX} ${LY})">down the narro</text>
    </g>
    <circle cx="${LX}" cy="${LY}" r="${LR}" fill="url(#glass)"/>
    <path d="${GLINT}" fill="none" stroke="#FFFFFF" stroke-opacity="0.55" stroke-width="10" stroke-linecap="round"/>
  </g>

  <!-- Lens rim and handle -->
  <g filter="url(#drop)">
    ${handleLines((w) => w)}
    <circle cx="${LX}" cy="${LY}" r="${LR + RIM / 2}" fill="none" stroke="url(#brass)" stroke-width="${RIM}"/>
    <circle cx="${LX}" cy="${LY}" r="${LR + RIM - 2}" fill="none" stroke="${C.goldEdge}" stroke-width="3"/>
    <circle cx="${LX}" cy="${LY}" r="${LR + 2}" fill="none" stroke="${C.goldEdge}" stroke-width="3"/>
  </g>`;

// The monochrome layer (Android themed icons): only its alpha counts. The book keeps a
// cut outline round its pages, a spine and a few lines of text; a gap parts the lens and
// its handle from the book, so the lens reads as a ring over the page instead of
// vanishing inside the book's outline.
const MONO_GAP = 16;
const MONO = `
  <mask id="monoBook" maskUnits="userSpaceOnUse" x="0" y="0" width="1024" height="1224">
    <path d="${coverPath()}" fill="#FFF"/>
    <path d="${pagePath('L')}" fill="#FFF"/>
    <path d="${pagePath('R')}" fill="#FFF"/>
    <path d="${RIBBON}" fill="#FFF"/>
    <g fill="none" stroke="#000" stroke-width="9" stroke-linejoin="round">
      <path d="${pagePath('L')}"/>
      <path d="${pagePath('R')}"/>
    </g>
    <g fill="#000">${monoTextBars()}</g>
    <circle cx="${LX}" cy="${LY}" r="${LR + RIM + MONO_GAP}" fill="#000"/>
    <g stroke="#000">${handleLines((w) => w + 2 * MONO_GAP, true)}</g>
  </mask>
  <rect x="0" y="0" width="1024" height="1224" fill="#FFF" mask="url(#monoBook)"/>
  <g fill="#FFF" stroke="#FFF">
    ${handleLines((w) => w, true)}
    <circle cx="${LX}" cy="${LY}" r="${LR + RIM / 2}" fill="none" stroke-width="${RIM + 4}"/>
    <path d="${GLINT}" fill="none" stroke-width="14" stroke-linecap="round"/>
    <rect x="${LX - 96}" y="${LY - 20}" width="192" height="34" rx="12" stroke="none" transform="rotate(-1.6 ${LX} ${LY})"/>
    <rect x="${LX - 120}" y="${LY - 82}" width="150" height="16" rx="6" stroke="none" fill-opacity="0.9" transform="rotate(-1.6 ${LX} ${LY})"/>
    <rect x="${LX - 104}" y="${LY + 62}" width="170" height="16" rx="6" stroke="none" transform="rotate(-1.6 ${LX} ${LY})"/>
  </g>`;

function doc(comment, inner, defs = DEFS) {
  return `<?xml version="1.0" encoding="UTF-8"?>
<!-- ${comment} Generated by tools/icon/build-icon-svg.mjs; edit the generator, not this file. -->
<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024" viewBox="0 0 1024 1024">
  <defs>${defs}
  </defs>
${inner}
</svg>
`;
}

// The tile scaled to fill the canvas: what iOS and the Android background layer use.
const FULL_BLEED = `translate(512 512) scale(${(1024 / 824).toFixed(5)}) translate(-512 -512)`;
// Android's adaptive foreground: the subject inside the 66 dp safe circle of the 108 dp layer.
// The subject's bounding box (measured) is about 682 x 420 units around (512, 556), half a
// diagonal of about 400; scaled to 304 units it stays inside the 33 dp radius (313 units).
const ANDROID_SCALE = 0.76;
const ANDROID_FRAME = `translate(512 512) scale(${ANDROID_SCALE}) translate(-512 -556)`;

export function buildIcons() {
  const ground = `<rect x="100" y="100" width="824" height="824" fill="url(#bg)"/>
    <rect x="100" y="100" width="824" height="824" fill="url(#glow)"/>`;
  return {
    desktop: doc('DunneLens app icon.', `
  <g clip-path="url(#squircle)">
    ${ground}
  </g>
  <rect x="101.5" y="101.5" width="821" height="821" rx="184" fill="none" stroke="${C.steel}" stroke-opacity="0.35" stroke-width="3"/>

  <g transform="${SUBJECT_FRAME}">${SUBJECT}
  </g>`),
    iosLight: doc('DunneLens iOS icon, full bleed.', `
  <g transform="${FULL_BLEED}">
    ${ground}
    <g transform="${SUBJECT_FRAME}">${SUBJECT}
    </g>
  </g>`),
    iosDark: doc('DunneLens iOS dark icon: the subject alone.', `
  <g transform="${FULL_BLEED}">
    <g transform="${SUBJECT_FRAME}">${SUBJECT}
    </g>
  </g>`),
    round: doc('DunneLens legacy round launcher icon.', `
  <clipPath id="disc"><circle cx="512" cy="512" r="512"/></clipPath>
  <g clip-path="url(#disc)">
    <g transform="${FULL_BLEED}">
      ${ground}
      <g transform="${SUBJECT_FRAME}">${SUBJECT}
      </g>
    </g>
  </g>`),
    androidBack: doc('DunneLens Android adaptive background.', `
  <g transform="${FULL_BLEED}">
    ${ground}
  </g>`),
    androidFore: doc('DunneLens Android adaptive foreground.', `
  <g transform="${ANDROID_FRAME}">
    <g transform="${SUBJECT_FRAME}">${SUBJECT}
    </g>
  </g>`),
    androidMono: doc('DunneLens Android monochrome (themed icon) layer.', `
  <g transform="${ANDROID_FRAME}">
    <g transform="${SUBJECT_FRAME}">${MONO}
    </g>
  </g>`, ''),
  };
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  fs.writeFileSync(OUT, buildIcons().desktop);
  console.log('wrote', path.relative(ROOT, OUT));
}
