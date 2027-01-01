const express = require('express');
const router = express.Router();
const smartChapterRepository = require('../repositories/smartChapterRepository');
const attributionRepository = require('../repositories/attributionRepository');
const semanticChunkRepository = require('../repositories/semanticChunkRepository');
const provenanceResolver = require('../services/semantic/provenanceResolver');
const { chaptersOfChunk, chapterById } = require('../services/semantic/chunkChapters');
const lensEditService = require('../services/lens/lensEditService');
const sentenceAnchors = require('../services/semantic/sentenceAnchors');
const { getSourceCoverage } = require('../services/lens/sourceCoverage');
const { getKeyItems } = require('../services/lens/keyItemList');
const distill = require('../services/lens/distill');
const bookRepository = require('../repositories/bookRepository');

// GET /api/smart-chapters/book/:bookId - list smart chapters with status and plan counts
router.get('/book/:bookId', (req, res, next) => {
  try {
    const chapters = smartChapterRepository.getByBookId(req.params.bookId);
    const total = chapters.length;
    const generated = chapters.filter((c) => c.status === 'generated').length;
    const pending = chapters.filter((c) => c.status === 'pending').length;
    const generating = chapters.filter((c) => c.status === 'generating').length;
    const failed = chapters.filter((c) => c.status === 'failed').length;

    return res.json({
      book_id: req.params.bookId,
      total,
      generated,
      pending,
      generating,
      failed,
      chapters,
    });
  } catch (err) {
    next(err);
  }
});

// GET /api/smart-chapters/:id - full content + attributions
router.get('/:id', (req, res, next) => {
  try {
    const smartChapter = smartChapterRepository.getById(req.params.id);
    if (!smartChapter) {
      return res.status(404).json({ error: 'This Lens chapter was not found. It may have been deleted; reload the book.' });
    }

    const attributions = attributionRepository.getBySmartChapterId(req.params.id);

    return res.json({
      success: true,
      smartChapter: {
        ...lensEditService.withAiOriginals(smartChapter),
        attributions,
      },
    });
  } catch (err) {
    next(err);
  }
});

// POST /api/smart-chapters/:id/sentence-links { retry? } - the source sentence of each Lens sentence
// (Reader, Compare): starts finding them if they are missing, and says how it stands. They come
// with the chapter's provenance.
router.post('/:id/sentence-links', (req, res, next) => {
  try {
    if (!smartChapterRepository.getById(req.params.id)) {
      return res.status(404).json({ error: 'This Lens chapter was not found. It may have been deleted; reload the book.' });
    }
    const state = sentenceAnchors.requestAnchors(req.params.id, { retry: req.body?.retry === true });
    return res.status(state === 'running' ? 202 : 200).json({ state });
  } catch (err) {
    return next(err);
  }
});

// GET /api/smart-chapters/:id/source-coverage - the original passages the chapter was made from, and
// which of them it links to (Reader, Compare)
router.get('/:id/source-coverage', (req, res, next) => {
  try {
    const coverage = getSourceCoverage(req.params.id);
    if (!coverage) return res.status(404).json({ error: 'This Lens chapter was not found. It may have been deleted; reload the book.' });
    return res.json(coverage);
  } catch (err) {
    next(err);
  }
});

// GET /api/smart-chapters/:id/key-items - terms and figures the original marks, in its own sentences,
// and which of them the chapter's text does not have (Reader, under the chapter)
router.get('/:id/key-items', (req, res, next) => {
  try {
    const items = getKeyItems(req.params.id);
    if (!items) return res.status(404).json({ error: 'This Lens chapter was not found. It may have been deleted; reload the book.' });
    return res.json(items);
  } catch (err) {
    next(err);
  }
});

