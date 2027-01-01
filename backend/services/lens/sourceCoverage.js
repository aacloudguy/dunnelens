'use strict';
/**
 * Which passages of the original a Lens chapter was made from, and which of them it links to: the
 * marks "Not linked from this chapter" in the Reader's Compare pane. Read-only, no model.
 *
 * It speaks of links, not of what was left out: a link names a passage, so words dropped inside a
 * linked passage do not show here.
 */
const smartChapterRepository = require('../../repositories/smartChapterRepository');
const attributionRepository = require('../../repositories/attributionRepository');
const semanticChunkRepository = require('../../repositories/semanticChunkRepository');
const { contentIds } = require('../synthesis/sourceNotes');
const { chaptersOfChunk, chapterById, chunkBlockIds } = require('../semantic/chunkChapters');

/** The chunks a Lens chapter was compressed from. Notes that only cite are not among them. */
function plannedChunkIds(smart) {
  const planned = smart.planned_source_section_ids;
  if (Array.isArray(planned) && planned.length) return contentIds(planned, (id) => semanticChunkRepository.getById(id));
  return Array.isArray(smart.metadata?.provenance) ? smart.metadata.provenance : [];
}

/** Every chunk some attribution rows link to, from the paragraphs and from their sentences. */
function linkedChunkIds(rows) {
  const ids = new Set();
  for (const row of rows) {
    if (Array.isArray(row.source_chunk_ids)) row.source_chunk_ids.forEach((id) => ids.add(id));
    for (const seg of Array.isArray(row.segments) ? row.segments : []) {
      if (Array.isArray(seg.chunk_ids)) seg.chunk_ids.forEach((id) => ids.add(id));
      else if (seg.chunk_id) ids.add(seg.chunk_id);
    }
  }
  return ids;
}

/** Whether every paragraph DunneLens wrote has had its source check (the reader's own words have none). */
function isChecked(smart, rows) {
  if (rows.length === 0) return false;
  const have = new Set(rows.map((r) => r.paragraph_index));
  const blocks = Array.isArray(smart.metadata?.canonicalBlocks) ? smart.metadata.canonicalBlocks : [];
  return blocks.filter(require('../../utils/linkedBlocks').carriesLinks).every((b, i) => b.origin === 'yours' || have.has(i));
}

/** Null when there is no such Lens chapter. Passages come in reading order. */
function getSourceCoverage(smartChapterId) {
  const smart = smartChapterRepository.getById(smartChapterId);
  if (!smart) return null;
  const rows = attributionRepository.getBySmartChapterId(smartChapterId) || [];
  const linked = linkedChunkIds(rows);
  const planned = new Set(plannedChunkIds(smart));
  const cache = new Map();
  const passages = [];
  for (const id of new Set([...planned, ...linked])) {
    const chunk = semanticChunkRepository.getById(id);
    if (!chunk || !chunk.chapterId) continue;
    const shared = chaptersOfChunk(chunk, cache);
    const chapters = (shared || [{ id: chunk.chapterId, blockIds: chunkBlockIds(chunk) }])
      .map((c) => ({ id: c.id, blockIds: c.blockIds }));
    if (!chapters.some((c) => c.blockIds.length)) continue;
    const at = [chapterById(chapters[0].id, cache)?.number ?? 0, Number(chunk.sequence) || 0];
    passages.push({ at, passage: { id, planned: planned.has(id), linked: linked.has(id), chapters } });
  }
  passages.sort((a, b) => a.at[0] - b.at[0] || a.at[1] - b.at[1]);
  return {
    available: true,
    smart_chapter_id: smartChapterId,
    checked: isChecked(smart, rows),
    passages: passages.map((p) => p.passage),
  };
}

module.exports = { getSourceCoverage, linkedChunkIds, plannedChunkIds };
