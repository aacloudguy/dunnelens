// The interface icons, drawn once as shapes (DunneCorp UI standard section 7, version 7).
//
// Each icon is a list of shapes on a 24-unit grid, painted in order:
//   body(d, tone, opts)    a main shape
//   accent(d, tone, opts)  the shape that carries the icon's point; blue in high contrast
//     opts: { form } how it is lit (see paint.mjs), { inner } it sits on another shape,
//           { depth } it only adds depth, so high contrast leaves it out
//   detail(d, opts)  an engraved line inside a shape. { light } on a dark shape, { raised } embossed, { out } outside every shape, { round } round ends
//   shade(d, o, opts)  a facet: darkens (or with { light } lightens) part of the shape below; not in high contrast
//   line(d, opts)    a free-standing stroke. { w } width, { tone }
// Tones: pale, steel, navy, gold, red. Red is for destructive actions only.
// paint.mjs turns these into the four looks. Subjects marked "DunneNote" reuse the shapes of the
// approved DunneNote mock-up (2026-12-21), so both apps draw the same thing the same way.

const body = (d, tone, opts = {}) => ({ role: 'body', d, tone, ...opts });
const accent = (d, tone = 'gold', opts = {}) => ({ role: 'accent', d, tone, ...opts });
const shade = (d, o, opts = {}) => ({ role: 'shade', d, o, ...opts });
const detail = (d, opts = {}) => ({ role: 'detail', d, ...opts });
const line = (d, opts = {}) => ({ role: 'line', d, tone: 'navy', w: 1.8, ...opts });

/** Rounded rectangle. */
const R = (x, y, w, h, r) =>
  `M${x + r} ${y}h${w - 2 * r}a${r} ${r} 0 0 1 ${r} ${r}v${h - 2 * r}a${r} ${r} 0 0 1 ${-r} ${r}`
  + `h${-(w - 2 * r)}a${r} ${r} 0 0 1 ${-r} ${-r}v${-(h - 2 * r)}a${r} ${r} 0 0 1 ${r} ${-r}Z`;
/** Circle. */
const C = (cx, cy, r) => `M${cx - r} ${cy}a${r} ${r} 0 1 0 ${2 * r} 0a${r} ${r} 0 1 0 ${-2 * r} 0Z`;

/** Ellipse. */
const E = (cx, cy, rx, ry) => `M${cx - rx} ${cy}a${rx} ${ry} 0 1 0 ${2 * rx} 0a${rx} ${ry} 0 1 0 ${-2 * rx} 0Z`;
/** Gear outline: teeth that taper from the root circle to the outer one. */
const gear = (cx, cy, teeth, outer, root, atRoot, atTip) => {
  const pt = (r, deg) => `${+(cx + r * Math.sin((deg * Math.PI) / 180)).toFixed(2)} ${+(cy - r * Math.cos((deg * Math.PI) / 180)).toFixed(2)}`;
  const step = 360 / teeth;
  let d = `M${pt(root, -atRoot)}`;
  for (let i = 0; i < teeth; i++) {
    const a = i * step;
    d += `L${pt(outer, a - atTip)}A${outer} ${outer} 0 0 1 ${pt(outer, a + atTip)}L${pt(root, a + atRoot)}A${root} ${root} 0 0 1 ${pt(root, a + step - atRoot)}`;
  }
  return `${d}Z`;
};
/** Across a handle that runs down to the right. */
const HANDLE = 'x1=".74" y1=".26" x2=".26" y2=".74"';
/** Across a stick that runs down to the left. */
const STICK = 'x1=".26" y1=".26" x2=".74" y2=".74"';
const inner = { inner: true };
/** Plus sign: centre, reach, half thickness. */
const plus = (x, y, r, t) => `M${x - t} ${y - r}h${2 * t}v${r - t}h${r - t}v${2 * t}h${t - r}v${r - t}h${-2 * t}v${t - r}h${t - r}v${-2 * t}h${r - t}Z`;
/** Four-pointed star: centre, reach, waist. */
const star = (x, y, r, w) => `M${x} ${y - r}L${x + w} ${y - w}L${x + r} ${y}L${x + w} ${y + w}L${x} ${y + r}L${x - w} ${y + w}L${x - r} ${y}L${x - w} ${y - w}Z`;
/** The right half of that star's points, for its shaded facets. */
const facets = (x, y, r, w) => `M${x} ${y - r}L${x + w} ${y - w}L${x} ${y}ZM${x + r} ${y}L${x + w} ${y + w}L${x} ${y}ZM${x} ${y + r}L${x - w} ${y + w}L${x} ${y}ZM${x - r} ${y}L${x - w} ${y - w}L${x} ${y}Z`;

