const { runWithConcurrency } = require('./promisePool');
const outlineRepository = require('../../repositories/outlineRepository');
const bookRepository = require('../../repositories/bookRepository');
const semanticChunkRepository = require('../../repositories/semanticChunkRepository');
const chapterRepository = require('../../repositories/chapterRepository');
const smartChapterRepository = require('../../repositories/smartChapterRepository');
const retrievalService = require('../semantic/retrievalService');
const semanticChunker = require('../semantic/semanticChunker');
const contextBuilder = require('../semantic/contextBuilder');
const aiService = require('../ai/aiService');
const turnstile = require('../ai/turnstile');
const sourceNotes = require('./sourceNotes');
const sectionFilter = require('./sectionFilter');
const redundancyDetector = require('./redundancyDetector');
const editorialPlanner = require('./editorialPlanner');
const nlpClient = require('../ai/nlpClient');
const { getDatabase } = require('../../db/database');
const { countWords } = require('../../utils/wordCount');
const usageContext = require('../ai/usageContext');

/** The highest chapter number of the book that has semantic chunks (null when none has). */
function highestIndexedChapter(bookId) {
  const row = getDatabase().prepare(`
    SELECT MAX(c.number) AS n FROM chapters c
    WHERE c.book_id = ? AND EXISTS (SELECT 1 FROM semantic_chunks sc WHERE sc.chapter_id = c.id)
  `).get(bookId);
  return row && row.n != null ? row.n : null;
}

function extractDisplayTitle(c) {
  if (!c) return null;
  if (c.displayTitle) return c.displayTitle;
  if (c.display_title) return c.display_title;
  if (c.canonicalBlock && c.canonicalBlock.displayTitle) return c.canonicalBlock.displayTitle;
  const heading = c.sectionHeading || c.section_heading || '';
  if (typeof heading === 'string' && heading.includes('［＃')) {
    const aozoraMatch = heading.match(/［＃「([^」]+)」は(?:中|小|大)?見出し］/) || heading.match(/［＃([一二三四五六七八九十百]+)］/);
    if (aozoraMatch) return aozoraMatch[1].trim();
  }
  return null;
}

function calculateLevenshteinSimilarity(s1, s2) {
  if (!s1 || !s2) return 0;
  const a = s1.trim().toLowerCase();
  const b = s2.trim().toLowerCase();
  if (a === b) return 1.0;

  const matrix = Array(a.length + 1).fill(null).map(() => Array(b.length + 1).fill(null));
  for (let i = 0; i <= a.length; i++) matrix[i][0] = i;
  for (let j = 0; j <= b.length; j++) matrix[0][j] = j;

  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      matrix[i][j] = Math.min(
        matrix[i - 1][j] + 1,
        matrix[i][j - 1] + 1,
        matrix[i - 1][j - 1] + cost
      );
    }
  }

  const distance = matrix[a.length][b.length];
  const maxLen = Math.max(a.length, b.length);
  return maxLen === 0 ? 1.0 : (1.0 - distance / maxLen);
}

function titleOverlapScore(t1, t2) {
  if (!t1 || !t2) return 0;
  const sim = calculateLevenshteinSimilarity(t1, t2);
  if (sim > 0.75) return sim;

  const words1 = new Set(t1.toLowerCase().replace(/[^a-z0-9\s]/g, '').split(/\s+/).filter(Boolean));
  const words2 = new Set(t2.toLowerCase().replace(/[^a-z0-9\s]/g, '').split(/\s+/).filter(Boolean));
  if (words1.size === 0 || words2.size === 0) return sim;

  let intersection = 0;
  for (const w of words1) {
    if (words2.has(w)) intersection++;
  }
  const union = new Set([...words1, ...words2]).size;
  const jaccard = union === 0 ? 0 : intersection / union;
  return Math.max(sim, jaccard);
}

const progressByBook = new Map();

/** Outlines being made on demand (ensureSingleBookOutline), one promise per book. */
const pendingOutlines = new Map();

// "All remaining" runs, one per book (startSynthesizeAll). Kept after they end, so the page
// and the sidebar can show the result; replaced by the next run for that book.
const runsByBook = new Map();

/**
 * On a shared graphics card, waits until the chapters just written have had their sources
 * checked, or `shouldStop` says so, before more are written. Elsewhere returns at once.
 */
async function waitForSourceChecks(shouldStop) {
  if (!aiService.sharesGraphicsCard()) return;
  const idle = require('../semantic/provenanceResolver').whenBackgroundIdle().then(() => true);
  while (!shouldStop()) {
    let timer;
    const tick = new Promise((resolve) => { timer = setTimeout(() => resolve(false), 500); });
    const done = await Promise.race([idle, tick]);
    clearTimeout(timer);
    if (done) return;
  }
}

/** A chapter synthesizeNextChapters can claim: its smart chapter row exists and is 'pending'. */
function isClaimable(ch) {
  const row = smartChapterRepository.getById(ch.chapterId);
  return Boolean(row) && row.status === 'pending';
}

/** Whether a chapter was written by the fallback after the model failed (metadata.fell_back). */
function chapterFellBack(result) {
  const chapter = result && (result.smartChapter || result.representation);
  if (!chapter) return false;
  let meta = chapter.metadata_json ?? chapter.metadata;
  if (typeof meta === 'string') {
    try {
      meta = JSON.parse(meta);
    } catch {
      return false;
    }
  }
  return Boolean(meta && meta.fell_back);
}

