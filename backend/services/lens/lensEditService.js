/**
 * Editing the Lens Reading (roadmap chunk 4a, docs/LENS_EDITING_AND_ANNOTATIONS.md).
 *
 * The reader can change, add, delete and reorder the blocks of a Lens chapter, and copy
 * passages from the original text into it. Every block says who wrote it:
 *   origin 'ai'      the synthesis wrote it (the default when the field is missing)
 *   origin 'edited'  AI text the reader changed
 *   origin 'quoted'  verbatim original text, with source {chapterId, blockId}
 *   origin 'yours'   text the reader wrote
 * so derived text is never shown as if it were the source, and the reader's own words are
 * never shown as if the AI had written (or sourced) them.
 *
 * Provenance rows (paragraph_attributions) are keyed by the index of a paragraph block. A save
 * re-indexes them by block id: unchanged AI paragraphs keep their row, edited ones keep their
 * paragraph-level sources but lose the sentence segments (they no longer describe the text),
 * quoted ones get an exact row, the reader's own get none. Nothing here calls the models or the
 * LLM; "Re-check sources" (provenanceResolver.verifyRepresentation) stays a separate action.
 *
 * Before every save, restore and re-synthesis of an edited chapter, the previous state goes
 * to smart_chapter_versions (migration v5).
 */
const { carriesLinks } = require('../../utils/linkedBlocks');
const crypto = require('crypto');
const { getDatabase } = require('../../db/database');
const smartChapterRepository = require('../../repositories/smartChapterRepository');
const attributionRepository = require('../../repositories/attributionRepository');
const chapterRepository = require('../../repositories/chapterRepository');
const semanticChunkRepository = require('../../repositories/semanticChunkRepository');
const { countWords } = require('../../utils/wordCount');
const { protectMath } = require('../../utils/mathSpans');

const ORIGINS = new Set(['ai', 'edited', 'quoted', 'yours']);
const EDITABLE_TYPES = new Set(['paragraph', 'heading', 'quote', 'list', 'code', 'separator', 'callout', 'table']);
const MAX_BLOCKS = 2000;
const MAX_TEXT = 20000;
const MAX_TOTAL = 2 * 1024 * 1024;
/** Shorter pastes are too likely to match by chance ("In 1848, the"). */
const MIN_QUOTE_DETECT = 40;
const KEEP_VERSIONS = 20;

class LensEditError extends Error {
  constructor(message, status = 400, code = 'invalid') {
    super(message);
    this.status = status;
    this.code = code;
  }
}

const newBlockId = () => `lp-${crypto.randomUUID().slice(0, 8)}`;
const norm = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();

/**
 * Text as the Research view shows it: inline Markdown markers removed ([text](url) -> text,
 * **, *, _, ~~, `). A selection in the page is in this form, not in the stored Markdown.
 */