// Shapes several icons share.
const folded = () => [
  body('M5.6 2.8H14L19.2 8V20.2A1 1 0 0 1 18.2 21.2H5.6A1 1 0 0 1 4.6 20.2V3.8A1 1 0 0 1 5.6 2.8Z', 'pale'),
  body('M14 2.9V7.4A.6 .6 0 0 0 14.6 8H19.1Z', 'steel', inner),
];
const folder = () => [
  body('M4.2 4.4H9.4L11.6 6.8H19.8A.8 .8 0 0 1 20.6 7.6V14H3.4V5.2A.8 .8 0 0 1 4.2 4.4Z', 'navy'),
  body(R(5.2, 7.9, 13.6, 6, 0.8), 'pale', { inner: true, depth: true }),
  accent('M3.2 9.7H20.8A.7 .7 0 0 1 21.5 10.5L20.4 19.2A.9 .9 0 0 1 19.5 20H4.5A.9 .9 0 0 1 3.6 19.2L2.5 10.5A.7 .7 0 0 1 3.2 9.7Z'),
];
const eye = () => [
  body('M1.8 12Q6.4 5.2 12 5.2T22.2 12Q17.6 18.8 12 18.8T1.8 12Z', 'pale'),
  body(C(12, 12, 4.7), 'navy', { form: 'dome', inner: true }),
  shade(E(10.6, 10.5, 1.2, 0.9), 0.8, { light: true }),
];
const shield = () => [
  body('M12 2.4L20.4 5.2V11.4C20.4 16.6 17 20 12 21.8C7 20 3.6 16.6 3.6 11.4V5.2Z', 'navy'),
  body('M12 4.9L18.2 7V11.4C18.2 15.4 15.8 18 12 19.4C8.2 18 5.8 15.4 5.8 11.4V7Z', 'pale', inner),
  shade('M12 4.9L18.2 7V11.4C18.2 15.4 15.8 18 12 19.4Z', 0.22),
];
const clipboard = () => [
  body(R(4.2, 4.2, 15.6, 17.2, 1), 'navy'),
  body(R(6.2, 6.6, 11.6, 12.8, 0.4), 'pale', inner),
];