/** Calls an optional per-chapter callback; a throwing callback never fails the batch. */
function notifyChapter(options, status) {
  if (typeof options.onChapterDone !== 'function') return;
  try {
    options.onChapterDone(status);
  } catch {
    // Progress reporting only.
  }
}

/** Why planChapters found no section to plan from, in words the reader can act on. */
function nothingToPlanError(books, chapterIds, leftOutByRole) {
  const fail = (code, message) => Object.assign(new Error(message), { status: 422, code });
  if (leftOutByRole > 0) {
    return fail('nothing_to_compress',
      'This text has only front or back matter, such as a title page, notes, an appendix or an index, so there is nothing to compress. You can read it in Research.');
  }
  const words = books
    .flatMap((b) => chapterRepository.getByBookId(b.id))
    .filter((ch) => !chapterIds || chapterIds.has(ch.id))
    .reduce((sum, ch) => sum + countWords(ch.content || ''), 0);
  if (words > 0 && words < semanticChunker.minWordCount) {
    return fail('too_short',
      `This text is too short to compress: it has ${words} ${words === 1 ? 'word' : 'words'}, and a Lens Reading needs at least ${semanticChunker.minWordCount}. You can read it in Research.`);
  }
  return fail('not_indexed', 'Nothing here is indexed for search yet. Wait for the import to finish, then try again.');
}

class EditorialService {
  /**
   * Generates an editorial outline across multiple sources.
   * Transforms raw source structure into a coherent, reader-oriented outline (5–10 chapters)
   * while preserving full provenance to real source sections.
   */
  async generateOutline(bookIdsOrParams, topicOrOptions = '', maybeOptions = {}) {
    let bookIds = [];
    let topic = '';
    let options = {};
    let title = '';
    let collectionId = 'default';

    if (typeof bookIdsOrParams === 'object' && !Array.isArray(bookIdsOrParams)) {
      bookIds = bookIdsOrParams.bookIds || [];
      topic = bookIdsOrParams.topic || bookIdsOrParams.prompt || '';
      title = bookIdsOrParams.title || '';
      collectionId = bookIdsOrParams.collectionId || 'default';
      options = { ...bookIdsOrParams };
    } else {
      bookIds = Array.isArray(bookIdsOrParams) ? bookIdsOrParams : [];
      if (typeof topicOrOptions === 'object') {
        options = { ...topicOrOptions };
        topic = options.topic || options.prompt || '';
        title = options.title || '';
        collectionId = options.collectionId || 'default';
      } else {
        topic = topicOrOptions || '';
        options = { ...maybeOptions };
        title = options.title || '';
        collectionId = options.collectionId || 'default';
      }
    }

    if (!Array.isArray(bookIds) || bookIds.length === 0) {
      throw new Error('At least one bookId is required to generate an editorial outline.');
    }

    const books = bookIds.map((id) => bookRepository.getById(id)).filter(Boolean);
    if (books.length === 0) {
      throw new Error(`None of the specified books were found: ${bookIds.join(', ')}`);
    }

    const targetBookId = (collectionId && collectionId !== 'default') ? collectionId : bookIds[0];
    // A whole-book plan (one book, no topic) takes in every indexed chapter, so a dossier's
    // Lens Reading then covers its sources through the highest of them (dossierLensService).
    const wholeBookPlan = books.length === 1 && targetBookId === books[0].id && !String(topic || '').trim();
    const coveredThrough = wholeBookPlan ? highestIndexedChapter(targetBookId) : null;

    // Cost ledger: the planner's model calls are charged to the book as 'outline'
    // (the route POST /api/books/:id/editorial/generate runs outside any other scope).
    const ledgerBookId = bookRepository.getById(targetBookId) ? targetBookId : books[0].id;
    const { chapters, activeCandidates, isMultiSource } = await usageContext.withBook(
      ledgerBookId,
      () => this.planChapters(books, { topic, title, fast: options.fast }),
      'outline'
    );
    const contentType = books[0].content_type || (isMultiSource ? 'research' : 'general');
    const outlineTitle = title || (topic ? `Editorial Synthesis: ${topic}` : `Comparative Study: ${books.map((b) => b.title).join(' & ')}`);

    // Step 5: Persist outline and seed smart_chapters rows
    const outlineId = options.outlineId || `outline-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`;

    // Cascade delete previous smart_chapters for this targetBookId to prevent orphaned rows on plan shrinkage (audit fix #4)
    require('../lens/lensEditService').snapshotEditedChapters(targetBookId, 'replan');
    smartChapterRepository.deleteByBookId(targetBookId);

    const smartChaptersToSeed = [];
    for (let i = 0; i < chapters.length; i++) {
      if (!chapters[i].sourceSectionIds || chapters[i].sourceSectionIds.length === 0) {
        const fallback = activeCandidates[i % activeCandidates.length];
        chapters[i].sourceSectionIds = [fallback.id];
      }
      const seq = i + 1;
      const smartId = `smart-${targetBookId}-ch-${seq}`;
      chapters[i].chapterId = smartId;
      chapters[i].id = smartId;
      chapters[i].sequence = seq;

      smartChaptersToSeed.push({
        id: smartId,
        book_id: targetBookId,
        sequence: seq,
        title: chapters[i].title,
        status: 'pending',
        planned_source_section_ids: chapters[i].sourceSectionIds,
        planned_word_count: chapters[i].plannedWordCount || 1000,
        synthesis_type: options.type || (isMultiSource ? 'multi_source' : 'single_book'),
      });
    }

    smartChapterRepository.createBatch(smartChaptersToSeed);

    try {
      this.reconcileReadingProgress(targetBookId);
    } catch (e) {
      console.warn(`[EditorialService] Progress reconciliation notice: ${e.message}`);
    }

    const saved = outlineRepository.saveOutline({
      outlineId,
      collectionId,
      title: outlineTitle,
      type: options.type || (isMultiSource ? 'multi_source' : 'single_book'),
      chapters,
      createdAt: new Date().toISOString(),
    });

    if (coveredThrough != null) {
      try {
        const dossierLensService = require('../lens/dossierLensService');
        const link = dossierLensService.findLensBook(targetBookId);
        // Never backwards: a source too short for a chunk of its own shares its neighbour's, so
        // the highest chapter with a chunk can be below what this reading was planned from.
        if (link && link.lensBookId === targetBookId) {
          dossierLensService.setCoverage(targetBookId, Math.max(coveredThrough, dossierLensService.markedCoverage(targetBookId)));
        }
      } catch (e) {
        console.warn(`[EditorialService] Dossier coverage notice: ${e.message}`);
      }
    }

    return saved;
  }

