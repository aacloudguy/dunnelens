const preprocessor = require('./preprocessor');
const semanticChunker = require('./semanticChunker');
const semanticIndex = require('./semanticIndex');
const chapterRepository = require('../../repositories/chapterRepository');
const bookRepository = require('../../repositories/bookRepository');
const jobRepository = require('../../repositories/jobRepository');
const { getDatabase } = require('../../db/database');

class SemanticLifecycle {
  async indexBook(bookId, options = {}) {
    const book = bookRepository.getById(bookId);
    if (!book) throw new Error(`Book not found: ${bookId}`);

    const chapters = chapterRepository.getByBookId(bookId);
    const jobId = options.jobId || `job-index-${bookId}-${Date.now()}`;

    // Record job if not already started
    if (!options.skipJob) {
      if (!options.jobId) {
        jobRepository.create({
          id: jobId,
          book_id: bookId,
          type: 'SEMANTIC_INDEX',
          status: 'PROCESSING',
          progress: 10,
        });
      } else {
        jobRepository.update(jobId, { status: 'PROCESSING', progress: 10 });
      }
    }

    try {
      const db = getDatabase();
      db.prepare("UPDATE books SET semantic_status = 'indexing' WHERE id = ?").run(bookId);

      // 1. Stage: Preprocess all chapters into structural units
      if (!options.skipJob) jobRepository.update(jobId, { progress: 25, error: null });
      const allUnits = [];

      for (const ch of chapters) {
        const units = preprocessor.preprocessChapter(ch, book);
        allUnits.push(...units);
      }

      // 2. Stage: Semantic Chunking
      if (!options.skipJob) jobRepository.update(jobId, { progress: 50 });
      const chunks = semanticChunker.chunkPreprocessedUnits(allUnits, book);

      // 3. Stage: Embed & Index (incremental: reuse existing hash vectors)
      if (!options.skipJob) jobRepository.update(jobId, { progress: 75 });
      
      // Clean previous chunks for this book to avoid duplicates
      semanticIndex.deleteBookIndex(bookId);

      // Re-index all chunks
      const indexedChunks = await semanticIndex.indexChunks(bookId, chunks);

      // 4. Mark Ready
      if (!options.skipJob) {
        jobRepository.complete(jobId);
      }

      return {
        bookId,
        chapterCount: chapters.length,
        unitCount: allUnits.length,
        chunkCount: indexedChunks.length,
        status: 'ready',
      };
    } catch (err) {
      console.error(`Error in semantic lifecycle for book ${bookId}:`, err);
      const db = getDatabase();
      db.prepare("UPDATE books SET semantic_status = 'failed' WHERE id = ?").run(bookId);

      if (!options.skipJob) {
        jobRepository.fail(jobId, err.message);
      }
      throw err;
    }
  }

  async indexChapter(chapterId) {
    const { bookId, chunkCount } = await this.indexChapters([chapterId]);
    return { chapterId, bookId, chunkCount, status: 'ready' };
  }

  /**
   * Indexes some chapters of one book, in the order given, and leaves the others' chunks alone.
   * They are chunked together, so a chapter too short for a chunk of its own shares one with
   * its neighbour; indexed one by one, its text would be in no chunk at all.
   */
  async indexChapters(chapterIds) {
    const chapters = chapterIds.map((id) => {
      const chapter = chapterRepository.getById(id);
      if (!chapter) throw new Error(`Chapter not found: ${id}`);
      return chapter;
    });
    if (chapters.length === 0) return { bookId: null, chunkCount: 0, status: 'ready' };
    const bookId = chapters[0].book_id;
    if (chapters.some((c) => c.book_id !== bookId)) throw new Error('indexChapters takes chapters of one book.');
    const book = bookRepository.getById(bookId);

    for (const chapter of chapters) semanticIndex.deleteChapterIndex(chapter.id, bookId);

    const units = chapters.flatMap((chapter) => preprocessor.preprocessChapter(chapter, book));
    const chunks = semanticChunker.chunkPreprocessedUnits(units, book);
    if (chunks.length > 0) await semanticIndex.indexChunks(bookId, chunks);

    return { bookId, chunkCount: chunks.length, status: 'ready' };
  }

  async invalidateBook(bookId) {
    semanticIndex.deleteBookIndex(bookId);
  }
}

module.exports = new SemanticLifecycle();
