const { getDatabase } = require('../db/database');

class AttributionRepository {
  /**
   * Create a single paragraph attribution
   */
  create(attr) {
    const db = getDatabase();
    const stmt = db.prepare(`
      INSERT INTO paragraph_attributions (
        id, smart_chapter_id, paragraph_index, segments_json, source_chunk_ids,
        weights_json, method, confidence, grounded, verified_at, fell_back, fallback_reason, reranker_scores_json, anchors_json
      ) VALUES (
        @id, @smart_chapter_id, @paragraph_index, @segments_json, @source_chunk_ids,
        @weights_json, @method, @confidence, @grounded, @verified_at, @fell_back, @fallback_reason, @reranker_scores_json, @anchors_json
      )
    `);

    stmt.run({
      id: attr.id,
      smart_chapter_id: attr.smart_chapter_id || attr.representation_id,
      paragraph_index: attr.paragraph_index,
      segments_json: typeof attr.segments_json === 'string' ? attr.segments_json : JSON.stringify(attr.segments || []),
      source_chunk_ids: typeof attr.source_chunk_ids === 'string' ? attr.source_chunk_ids : JSON.stringify(attr.source_chunk_ids || []),
      weights_json: typeof attr.weights_json === 'string' ? attr.weights_json : JSON.stringify(attr.weights_json || attr.weights || {}),
      method: attr.method,
      confidence: attr.confidence,
      grounded: attr.grounded ? 1 : 0,
      verified_at: attr.verified_at || new Date().toISOString(),
      fell_back: attr.fell_back ? 1 : 0,
      fallback_reason: attr.fallback_reason || null,
      reranker_scores_json: typeof attr.reranker_scores === 'object' && attr.reranker_scores !== null ? JSON.stringify(attr.reranker_scores) : '{}',
      anchors_json: attr.anchors ? JSON.stringify(attr.anchors) : null,
    });

    return this.getById(attr.id);
  }

  /**
   * Batch insert multiple paragraph attributions inside a transaction
   */
  createBatch(attributions) {
    if (!Array.isArray(attributions) || attributions.length === 0) return [];
    const db = getDatabase();
    const insert = db.prepare(`
      INSERT INTO paragraph_attributions (
        id, smart_chapter_id, paragraph_index, segments_json, source_chunk_ids,
        weights_json, method, confidence, grounded, verified_at, fell_back, fallback_reason, reranker_scores_json, anchors_json
      ) VALUES (
        @id, @smart_chapter_id, @paragraph_index, @segments_json, @source_chunk_ids,
        @weights_json, @method, @confidence, @grounded, @verified_at, @fell_back, @fallback_reason, @reranker_scores_json, @anchors_json
      )
    `);

    const insertMany = db.transaction((items) => {
      for (const attr of items) {
        insert.run({
          id: attr.id,
          smart_chapter_id: attr.smart_chapter_id || attr.representation_id,
          paragraph_index: attr.paragraph_index,
          segments_json: typeof attr.segments_json === 'string' ? attr.segments_json : JSON.stringify(attr.segments || []),
          source_chunk_ids: typeof attr.source_chunk_ids === 'string' ? attr.source_chunk_ids : JSON.stringify(attr.source_chunk_ids || []),
          weights_json: typeof attr.weights_json === 'string' ? attr.weights_json : JSON.stringify(attr.weights_json || attr.weights || {}),
          method: attr.method,
          confidence: attr.confidence,
          grounded: attr.grounded ? 1 : 0,
          verified_at: attr.verified_at || new Date().toISOString(),
          fell_back: attr.fell_back ? 1 : 0,
          fallback_reason: attr.fallback_reason || null,
          reranker_scores_json: typeof attr.reranker_scores === 'object' && attr.reranker_scores !== null ? JSON.stringify(attr.reranker_scores) : '{}',
          anchors_json: attr.anchors ? JSON.stringify(attr.anchors) : null,
        });
      }
    });

    insertMany(attributions);
    return this.getBySmartChapterId(attributions[0].smart_chapter_id || attributions[0].representation_id);
  }

  /**
   * Get single attribution by ID
   */
  getById(id) {
    const db = getDatabase();
    const row = db.prepare('SELECT * FROM paragraph_attributions WHERE id = ?').get(id);
    return this.formatRow(row);
  }

  /**
   * Get all attributions for a given smart chapter ordered by paragraph index
   */
  getBySmartChapterId(smartChapterId) {
    const db = getDatabase();
    const rows = db.prepare(`
      SELECT * FROM paragraph_attributions
      WHERE smart_chapter_id = ?
      ORDER BY paragraph_index ASC
    `).all(smartChapterId);

    return rows.map((r) => this.formatRow(r));
  }

