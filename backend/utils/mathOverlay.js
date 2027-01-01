'use strict';
/**
 * A block's maths layer (roadmap 5c, docs/MATHS_AND_TABLES.md): formulas DunneLens read from a
 * PDF, kept beside the page's own text and never in it. `block.mathOverlay` is
 * `[{start, end, latex, display}]`: offsets into `block.text`, ascending and apart; `latex` has
 * no delimiters. `block.text` stays exactly as the PDF's text layer has it.
 *
 * Copy in frontend/src/lib/mathOverlay.ts (Research's "Show typeset formulas"). Keep the two
 * in step.
 */

/**
 * The overlay's entries that fit `text`: ascending, inside it and not overlapping. Anything
 * else means the layer does not belong to this text (an edited block), so none of it is used.
 * @returns {{start:number,end:number,latex:string,display:boolean}[]}
 */
function validOverlay(text, overlay) {
  if (typeof text !== 'string' || !Array.isArray(overlay) || overlay.length === 0) return [];
  let last = 0;
  for (const o of overlay) {
    if (
      !o || !Number.isInteger(o.start) || !Number.isInteger(o.end) ||
      o.start < last || o.end <= o.start || o.end > text.length ||
      typeof o.latex !== 'string' || !o.latex.trim()
    ) {
      return [];
    }
    last = o.end;
  }
  return overlay;
}

/** The text with each overlaid span replaced by its formula, as \( … \) or \[ … \]. */
function applyMathOverlay(text, overlay) {
  const spans = validOverlay(text, overlay);
  if (!spans.length) return text;
  let out = '';
  let at = 0;
  for (const o of spans) {
    out += text.slice(at, o.start) + (o.display ? `\\[${o.latex}\\]` : `\\(${o.latex}\\)`);
    at = o.end;
  }
  return out + text.slice(at);
}

module.exports = { validOverlay, applyMathOverlay };