  /**
   * Steps 1-4 of an outline: gather the books' sections, drop low-information ones, group
   * repeats and plan reader-oriented chapters. Returns the planned chapters, unsaved.
   * chapterIds (a Set) limits planning to those chapters: a dossier's later sources are planned
   * on their own and added after the chapters already written (dossierLensService).
   */
  async planChapters(books, { topic = '', title = '', fast = false, chapterIds = null } = {}) {
    const bookIds = books.map((b) => b.id);
    // Step 1: Gather candidate section descriptors from semantic chunks and chapters
    const rawSections = [];
    const seenChunkIds = new Set();
    // Chapters whose passages are planned although their role is front matter.
    const frontEssayIds = new Set(books.flatMap((b) => chapterRepository.getByBookId(b.id))
      .filter((ch) => sectionFilter.isSubstantialFrontEssay(ch))
      .map((ch) => ch.id));

    // Priority retrieval if topic is provided
    if (!chapterIds && topic && topic.trim().length > 0) {
      try {
        const searchResults = await retrievalService.search(topic, {
          bookIds,
          scope: 'collection',
          topK: 20,
          minScore: 0.1,
        });

        for (const group of searchResults) {
          for (const c of group.chunks) {
            if (!seenChunkIds.has(c.chunkId)) {
              if (c.content && !sourceNotes.contentText({ textContent: c.content, sectionHeading: c.heading })) continue;
              seenChunkIds.add(c.chunkId);
              rawSections.push({
                sectionId: c.chunkId,
                id: c.chunkId,
                sourceId: group.bookId,
                bookId: group.bookId,
                sourceTitle: group.bookTitle,
                sectionTitle: c.heading || 'Topical Section',
                sectionType: 'paragraph',
                contentType: 'research',
                wordCount: countWords(c.content || ''),
                summary: (c.content || '').slice(0, 140),
                keywords: (c.heading || '').split(/\s+/).filter((w) => w.length > 3),
                content: c.content,
                frontEssay: frontEssayIds.has(c.chapterId),
              });
            }
          }
        }
      } catch (err) {
        console.warn('[EditorialService] Topic retrieval note:', err.message);
      }
    }

    // Gather landmark chunks across all books
    let leftOutByRole = 0;
    for (const b of books) {
      const bookChunks = semanticChunkRepository.getByBookId(b.id);
      for (const c of bookChunks) {
        if (chapterIds && !chapterIds.has(c.chapterId || c.chapter_id)) continue;
        const role = (c.structuralRole || c.structural_role || '').toLowerCase();
        const frontEssay = role === 'front_matter' && frontEssayIds.has(c.chapterId || c.chapter_id);
        if (role && !frontEssay && (role === 'front_matter' || role === 'back_matter' || role === 'index' || role === 'appendix')) {
          leftOutByRole += 1;
          continue;
        }

        if (!seenChunkIds.has(c.id)) {
          seenChunkIds.add(c.id);
          const text = sourceNotes.contentText(c);
          if (!text && c.textContent) { // only notes that cite
            leftOutByRole += 1;
            continue;
          }
          const displayTitle = extractDisplayTitle(c);
          rawSections.push({
            sectionId: c.id,
            id: c.id,
            sourceId: b.id,
            bookId: b.id,
            sourceTitle: b.title,
            sectionTitle: displayTitle || c.displayTitle || c.sectionHeading || c.sourceReference || 'Section',
            sectionType: c.contentType || 'paragraph',
            structuralRole: role || 'chapter',
            frontEssay,
            contentType: b.content_type || 'research',
            wordCount: countWords(text),
            summary: text.slice(0, 140),
            keywords: (displayTitle || c.sectionHeading || '').split(/\s+/).filter((w) => w.length > 3),
            content: text,
          });
        }
      }
    }

    if (rawSections.length === 0) {
      throw nothingToPlanError(books, chapterIds, leftOutByRole);
    }

    // Step 2: Filter low-information sections (author, date, bibliography, navigation, <50 words with no summary)
    const { candidates, filtered } = sectionFilter.filter(rawSections);
    const activeCandidates = candidates.length > 0 ? candidates : rawSections;

    // Step 3: Detect redundancies across sources (groups into semantic concepts)
    const clusters = redundancyDetector.detect(activeCandidates);

    // Step 4: Plan reader-oriented chapters using EditorialPlanner
    const isMultiSource = books.length > 1 || books.some((b) => b.author && b.author.includes('Multiple Sources'));
    const contentType = books[0].content_type || (isMultiSource ? 'research' : 'general');
    const outlineTitle = title || (topic ? `Editorial Synthesis: ${topic}` : `Comparative Study: ${books.map((b) => b.title).join(' & ')}`);

    let chapters = [];

    if (!fast && aiService.isAvailable && aiService.isAvailable()) {
      try {
        const planResult = await editorialPlanner.plan({
          contentType,
          isMultiSource,
          totalSections: activeCandidates.length,
          clusters,
          standalone: clusters.standalone || [],
          candidateSections: activeCandidates,
          topic: topic || outlineTitle,
        }, { aiService });

        if (planResult.status === 'success' && Array.isArray(planResult.chapters) && planResult.chapters.length > 0) {
          chapters = planResult.chapters;
        }
      } catch (err) {
        console.warn('[EditorialService] AI planning failed, falling back to deterministic:', err.message);
      }
    }

    // If AI was skipped, failed, or produced no valid chapters, use deterministic reader-oriented planning
    if (!chapters || chapters.length === 0) {
      const detPlan = await editorialPlanner.planDeterministicAsync({
        contentType,
        isMultiSource,
        totalSections: activeCandidates.length,
        candidateSections: activeCandidates,
      }, { nlpClient });
      chapters = detPlan.chapters;
    }

    // Fallback safety check: verify every chapter has valid chunks
    if (!chapters || chapters.length === 0) {
      chapters = this.createAdaptiveOutlineChapters(books, rawSections, topic);
    }

    // F50: Deduplicate chapter headings within outline
    chapters = editorialPlanner.deduplicateChapterTitles(chapters);

    return { chapters, activeCandidates, rawSections, isMultiSource };
  }

