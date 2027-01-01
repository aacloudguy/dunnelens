'use strict';
/**
 * Detected PDF tables placed among a page's text (roadmap 5b, docs/MATHS_AND_TABLES.md).
 *
 * The sidecar (parse/pdf_tables.py) returns each ruled table's box in PDF user space, which is
 * the space pdfjs reports text in (x from the left, y up from the bottom; a span's y is its
 * baseline). Spans inside a box leave the text flow; the table takes their place as one
 * block, and keeps them verbatim as `sourceText` so Research can show the original
 * ("Show as text"). A table with no spans inside it is dropped: Research never shows text the
 * page's text layer does not have. A table whose cells miss any character of the text inside
 * its box is dropped too, and those lines stay text: the grid must never hide a word of the
 * page (PyMuPDF can leave a cell empty, as on FIPS 197 page 15).
 *
 * Detected table blocks carry `detected: 'pdf'`. (Not `origin`: that names who wrote a Lens
 * block, chunk 4a.)
 */

const SLACK = 2; // points around the box: rules are drawn on the cell edges

/** @param {{x:number,y:number}} span @param {number[]} bbox [x0, y0, x1, y1] */
function spanInBox(span, bbox) {
  const [x0, y0, x1, y1] = bbox;
  return span.x >= x0 - SLACK && span.x <= x1 + SLACK && span.y >= y0 - SLACK && span.y <= y1 + SLACK;
}

/** Non-space characters, NFKC (ligatures and compatibility forms compare equal), counted. */
function charCounts(text) {
  const counts = new Map();
  for (const ch of String(text).normalize('NFKC').replace(/\s+/g, '')) counts.set(ch, (counts.get(ch) || 0) + 1);
  return counts;
}

/**
 * True when the table's cells hold every non-space character of the text inside its box.
 * (Cells may hold more: PyMuPDF sometimes reads a glyph pdfjs does not report.)
 */
function cellsCoverText(table, spans) {
  const cells = charCounts([...(table.headers || []), ...(table.rows || []).flat()].join(' '));
  for (const [ch, n] of charCounts(spans.map((s) => s.text).join(' '))) {
    if ((cells.get(ch) || 0) < n) return false;
  }
  return true;
}

/**
 * Splits a page's spans between the flow and the tables. A table that would hide some of its
 * text (cellsCoverText) gives its spans back to the flow.
 * @param {Array<{text:string,x:number,y:number}>} spans
 * @param {Array<{bbox:number[],headers:string[],rows:string[][]}>} tables this page's tables
 * @returns {{flowSpans: object[], groups: Array<{table: object, spans: object[]}>}}
 */
function partitionSpans(spans, tables) {
  if (!Array.isArray(tables) || tables.length === 0) return { flowSpans: spans, groups: [] };
  const groups = tables.map((table) => ({ table, spans: [] }));
  const flowSpans = [];
  for (const span of spans) {
    const g = groups.find((gr) => spanInBox(span, gr.table.bbox));
    if (g) g.spans.push(span);
    else flowSpans.push(span);
  }
  const kept = [];
  for (const g of groups) {
    if (g.spans.length === 0) continue;
    if (cellsCoverText(g.table, g.spans)) kept.push(g);
    else flowSpans.push(...g.spans);
  }
  return { flowSpans, groups: kept };
}

/**
 * The table block for one group. `lines` are the group's spans grouped into lines, top first, so sourceText reads as the page does.
 */
function tableBlock(group, lines, pageNum) {
  const sourceText = lines
    .map((line) => line.map((s) => String(s.text).trim()).join(' ').replace(/\s+/g, ' ').trim())
    .filter(Boolean)
    .join('\n');
  return {
    id: `blk-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`,
    type: 'table',
    headers: group.table.headers || [],
    rows: group.table.rows || [],
    detected: 'pdf',
    sourceText,
    sourcePage: pageNum,
  };
}

/** Tables from the sidecar, by page number. */
function tablesByPage(tables) {
  const map = new Map();
  for (const t of tables || []) {
    if (!map.has(t.page)) map.set(t.page, []);
    map.get(t.page).push(t);
  }
  return map;
}

module.exports = { partitionSpans, tableBlock, tablesByPage, spanInBox, cellsCoverText };