// The distilled version of the chapter (services/lens/distill.js).
//   GET   what there is: facts with the Lens sentences they come from, and whether it is up to date
//   POST  makes it, again if there is one (202); 409 when the chapter has no text to distill
router.get('/:id/distilled', (req, res, next) => {
  try {
    const distilled = distill.getDistilled(req.params.id);
    if (!distilled) return res.status(404).json({ error: 'This Lens chapter was not found. It may have been deleted; reload the book.' });
    return res.json(distilled);
  } catch (err) {
    return next(err);
  }
});
router.post('/:id/distilled', (req, res, next) => {
  try {
    const distilled = distill.getDistilled(req.params.id);
    if (!distilled) return res.status(404).json({ error: 'This Lens chapter was not found. It may have been deleted; reload the book.' });
    if (distilled.state === 'unwritten') return res.status(409).json({ error: 'This chapter has no Lens Reading yet. Compress it first.' });
    if (distilled.state === 'short') return res.status(409).json({ error: 'This chapter is too short to distill.' });
    const book = bookRepository.getById(smartChapterRepository.getById(req.params.id).book_id);
    if (!book) return res.status(404).json({ error: 'The book of this chapter was not found.' });
    distill.start(book, req.params.id);
    return res.status(202).json(distill.getDistilled(req.params.id));
  } catch (err) {
    return next(err);
  }
});

// GET /api/smart-chapters/:id/provenance - migrated from /api/representations/:id/provenance
router.get('/:id/provenance', (req, res, next) => {
  try {
    const result = provenanceResolver.getProvenance(req.params.id);
    if (req.query.expand === 'chunks' && Array.isArray(result.paragraphs)) {
      const chunkMap = {};
      const chunkIds = new Set();
      for (const p of result.paragraphs) {
        if (Array.isArray(p.source_chunk_ids)) {
          for (const cid of p.source_chunk_ids) {
            chunkIds.add(cid);
          }
        }
        if (Array.isArray(p.segments)) {
          for (const seg of p.segments) {
            if (Array.isArray(seg.chunk_ids)) {
              for (const cid of seg.chunk_ids) {
                chunkIds.add(cid);
              }
            } else if (seg.chunk_id) {
              chunkIds.add(seg.chunk_id);
            }
          }
        }
      }

      const chapters = new Map(); // id -> chapter, each read once for this request
      for (const cid of chunkIds) {
        const chunk = semanticChunkRepository.getById(cid);
        if (chunk) {
          let blockIds = [];
          if (chunk.canonicalBlock) {
            if (Array.isArray(chunk.canonicalBlock.blocks)) {
              blockIds = chunk.canonicalBlock.blocks.map((b) => b.id).filter(Boolean);
            } else if (chunk.canonicalBlock.id) {
              blockIds = [chunk.canonicalBlock.id];
            }
          }
          if (blockIds.length === 0 && chunk.chapterId) {
            const ch = chapterById(chunk.chapterId, chapters);
            if (ch && Array.isArray(ch.canonical_blocks) && ch.canonical_blocks[chunk.sequence]) {
              const b = ch.canonical_blocks[chunk.sequence];
              if (b && b.id) {
                blockIds = [b.id];
              }
            }
          }
          const rawText = chunk.textContent || '';
          // Markers sit wherever a passage spans a heading, not only at its start.
          const cleanText = rawText.replace(/\[Section:[^\]]*\]/gi, ' ').replace(/\s+/g, ' ').trim();
          const excerpt = cleanText.length > 150 ? cleanText.slice(0, 150).trimEnd() + '…' : cleanText;

          const shared = chaptersOfChunk(chunk, chapters);
          chunkMap[cid] = {
            id: chunk.id,
            chapter_id: chunk.chapterId || null,
            sequence: chunk.sequence !== undefined && chunk.sequence !== null ? Number(chunk.sequence) : null,
            section_heading: chunk.sectionHeading || null,
            source_page: chunk.sourcePage !== undefined && chunk.sourcePage !== null ? Number(chunk.sourcePage) : null,
            excerpt,
            block_ids: blockIds,
            ...(shared ? { chapters: shared } : {}),
          };
        }
      }
      result.chunks = chunkMap;
    }
    return res.json(result);
  } catch (err) {
    next(err);
  }
});

// POST /api/smart-chapters/:id/progress - track chapter opened/read status
router.post('/:id/progress', (req, res, next) => {
  try {
    const { id } = req.params;
    const { status, source } = req.body || {};

    if (status !== 'opened' && status !== 'read' && status !== 'unread') {
      return res.status(400).json({ error: 'invalid_status' });
    }

    let updatedRow = null;
    if (status === 'opened') {
      updatedRow = smartChapterRepository.markOpened(id);
    } else if (status === 'read') {
      const readSource = (source === 'scroll' || source === 'button') ? source : 'button';
      updatedRow = smartChapterRepository.markRead(id, readSource);
    } else if (status === 'unread') {
      updatedRow = smartChapterRepository.markUnread(id);
    }

    if (!updatedRow) {
      return res.status(404).json({ error: 'smart_chapter_not_found' });
    }

    return res.json({
      success: true,
      id: updatedRow.id,
      status: updatedRow.status,
      read_at: updatedRow.read_at || updatedRow.readAt || null,
      opened_at: updatedRow.opened_at || updatedRow.openedAt || null,
    });
  } catch (err) {
    next(err);
  }
});