  /**
   * Regenerates an editorial outline:
   * - Invalidates affected synthesized representations
   * - Preserves original source material
   * - Does not leave orphaned provenance
   * - Overwrites the outline without creating duplicates
   */
  async regenerateOutline(outlineId, options = {}) {
    const outline = outlineRepository.getById(outlineId);
    if (!outline) {
      throw new Error(`Outline not found: ${outlineId}`);
    }

    // 1. Invalidate affected synthesized representations
    if (Array.isArray(outline.chapters)) {
      for (const ch of outline.chapters) {
        const cId = ch.chapterId || ch.id;
        if (cId) {
          smartChapterRepository.delete(cId);
          const reps = chapterRepository.getRepresentations(cId);
          for (const r of reps) {
            chapterRepository.deleteRepresentation(r.id);
          }
        }
      }
    }
    chapterRepository.deleteRepresentationsByBook(outlineId);
    if (outline.collectionId) {
      require('../lens/lensEditService').snapshotEditedChapters(outline.collectionId, 'replan');
      smartChapterRepository.deleteByBookId(outline.collectionId);
    }
    require('../lens/lensEditService').snapshotEditedChapters(outlineId, 'replan');
    smartChapterRepository.deleteByBookId(outlineId);

    // 2. Resolve book IDs
    let bookIds = options.bookIds;
    if (!bookIds || bookIds.length === 0) {
      const allChunkIds = (outline.chapters || []).flatMap((c) => c.sourceSectionIds || []);
      if (allChunkIds.length > 0) {
        const placeholders = allChunkIds.map(() => '?').join(',');
        const db = getDatabase();
        const chunks = db.prepare(`SELECT DISTINCT book_id FROM semantic_chunks WHERE id IN (${placeholders})`).all(...allChunkIds);
        bookIds = chunks.map((c) => c.book_id);
      }
    }

    if (!bookIds || bookIds.length === 0) {
      // Fallback: check all books in library
      const allBooks = bookRepository.getAll();
      bookIds = allBooks.map((b) => b.id);
    }

    // 3. Re-generate outline using existing outlineId
    const regenerated = await this.generateOutline({
      ...options,
      bookIds,
      outlineId,
      title: options.title || outline.title,
      collectionId: outline.collectionId || 'default',
    });

    return regenerated;
  }