export const ICONS = {
  /** Library: an open book with a gold ribbon. */
  BookOpen: [
    body('M2.8 5.6H21.2A.6 .6 0 0 1 21.8 6.2V19.4A.6 .6 0 0 1 21.2 20H13.4L12 21L10.6 20H2.8A.6 .6 0 0 1 2.2 19.4V6.2A.6 .6 0 0 1 2.8 5.6Z', 'navy'),
    body('M12 6C10.2 4.2 7.6 3.3 4.6 3.4A.9 .9 0 0 0 3.7 4.3V16.6A.9 .9 0 0 0 4.6 17.5C7.6 17.4 10.2 18.2 12 19.8Z', 'pale', { form: 'page-l' }),
    body('M12 6C13.8 4.2 16.4 3.3 19.4 3.4A.9 .9 0 0 1 20.3 4.3V16.6A.9 .9 0 0 1 19.4 17.5C16.4 17.4 13.8 18.2 12 19.8Z', 'pale', { form: 'page-r' }),
    accent('M15.4 4.1L17.8 3.5V11.4L16.6 10.3L15.4 11.8Z', 'gold', inner),
    detail('M6 7.9q1.9 0 3.5.8M6 11.2q1.9 0 3.5.8'),
  ],
  /** Research: a compass, its dial sunk in a raised rim, with a faceted needle. */
  Compass: [
    body(C(12, 12, 9.4), 'navy', { form: 'rim' }),
    body(C(12, 12, 6.9), 'pale', { form: 'dish', inner: true }),
    { ...detail('M12 5.6v1.6M12 16.8v1.6M5.6 12h1.6M16.8 12h1.6', { w: 0.8 }), depth: true },
    accent('M16.8 7.2L13.5 13.5L10.5 10.5Z', 'gold', inner),
    shade('M16.8 7.2L13.5 13.5L12 12Z', 0.42),
    body('M7.2 16.8L10.5 10.5L13.5 13.5Z', 'navy', inner),
    shade('M7.2 16.8L10.5 10.5L12 12Z', 0.45, { light: true }),
    { ...body(C(12, 12, 1.15), 'gold', { form: 'dome', inner: true }), depth: true },
  ],
  /** Import: something arriving in the library's tray. */
  ImportTray: [
    body(R(3.6, 10.2, 16.8, 8, 0.8), 'steel', { form: 'dish', depth: true }),
    accent('M10.5 2.4H13.5V7.8H16.8L12 13.4L7.2 7.8H10.5Z'),
    body('M3.4 13.4H8L9.2 15.8H14.8L16 13.4H20.6A.6 .6 0 0 1 21.2 14V19.8A1.2 1.2 0 0 1 20 21H4A1.2 1.2 0 0 1 2.8 19.8V14A.6 .6 0 0 1 3.4 13.4Z', 'navy'),
  ],
  /** The Lens Reading (derived): a page seen through the lens. */
  LensReading: [
    body(R(3.2, 2.6, 12.4, 17.6, 1), 'pale'),
    detail('M6.2 6.4h6.4M6.2 9.4h2.6'),
    accent('M17.6 19L19 17.6L22.2 20.8L20.8 22.2Z', 'gold', { form: 'cyl', axis: HANDLE }),
    body(C(14.6, 14.4, 5.4), 'navy', { form: 'rim' }),
    body(C(14.6, 14.4, 3.7), 'steel', { form: 'glass', inner: true }),
    shade(E(13.3, 12.9, 1.15, 0.7), 0.95, { light: true }),
  ],
  /** The distilled version (derived): what is left in the flask. */
  Distilled: [
    body('M9.2 4.2H14.8V9.4L20.6 18.6A1.8 1.8 0 0 1 19.1 21.4H4.9A1.8 1.8 0 0 1 3.4 18.6L9.2 9.4Z', 'steel', { form: 'glass' }),
    accent('M7.3 14.6H16.7L19 18.4A1 1 0 0 1 18.2 19.8H5.8A1 1 0 0 1 5 18.4Z', 'gold', inner),
    body(R(7.8, 2.4, 8.4, 2.6, 0.8), 'navy'),
  ],
  /** Source text, verbatim: a page with raised quotation marks. */
  SourceText: [
    body(R(2.8, 3.4, 18.4, 17.4, 1), 'pale'),
    accent('M8.8 9.4A2.4 2.4 0 0 1 11.2 11.8C11.2 15.2 9.6 17.6 6.8 18.6C7.9 17.2 8.4 15.9 8.4 14.2A2.4 2.4 0 0 1 8.8 9.4Z', 'navy', inner),
    accent('M15.4 9.4A2.4 2.4 0 0 1 17.8 11.8C17.8 15.2 16.2 17.6 13.4 18.6C14.5 17.2 15 15.9 15 14.2A2.4 2.4 0 0 1 15.4 9.4Z', 'navy', inner),
  ],
  /** Provenance: an arrow from a sentence back up to its paragraph. */
  Provenance: [
    body(R(3, 2.8, 18, 9.6, 1), 'pale'),
    detail('M6.4 6.2h11.2M6.4 9.2h6.4'),
    accent('M8.4 10.6L12.6 15.6H9.9V17A1.1 1.1 0 0 0 11 18.1H20.8V21.1H10A3.1 3.1 0 0 1 6.9 18V15.6H4.2Z'),
  ],
  /** Read aloud: a page, spoken. */
  ReadAloud: [
    body(R(2.8, 2.8, 11.6, 18.4, 1), 'pale'),
    detail('M5.8 6.4h5.6M5.8 9.2h2.4'),
    body('M7.2 12.1H10L14.6 8.7V19.9L10 16.5H7.2Z', 'navy', { form: 'cyl', axis: 'x1="0" y1="0" x2="0" y2="1"' }),
    line('M17.4 11.9a3.6 3.6 0 0 1 0 4.8M19.7 9.4a7.2 7.2 0 0 1 0 9.8', { w: 1.3 }),
  ],
  /** Search (DunneNote's lens): glass in a raised rim, on a round handle. */
  Search: [
    accent('M14.6 16.2L16.2 14.6L21.8 20.2L20.2 21.8Z', 'gold', { form: 'cyl', axis: HANDLE }),
    body(C(10.3, 10.3, 7.4), 'navy', { form: 'rim' }),
    body(C(10.3, 10.3, 5.3), 'steel', { form: 'glass', inner: true }),
    shade('M6.4 9.6A4.1 4.1 0 0 1 10.2 6.3Q10.9 6.4 10.5 7.1A5 5 0 0 0 7.4 9.9Q6.6 10.6 6.4 9.6Z', 0.92, { light: true }),
  ],
  /** Folder (DunneNote's folder, without its arrow), with a sheet inside. */
  Folder: folder(),
  /** Settings (DunneNote): a bevelled gear with a raised collar and a hub. */
  Settings: [
    body(gear(12, 12, 8, 9.7, 7.2, 13.5, 8), 'steel', { form: 'rim' }),
    body(C(12, 12, 5), 'steel', { form: 'dish', inner: true, depth: true }),
    accent(C(12, 12, 3.1), 'gold', { form: 'dome', inner: true }),
  ],
  /** Help (DunneNote): a question mark on a curved button. */
  HelpCircle: [
    body(C(12, 12, 9.5), 'steel', { form: 'rim', depth: true }),
    body(C(12, 12, 8), 'navy', { form: 'dome', inner: true }),
    shade(E(12, 8.2, 5.6, 3.2), 0.1, { light: true }),
    shade(E(12, 7.4, 4.6, 2.2), 0.1, { light: true }),
    shade(E(12, 6.6, 3.4, 1.2), 0.1, { light: true }),
    detail('M9.4 9.7a2.65 2.65 0 0 1 5.2.75c0 1.7-2.6 2.1-2.6 3.6M12 17h.01', { light: true, raised: true, round: true, w: 1.6 }),
  ],
  /** Delete (DunneNote): a round bin with a domed red lid. */
  Trash2: [
    body('M5.6 7.6L6.7 18.9C6.9 21.9 17.1 21.9 17.3 18.9L18.4 7.6Z', 'pale', { form: 'cyl' }),
    detail('M9.1 11.6l.45 7M12 11.9v7.1M14.9 11.6l-.45 7', { w: 0.95 }),
    body(R(9.9, 2.4, 4.2, 3, 1.4), 'red', { form: 'cyl' }),
    accent('M3.8 7.7C3.8 5.2 7.6 4.2 12 4.2S20.2 5.2 20.2 7.7C20.2 9.2 16.4 9.9 12 9.9S3.8 9.2 3.8 7.7Z', 'red', { form: 'dome' }),
    shade(E(9.4, 5.9, 3.2, 0.5), 0.25, { light: true }),
  ],
  BookmarkPlus: [
    body('M5.6 2.6H18.4V21.4L12 16.8L5.6 21.4Z', 'navy'),
    accent(plus(12, 9.4, 3.8, 1.1), 'gold', inner),
  ],
  Brain: [
    body('M11.6 4.4A3 3 0 0 0 6.4 5.4A3.5 3.5 0 0 0 3.6 10A3.7 3.7 0 0 0 4 15.4A3.6 3.6 0 0 0 7.6 19.4A2.9 2.9 0 0 0 11.6 19.6Z', 'steel', { form: 'dome' }),
    body('M12.4 4.4A3 3 0 0 1 17.6 5.4A3.5 3.5 0 0 1 20.4 10A3.7 3.7 0 0 1 20 15.4A3.6 3.6 0 0 1 16.4 19.4A2.9 2.9 0 0 1 12.4 19.6Z', 'steel', { form: 'dome' }),
    detail('M8.2 7.8q1.8.2 1.8 2.2M6 13.4q2.4.2 3.6-1.4M15.8 7.8q-1.8.2-1.8 2.2M18 13.4q-2.4.2-3.6-1.4', { w: 1.1 }),
  ],
  Cat: [
    body('M4 3.6L8.6 7Q12 6 15.4 7L20 3.6V13.2C20 18 16.4 20.8 12 20.8S4 18 4 13.2Z', 'steel'),
    accent(C(8.7, 12.4, 1.5), 'gold', { form: 'dome', inner: true }),
    accent(C(15.3, 12.4, 1.5), 'gold', { form: 'dome', inner: true }),
    detail('M10.8 15.6h2.4M12 15.6v1.8', { w: 1.1 }),
  ],
  Clipboard: [
    ...clipboard(),
    detail('M8.4 10h7.2M8.4 13h7.2M8.4 16h4.4'),
    accent(R(8.4, 2.6, 7.2, 3.8, 0.7)),
  ],
  ClipboardPaste: [
    body(R(3.2, 4.2, 14.4, 17.2, 1), 'steel'),
    body(R(6.6, 2.6, 7.6, 3.8, 0.7), 'navy'),
    body(R(9.4, 8.6, 11.6, 13, 0.6), 'pale'),
    accent('M13.7 10.6H16.7V15H19.2L15.2 19.8L11.2 15H13.7Z', 'gold', inner),
  ],
  Clock: [
    accent(C(12, 12, 9.4), 'gold', { form: 'rim' }),
    body(C(12, 12, 7.4), 'navy', { form: 'dish', inner: true }),
    detail('M12 6.6V12.4L16.2 14.8', { w: 1.5, light: true }),
    { ...body(C(12, 12.2, 1.2), 'gold', { form: 'dome', inner: true }), depth: true },
  ],
  History: [
    body(C(13.4, 12.6, 8), 'steel', { form: 'rim' }),
    body(C(13.4, 12.6, 6), 'pale', { form: 'dish', inner: true }),
    detail('M13.4 8.8V13L16.2 14.8', { w: 1.3 }),
    accent('M1.8 5.2L9.6 3.4L7.8 11.2Z'),
  ],
  Cloud: [
    body('M7 18.8A4.7 4.7 0 0 1 6.2 9.5A6.2 6.2 0 0 1 18 8.4A5.2 5.2 0 0 1 17.6 18.8Z', 'steel', { form: 'dome' }),
    shade(E(10.4, 8.6, 3, 1.3), 0.3, { light: true }),
  ],
  /** The Sepia look: a cup of coffee. */
  Coffee: [
    line('M8.2 2.6v3.2M12.4 2.6v3.2', { w: 1.2 }),
    line('M16.6 10.8H18.4A2.6 2.6 0 0 1 18.4 16H16', { w: 1.6 }),
    body('M3.6 8.6H17.4V16.2A4.6 4.6 0 0 1 12.8 20.8H8.2A4.6 4.6 0 0 1 3.6 16.2Z', 'pale', { form: 'cyl' }),
    accent(E(10.5, 8.8, 6.9, 1.7), 'gold'),
  ],
  Cpu: [
    line('M8 2.2v19.6M12 2.2v19.6M16 2.2v19.6M2.2 8h19.6M2.2 12h19.6M2.2 16h19.6', { w: 1.2 }),
    body(R(4.8, 4.8, 14.4, 14.4, 0.8), 'navy'),
    accent(R(8.4, 8.4, 7.2, 7.2, 0.4), 'gold', inner),
  ],
  /** Dossier: a folder that collects several sources. */
  Dossier: [
    body('M3.4 5H8.6L10.4 7H20.6V19.6H3.4Z', 'navy'),
    body(R(5.2, 2.8, 9.6, 10, 0.4), 'pale'),
    body(R(9.4, 5.2, 9.6, 9, 0.4), 'pale'),
    detail('M11.4 8.2h5.6'),
    body('M2.6 11H21.4L20.6 20.6H3.4Z', 'steel'),
    accent(R(7.6, 13.8, 8.8, 3.6, 0.3), 'gold', inner),
  ],
  Download: [
    accent('M9.9 2.4H14.1V9.6H18.6L12 16.4L5.4 9.6H9.9Z'),
    body(R(3.2, 18, 17.6, 3.4, 0.5), 'navy'),
  ],
  Upload: [
    accent('M12 2.4L18.6 9.2H14.1V16.4H9.9V9.2H5.4Z'),
    body(R(3.2, 18, 17.6, 3.4, 0.5), 'navy'),
  ],
  Eye: eye(),
  EyeOff: [...eye(), accent('M3 19.4L19.4 3L21 4.6L4.6 21Z', 'gold', { form: 'cyl', axis: STICK })],
  /** Edited text: a quill. */
  Feather: [
    body('M21 2.8C13 3 7.2 8 6.2 16.6L7.4 17.8C16 16.8 21 11 21 2.8Z', 'steel'),
    shade('M21 2.8C21 11 16 16.8 7.4 17.8L6.8 17.2Z', 0.3),
    detail('M17.6 6.2L7.6 16.4', { light: true }),
    accent('M7.4 14.8L9.2 16.6L4 21.8L2.2 20Z'),
  ],
  FileText: [...folded(), accent(R(4.6, 9.6, 14.6, 4.4, 0.2), 'steel', inner), detail('M7.4 11.8h7', { light: true }), detail('M7.4 16.2h9M7.4 18.6h5.4')],
  FileUp: [...folded(), accent('M11.9 8.8L18.2 15.4H14.4V22H9.4V15.4H5.6Z')],
  FolderInput: [...folder(), body('M1.2 13H9V9.8L16 15.4L9 21V17.8H1.2Z', 'navy')],
  FolderPlus: [...folder(), body(C(17, 16.8, 5.6), 'navy', { form: 'dome' }), detail('M17 13.6v6.4M13.8 16.8h6.4', { light: true, w: 1.8 })],
  Globe: [
    body(C(12, 12, 9.4), 'navy', { form: 'dome' }),
    detail(`M2.8 12h18.4M4.2 7.4h15.6M4.2 16.6h15.6M12 2.8v18.4${E(12, 12, 4.4, 9.2)}`, { light: true, w: 0.9 }),
  ],
  HardDrive: [
    body('M5.4 4.8H18.6L21.4 12.8H2.6Z', 'steel'),
    body(R(2.6, 12, 18.8, 7.4, 0.7), 'navy'),
    detail('M5.4 15.7h7', { light: true }),
    accent(C(17.6, 15.7, 1.4), 'gold', { form: 'dome', inner: true }),
  ],
  Server: [
    body(R(3, 3, 18, 8.2, 0.7), 'steel'),
    body(R(3, 12.8, 18, 8.2, 0.7), 'navy'),
    detail('M6 7.1h7'),
    detail('M6 16.9h7', { light: true }),
    accent(C(17.4, 7.1, 1.4), 'gold', { form: 'dome', inner: true }),
    accent(C(17.4, 16.9, 1.4), 'gold', { form: 'dome', inner: true }),
  ],
  Headphones: [
    line('M4.8 14.6V12A7.2 7.2 0 0 1 19.2 12V14.6', { w: 2.2 }),
    accent(R(2.6, 12.8, 5, 8, 1), 'gold', { form: 'cyl' }),
    accent(R(16.4, 12.8, 5, 8, 1), 'gold', { form: 'cyl' }),
  ],
  /** The lens itself, the app's mark in small: a reading glass held upright, brass rim and dark handle. */
  Lens: [
    body('M10.7 15.6H13.3V22.2H10.7Z', 'navy', { form: 'cyl' }),
    accent(C(12, 9.2, 7.6), 'gold', { form: 'rim' }),
    body(C(12, 9.2, 5.6), 'steel', { form: 'glass', inner: true }),
    shade('M8 8.4A4.2 4.2 0 0 1 11.9 5.1Q12.6 5.2 12.2 5.9A5 5 0 0 0 9 8.7Q8.2 9.4 8 8.4Z', 0.9, { light: true }),
  ],
  Link2: [
    line('M10 7.6H6.8A4.4 4.4 0 0 0 6.8 16.4H10M14 7.6H17.2A4.4 4.4 0 0 1 17.2 16.4H14', { w: 2.4 }),
    accent(R(7.4, 10.7, 9.2, 2.6, 0.3)),
  ],
  ListOrdered: [
    accent(R(2.8, 3.6, 4.2, 4.2, 0.4)),
    accent(R(2.8, 9.9, 4.2, 4.2, 0.4)),
    accent(R(2.8, 16.2, 4.2, 4.2, 0.4)),
    line('M9.6 5.7h11.6M9.6 12h11.6M9.6 18.3h11.6', { w: 2 }),
  ],
  Monitor: [
    body('M10 16.4H14L14.8 19.8H17.4V21.4H6.6V19.8H9.2Z', 'steel'),
    body(R(2.2, 3.2, 19.6, 13.8, 0.8), 'navy'),
    accent(R(4.2, 5.2, 15.6, 9.8, 0.3), 'steel', { form: 'glass', inner: true }),
  ],
  Moon: [
    accent('M20.6 14.6A9 9 0 1 1 9.4 3.4A7.4 7.4 0 0 0 20.6 14.6Z', 'gold', { form: 'dome' }),
    shade(C(8, 13.4, 1.3), 0.22),
    shade(C(11.6, 17.4, 1), 0.22),
  ],
  Sun: [
    accent(gear(12, 12, 8, 10.6, 6.8, 13, 2), 'gold', { form: 'rim' }),
    accent(C(12, 12, 4.9), 'gold', { form: 'dome', inner: true }),
  ],
  PanelLeftClose: [
    body(R(2.6, 4, 18.8, 16, 1), 'pale'),
    body(R(2.6, 4, 7.6, 16, 1), 'navy'),
    detail('M4.8 7.6h3.2M4.8 10.4h3.2M4.8 13.2h3.2', { light: true }),
    accent('M11.6 12L15.6 7.6V10.5H19.4V13.5H15.6V16.4Z', 'gold', inner),
  ],
  PanelLeftOpen: [
    body(R(2.6, 4, 18.8, 16, 1), 'pale'),
    body(R(2.6, 4, 3.4, 16, 1), 'navy'),
    accent('M18.6 12L13.6 6.8V10.4H8.4V13.6H13.6V17.2Z', 'gold', inner),
  ],
  Paperclip: [
    line('M15.8 7.2L9.2 13.8A2.26 2.26 0 0 0 12.4 17L19.4 10A4.38 4.38 0 0 0 13.2 3.8L5.8 11.2A6.36 6.36 0 0 0 14.8 20.2L20.2 14.8', { w: 1.8 }),
  ],
  /** Compression ratio: a long line pressed into a short one. */
  Ratio: [
    body(R(2.6, 2.8, 18.8, 4.6, 0.4), 'pale'),
    accent('M10.6 8.6H13.4V11.6H16.6L12 16.2L7.4 11.6H10.6Z'),
    body(R(7.8, 17.2, 8.4, 4.2, 0.4), 'navy'),
  ],
  /** The source pages, stacked. */
  Research: [
    body(R(7.8, 2.6, 12.6, 15.6, 0.7), 'steel'),
    body(R(3.6, 5.8, 12.6, 15.6, 0.7), 'pale'),
    detail('M6.2 13.4h7.4M6.2 16h7.4M6.2 18.6h4.4'),
    accent('M6 5.4H9V11.6L7.5 10.2L6 11.6Z', 'gold', inner),
  ],
  /** No provenance: text over a dotted line, as the Reader draws unsourced sentences. */
  NoProvenance: [
    body(R(3, 3.4, 18, 9.6, 0.8), 'pale'),
    detail('M6.2 6.8h11.6M6.2 9.8h6.6'),
    accent([3, 8.2, 13.4, 18.6].map((x) => R(x, 16.4, 2.4, 2.4, 0.2)).join(''), 'navy'),
  ],
  Scissors: [
    line(`${C(6, 17.8, 2.8)}${C(18, 17.8, 2.8)}`, { w: 1.8 }),
    body('M6.8 15.8L15.4 2.4L17.4 5L9 16.8Z', 'steel'),
    body('M17.2 15.8L8.6 2.4L6.6 5L15 16.8Z', 'steel'),
    accent(C(12, 9.8, 1.4), 'gold', { form: 'dome', inner: true }),
  ],
  Share: [
    line('M6.4 12L17.4 5.8M6.4 12L17.4 18.2', { w: 1.6 }),
    body(C(6.2, 12, 3.6), 'navy', { form: 'dome' }),
    body(C(17.6, 5.8, 3.3), 'steel', { form: 'dome' }),
    accent(C(17.6, 18.2, 3.3), 'gold', { form: 'dome' }),
  ],
  Shield: [
    body('M12 2.4L20.4 5.2V11.4C20.4 16.6 17 20 12 21.8C7 20 3.6 16.6 3.6 11.4V5.2Z', 'steel'),
    shade('M12 2.4L20.4 5.2V11.4C20.4 16.6 17 20 12 21.8Z', 0.3),
    accent('M12 6.6A3 3 0 0 1 13.7 12.1L14.8 17H9.2L10.3 12.1A3 3 0 0 1 12 6.6Z', 'gold', inner),
  ],
  ShieldCheck: [...shield(), accent('M7 12L8.9 10.1L11.1 12.3L15.4 7.4L17.4 9.2L11.2 16.2Z', 'gold', inner)],
  Sliders: [
    line('M5.4 2.8v18.4M12 2.8v18.4M18.6 2.8v18.4', { w: 1.5 }),
    accent(R(2.8, 12.8, 5.2, 4, 0.5), 'gold', { form: 'cyl', axis: 'x1="0" y1="0" x2="0" y2="1"' }),
    accent(R(9.4, 5.6, 5.2, 4, 0.5), 'gold', { form: 'cyl', axis: 'x1="0" y1="0" x2="0" y2="1"' }),
    accent(R(16, 14.6, 5.2, 4, 0.5), 'gold', { form: 'cyl', axis: 'x1="0" y1="0" x2="0" y2="1"' }),
  ],
  Sparkles: [
    accent(star(10, 13.4, 8.2, 2.1)),
    shade(facets(10, 13.4, 8.2, 2.1), 0.28),
    body(star(18.6, 5.4, 3.8, 1.1), 'navy'),
  ],
  /** A note on the text. */
  StickyNote: [
    accent('M3.6 3.4H20.4V14.8L14.6 20.6H3.6Z'),
    body('M14.6 20.6V14.8H20.4Z', 'pale'),
    detail('M6.8 7.6h10.4M6.8 10.8h10.4M6.8 14h4.6'),
  ],
  Terminal: [
    body(R(2.2, 3.8, 19.6, 16.4, 0.8), 'navy'),
    accent('M3 3.8H21A.8 .8 0 0 1 21.8 4.6V7.6H2.2V4.6A.8 .8 0 0 1 3 3.8Z', 'steel'),
    detail('M5.6 10.8L8.6 13.4L5.6 16M11 16.2h6', { light: true, w: 1.4 }),
  ],
  TextSelect: [
    body(R(2.5, 2.5, 19, 19, 0.8), 'pale'),
    detail('M5.6 6.4h12.8M5.6 17.8h8'),
    accent(R(5, 9.2, 10.6, 5.6, 0.2), 'gold', inner),
    detail('M17.8 8.4v7.2M16.4 8.4h2.8M16.4 15.6h2.8', { w: 1.1 }),
  ],
  /** Text size: a large and a small A. */
  Type: [
    body('M6.6 3.8H9.8L15.2 19.4H12.1L11 16H5.4L4.3 19.4H1.2ZM6.3 13.3H10.1L8.2 7.4Z', 'navy'),
    accent('M18.1 10.2H20.1L23.2 19.4H20.9L20.3 17.5H17.9L17.3 19.4H15ZM18.4 15.7H19.8L19.1 13.3Z'),
  ],
  Volume2: [
    body('M2.4 9H6.4L12.6 4V20L6.4 15H2.4Z', 'navy', { form: 'cyl', axis: 'x1="0" y1="0" x2="0" y2="1"' }),
    accent('M15.4 8.2L16.8 7.2A7 7 0 0 1 16.8 16.8L15.4 15.8A5.4 5.4 0 0 0 15.4 8.2Z'),
    accent('M18.4 5.6L19.8 4.6A11 11 0 0 1 19.8 19.4L18.4 18.4A9.4 9.4 0 0 0 18.4 5.6Z'),
  ],
  Wand2: [
    body('M2.4 19.6L13 9L15 11L4.4 21.6Z', 'navy', { form: 'cyl', axis: STICK }),
    accent(star(16.8, 7.2, 5.6, 1.7)),
    shade(facets(16.8, 7.2, 5.6, 1.7), 0.28),
    body(star(6.8, 6.4, 3.2, 1), 'steel'),
  ],
  WifiOff: [
    line('M2.6 9.2A13.4 13.4 0 0 1 21.4 9.2M5.8 13A8.8 8.8 0 0 1 18.2 13M9 16.6A4.3 4.3 0 0 1 15 16.6', { w: 2 }),
    body(C(12, 19.6, 1.6), 'navy', { form: 'dome' }),
    accent('M3.2 19.8L18.8 3.4L20.4 5L4.8 21.4Z', 'gold', { form: 'cyl', axis: STICK }),
  ],
  Zap: [
    accent('M14 2L4.4 13.6H10.6L9.2 22L19.6 9.8H13.2Z'),
    shade('M14 2L10.6 13.6H4.4L12 9.4Z', 0.16, { light: true }),
  ],
};