  /**
   * Source-check coverage of a book: how many generated smart chapters there are, how many
   * have attribution rows, and whether a verification job is running now.
   * @returns {{ chapters: number, verified: number, running: boolean }}
   */
  getSourceCheckSummary(bookId) {
    const db = getDatabase();
    const counts = db.prepare(`
      SELECT COUNT(*) AS chapters,
             SUM(EXISTS (SELECT 1 FROM paragraph_attributions pa WHERE pa.smart_chapter_id = sc.id)) AS verified
      FROM smart_chapters sc
      WHERE sc.book_id = ? AND sc.status = 'generated'
    `).get(bookId);
    const running = db.prepare(`
      SELECT 1 FROM processing_jobs
      WHERE book_id = ? AND type = 'PROVENANCE_VERIFY' AND status = 'PROCESSING'
      LIMIT 1
    `).get(bookId);
    return {
      chapters: counts.chapters || 0,
      verified: counts.verified || 0,
      running: Boolean(running),
    };
  }

  /**
   * A paragraph's links split by sentence (provenanceResolver.splitBookBySentence): new segments
   * source chunks and weights (for its sentence splitter version); the rest stays as it was.
   */
  updateSegments(id, segments, sourceChunkIds, weights) {
    getDatabase().prepare(`
      UPDATE paragraph_attributions SET segments_json = ?, source_chunk_ids = ?, weights_json = ? WHERE id = ?
    `).run(JSON.stringify(segments || []), JSON.stringify(sourceChunkIds || []), JSON.stringify(weights || {}), id);
    return this.getById(id);
  }

  /** Reranker scores of a paragraph, with passages scored later added (missedPassages). */
  updateRerankerScores(id, scores) {
    getDatabase().prepare('UPDATE paragraph_attributions SET reranker_scores_json = ? WHERE id = ?')
      .run(JSON.stringify(scores || {}), id);
  }

  /** The source sentences found for a paragraph (sentenceAnchors): { version, items }. */
  updateAnchors(id, anchors) {
    getDatabase().prepare('UPDATE paragraph_attributions SET anchors_json = ? WHERE id = ?')
      .run(anchors ? JSON.stringify(anchors) : null, id);
  }

  /**
   * Legacy alias for getBySmartChapterId
   */
  getByRepresentationId(id) {
    return this.getBySmartChapterId(id);
  }

  /**
   * Delete all attributions for a smart chapter
   */
  deleteBySmartChapterId(smartChapterId) {
    const db = getDatabase();
    const result = db.prepare('DELETE FROM paragraph_attributions WHERE smart_chapter_id = ?').run(smartChapterId);
    return result.changes;
  }

  /**
   * Legacy alias for deleteBySmartChapterId
   */
  deleteByRepresentationId(id) {
    return this.deleteBySmartChapterId(id);
  }

  formatRow(row) {
    if (!row) return null;
    let segments = [];
    try {
      segments = typeof row.segments_json === 'string' ? JSON.parse(row.segments_json) : (row.segments_json || []);
    } catch {
      segments = [];
    }

    if (Array.isArray(segments)) {
      segments = segments.map((seg) => ({
        ...seg,
        chunk_ids: Array.isArray(seg.chunk_ids) && seg.chunk_ids.length > 0
          ? seg.chunk_ids
          : (seg.chunk_id ? [seg.chunk_id] : []),
      }));
    } else {
      segments = [];
    }

    let sourceChunkIds = [];
    try {
      sourceChunkIds = typeof row.source_chunk_ids === 'string' ? JSON.parse(row.source_chunk_ids) : row.source_chunk_ids;
    } catch {
      sourceChunkIds = [];
    }

    let weights = {};
    try {
      weights = typeof row.weights_json === 'string' ? JSON.parse(row.weights_json) : row.weights_json;
    } catch {
      weights = {};
    }

    let reranker_scores = {};
    try {
      reranker_scores = typeof row.reranker_scores_json === 'string' ? JSON.parse(row.reranker_scores_json) : (row.reranker_scores_json || {});
    } catch {
      reranker_scores = {};
    }

    let anchors = null;
    try {
      anchors = row.anchors_json ? JSON.parse(row.anchors_json) : null;
    } catch {
      anchors = null;
    }

    // Normalize historical fallback rows without rewriting the user's database.
    const unverified = row.method === 'unverified' || (Boolean(row.fell_back) &&
      ['arbiter_unavailable', 'arbiter_no_valid_sources', 'arbiter_invalid_weights', 'fast_path_bypass'].includes(row.fallback_reason));

    return {
      id: row.id,
      smart_chapter_id: row.smart_chapter_id,
      paragraph_index: row.paragraph_index,
      segments: unverified ? [] : segments,
      source_chunk_ids: sourceChunkIds,
      weights,
      method: unverified ? 'unverified' : row.method,
      confidence: unverified ? 'none' : row.confidence,
      grounded: !unverified && Boolean(row.grounded),
      verified_at: row.verified_at,
      fell_back: Boolean(row.fell_back),
      fallback_reason: row.fallback_reason || null,
      reranker_scores,
      anchors: unverified ? null : anchors,
    };
  }
}

module.exports = new AttributionRepository();