  /**
   * Deterministically constructs adaptive chapters based on source material and content types.
   */
  createAdaptiveOutlineChapters(books, sourceChunks, topic) {
    const isResearch = books.some((b) => b.content_type === 'research' || b.source_format === 'web');
    const isNovel = books.every((b) => b.content_type === 'fiction');

    const numChapters = Math.min(4, Math.max(2, Math.ceil(sourceChunks.length / 3)));
    const chapters = [];

    const titlesResearch = [
      '1. Foundational Tenets & Problem Formulation',
      '2. Methodological Perspectives & Core Mechanisms',
      '3. Comparative Evidence & Divergent Findings',
      '4. Synthesis, Reconciliations & Open Questions',
    ];

    const titlesNovel = [
      '1. Narrative Worlds & Thematic Convergence',
      '2. Character Trajectories & Psychological Arcs',
      '3. Conflict Dynamics & Clashing Worldviews',
      '4. Comparative Resolution & Literary Resonance',
    ];

    const titlesGeneral = [
      '1. Overview & Core Premises Across Sources',
      '2. Comparative Analysis & Differing Approaches',
      '3. Detailed Evidence & Key Case Studies',
      '4. Synthesis & Evaluative Takeaways',
    ];

    const titles = isResearch ? titlesResearch : (isNovel ? titlesNovel : titlesGeneral);

    for (let i = 0; i < numChapters; i++) {
      const chapterId = `ch-${i + 1}`;
      const chapterTitle = titles[i] || `Chapter ${i + 1}: Cross-Source Analysis`;

      const assignedChunkIds = [];
      for (let j = 0; j < sourceChunks.length; j++) {
        if (j % numChapters === i) {
          assignedChunkIds.push(sourceChunks[j].id);
        }
      }

      if (assignedChunkIds.length === 0 && sourceChunks.length > 0) {
        assignedChunkIds.push(sourceChunks[i % sourceChunks.length].id);
      }

      chapters.push({
        chapterId,
        title: chapterTitle,
        sourceSectionIds: assignedChunkIds,
      });
    }

    return chapters;
  }

  getOutline(outlineId) {
    return outlineRepository.getById(outlineId);
  }

  getOutlines(collectionId = 'default') {
    return outlineRepository.getByCollectionId(collectionId);
  }

  listOutlines() {
    return outlineRepository.getAll();
  }

  /**
   * Generates an editorial outline for a single book.
   * - Uses semantic chunks belonging to the book
   * - Sets isMultiSource: false
   * - Uses outlineId: `book-editorial-${bookId}`
   * - Persists with type: 'single_book'
   * - Idempotent: Overwrites existing outline for this book
   */
  async generateSingleBookOutline(bookId, options = {}) {
    const book = bookRepository.getById(bookId);
    if (!book) {
      throw new Error(`Book not found: ${bookId}`);
    }

    const outlineId = `book-editorial-${bookId}`;
    const outlineTitle = options.title || `Lens Reading: ${book.title}`;

    return this.generateOutline({
      ...options,
      bookIds: [bookId],
      outlineId,
      collectionId: bookId,
      title: outlineTitle,
      type: 'single_book',
      isMultiSource: false,
    });
  }

  getSingleBookOutline(bookId) {
    return outlineRepository.getByBookId(bookId);
  }

  /**
   * The book's outline, made now if it has none. Import only makes one for books of 2,000 words
   * or more (bookService classifyPipelineStages), so a short book reaches Compress without one;
   * it gets the same fast outline import would have made. Calls at the same time share one.
   */
  async ensureSingleBookOutline(bookId) {
    const existing = this.getSingleBookOutline(bookId);
    if (existing) return existing;
    if (!pendingOutlines.has(bookId)) {
      pendingOutlines.set(bookId, (async () => {
        try {
          console.log(`[Editorial] No outline for ${bookId}; making one before compressing.`);
          await this.generateSingleBookOutline(bookId, { fast: true });
          return this.getSingleBookOutline(bookId);
        } finally {
          pendingOutlines.delete(bookId);
        }
      })());
    }
    return pendingOutlines.get(bookId);
  }

  getSynthesisProgress(bookId) {
    if (progressByBook.has(bookId)) {
      return progressByBook.get(bookId);
    }
    return { status: 'idle' };
  }

  /** Whether any book is being compressed now. */
  isCompressing() {
    return progressByBook.size > 0 || [...runsByBook.values()].some((run) => run.status === 'running');
  }