// Marks: arrows, ticks, status signs, player controls and the spinner. They are often 10 to 16 px and take the
// text colour (ok, warn, err), so they are flat, in currentColor. `s` strokes, `f` fills (even-odd).
const DISC = C(12, 12, 9.6);
export const MARKS = {
  AlertCircle: [{ f: `${DISC}M10.9 6.4H13.1V13.6H10.9ZM10.9 15.4H13.1V17.6H10.9Z` }],
  AlertTriangle: [{ f: 'M12 2.6L22.4 20.8H1.6ZM10.9 9H13.1V14.8H10.9ZM10.9 16.4H13.1V18.5H10.9Z' }],
  ArrowDown: [{ s: 'M12 3.6V19.6M5.4 13L12 19.6L18.6 13' }],
  ArrowLeft: [{ s: 'M20.4 12H4.4M11 5.4L4.4 12L11 18.6' }],
  ArrowRight: [{ s: 'M3.6 12H19.6M13 5.4L19.6 12L13 18.6' }],
  ArrowUp: [{ s: 'M12 20.4V4.4M5.4 11L12 4.4L18.6 11' }],
  Check: [{ s: 'M4.4 12.6L9.6 17.8L19.8 6.6' }],
  CheckCircle2: [{ f: `${DISC}M6.8 12.5L8.3 11L10.8 13.4L15.8 7.9L17.4 9.3L10.9 16.5Z` }],
  CheckSquare: [{ f: 'M3 3H21V21H3ZM6.8 12.5L8.3 11L10.8 13.4L15.8 7.9L17.4 9.3L10.9 16.5Z' }],
  ChevronDown: [{ s: 'M5.6 9L12 15.4L18.4 9' }],
  ChevronLeft: [{ s: 'M15 5.6L8.6 12L15 18.4' }],
  ChevronRight: [{ s: 'M9 5.6L15.4 12L9 18.4' }],
  ChevronUp: [{ s: 'M5.6 15L12 8.6L18.4 15' }],
  ExternalLink: [{ s: 'M10.4 5H4.4V19.6H19V13.6M13.6 4H20V10.4M20 4L10.6 13.4' }],
  GripVertical: [{ f: [5, 12, 19].map((y) => `${R(7.4, y - 1.4, 2.8, 2.8, 0.3)}${R(13.8, y - 1.4, 2.8, 2.8, 0.3)}`).join('') }],
  Info: [{ f: `${DISC}M10.9 6.4H13.1V8.6H10.9ZM10.9 10.4H13.1V17.6H10.9Z` }],
  Link: [{ s: 'M10 14A4.4 4.4 0 0 0 16.2 14L19.4 10.8A4.4 4.4 0 0 0 13.2 4.6L11.6 6.2M14 10A4.4 4.4 0 0 0 7.8 10L4.6 13.2A4.4 4.4 0 0 0 10.8 19.4L12.4 17.8' }],
  Loader2: [{ s: 'M20.6 12A8.6 8.6 0 1 1 14.7 3.8' }],
  MoreHorizontal: [{ f: [4.8, 12, 19.2].map((x) => R(x - 1.6, 10.4, 3.2, 3.2, 0.4)).join('') }],
  Pause: [{ f: 'M5.6 4H10.2V20H5.6ZM13.8 4H18.4V20H13.8Z' }],
  Play: [{ f: 'M6 3.4L20 12L6 20.6Z' }],
  Plus: [{ s: 'M12 4.4V19.6M4.4 12H19.6' }],
  RefreshCw: [{ s: 'M4 11A8.2 8.2 0 0 1 18.6 7M20 13A8.2 8.2 0 0 1 5.4 17' }, { f: 'M20.6 3V9.6H14ZM3.4 21V14.4H10Z' }],
  RotateCw: [{ s: 'M20.2 12A8.2 8.2 0 1 1 17.6 6' }, { f: 'M20.8 2.6V9.4H14Z' }],
  SkipBack: [{ f: 'M4.4 4.4H7V19.6H4.4ZM19.6 4.4V19.6L8.4 12Z' }],
  SkipForward: [{ f: 'M17 4.4H19.6V19.6H17ZM4.4 4.4V19.6L15.6 12Z' }],
  Square: [{ s: 'M4.4 4.4H19.6V19.6H4.4Z' }],
  Undo2: [{ s: 'M4 8.6H14.4A5.4 5.4 0 0 1 14.4 19.4H10M8.8 3.8L4 8.6L8.8 13.4' }],
  X: [{ s: 'M5.4 5.4L18.6 18.6M18.6 5.4L5.4 18.6' }],
  XCircle: [{ f: `${DISC}M7.6 9.1L9.1 7.6L12 10.5L14.9 7.6L16.4 9.1L13.5 12L16.4 14.9L14.9 16.4L12 13.5L9.1 16.4L7.6 14.9L10.5 12Z` }],
};
