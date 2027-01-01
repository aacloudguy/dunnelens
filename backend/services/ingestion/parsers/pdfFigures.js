'use strict';
/**
 * Which pictures and drawings on a PDF's page are figures, and which words belong to them
 * (docs/PDF_IMPORT.md). The sidecar says where graphics are (`page.graphics`); most drawings are
 * rules, table lines and frames around text. Pure: the pictures are drawn later (pdfFigureClient).
 *
 * Words inside a figure leave the running text and are kept as the figure's `sourceText`. So a
 * drawing with text in it is a figure only when a caption says so.
 */

const FIGURE_CAPTION = /^(?:fig(?:ure|\.)?|chart|map|exhibit|plate|diagram|illustration|photo(?:graph)?)\s*[A-Z]?\d+(?:[.\-–]\d+)*\s*(?:[.:|–—-]|\(?\p{Lu}|$)/iu;
const OTHER_CAPTION = /^(?:table|algorithm|listing|box)\s*[A-Z]?\d+/i;

const JOIN = 24; // points between the parts of one figure
const JOIN_ON_TITLE_PAGE = 120;
const CAPTION_REACH = 48;
const LABEL_REACH = 14;
const MIN_SIDE = 48;
const MAX_LOOSE_WORDS = 25;
const PAGE_SHARE = 0.85;

const wordsOf = (pieces) => pieces.reduce((n, p) => n + p.text.split(/\s+/).filter(Boolean).length, 0);
const join = (a, b) => ({
  x0: Math.min(a.x0, b.x0), top: Math.min(a.top, b.top), x1: Math.max(a.x1, b.x1), bottom: Math.max(a.bottom, b.bottom),
  image: a.image || b.image,
});
const gapX = (a, b) => Math.max(a.x0, b.x0) - Math.min(a.x1, b.x1);
const gapY = (a, b) => Math.max(a.top, b.top) - Math.min(a.bottom, b.bottom);
const inside = (p, box) => {
  const [x, y] = [(p.x0 + p.x1) / 2, (p.top + p.bottom) / 2];
  return x >= box.x0 && x <= box.x1 && y >= box.top && y <= box.bottom;
};
const isCaption = (p) => FIGURE_CAPTION.test(p.text) || OTHER_CAPTION.test(p.text);

/** Parts close together are one figure, unless a caption or a line of prose stands between them. */
function joinParts(parts, pieces, reach) {
  const out = [...parts];
  for (let changed = true; changed;) {
    changed = false;
    for (let i = 0; i < out.length && !changed; i += 1) {
      for (let k = i + 1; k < out.length && !changed; k += 1) {
        const [a, b] = [captionOf(out[i], pieces), captionOf(out[k], pieces)];
        const isBeside = gapY(out[i], out[k]) < 0 && gapX(out[i], out[k]) <= 2 * JOIN;
        const oneCaption = (a?.isFigure && a.piece === b?.piece) || (isBeside && Boolean(a?.isFigure) !== Boolean(b?.isFigure));
        if (!oneCaption && (gapX(out[i], out[k]) > reach || gapY(out[i], out[k]) > reach)) continue;
        const whole = join(out[i], out[k]);
        const parted = pieces.some((p) => (isCaption(p) || p.text.length > 60) && inside(p, whole) && !inside(p, out[i]) && !inside(p, out[k]));
        if (parted) continue;
        out[i] = whole;
        out.splice(k, 1);
        changed = true;
      }
    }
  }
  return out;
}

function captionOf(box, pieces) {
  let best = null;
  for (const p of pieces.filter(isCaption)) {
    if (gapX(p, box) > 0) continue;
    const away = Math.max(0, gapY(p, box));
    if (away <= CAPTION_REACH && (!best || away < best.away)) best = { piece: p, away, isFigure: FIGURE_CAPTION.test(p.text) };
  }
  return best;
}

/**
 * @param {{width:number, height:number, graphics?: Array}} page
 * @param {object[]} pieces the page's text and tables (pdfLayout.js, toPiece)
 * @param {number} body the size of the book's text
 * @returns {Array<{box: number[], pieces: object[]}>} box: [x0, top, x1, bottom]
 */
function findFigures(page, pieces, body) {
  const tables = pieces.filter((p) => p.block);
  const text = pieces.filter((p) => !p.block);
  const area = page.width * page.height;
  const parts = (page.graphics || [])
    .map(([x0, top, x1, bottom, kind]) => ({ x0, top, x1, bottom, image: kind === 'image' }))
    .filter((g) => !tables.some((t) => gapX(g, t) < 0 && gapY(g, t) < 0))
    // A coloured page or a scan behind its own text is no figure; a cover is.
    .filter((g) => (g.x1 - g.x0) * (g.bottom - g.top) < PAGE_SHARE * area || wordsOf(text) < 60);

  const figures = [];
  for (let box of joinParts(parts, text, wordsOf(text) < 60 ? JOIN_ON_TITLE_PAGE : JOIN)) {
    const caption = captionOf(box, text);
    const within = text.filter((p) => inside(p, box) && p !== caption?.piece);
    if (caption?.isFigure) {
      // A frame around paragraphs, near a figure's caption.
      if (within.filter((p) => p.text.length > 50 && p.size > body - 0.6).length >= 3) continue;
      // Names of parts often stand between the drawing and its caption.
      const low = Math.min(box.bottom, caption.piece.bottom);
      const high = Math.max(box.top, caption.piece.top);
      for (const p of text) {
        if (p === caption.piece || p.top < low - 2 || p.bottom > high + 2 || gapX(p, box) > 0 || p.text.length > 40) continue;
        if (caption.piece.top >= box.bottom - 2) box = join(box, p);
      }
    } else if (caption && !box.image) {
      continue;
    } else {
      if (Math.min(box.x1 - box.x0, box.bottom - box.top) < MIN_SIDE) continue;
      if (!box.image && wordsOf(within) > MAX_LOOSE_WORDS) continue;
    }
    // Numbers and names along the edges of a chart.
    for (let round = 0; round < 3; round += 1) {
      const near = text.filter((p) => !inside(p, box) && !isCaption(p) && (p.text.length <= 40 || !/\p{L}/u.test(p.text)) && p.size < body - 0.4
        && gapX(p, box) <= LABEL_REACH && gapY(p, box) <= LABEL_REACH);
      if (!near.length) break;
      box = near.reduce(join, box);
    }
    const below = caption && caption.piece.top >= box.bottom - 6 ? caption.piece.top : page.height;
    figures.push({
      box: [Math.max(0, box.x0 - 3), Math.max(0, box.top - 3), Math.min(page.width, box.x1 + 3), Math.min(below, box.bottom + 3)]
        .map((n) => Math.round(n * 10) / 10),
      pieces: text.filter((p) => inside(p, box) && !isCaption(p)),
    });
  }
  // Growing over their labels, two can come to share words: the first keeps them.
  const taken = new Set();
  return figures.map((f) => {
    const own = f.pieces.filter((p) => !taken.has(p));
    own.forEach((p) => taken.add(p));
    return { ...f, pieces: own };
  });
}

module.exports = { findFigures };