  async synthesizeNextChapters(bookId, count, options = {}) {
    const validCounts = [1, 3, 5, 10];
    if (typeof count !== 'number' || !validCounts.includes(count)) {
      throw new Error('Invalid count: must be 1, 3, 5, or 10');
    }

    const outline = this.getSingleBookOutline(bookId);
    if (!outline) {
      throw new Error(`No outline for book ${bookId}`);
    }

    const synthesisService = require('./synthesisService');

    // 1. Collect chapters that are not synthesized and can be claimed, in outline order.
    // Only 'pending' chapters can be claimed (claimForSynthesis). A 'failed' chapter waits for
    // an explicit retry and a 'generating' one is in flight; picking them used up the batch's
    // slots on skips, so a batch came back short and "All remaining" stopped early.
    const chapters = outline.chapters || [];
    const unSynthesized = [];

    for (const ch of chapters) {
      const rep = synthesisService.getSynthesis(outline.outlineId, ch.chapterId);
      if (!rep && isClaimable(ch)) {
        unSynthesized.push(ch);
      }
    }

    // 2. Take the first `count` chapters (bounded by available)
    const toSynthesize = unSynthesized.slice(0, count);

    // Track progress in-memory
    progressByBook.set(bookId, {
      bookId,
      chaptersInFlight: [],
      status: 'generating',
      startedAt: Date.now(),
      targetCount: toSynthesize.length,
      completedCount: 0,
    });

    const chapterResults = [];
    // What compressionEstimate needs to judge this batch as a timing sample.
    const timings = [];
    const batchStartedAt = Date.now();
    const waitedBefore = turnstile.modelWaitedMs();
    let synthesizedCount = 0;
    let failedCount = 0;
    let modelUnavailable = null; // the plain reason, once the model has failed to answer
    const concurrency = aiService.synthesisConcurrency();
    // The language model and the reading models share one graphics card: write every chapter
    // first, then check their sources together, instead of swapping the models per chapter.
    const checkTogether = aiService.sharesGraphicsCard();
    const writtenIds = [];

    try {
        let completedCount = 0;
        const total = toSynthesize.length;

        const workerFn = async (targetChapter) => {
          const progress = progressByBook.get(bookId);
          if (progress) {
            progress.chaptersInFlight = progress.chaptersInFlight || [];
            if (!progress.chaptersInFlight.includes(targetChapter.chapterId)) {
              progress.chaptersInFlight.push(targetChapter.chapterId);
            }
          }

          // Once the model has failed to answer, the other chapters would fail the same way:
          // they stay queued for a later try instead.
          if (modelUnavailable) {
            chapterResults.push({ chapterId: targetChapter.chapterId, title: targetChapter.title, status: 'skipped' });
            timings.push({ status: 'skipped' });
            return;
          }

          // A stopped "All remaining" run finishes the chapters in flight and starts no more. On a
          // shared computer a chapter starts only once it is DunneLens's turn, so Stop works in line.
          if (!(await turnstile.modelTurnComes(options.shouldStop))) {
            chapterResults.push({ chapterId: targetChapter.chapterId, title: targetChapter.title, status: 'stopped' });
            timings.push({ status: 'stopped' });
            return;
          }

          console.log(`[Synthesis] Generating chapter: ${targetChapter.title}`);

          try {
            const { shouldStop: _stop, onChapterDone: _done, callerChecksSources: _checks, ...chapterOptions } = options;
            const result = await synthesisService.synthesizeChapter(outline.outlineId, targetChapter.chapterId, {
              ...chapterOptions,
              ...(checkTogether ? { sourceCheck: 'later' } : {}),
              fast: options.fast !== undefined ? options.fast : false,
            });

            if (result && result.skipped) {
              chapterResults.push({
                chapterId: targetChapter.chapterId,
                title: targetChapter.title,
                status: 'skipped',
              });
              timings.push({ status: 'skipped' });
              notifyChapter(options, 'skipped');
              return;
            }

            // A chapter whose automatic retries ran out is saved as failed, not written.
            const savedStatus = result && (result.smartChapter || result.representation)?.status;
            if (savedStatus === 'failed') {
              failedCount++;
              chapterResults.push({ chapterId: targetChapter.chapterId, title: targetChapter.title, status: 'failed' });
              timings.push({ status: 'failed' });
              notifyChapter(options, 'failed');
              return;
            }

            synthesizedCount++;
            completedCount++;
            if (result && result.smartChapter) writtenIds.push(result.smartChapter.id);
            if (progress) progress.completedCount = (progress.completedCount || 0) + 1;
            require('../ingestion/importProgress').note(`Writing the Lens Reading: chapter ${completedCount} of ${total} done`);
            if (options.jobId) {
              const jobRepository = require('../../repositories/jobRepository');
              const pct = Math.round((completedCount / total) * 100);
              jobRepository.update(options.jobId, { progress: Math.min(pct, 95) });
            }

            chapterResults.push({
              chapterId: targetChapter.chapterId,
              title: targetChapter.title,
              status: 'completed',
            });
            // A chapter that fell back after the model failed spent its time on the failure,
            // not on writing: it is not a fair sample of either the model or the fallback.
            timings.push(chapterFellBack(result)
              ? { status: 'failed' }
              : { status: 'completed', provider: result && result.provider, model: result && result.model });
            notifyChapter(options, 'completed');
          } catch (err) {
            if (err && err.code === 'model_unavailable') modelUnavailable = err.message;
            failedCount++;
            console.error(`[Synthesis] Failed chapter ${targetChapter.chapterId} (${targetChapter.title}): ${err.message}`);
            chapterResults.push({
              chapterId: targetChapter.chapterId,
              title: targetChapter.title,
              status: 'failed',
              error: err.message,
            });
            timings.push({ status: 'failed' });
            notifyChapter(options, 'failed');
          } finally {
            if (progress && progress.chaptersInFlight) {
              progress.chaptersInFlight = progress.chaptersInFlight.filter(
                (cid) => cid !== targetChapter.chapterId
              );
            }
          }
        };

        const write = () => runWithConcurrency(toSynthesize, concurrency, workerFn);
        await (toSynthesize.length > 1 ? turnstile.atLength(write) : write());
      } finally {
      progressByBook.delete(bookId);
      // Importing a book ends with its own check of every chapter (callerChecksSources).
      if (checkTogether && writtenIds.length > 0 && !options.callerChecksSources) {
        require('../semantic/provenanceResolver').queueBookCheck(bookId, writtenIds);
      }
    }

    // How long this batch took on this computer, for the Compress menu's estimates.
    require('./compressionEstimate').recordBatch({
      bookId,
      requested: toSynthesize.length,
      concurrency,
      // Waiting for a turn on a shared computer says nothing about how fast it writes.
      wallMs: Date.now() - batchStartedAt - (turnstile.modelWaitedMs() - waitedBefore),
      chapters: timings,
    });

    // Recount remaining un-synthesized chapters after batch
    let remainingCount = 0;
    for (const ch of chapters) {
      const rep = synthesisService.getSynthesis(outline.outlineId, ch.chapterId);
      if (!rep) {
        remainingCount++;
      }
    }

    // Circular synergy: If Lens chapters were just synthesized and the synopsis was a fallback or partial,
    // refresh the synopsis using the newly generated chapters in the background.
    if (synthesizedCount > 0) {
      try {
        const representationRepository = require('../../repositories/representationRepository');
        const existingSynopsis = representationRepository.getBookRepresentation(bookId, 'SYNOPSIS');
        if (existingSynopsis && existingSynopsis.metadata && existingSynopsis.metadata.fell_back) {
          const intelligentSummarizer = require('../ai/intelligentSummarizer');
          const backgroundWork = require('../backgroundWork');
          backgroundWork.track(`circular synopsis ${bookId}`, intelligentSummarizer.generateSynopsis(bookId, { circular: true }))
            .catch(err => console.warn(`[Circular Synopsis] Background refresh failed for book ${bookId}:`, err.message));
        }
      } catch (e) {
        // Non-fatal background refresh attempt
      }
    }

    return {
      requestedCount: count,
      synthesizedCount,
      failedCount,
      remainingCount,
      chapters: chapterResults,
      ...(modelUnavailable ? { modelUnavailable } : {}),
    };
  }