// ── Editing the Lens Reading (chunk 4a, docs/LENS_EDITING_AND_ANNOTATIONS.md) ──
function sendLensEditError(res, next, err) {
  if (err instanceof lensEditService.LensEditError) {
    return res.status(err.status).json({ error: err.message, code: err.code });
  }
  return next(err);
}

// PUT /api/smart-chapters/:id/blocks { baseVersion, blocks } - replace the chapter's blocks
router.put('/:id/blocks', (req, res, next) => {
  try {
    const smartChapter = lensEditService.saveBlocks(req.params.id, req.body || {});
    const attributions = attributionRepository.getBySmartChapterId(req.params.id);
    return res.json({ success: true, smartChapter: { ...smartChapter, attributions } });
  } catch (err) {
    return sendLensEditError(res, next, err);
  }
});

// POST /api/smart-chapters/:id/blocks/:blockId/revert { baseVersion? } - Undo my edit
router.post('/:id/blocks/:blockId/revert', (req, res, next) => {
  try {
    const smartChapter = lensEditService.revertEdit(req.params.id, req.params.blockId, req.body || {});
    const attributions = attributionRepository.getBySmartChapterId(req.params.id);
    return res.json({ success: true, smartChapter: { ...lensEditService.withAiOriginals(smartChapter), attributions } });
  } catch (err) {
    return sendLensEditError(res, next, err);
  }
});

// POST /api/smart-chapters/:id/quote { sourceChapterId, blockId, text?, afterBlockId? }
router.post('/:id/quote', (req, res, next) => {
  try {
    const { smartChapter, blockId } = lensEditService.quoteFromSource(req.params.id, req.body || {});
    return res.json({ success: true, blockId, smartChapter });
  } catch (err) {
    return sendLensEditError(res, next, err);
  }
});

// GET /api/smart-chapters/:id/versions - the chapter's saved versions, newest first
router.get('/:id/versions', (req, res, next) => {
  try {
    return res.json({ versions: lensEditService.listVersions(req.params.id) });
  } catch (err) {
    return sendLensEditError(res, next, err);
  }
});

// POST /api/smart-chapters/:id/versions/:versionId/restore
router.post('/:id/versions/:versionId/restore', (req, res, next) => {
  try {
    const smartChapter = lensEditService.restoreVersion(req.params.id, req.params.versionId);
    return res.json({ success: true, smartChapter });
  } catch (err) {
    return sendLensEditError(res, next, err);
  }
});

// POST /api/smart-chapters/:id/resynthesize - manual resynthesize for failed chapters
router.post('/:id/resynthesize', async (req, res, next) => {
  try {
    const { id } = req.params;
    const { force = false, customInstruction, confirmReplaceEdits = false } = req.body || {};

    const chapter = smartChapterRepository.getById(id);
    if (!chapter) {
      return res.status(404).json({ error: 'This Lens chapter was not found. It may have been deleted; reload the book.' });
    }

    if (chapter.status === 'generating') {
      return res.status(409).json({ error: 'This chapter is currently generating. Wait for it to finish, then try again.' });
    }

    if (chapter.status === 'generated' && !force) {
      return res.status(409).json({ error: 'This chapter is already generated. To write it again, choose Compress again in the Reader.' });
    }

    const synthesisService = require('../services/synthesis/synthesisService');
    const result = await synthesisService.resynthesizeChapter(id, {
      force,
      confirmReplaceEdits: confirmReplaceEdits === true,
      customInstruction: typeof customInstruction === 'string' ? customInstruction.trim() : undefined,
      resynthesis_source: customInstruction ? 'custom' : 'manual',
    });

    return res.json({
      success: true,
      result,
    });
  } catch (err) {
    if (err.statusCode === 404) {
      return res.status(404).json({ error: err.message });
    }
    if (err.statusCode === 409) {
      return res.status(409).json({ error: err.message, ...(err.code ? { code: err.code } : {}) });
    }
    next(err);
  }
});

module.exports = router;