const shown = (s) => {
  // Mathematics is shown whole (its _ and * are LaTeX, not emphasis).
  const p = protectMath(String(s ?? ''));
  return norm(p.restore(p.text
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/(\*\*|__|~~|`)/g, '')
    .replace(/(^|[^\w*])[*_]|[*_](?=[^\w*]|$)/g, '$1')));
};

/** Whether `needle` is in `hay`, as stored or as the page shows it. */
const containsText = (hay, needle) => norm(hay).includes(norm(needle)) || shown(hay).includes(shown(needle));

/** The chapter's blocks as stored (never null). */
function storedBlocks(smart) {
  const meta = smart?.metadata ?? {};
  if (Array.isArray(meta.canonicalBlocks) && meta.canonicalBlocks.length) return meta.canonicalBlocks;
  const content = String(smart?.content ?? '').trim();
  if (!content) return [];
  return content.split(/\n\s*\n/).map((t) => t.trim()).filter(Boolean).map((text) => ({ type: 'paragraph', text }));
}

/**
 * Blocks with ids. A block written before chunk 4a has none; it gets `lp-i<index>`, which is
 * stable for as long as the chapter is not edited (the first save stores it).
 */
function blocksWithIds(blocks) {
  return (blocks || []).map((b, i) => (b && typeof b === 'object' && !b.id ? { ...b, id: `lp-i${i}` } : b));
}

/** Ids for freshly synthesised blocks (synthesisService). */
function assignNewIds(blocks) {
  return (blocks || []).map((b) => (b && typeof b === 'object' ? { ...b, id: b.id || newBlockId() } : b));
}

const originOf = (b) => (ORIGINS.has(b?.origin) ? b.origin : 'ai');
const hasEdits = (smart) => storedBlocks(smart).some((b) => originOf(b) !== 'ai');

/** The block as Markdown, for smart_chapters.content (word count, search, the source check). */
function blockToMarkdown(b) {
  switch (b?.type) {
    case 'heading': return `${'#'.repeat(Math.min(6, Math.max(1, Number(b.level) || 2)))} ${b.text ?? ''}`;
    case 'quote': return String(b.text ?? '').split('\n').map((l) => `> ${l}`).join('\n');
    case 'callout': return `> **${b.title || 'Note'}:** ${b.text ?? ''}`;
    case 'list': return (b.items || []).map((it, i) => `${b.ordered ? `${i + 1}.` : '-'} ${typeof it === 'string' ? it : it?.text ?? ''}`).join('\n');
    case 'code': return `\`\`\`${b.language || ''}\n${b.text ?? ''}\n\`\`\``;
    case 'separator': return '---';
    case 'table': {
      const row = (cells) => `| ${(cells || []).map((c) => String(c ?? '').replace(/\n/g, ' ')).join(' | ')} |`;
      const headers = b.headers || [];
      return [row(headers), `| ${headers.map(() => '---').join(' | ')} |`, ...(b.rows || []).map(row)].join('\n');
    }
    default: return String(b?.text ?? '');
  }
}
const blocksToMarkdown = (blocks) => blocks.map(blockToMarkdown).filter((s) => s.trim()).join('\n\n');

/** Text that identifies a block for "did it change". Ignores fields the reader cannot edit. */
function blockText(b) {
  if (!b) return '';
  if (b.type === 'list') return JSON.stringify([b.ordered, (b.items || []).map((it) => (typeof it === 'string' ? it : it?.text ?? ''))]);
  if (b.type === 'table') return JSON.stringify([b.headers, b.rows]);
  if (b.type === 'heading') return `${b.level}|${b.text ?? ''}`;
  if (b.type === 'callout') return `${b.title}|${b.text ?? ''}`;
  return String(b.text ?? '');
}

// ── Source lookup ───────────────────────────────────────────────────────────

function sourceChaptersOf(bookId) {
  const db = getDatabase();
  return db.prepare('SELECT id FROM chapters WHERE book_id = ? ORDER BY number ASC').all(bookId)
    .map((r) => chapterRepository.getById(r.id))
    .filter(Boolean);
}

/** The original paragraph-like blocks of a source chapter. */
function sourceTextBlocks(chapter) {
  const blocks = Array.isArray(chapter?.canonical_blocks) ? chapter.canonical_blocks : [];
  return blocks.filter((b) => b && typeof b.text === 'string' && b.text.trim() && b.id != null);
}

/**
 * The semantic chunk that holds a source block (ids first, then the text itself). A very short
 * chapter shares a chunk with its neighbour, filed under one of them, so the book is asked last.
 */
function chunkForSourceBlock(chapter, block) {
  const chunks = semanticChunkRepository.getByChapterId(chapter.id) || [];
  const idsOf = (c) => {
    const cb = c.canonicalBlock;
    if (!cb) return [];
    if (Array.isArray(cb.blocks)) return cb.blocks.map((x) => x && x.id).filter(Boolean);
    return cb.id ? [cb.id] : [];
  };
  const byId = chunks.find((c) => idsOf(c).includes(block.id));
  if (byId) return byId;
  const probe = norm(block.text).slice(0, 200);
  return chunks.find((c) => norm(c.textContent).includes(probe))
    || semanticChunkRepository.findByBlockId(chapter.book_id, block.id);
}

/**
 * Where a pasted paragraph came from: the source block that contains it verbatim (whitespace
 * normalised). Null for short text or text that is not in the book.
 */
function findVerbatimSource(bookId, text, chapters) {
  const needle = norm(text);
  if (needle.length < MIN_QUOTE_DETECT) return null;
  for (const ch of chapters || sourceChaptersOf(bookId)) {
    for (const b of sourceTextBlocks(ch)) {
      if (norm(b.text).includes(needle)) return { chapterId: ch.id, blockId: b.id };
    }
  }
  return null;
}

// ── Versions ────────────────────────────────────────────────────────────────

function snapshot(smart, reason) {
  if (!smart || !smart.book_id) return null;
  const blocks = storedBlocks(smart);
  if (blocks.length === 0) return null;
  const db = getDatabase();
  // History belongs to a book (FK); a chapter of a cross-source outline has none to keep it in.
  if (!db.prepare('SELECT 1 FROM books WHERE id = ?').get(smart.book_id)) return null;
  const id = `scv-${crypto.randomUUID()}`;
  const attributions = attributionRepository.getBySmartChapterId(smart.id);
  db.prepare(`
    INSERT INTO smart_chapter_versions
      (id, smart_chapter_id, book_id, title, content, metadata_json, attributions_json, kind, reason, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(id, smart.id, smart.book_id, smart.title || null, smart.content || null,
    JSON.stringify(smart.metadata || {}), JSON.stringify(attributions),
    hasEdits(smart) ? 'edit' : 'ai', reason, new Date().toISOString());
  prune(smart.id);
  return id;
}

/** Keeps the newest KEEP_VERSIONS, plus the newest AI-only version (so it can always be restored). */
function prune(smartChapterId) {
  const db = getDatabase();
  const rows = db.prepare('SELECT id, kind FROM smart_chapter_versions WHERE smart_chapter_id = ? ORDER BY created_at DESC, rowid DESC').all(smartChapterId);
  const newestAi = rows.find((r) => r.kind === 'ai');
  const drop = rows.slice(KEEP_VERSIONS).filter((r) => r !== newestAi);
  const del = db.prepare('DELETE FROM smart_chapter_versions WHERE id = ?');
  for (const r of drop) del.run(r.id);
}

/** Saves every edited chapter of a book before something replaces them all. */
function snapshotEditedChapters(bookId, reason) {
  let saved = 0;
  for (const sc of smartChapterRepository.getByBookId(bookId)) {
    if (hasEdits(sc) && snapshot(sc, reason)) saved += 1;
  }
  return saved;
}

function countEditedChapters(bookId) {
  return smartChapterRepository.getByBookId(bookId).filter(hasEdits).length;
}

function listVersions(smartChapterId) {
  const smart = smartChapterRepository.getById(smartChapterId);
  if (!smart) throw new LensEditError(`Lens chapter not found: ${smartChapterId}`, 404, 'not_found');
  const rows = getDatabase().prepare(`
    SELECT id, kind, reason, created_at, title, content FROM smart_chapter_versions
    WHERE smart_chapter_id = ? ORDER BY created_at DESC, rowid DESC
  `).all(smartChapterId);
  return rows.map((r) => ({
    id: r.id, kind: r.kind, reason: r.reason, created_at: r.created_at, title: r.title,
    words: countWords(r.content || ''),
  }));
}

// ── What DunneLens wrote, for an edited block ───────────────────────────────
//
// An edited block keeps `ai: { block, row }`: the block as DunneLens wrote it (no id, origin or
// ai of its own) and its provenance row then (or null). Saves set it; for blocks edited before it
// existed it comes from the newest version DunneLens wrote (prune always keeps one).

/** Copy of a block as DunneLens wrote it, without the fields that say who changed it. */
function aiCopy(b) {
  const { id: _id, origin: _o, ai: _a, source: _s, ...rest } = b || {};
  return rest;
}

/** Block id -> { block, row } from the newest AI-only version of this chapter. */
function aiOriginalsFromHistory(smartChapterId) {
  const v = getDatabase().prepare(`
    SELECT metadata_json, attributions_json FROM smart_chapter_versions
    WHERE smart_chapter_id = ? AND kind = 'ai' ORDER BY created_at DESC, rowid DESC LIMIT 1
  `).get(smartChapterId);
  const out = new Map();
  if (!v) return out;
  let meta = {};
  let attrs = [];
  try { meta = JSON.parse(v.metadata_json) || {}; } catch { meta = {}; }
  try { attrs = JSON.parse(v.attributions_json) || []; } catch { attrs = []; }
  const rowAt = new Map((Array.isArray(attrs) ? attrs : []).map((r) => [r.paragraph_index, r]));
  let pi = 0;
  for (const b of blocksWithIds(storedBlocks({ metadata: meta }))) {
    const row = carriesLinks(b) ? rowAt.get(pi) || null : null;
    if (carriesLinks(b)) pi += 1;
    if (originOf(b) === 'ai') out.set(b.id, { block: aiCopy(b), row });
  }
  return out;
}

/**
 * The chapter as the Reader gets it: every edited block carries `ai` (from the save, else from
 * history) so the Reader can mark the changed words and offer Undo my edit. Read only.
 */
function withAiOriginals(smart) {
  const blocks = smart?.metadata?.canonicalBlocks;
  if (!Array.isArray(blocks) || !blocks.some((b) => originOf(b) === 'edited' && !b.ai)) return smart;
  const fromHistory = aiOriginalsFromHistory(smart.id);
  const withIds = blocksWithIds(blocks);
  return {
    ...smart,
    metadata: {
      ...smart.metadata,
      canonicalBlocks: withIds.map((b) => (originOf(b) === 'edited' && !b.ai && fromHistory.has(b.id) ? { ...b, ai: fromHistory.get(b.id) } : b)),
    },
  };
}

// ── Saving ──────────────────────────────────────────────────────────────────

function cleanBlock(raw, i) {
  if (!raw || typeof raw !== 'object') throw new LensEditError(`Block ${i + 1} is not a block.`);
  if (!EDITABLE_TYPES.has(raw.type)) throw new LensEditError(`Block ${i + 1} has an unknown type.`);
  const b = { ...raw };
  delete b.ai; // what DunneLens wrote is the server's to keep, never the client's to set
  if (b.id != null && (typeof b.id !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(b.id))) {
    throw new LensEditError(`Block ${i + 1} has an invalid id.`);
  }
  if (typeof b.text === 'string') {
    b.text = b.text.replace(/\r\n?/g, '\n');
    if (b.type === 'paragraph' || b.type === 'heading') b.text = b.text.replace(/\s*\n\s*/g, ' ').trim();
    if (b.text.length > MAX_TEXT) throw new LensEditError(`Block ${i + 1} is too long.`);
  }
  if ((b.type === 'paragraph' || b.type === 'heading') && !String(b.text ?? '').trim()) return null; // emptied = deleted
  if (b.type === 'heading') b.level = Math.min(4, Math.max(1, Number(b.level) || 2));
  if (b.origin != null && !ORIGINS.has(b.origin)) throw new LensEditError(`Block ${i + 1} has an unknown origin.`);
  return b;
}

/** The exact attribution row for a quoted paragraph. */
function quotedAttribution(smartId, index, block, sentenceCount) {
  const src = block.source || {};
  const chapter = src.chapterId ? chapterRepository.getById(src.chapterId) : null;
  const sb = chapter && sourceTextBlocks(chapter).find((x) => x.id === src.blockId);
  const chunk = sb ? chunkForSourceBlock(chapter, sb) : null;
  if (!chunk) return null;
  return {
    id: `attr-${smartId}-${index}`,
    smart_chapter_id: smartId,
    paragraph_index: index,
    segments: [{ sentence_start: 0, sentence_end: Math.max(0, sentenceCount - 1), chunk_ids: [chunk.id], chunk_id: chunk.id }],
    source_chunk_ids: [chunk.id],
    weights: { [chunk.id]: 1, sentence_splitter_version: require('../semantic/provenanceResolver').SENTENCE_SPLITTER_VERSION, quoted: true },
    method: 'quoted',
    confidence: 'high',
    grounded: true,
    fell_back: false,
  };
}

/**
 * Replaces a Lens chapter's blocks.
 * @param {string} smartChapterId
 * @param {{ baseVersion?: string, blocks: object[] }} body  baseVersion: the updated_at the editor loaded
 */
function saveBlocks(smartChapterId, body = {}, opts = {}) {
  /** Block id -> provenance row: blocks put back as DunneLens wrote them (revertEdit). */
  const restored = opts.restored || new Map();
  const smart = smartChapterRepository.getById(smartChapterId);
  if (!smart) throw new LensEditError(`Lens chapter not found: ${smartChapterId}`, 404, 'not_found');
  if (smart.status === 'generating') throw new LensEditError('This chapter is being written right now. Try again when it has finished.', 409, 'generating');
  if (body.baseVersion != null && body.baseVersion !== smart.updated_at) {
    throw new LensEditError('This chapter changed since you opened it. Reload it and make your change again.', 409, 'stale');
  }
  if (!Array.isArray(body.blocks)) throw new LensEditError('blocks must be a list.');
  if (body.blocks.length > MAX_BLOCKS) throw new LensEditError('Too many blocks.');
  if (JSON.stringify(body.blocks).length > MAX_TOTAL) throw new LensEditError('The chapter is too large.');

  const oldBlocks = blocksWithIds(storedBlocks(smart));
  const oldById = new Map(oldBlocks.map((b) => [b.id, b]));
  // Old paragraph index of each paragraph block id, and its attribution row.
  const oldAttr = new Map(attributionRepository.getBySmartChapterId(smart.id).map((r) => [r.paragraph_index, r]));
  const oldParaRow = new Map();
  let pi = 0;
  for (const b of oldBlocks) {
    if (carriesLinks(b)) { oldParaRow.set(b.id, oldAttr.get(pi) || null); pi += 1; }
  }

  let sourceChapters = null; // loaded on first need
  let history = null; // aiOriginalsFromHistory, loaded on first need
  const aiOf = (old) => {
    if (!old) return null;
    if (originOf(old) === 'ai') return { block: aiCopy(old), row: carriesLinks(old) ? oldParaRow.get(old.id) || null : null };
    if (old.ai) return old.ai;
    if (history === null) history = aiOriginalsFromHistory(smart.id);
    return history.get(old.id) || null;
  };
  const seen = new Set();
  const blocks = [];
  body.blocks.forEach((raw, i) => {
    const b = cleanBlock(raw, i);
    if (!b) return;
    if (!b.id || seen.has(b.id)) b.id = newBlockId();
    seen.add(b.id);
    const old = oldById.get(b.id);
    if (restored.has(b.id)) {
      // Put back as DunneLens wrote it (Undo my edit): an AI block again.
      delete b.origin;
      delete b.source;
    } else if (old && blockText(old) === blockText(b)) {
      // Unchanged: keep what the stored block says about itself.
      b.origin = old.origin;
      if (old.source) b.source = old.source; else delete b.source;
      if (Array.isArray(old.sentences)) b.sentences = old.sentences;
      if (old.ai && originOf(old) === 'edited') b.ai = old.ai;
    } else {
      delete b.sentences; // offsets into the old text
      const was = old ? originOf(old) : null;
      if (b.type === 'paragraph' || b.type === 'quote') {
        if (sourceChapters === null) sourceChapters = sourceChaptersOf(smart.book_id);
        // A block that names its source is believed only if its text is in that source block.
        const named = b.origin === 'quoted' && b.source && typeof b.source === 'object'
          ? sourceChapters.find((c) => c.id === b.source.chapterId)
          : null;
        const namedBlock = named && sourceTextBlocks(named).find((x) => x.id === b.source.blockId);
        const found = namedBlock && containsText(namedBlock.text, b.text)
          ? { chapterId: named.id, blockId: namedBlock.id }
          : findVerbatimSource(smart.book_id, b.text, sourceChapters);
        if (found) { b.origin = 'quoted'; b.source = found; }
        else { b.origin = was === 'ai' || was === 'edited' ? 'edited' : 'yours'; delete b.source; }
      } else {
        b.origin = was === 'ai' || was === 'edited' ? 'edited' : 'yours';
        delete b.source;
      }
    }
    if (b.origin === 'edited') {
      const ai = aiOf(old);
      if (ai && blockText(ai.block) === blockText(b)) {
        // Typed back to what DunneLens wrote: it is DunneLens's again, with its sources.
        Object.assign(b, ai.block);
        delete b.origin;
        restored.set(b.id, ai.row);
      } else if (ai) {
        b.ai = ai;
      }
    }
    if (!b.origin || b.origin === 'ai') delete b.origin;
    blocks.push(b);
  });

  // Provenance, re-indexed by block id.
  const { splitIntoSentences } = require('../semantic/provenanceResolver');
  const rows = [];
  let index = 0;
  for (const b of blocks) {
    if (!carriesLinks(b)) continue;
    const origin = originOf(b);
    const prev = restored.has(b.id) ? restored.get(b.id) : oldParaRow.get(b.id);
    if (origin === 'quoted') {
      const row = quotedAttribution(smart.id, index, b, splitIntoSentences(b.text).length);
      if (row) rows.push(row);
    } else if (origin === 'ai' && prev) {
      rows.push({ ...prev, id: `attr-${smart.id}-${index}`, smart_chapter_id: smart.id, paragraph_index: index });
    } else if (origin === 'edited' && prev && prev.source_chunk_ids?.length) {
      rows.push({
        ...prev,
        id: `attr-${smart.id}-${index}`,
        paragraph_index: index,
        segments: [],
        weights: { ...(prev.weights || {}), edited: true },
        anchors: null, // they are for the words as they were
      });
    }
    index += 1;
  }

  const db = getDatabase();
  const apply = db.transaction(() => {
    snapshot(smart, opts.reason || 'edit');
    smartChapterRepository.update(smart.id, {
      content: blocksToMarkdown(blocks),
      metadata_json: { ...(smart.metadata || {}), canonicalBlocks: blocks, edited_at: new Date().toISOString() },
    });
    attributionRepository.deleteBySmartChapterId(smart.id);
    if (rows.length) attributionRepository.createBatch(rows);
  });
  apply();
  return smartChapterRepository.getById(smart.id);
}

// ── Where a copied passage goes ─────────────────────────────────────────────

function placeNearSourceEnabled() {
  try {
    return require('../settings/settingsService').get()?.placeQuotesNearSource !== false;
  } catch {
    return true;
  }
}

/** A Lens paragraph citing this many chunks or more is an overview, not "about" one passage. */
const OVERVIEW_CITES = 4;

/** Compares two source positions [chapter number, chunk sequence, block index]. */
const cmpPos = (a, b) => (a[0] - b[0]) || (a[1] - b[1]) || (a[2] - b[2]);

/**
 * Source positions for one book: every chunk's [chapter number, sequence, -1], and a function
 * for a source block's [chapter number, its chunk's sequence, block index in its chapter].
 */
function sourcePositions(bookId) {
  const db = getDatabase();
  const chunkPos = new Map();
  for (const r of db.prepare(`
    SELECT s.id, s.sequence, c.number FROM semantic_chunks s JOIN chapters c ON c.id = s.chapter_id
    WHERE s.book_id = ?
  `).all(bookId)) {
    chunkPos.set(r.id, [Number(r.number) || 0, Number(r.sequence) || 0, -1]);
  }
  const chapterCache = new Map();
  const blockPos = (src) => {
    if (!src || !src.chapterId) return null;
    if (!chapterCache.has(src.chapterId)) chapterCache.set(src.chapterId, chapterRepository.getById(src.chapterId));
    const ch = chapterCache.get(src.chapterId);
    if (!ch) return null;
    const blocks = sourceTextBlocks(ch);
    const idx = blocks.findIndex((x) => x.id === src.blockId);
    if (idx < 0) return null;
    const chunk = chunkForSourceBlock(ch, blocks[idx]);
    const seq = chunk && chunkPos.has(chunk.id) ? chunkPos.get(chunk.id)[1] : 0;
    return [Number(ch.number) || 0, seq, idx];
  };
  return { chunkPos, blockPos };
}

/**
 * Where a passage copied from the original goes in a Lens chapter (setting placeQuotesNearSource):
 *  1. Below the Lens paragraph most specifically about it: of the paragraphs citing its chunk, the
 *     one citing the fewest chunks, earliest on a tie. A paragraph citing OVERVIEW_CITES chunks or
 *     more is an overview (a closing summary cites them all) and is skipped. Quotes already below
 *     that paragraph stay in source order with the new one.
 *  2. Else by its place in the original: each block takes the earliest position it cites (a
 *     quote, its own; a block citing nothing, the one before it), and the passage goes before
 *     the first block that comes later in the original, and before that block's headings.
 *  3. Else (nothing later) at the end.
 */
function placeNearSource(smart, blocks, chapter, sb) {
  const chunk = chunkForSourceBlock(chapter, sb);
  const { chunkPos, blockPos } = sourcePositions(smart.book_id);
  const qPos = blockPos({ chapterId: chapter.id, blockId: sb.id });
  if (!qPos) return blocks.length;

  const rows = new Map(attributionRepository.getBySmartChapterId(smart.id).map((r) => [r.paragraph_index, r]));
  const citesOf = new Map(); // block index -> chunk ids of a non-quoted paragraph
  let pIdx = -1;
  blocks.forEach((b, i) => {
    if (!carriesLinks(b)) return;
    pIdx += 1;
    if (originOf(b) === 'quoted') return;
    const ids = rows.get(pIdx)?.source_chunk_ids;
    if (Array.isArray(ids) && ids.length) citesOf.set(i, ids);
  });
  const isQuoted = (b) => originOf(b) === 'quoted' && b.source;

  // 1. The paragraph most specifically about this passage.
  if (chunk) {
    let best = -1;
    for (const [i, ids] of citesOf) {
      if (!ids.includes(chunk.id) || ids.length >= OVERVIEW_CITES) continue;
      if (best < 0 || ids.length < citesOf.get(best).length) best = i;
    }
    if (best >= 0) {
      let at = best + 1;
      while (at < blocks.length && isQuoted(blocks[at])) {
        const p = blockPos(blocks[at].source);
        if (!p || cmpPos(p, qPos) > 0) break;
        at += 1;
      }
      return at;
    }
  }

  // 2. By position in the original.
  let prev = null;
  const pos = blocks.map((b, i) => {
    let p = null;
    if (isQuoted(b)) p = blockPos(b.source);
    else if (citesOf.has(i)) {
      for (const id of citesOf.get(i)) {
        const cp = chunkPos.get(id);
        if (cp && (!p || cmpPos(cp, p) < 0)) p = cp;
      }
    } else if (b.type !== 'heading') p = prev;
    if (p) prev = p;
    return p;
  });
  const next = pos.findIndex((p) => p && cmpPos(p, qPos) > 0);
  if (next < 0) return blocks.length;
  let at = next;
  // Before the headings that open the later block's section (never above the chapter's first block).
  while (at > 1 && blocks[at - 1].type === 'heading') at -= 1;
  return at;
}

/**
 * Copies original text into the Lens chapter as a quoted paragraph.
 * @param {{ sourceChapterId: string, blockId: string, text?: string, afterBlockId?: string|null }} body
 *   text: the selected part of the block (must be in it verbatim); omitted = the whole block
 */
function quoteFromSource(smartChapterId, body = {}) {
  const smart = smartChapterRepository.getById(smartChapterId);
  if (!smart) throw new LensEditError(`Lens chapter not found: ${smartChapterId}`, 404, 'not_found');
  const chapter = body.sourceChapterId ? chapterRepository.getById(body.sourceChapterId) : null;
  if (!chapter || chapter.book_id !== smart.book_id) throw new LensEditError('That original chapter is not part of this book.', 404, 'not_found');
  const sb = sourceTextBlocks(chapter).find((b) => b.id === body.blockId);
  if (!sb) throw new LensEditError('That passage is not in the original chapter.', 404, 'not_found');
  let text = sb.text.trim();
  if (typeof body.text === 'string' && body.text.trim()) {
    // As stored when it is (keeps its markup); else as the page showed it.
    if (norm(sb.text).includes(norm(body.text))) text = norm(body.text);
    else if (shown(sb.text).includes(shown(body.text))) text = shown(body.text);
    else throw new LensEditError('The selected text is not in that passage.');
  }

  const blocks = blocksWithIds(storedBlocks(smart));
  const quoted = { id: newBlockId(), type: 'paragraph', text, origin: 'quoted', source: { chapterId: chapter.id, blockId: sb.id } };

  let at = blocks.length;
  if (body.afterBlockId) {
    const i = blocks.findIndex((b) => b.id === body.afterBlockId);
    if (i >= 0) at = i + 1;
  } else if (placeNearSourceEnabled()) {
    at = placeNearSource(smart, blocks, chapter, sb);
  }
  blocks.splice(at, 0, quoted);
  const saved = saveBlocks(smart.id, { blocks });
  return { smartChapter: saved, blockId: quoted.id };
}

/**
 * The Lens chapter written from a source passage: the one whose planned sources include the
 * passage's chunk, else one planned from the same original chapter. Null when none is written.
 */
function lensChapterFor(bookId, sourceChapterId, blockId) {
  const chapter = chapterRepository.getById(sourceChapterId);
  if (!chapter || chapter.book_id !== bookId) return null;
  const sb = sourceTextBlocks(chapter).find((b) => b.id === blockId);
  const chunk = sb ? chunkForSourceBlock(chapter, sb) : null;
  const sameChapterChunks = new Set((semanticChunkRepository.getByChapterId(chapter.id) || []).map((c) => c.id));
  const written = smartChapterRepository.getByBookId(bookId).filter((sc) => sc.status === 'generated');
  const planned = (sc) => {
    const ids = Array.isArray(sc.planned_source_section_ids) && sc.planned_source_section_ids.length
      ? sc.planned_source_section_ids
      : (sc.metadata && Array.isArray(sc.metadata.provenance) ? sc.metadata.provenance : []);
    return ids;
  };
  return (chunk && written.find((sc) => planned(sc).includes(chunk.id)))
    || written.find((sc) => planned(sc).some((id) => sameChapterChunks.has(id)))
    || null;
}

/** Copies original text into the Lens chapter written from it (or the one named). */
function quoteIntoBook(bookId, body = {}) {
  const smartId = body.smartChapterId || lensChapterFor(bookId, body.sourceChapterId, body.blockId)?.id;
  if (!smartId) {
    throw new LensEditError('No Lens chapter is written from this part of the book yet. Compress it first, or choose a chapter.', 409, 'no_lens_chapter');
  }
  const smart = smartChapterRepository.getById(smartId);
  if (!smart || smart.book_id !== bookId) throw new LensEditError('That Lens chapter is not part of this book.', 404, 'not_found');
  const out = quoteFromSource(smartId, body);
  return { ...out, smartChapterId: smartId };
}

/**
 * Undo my edit: puts one edited block back as DunneLens wrote it, with its provenance row, in
 * one save (the current state goes to history first, reason 'undo-edit').
 */
function revertEdit(smartChapterId, blockId, body = {}) {
  const smart = smartChapterRepository.getById(smartChapterId);
  if (!smart) throw new LensEditError(`Lens chapter not found: ${smartChapterId}`, 404, 'not_found');
  const blocks = blocksWithIds(storedBlocks(withAiOriginals(smart)));
  const i = blocks.findIndex((b) => b.id === blockId);
  if (i < 0) throw new LensEditError('That passage is not in this chapter.', 404, 'not_found');
  const b = blocks[i];
  if (originOf(b) !== 'edited') throw new LensEditError('That passage is not an edit of what DunneLens wrote.', 409, 'not_edited');
  if (!b.ai || !b.ai.block) throw new LensEditError('What DunneLens wrote here is no longer known. Use History to restore an earlier version.', 409, 'no_original');
  const next = [...blocks];
  next[i] = { ...b.ai.block, id: b.id };
  return saveBlocks(smartChapterId, { baseVersion: body.baseVersion, blocks: next }, {
    restored: new Map([[b.id, b.ai.row || null]]),
    reason: 'undo-edit',
  });
}

/** Puts a saved version back (the current state is saved first, so this can be undone too). */
function restoreVersion(smartChapterId, versionId) {
  const smart = smartChapterRepository.getById(smartChapterId);
  if (!smart) throw new LensEditError(`Lens chapter not found: ${smartChapterId}`, 404, 'not_found');
  if (smart.status === 'generating') throw new LensEditError('This chapter is being written right now. Try again when it has finished.', 409, 'generating');
  const db = getDatabase();
  const v = db.prepare('SELECT * FROM smart_chapter_versions WHERE id = ? AND smart_chapter_id = ?').get(versionId, smartChapterId);
  if (!v) throw new LensEditError('That version is not in this chapter\'s history.', 404, 'not_found');
  let meta = {};
  let attrs = [];
  try { meta = JSON.parse(v.metadata_json); } catch { meta = {}; }
  try { attrs = JSON.parse(v.attributions_json); } catch { attrs = []; }

  db.transaction(() => {
    snapshot(smart, 'restore');
    smartChapterRepository.update(smart.id, {
      title: v.title || smart.title,
      status: 'generated',
      content: v.content,
      metadata_json: meta,
    });
    attributionRepository.deleteBySmartChapterId(smart.id);
    const rows = (Array.isArray(attrs) ? attrs : []).map((r) => ({ ...r, smart_chapter_id: smart.id }));
    if (rows.length) attributionRepository.createBatch(rows);
  })();
  return smartChapterRepository.getById(smart.id);
}

module.exports = {
  LensEditError,
  storedBlocks,
  saveBlocks,
  revertEdit,
  withAiOriginals,
  quoteFromSource,
  quoteIntoBook,
  lensChapterFor,
  restoreVersion,
  listVersions,
  snapshot,
  snapshotEditedChapters,
  countEditedChapters,
  hasEdits,
  blocksWithIds,
  assignNewIds,
  blocksToMarkdown,
  findVerbatimSource,
  originOf,
  shown,
};