  /**
   * "All remaining": compresses every pending chapter of a book in the background, 10 at a
   * time, until none are left, a whole batch makes no progress, or stopSynthesizeAll() is
   * called (chapters in flight finish; no new ones start). A failed chapter is counted and the
   * run goes on; failed chapters are retried from the chapter list, not here.
   * The run lives in the backend so it survives the page being left, and its state is served
   * by GET /api/books/:id/editorial/progress and GET /api/books/compression-runs.
   *
   * @param {string} bookId
   * @param {{ batchSize?: number }} [options] batchSize is for tests (1, 3, 5 or 10)
   * @returns {object} the run (see getSynthesisRun)
   */
  startSynthesizeAll(bookId, options = {}) {
    const current = runsByBook.get(bookId);
    const batch = progressByBook.get(bookId);
    if ((current && current.status === 'running') || (batch && batch.status === 'generating')) {
      const err = new Error('This book is already being compressed.');
      err.code = 'SYNTHESIS_RUN_ACTIVE';
      throw err;
    }
    const outline = this.getSingleBookOutline(bookId);
    if (!outline) {
      throw new Error(`No outline for book ${bookId}`);
    }

    const synthesisService = require('./synthesisService');
    const pendingCount = () => (outline.chapters || []).filter(
      (ch) => !synthesisService.getSynthesis(outline.outlineId, ch.chapterId) && isClaimable(ch)
    ).length;

    const book = bookRepository.getById(bookId);
    const run = {
      bookId,
      title: (book && book.title) || null,
      status: 'running',
      target: pendingCount(),
      done: 0,
      failed: 0,
      startedAt: Date.now(),
      finishedAt: null,
      stopRequested: false,
      error: null,
    };
    runsByBook.set(bookId, run);

    const batchSize = [1, 3, 5, 10].includes(options.batchSize) ? options.batchSize : 10;
    const work = (async () => {
      try {
        while (!run.stopRequested && run.target > 0) {
          const before = run.done + run.failed;
          const result = await this.synthesizeNextChapters(bookId, batchSize, {
            shouldStop: () => run.stopRequested,
            onChapterDone: (status) => {
              if (status === 'completed') run.done++;
              else if (status === 'failed') run.failed++;
            },
          });
          if (result.modelUnavailable) {
            run.error = result.modelUnavailable;
            break;
          }
          if (result.remainingCount === 0 || pendingCount() === 0) break;
          // Nothing finished or failed in a whole batch: nothing left this run can do.
          if (run.done + run.failed === before) break;
          await waitForSourceChecks(() => run.stopRequested);
        }
        run.status = run.stopRequested ? 'stopped' : run.error ? 'failed' : 'finished';
      } catch (err) {
        run.status = 'failed';
        run.error = err.message;
        console.error(`[Synthesis] "All remaining" run for book ${bookId} failed: ${err.message}`);
      } finally {
        run.finishedAt = Date.now();
        console.log(`[Synthesis] "All remaining" run for book ${bookId} ${run.status}: ${run.done} done, ${run.failed} failed of ${run.target}.`);
      }
    })();
    run.promise = work;
    return this.getSynthesisRun(bookId);
  }

  /** Asks a running "All remaining" run to stop after the chapters in flight. */
  stopSynthesizeAll(bookId) {
    const run = runsByBook.get(bookId);
    if (!run || run.status !== 'running') return null;
    run.stopRequested = true;
    return this.getSynthesisRun(bookId);
  }

