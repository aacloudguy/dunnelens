'use strict';
/**
 * The chapters a semantic chunk's text comes from.
 *
 * A chapter too short for a chunk of its own (a short poem) shares one with its neighbour
 * (semanticChunker.js, postPassMerge), and the chunk is filed under one of them. A source link
 * to it must be able to name, and open, every one. This reads the chunk's stored block ids, so
 * it also works for books imported before it existed.
 */

const { getDatabase } = require('../../db/database');
const chapterRepository = require('../../repositories/chapterRepository');
const { firstLineOf } = require('../../utils/firstLine');

const GENERATED_TITLE = /^Chapter \d+$/;

/** The canonical block ids of a chunk: one block, or a composite of several. */
function chunkBlockIds(chunk) {
  const cb = chunk?.canonicalBlock;
  if (!cb) return [];
  const list = Array.isArray(cb.blocks) ? cb.blocks : [cb];
  return list.map((b) => b?.id).filter((id) => typeof id === 'string' && id.length > 0);
}

/**
 * A chapter by id, read (and its block JSON parsed) once per `cache` when one is given:
 * a source-link request asks about many chunks of the same few chapters.
 */
function chapterById(id, cache) {
  if (!cache) return chapterRepository.getById(id);
  if (!cache.has(id)) cache.set(id, chapterRepository.getById(id));
  return cache.get(id);
}

/**
 * The chapter that holds a block, asked only for blocks outside the chunk's own chapter. The
 * nearest one: only neighbours share a chunk, and block ids are short enough to repeat in a book.
 */
function chapterHolding(bookId, blockId, near, cache) {
  const row = getDatabase().prepare(`
    SELECT id FROM chapters
    WHERE book_id = ? AND instr(canonical_content, ?) > 0
    ORDER BY ABS(number - ?) ASC LIMIT 1
  `).get(bookId, `"id":${JSON.stringify(blockId)}`, near);
  return row ? chapterById(row.id, cache) : null;
}

/**
 * @param {object} chunk  a chunk from semanticChunkRepository
 * @param {Map} [cache]  chapters already read (id -> chapter), shared across one request's chunks
 * @returns {null | {id: string, title: string|null, firstLine: string|null, blockIds: string[]}[]}
 *   the chapters in reading order, or null when the chunk covers one chapter (nearly always).
 *   `title` is null when the source gives none, and `firstLine` then says which text it is.
 */
function chaptersOfChunk(chunk, cache) {
  const ids = chunkBlockIds(chunk);
  if (ids.length < 2 || !chunk.chapterId) return null;

  const missing = new Set(ids);
  const found = [];
  const take = (chapter) => {
    const blocks = Array.isArray(chapter?.canonical_blocks) ? chapter.canonical_blocks : [];
    const blockIds = blocks.map((b) => b?.id).filter((id) => missing.delete(id));
    if (blockIds.length) found.push({ chapter, blocks, blockIds });
  };

  const own = chapterById(chunk.chapterId, cache);
  if (!own) return null;
  take(own);
  for (const id of ids) {
    if (missing.has(id)) take(chapterHolding(chunk.bookId, id, own.number, cache));
  }
  if (found.length < 2) return null;

  return found
    .sort((a, b) => a.chapter.number - b.chapter.number)
    .map(({ chapter, blocks, blockIds }) => {
      const firstLine = firstLineOf(blocks);
      // No title of its own: "Chapter N", or its first line (utils/firstLine.js verseTitle).
      const untitled = !blocks.some((b) => b?.type === 'heading')
        && (GENERATED_TITLE.test(chapter.title || '') || chapter.title === firstLine);
      return { id: chapter.id, title: untitled && firstLine ? null : chapter.title, firstLine, blockIds };
    });
}

module.exports = { chaptersOfChunk, chapterById, chunkBlockIds, firstLineOf };