  /** The book's latest "All remaining" run, as JSON (no promise), or null. */
  getSynthesisRun(bookId) {
    const run = runsByBook.get(bookId);
    if (!run) return null;
    const { promise, ...json } = run;
    return json;
  }

  /** Runs that are going, or ended within `recentMs` (the sidebar's short note). */
  listSynthesisRuns(recentMs = 30_000) {
    const now = Date.now();
    return [...runsByBook.keys()]
      .map((id) => this.getSynthesisRun(id))
      .filter((r) => r && (r.status === 'running' || (r.finishedAt && now - r.finishedAt < recentMs)));
  }

  /** Tests: waits for a book's run to end. */
  async waitForSynthesisRun(bookId) {
    const run = runsByBook.get(bookId);
    if (run && run.promise) await run.promise;
    return this.getSynthesisRun(bookId);
  }

  deleteOutline(outlineId) {
    const outline = outlineRepository.getById(outlineId);
    if (outline && Array.isArray(outline.chapters)) {
      for (const ch of outline.chapters) {
        const cId = ch.chapterId || ch.id;
        if (cId) {
          smartChapterRepository.delete(cId);
          const reps = chapterRepository.getRepresentations(cId);
          for (const r of reps) {
            chapterRepository.deleteRepresentation(r.id);
          }
        }
      }
    }
    chapterRepository.deleteRepresentationsByBook(outlineId);
    if (outline && outline.collectionId && outline.collectionId !== outlineId) {
      chapterRepository.deleteRepresentationsByBook(outline.collectionId);
    }
    if (outline && outline.collectionId) {
      require('../lens/lensEditService').snapshotEditedChapters(outline.collectionId, 'replan');
      smartChapterRepository.deleteByBookId(outline.collectionId);
    }
    require('../lens/lensEditService').snapshotEditedChapters(outlineId, 'replan');
    smartChapterRepository.deleteByBookId(outlineId);
    return outlineRepository.delete(outlineId);
  }

  /**
   * 3-tier reading progress reconciliation algorithm (F52 Section 6.3)
   * Tier 1: Sequence match -> set opened_at on matching chapter
   * Tier 2: Title fuzzy overlap (normalized edit distance > 0.75)
   * Tier 3: Bounded sequence fallback (cap at max sequence)
   */
  reconcileReadingProgress(bookId) {
    if (!bookId) return null;
    const bookLifecycleRepository = require('../../repositories/bookLifecycleRepository');
    const { getDatabase } = require('../../db/database');
    const db = getDatabase();

    const lifecycle = bookLifecycleRepository.getByBookId(bookId);
    if (!lifecycle || lifecycle.last_read_sequence === null || lifecycle.last_read_sequence === undefined) {
      return null;
    }

    const hasSmart = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='smart_chapters'").get();
    if (!hasSmart) return null;

    const smartChapters = db.prepare(`
      SELECT id, sequence, title
      FROM smart_chapters
      WHERE book_id = ?
      ORDER BY sequence ASC
    `).all(bookId);

    if (!smartChapters || smartChapters.length === 0) {
      return null;
    }

    const lastSeq = Number(lifecycle.last_read_sequence);
    const lastTitle = lifecycle.last_read_title || '';
    let targetChapter = null;
    let matchedTier = null;

    // Tier 1: Sequence match
    const seqMatch = smartChapters.find((c) => Number(c.sequence) === lastSeq);
    if (seqMatch) {
      targetChapter = seqMatch;
      matchedTier = 1;
    }

    // Tier 2: Title fuzzy overlap (normalized edit distance > 0.75)
    if (!targetChapter && lastTitle.trim().length > 0) {
      let bestSim = 0;
      let bestChapter = null;

      for (const ch of smartChapters) {
        if (!ch.title) continue;
        const score = titleOverlapScore(lastTitle, ch.title);
        if (score > bestSim) {
          bestSim = score;
          bestChapter = ch;
        }
      }

      if (bestSim > 0.75 && bestChapter) {
        targetChapter = bestChapter;
        matchedTier = 2;
      }
    }

    // Tier 3: Bounded sequence fallback (cap at max sequence or chapter 1)
    if (!targetChapter) {
      if (lastSeq > smartChapters.length) {
        targetChapter = smartChapters[smartChapters.length - 1];
      } else {
        targetChapter = smartChapters[0];
      }
      matchedTier = 3;
    }

    const openedAt = lifecycle.last_read_at || new Date().toISOString();
    const isRead = (lifecycle.last_read_scroll_pct !== null && lifecycle.last_read_scroll_pct !== undefined && Number(lifecycle.last_read_scroll_pct) >= 0.95);
    const readAt = isRead ? openedAt : null;

    db.prepare(`
      UPDATE smart_chapters
      SET opened_at = ?,
          read_at = COALESCE(?, read_at)
      WHERE id = ?
    `).run(openedAt, readAt, targetChapter.id);

    // Update book_lifecycle: last_read_chapter_id = new chapter id
    bookLifecycleRepository.update(bookId, {
      last_read_chapter_id: targetChapter.id,
    });

    console.log(`[Re-synthesis] Progress restored: ch ${targetChapter.sequence} (source: tier ${matchedTier})`);

    return {
      restored: true,
      chapterId: targetChapter.id,
      sequence: targetChapter.sequence,
      tier: matchedTier,
    };
  }
}

module.exports = new EditorialService();

