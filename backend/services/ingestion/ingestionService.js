const crypto = require('crypto');
const path = require('path');
const contentNormalizer = require('./normalizers/contentNormalizer');
const textParser = require('./parsers/textParser');
const markdownParser = require('./parsers/markdownParser');
const pdfjsParser = require('./parsers/pdfjsParser');
const epubParser = require('./parsers/epubParser');
const { splitGutenbergText } = require('./sourceLicense');
const docxParser = require('./parsers/docxParser');
const rtfParser = require('./parsers/rtfParser');
const config = require('../../config');
const chapterDetector = require('./structure/chapterDetector');
const documentStructureEngine = require('../structure/documentStructureEngine');
const sectionClassifier = require('../ai/sectionClassifier');
const { extractMath } = require('../ai/mathExtractor');
const { detectPdfTables } = require('../ai/pdfTableClient');
const { readPdfText } = require('../ai/pdfTextClient');
const { drawPdfFigures } = require('../ai/pdfFigureClient');
const { attachMathOverlays } = require('./parsers/pdfMath');
const settingsService = require('../settings/settingsService');
const { CanonicalDocument } = require('./models/canonicalContent');

/** Sections that are no reading text: dropped before chapter detection. */
const NON_READING_SECTIONS = new Set(['TOC', 'COPYRIGHT', 'INDEX']);
const FRONT_MATTER_SECTIONS = new Set(['PREFACE', 'FOREWORD', 'INTRODUCTION', 'ACKNOWLEDGMENTS', 'DEDICATION']);
const BACK_MATTER_SECTIONS = new Set(['GLOSSARY', 'BIBLIOGRAPHY', 'COLOPHON']);

/** The chapter role for a section label from sectionClassifier, or null for body text. */
function roleForSection(section) {
  if (FRONT_MATTER_SECTIONS.has(section)) return 'front_matter';
  if (section === 'APPENDIX') return 'appendix';
  if (BACK_MATTER_SECTIONS.has(section)) return 'back_matter';
  return null;
}
const { countWords } = require('../../utils/wordCount');

/**
 * Ingestion Service for DunneLens
 * Implements the modular ingestion pipeline:
 * Source File / Text -> Normalizer -> Structure Detection -> Parser -> Canonical Content
 */
class IngestionService {
  /**
   * Processes incoming text or uploaded file buffer into structured chapters with canonical content
   * @param {object} params
   * @param {string} params.title
   * @param {string} params.author
   * @param {string} params.rawText
   * @param {Buffer} params.fileBuffer
   * @param {string} params.originalFilename
   * @param {string} params.contentType
   * @returns {Promise<{ format: string, title?: string, author?: string, pageCount?: number, tablesCount?: number, chapters: Array, totalWordCount: number }>}
   */
  async ingest({
    title = '',
    author = '',
    description = '',
    rawText = '',
    fileBuffer = null,
    originalFilename = '',
    contentType = 'novel',
    url = '',
    contentOnly = false,
  }) {
    // 0. Web Acquisition Pipeline
    const targetUrl = url || (rawText && /^(https?:\/\/[^\s]+)$/.test(rawText.trim()) ? rawText.trim() : null);
    if (targetUrl) {
      const webAcquisitionService = require('../web/webAcquisitionService');
      const webResult = await webAcquisitionService.acquireFromUrl(targetUrl, {
        title,
        author,
        description,
        contentType,
        contentOnly,
      });

      return {
        format: 'web',
        title: webResult.book ? webResult.book.title : (webResult.title || title),
        author: webResult.book ? webResult.book.author : (webResult.author || author),
        pageCount: webResult.book ? webResult.book.page_count : (webResult.pageCount || 1),
        tablesCount: webResult.tablesCount || 0,
        chapters: webResult.chapters,
        totalWordCount: webResult.totalWordCount,
        book: webResult.book || null,
        webAcquired: true,
      };
    }

    const format = this.detectFormat(rawText, originalFilename, fileBuffer, url);

    // 1. PDF Pipeline
    if (format === 'pdf') {
      if (!fileBuffer || fileBuffer.length === 0) {
        throw new Error('PDF ingestion requires a valid file buffer.');
      }

      const t0Pdf = Date.now();
      const fileSizeMb = (fileBuffer.length / (1024 * 1024)).toFixed(2);
      console.log(`[Ingestion] Starting PDF processing for "${originalFilename || title}" (${fileSizeMb} MB)...`);

      let structureMap = null;
      try {
        structureMap = await sectionClassifier.buildSectionMapFast(fileBuffer);
      } catch (_e) {
        structureMap = { method: 'none', warnings: ['sidecar_down'] };
      }

      if (structureMap && structureMap.method === 'none' && (structureMap.warnings || []).includes('sidecar_down')) {
        const err = new Error(
          'The reading models are not running, so the layout of this document could not be read. ' +
          'Restart DunneLens, then retry the import.'
        );
        err.code = 'SIDECAR_UNAVAILABLE';
        throw err;
      }

      if (structureMap && (structureMap.method === 'toc' || structureMap.method === 'heuristic')) {
        console.log(`[Ingestion] Structure: fast path (${structureMap.method})`);
      } else {
        console.log('[Ingestion] Structure: fallback to per-block classifier');
      }

      const read = await readPdfText(fileBuffer);
      if (!read.pages) console.warn(`[Ingestion] PDF lines: read with pdfjs instead (${read.warning})`);

      // Roadmap 5b: ruled tables, found by the sidecar (PyMuPDF). Import goes on without them
      // if that fails; the book then reads as before, with table cells as lines of text.
      let pdfTables = [];
      let tableWarning = null;
      if (settingsService.get()?.pdfTableDetection !== false) {
        const t0Tables = Date.now();
        const found = await detectPdfTables(fileBuffer);
        pdfTables = found.tables;
        tableWarning = found.warning;
        console.log(
          `[Ingestion] PDF tables: ${pdfTables.length} found in ${((Date.now() - t0Tables) / 1000).toFixed(1)}s` +
          (found.warning ? ` (${found.warning})` : '')
        );
      } else {
        console.log('[Ingestion] PDF tables: detection off in Settings');
      }

      const pdfResult = await pdfjsParser.parse(fileBuffer, {
        title,
        author,
        originalFilename,
        structureMap,
        pdfTables,
        pdfText: read.pages,
      });

      const parseDurSec = ((Date.now() - t0Pdf) / 1000).toFixed(2);
      const estChunks = Math.ceil((pdfResult?.totalWordCount || 0) / 120);
      const estIndexingSec = Math.round(estChunks * 0.06);
      console.log(
        `[Ingestion] PDF parsed in ${parseDurSec}s: ${pdfResult?.chapters?.length || 0} chapters, ${pdfResult?.totalWordCount || 0} words (~${estChunks} estimated chunks)`
      );
      if (estChunks > 0) {
        console.log(
          `[Ingestion] Projected indexing duration: ~${estIndexingSec}s (${(estIndexingSec / 60).toFixed(1)} mins at GPU FP16 speed)`
        );
      }

      const figures = await this.drawFigures(fileBuffer, pdfResult.chapters);

      // Preserve role classification for TOC chapters if parser defaulted to 'chapter'
      if (pdfResult?.chapters && structureMap?.method === 'toc' && Array.isArray(structureMap.toc)) {
        for (const ch of pdfResult.chapters) {
          const clean = (ch.title || '').trim().toLowerCase().replace(/^#+\s*/, '').replace(/[:.—–-].*$/, '').trim();
          if (/^(?:prologue|epilogue)\b/i.test(clean)) {
            ch.structuralRole = 'chapter';
            if (ch.metadata) ch.metadata.structuralRole = 'chapter';
          } else if (/^(?:author'?s?\s+note|notation|(?:a\s+)?note\s+on\s+ai\s+assistance|acknowledg(?:e)?ments?|preface|foreword|dedication|copyright|about\s+the\s+author(?:s)?|table\s+of\s+contents|contents)\b/i.test(clean)) {
            ch.structuralRole = 'front_matter';
            if (ch.metadata) ch.metadata.structuralRole = 'front_matter';
          } else if (/^(?:index|subject\s*index|author\s*index|appendix(?:\s+[a-z0-9]+)?|references|bibliography|glossary|further\s*reading|afterword|colophon|notes)\b/i.test(clean)) {
            ch.structuralRole = 'back_matter';
            if (ch.metadata) ch.metadata.structuralRole = 'back_matter';
          }
        }
      }

      // Roadmap 5c: formulas read by pdfmath, kept as a layer beside the page's text
      // (block.mathOverlay; parsers/pdfMath.js). block.text is never changed. Off by default
      // (Settings → Imports): pdfmath is slow and often wrong (docs/MATHS_AND_TABLES.md).
      let mathWarning = null;
      if (settingsService.get()?.pdfMathExtraction === true) {
        const t0Math = Date.now();
        const mathResult = await extractMath(fileBuffer, { pageCount: pdfResult.pageCount });
        if (mathResult?.success) {
          const { attached, skipped } = attachMathOverlays(pdfResult.chapters, mathResult.latexBlocks);
          if (mathResult.truncated) mathWarning = `formula reading stopped after page ${mathResult.pagesScanned}`;
          console.log(
            `[MathExtractor] ${attached} of ${mathResult.latexBlocks.length} formulas kept as a layer in ` +
            `${((Date.now() - t0Math) / 1000).toFixed(1)}s; skipped ${JSON.stringify(skipped)}` +
            (mathWarning ? ` (${mathWarning})` : '')
          );
        } else {
          mathWarning = mathResult?.error ? 'formula reading failed' : 'sidecar unavailable';
          console.log(`[MathExtractor] no formulas: ${mathResult?.error || 'sidecar unavailable'}; text unchanged`);
        }
      } else {
        console.log('[MathExtractor] formula reading off in Settings');
      }

      const totalWords = pdfResult.totalWordCount || pdfResult.chapters.reduce((sum, ch) => sum + ch.wordCount, 0);

      return {
        format: 'pdf',
        title: pdfResult.title || title || path.basename(originalFilename, '.pdf'),
        author: pdfResult.author || author || 'Unknown Author',
        pageCount: pdfResult.pageCount || 1,
        sectionCount: pdfResult.sectionCount || 0,
        tablesCount: pdfResult.tablesCount || 0,
        chapters: pdfResult.chapters,
        totalWordCount: totalWords,
        integrityStatus: pdfResult.integrityStatus || (totalWords === 0 ? 'empty_content' : 'valid'),
        integrityWarning: [
          pdfResult.integrityWarning || (totalWords === 0 ? 'Content extraction incomplete: no selectable text found in the PDF source.' : ''),
          read.pages ? '' : `The page reader was not available (${read.warning}): some letters and headings may be wrong.`,
          figures.missing ? `${figures.missing} ${figures.missing === 1 ? 'figure' : 'figures'} could not be drawn; the words in ${figures.missing === 1 ? 'it' : 'them'} are kept.` : '',
          tableWarning ? `Table detection incomplete (${tableWarning}): tables not found read as lines of text.` : '',
          mathWarning ? `Formula reading incomplete (${mathWarning}): formulas not read stay as the page's text.` : '',
        ].filter(Boolean).join(' '),
        importReport: pdfResult.importReport,
        figures: figures.pictures,
        parse_mode: pdfResult.parse_mode,
        parse_confidence: pdfResult.parse_confidence,
      };
    }

    // 2. EPUB Pipeline
    if (format === 'epub') {
      if (!fileBuffer || fileBuffer.length === 0) {
        throw new Error('EPUB ingestion requires a valid file buffer.');
      }
      const epubResult = epubParser.parse(fileBuffer, {
        title,
        author,
        originalFilename,
      });

      // Count extracted tables across chapters and build nested section hierarchy
      let tablesCount = 0;
      let totalSections = 0;
      for (const ch of epubResult.chapters) {
        if (Array.isArray(ch.canonicalBlocks)) {
          tablesCount += ch.canonicalBlocks.filter((b) => b.type === 'table').length;
          const { sections } = documentStructureEngine.buildNestedSectionHierarchy(ch.canonicalBlocks);
          ch.sections = sections;
          ch.sectionCount = documentStructureEngine.countTotalSections(sections);
          ch.structuralRole = ch.structuralRole || documentStructureEngine.classifyRoleFromTitle(ch.title);
          ch.confidence = 0.95;
          totalSections += ch.sectionCount;
        }
      }

      const totalWords = epubResult.totalWordCount || epubResult.chapters.reduce((sum, ch) => sum + ch.wordCount, 0);

      return {
        format: 'epub',
        title: epubResult.title || title || path.basename(originalFilename, '.epub'),
        ownTitle: epubResult.ownTitle,
        author: epubResult.author || author || 'Unknown Author',
        pageCount: epubResult.chapters.length, // logical chapter pagination
        sectionCount: totalSections,
        tablesCount,
        chapters: epubResult.chapters,
        totalWordCount: totalWords,
        integrityStatus: totalWords === 0 ? 'empty_content' : 'valid',
        integrityWarning: totalWords === 0 ? 'Content extraction incomplete: EPUB archive contained no readable chapter text.' : epubResult.integrityWarning,
        licenses: epubResult.licenses,
      };
    }

    // 3. DOCX Pipeline
    if (format === 'unsupported_zip') {
      const err = new Error('Unsupported ZIP-based file. Supported archives: DOCX, EPUB.');
      err.code = 'UNSUPPORTED_FORMAT';
      throw err;
    }

    if (format === 'docx') {
      if (!config.USE_PYTHON_PARSER) {
        const err = new Error('Python parser is disabled. DOCX and RTF files are not currently supported.');
        err.code = 'UNSUPPORTED_FORMAT';
        throw err;
      }
      if (!fileBuffer || fileBuffer.length === 0) {
        throw new Error('DOCX ingestion requires a valid file buffer.');
      }
      console.log('[Routing: Ingestion] Format: DOCX | Decision: PYTHON_PARSER | Bytes: ' + fileBuffer.length + ' | Reason: Recognized DOCX extension and magic bytes');
      const docxResult = await docxParser.parse(fileBuffer, { title, author, originalFilename });
      return { format: 'docx', ...docxResult };
    }

    if (format === 'rtf') {
      if (!config.USE_PYTHON_PARSER) {
        const err = new Error('Python parser is disabled. DOCX and RTF files are not currently supported.');
        err.code = 'UNSUPPORTED_FORMAT';
        throw err;
      }
      if (!fileBuffer || fileBuffer.length === 0) {
        throw new Error('RTF ingestion requires a valid file buffer.');
      }
      console.log('[Routing: Ingestion] Format: RTF | Decision: PYTHON_PARSER | Bytes: ' + fileBuffer.length + ' | Reason: Recognized RTF extension and magic bytes');
      const rtfResult = await rtfParser.parse(fileBuffer, { title, author, originalFilename });
      return { format: 'rtf', ...rtfResult };
    }

    // 3. Text & Markdown Pipeline (buffer or text string)
    let text = rawText;
    if (!text && fileBuffer) {
      const { decodeTextBuffer } = require('./parsers/textParser');
      text = decodeTextBuffer(fileBuffer, { originalFilename });
    }

    if (!text || text.trim() === '') {
      throw new Error('No readable content provided for ingestion.');
    }

    // Normalized; a Project Gutenberg license around the book is kept apart from its text.
    const { text: normalizedText, licenses } = splitGutenbergText(contentNormalizer.normalize(text));

    // Raw text/block extraction
    const rawBlocks = documentStructureEngine.blocksFromText(normalizedText, format);

    // F32.1: Structure detection - try fast path first if PDF buffer is available
    let structureMap = null;
    if (fileBuffer && (format === 'pdf' || (fileBuffer.length >= 4 && fileBuffer[0] === 0x25 && fileBuffer[1] === 0x50))) {
      try {
        structureMap = await sectionClassifier.buildSectionMapFast(fileBuffer);
        if (structureMap && structureMap.method === 'none' && (structureMap.warnings || []).includes('sidecar_down')) {
          const err = new Error(
            'The reading models are not running, so the layout of this document could not be read. ' +
            'Restart DunneLens, then retry the import.'
          );
          err.code = 'SIDECAR_UNAVAILABLE';
          throw err;
        }
      } catch (e) {
        if (e.code === 'SIDECAR_UNAVAILABLE') throw e;
        structureMap = { method: 'none', warnings: ['sidecar_down'] };
      }
    }

    let priorSection = null;
    const classifiedBlocks = [];
    const storedSections = [];

    const isTextOrMarkdown = format === 'text' || format === 'markdown' || format === 'txt' || format === 'md';

    if (structureMap && (structureMap.method === 'toc' || structureMap.method === 'heuristic')) {
      console.log(`[Ingestion] Structure: fast path (${structureMap.method})`);
      // Fast path: skip front-matter pages, mark heading candidates; do NOT run per-block loop
      const fmRange = structureMap.frontMatterPageRange;
      const bmRange = structureMap.backMatterPageRange;
      const headingCandidateTexts = new Set(
        (structureMap.headingCandidates || []).map((h) => (h.text || '').trim().toLowerCase())
      );

      for (let i = 0; i < rawBlocks.length; i++) {
        const block = rawBlocks[i];
        const page = block.page || block.pageNum || 1;
        const isFrontMatter = fmRange && page >= fmRange[0] && page <= fmRange[1];
        const isBackMatter = bmRange && page >= bmRange[0] && page <= bmRange[1];
        const blockText = (block.text || '').trim().toLowerCase();
        const isHeading = headingCandidateTexts.has(blockText);

        block.section = isFrontMatter ? 'TOC' : (isBackMatter ? 'INDEX' : 'BODY');
        block.sectionConfidence = 0.9;
        if (isHeading) {
          block.isHeadingCandidate = true;
        }
        classifiedBlocks.push(block);
        storedSections.push({
          id: block.id,
          section: block.section,
          confidence: block.sectionConfidence,
          text: block.text,
          type: block.type,
        });
      }
    } else if (isTextOrMarkdown) {
      console.log(`[Ingestion] Structure: fast heuristic path for ${format} (${rawBlocks.length} blocks)`);
      // Fast path for text and markdown: deterministic heuristic classification without unbounded per-block LLM calls
      for (let i = 0; i < rawBlocks.length; i++) {
        const block = rawBlocks[i];
        const context = {
          bookTitle: title || 'Full Text',
          isFirstBlock: i === 0,
          isLastBlock: i === rawBlocks.length - 1,
          priorSection,
          format,
        };
        const heuristic = sectionClassifier.classifyHeuristically(block, context);
        const section = (heuristic.section && heuristic.section !== 'UNKNOWN')
          ? heuristic.section
          : (priorSection || 'BODY');
        const confidence = (heuristic.section && heuristic.section !== 'UNKNOWN')
          ? heuristic.confidence
          : 0.7;

        block.section = section;
        block.sectionConfidence = confidence;
        priorSection = section;
        classifiedBlocks.push(block);
        storedSections.push({
          id: block.id,
          section,
          confidence,
          text: block.text,
          type: block.type,
        });
      }
    } else {
      if (structureMap && structureMap.method === 'none') {
        console.log('[Ingestion] Structure: fallback to per-block classifier');
      }
      const circuitBreaker = {
        maxCalls: parseInt(process.env.MAX_SECTION_LLM_CALLS, 10) || 20,
        calls: 0,
      };
      // Current per-block loop with circuit breaker protection
      for (let i = 0; i < rawBlocks.length; i++) {
        const block = rawBlocks[i];
        const context = {
          bookTitle: title || 'Full Text',
          isFirstBlock: i === 0,
          isLastBlock: i === rawBlocks.length - 1,
          priorSection,
          circuitBreaker,
        };
        const result = await sectionClassifier.classifySection(block, context);
        block.section = result.section;
        block.sectionConfidence = result.confidence;
        priorSection = result.section;
        classifiedBlocks.push(block);
        storedSections.push({
          id: block.id,
          section: result.section,
          confidence: result.confidence,
          text: block.text,
          type: block.type,
        });
      }
    }

    // Filter: navigation and legal blocks (contents, copyright, index) never become chapters.
    // Front and back matter (introduction, preface, appendix, glossary, ...) are source text the
    // Research view must show: they pass, and their chapters get a front/back-matter role below,
    // which keeps them out of the Lens Reading (F32: "editorial planner excludes non-body"),
    // except a foreword, preface or introduction of a page or more (sectionFilter.js).
    const bodyBlocks = classifiedBlocks.filter((b) => !NON_READING_SECTIONS.has(b.section));
    const blocksForChapterDetection = bodyBlocks.length > 0 ? bodyBlocks : classifiedBlocks;

    // Structure & Chapter Detection via DocumentStructureEngine
    let tree = null;
    if (structureMap && structureMap.method === 'toc' && structureMap.toc && structureMap.toc.length >= 3) {
      const tocChapters = documentStructureEngine.buildChaptersFromToc(structureMap.toc, blocksForChapterDetection, {
        title: title || 'Full Text',
        author: author || 'Unknown Author',
      });
      
      if (tocChapters) {
        console.log(`[Ingestion] Structure: TOC-driven chapter build (${tocChapters.length} entries)`);
        tree = {
          chapters: tocChapters.map((ch, index) => {
            const canonicalDoc = new CanonicalDocument(ch.blocks);
            const { sections } = documentStructureEngine.buildNestedSectionHierarchy(ch.blocks);
            return {
              id: `chap-${index + 1}`,
              number: index + 1,
              title: ch.title,
              structuralRole: ch.structuralRole || ch.structural_role || 'chapter',
              confidence: 0.95,
              sourceLocation: {
                startOffset: ch.blocks[0]?.startOffset || 0,
                endOffset: ch.blocks[ch.blocks.length - 1]?.endOffset || 0,
                startPage: ch.pageStart,
                endPage: ch.pageEnd,
              },
              wordCount: canonicalDoc.calculateWordCount(),
              characterCount: canonicalDoc.toPlainText().length,
              canonicalBlocks: ch.blocks,
              sections: sections || [],
              sectionCount: documentStructureEngine.countTotalSections(sections || []),
              content: canonicalDoc.toPlainText(),
            };
          })
        };
      }
    }

    if (!tree) {
      tree = documentStructureEngine.buildStructureTree({
        format,
        rawText: normalizedText,
        blocks: blocksForChapterDetection,
        metadata: {
          title: title || 'Full Text',
          author: author || 'Unknown Author',
        },
      });
    }

    let tablesCount = 0;
    let totalSections = 0;

    // Process structured chapters and ensure canonical blocks
    const chapters = tree.chapters.map((ch, index) => {
      let blocks = ch.canonicalBlocks;
      if (!blocks || blocks.length === 0) {
        let canonicalDoc;
        if (format === 'markdown') {
          canonicalDoc = markdownParser.parse(ch.content || '');
        } else {
          canonicalDoc = textParser.parse(ch.content || '');
        }

        if (canonicalDoc.getBlocks().length === 0 && ch.content && ch.content.trim()) {
          canonicalDoc = CanonicalDocument.fromPlainText(ch.content);
        }
        blocks = canonicalDoc.toJSON();
      }

      // A chapter opened by a front- or back-matter heading takes that role (see the filter above).
      let structuralRole = ch.structuralRole || 'chapter';
      if (structuralRole === 'chapter' && isTextOrMarkdown) {
        const opener = (ch.canonicalBlocks || []).find((b) => b && b.section);
        structuralRole = roleForSection(opener && opener.section) || structuralRole;
      }

      tablesCount += blocks.filter((b) => b.type === 'table').length;
      const sCount = ch.sectionCount || (ch.sections ? ch.sections.length : 0);
      totalSections += sCount;

      return {
        number: index + 1,
        title: ch.title || `Chapter ${index + 1}`,
        structuralRole,
        confidence: ch.confidence,
        sourceLocation: ch.sourceLocation,
        content: ch.content, // original source preserved immutable
        canonicalBlocks: blocks,
        sections: ch.sections,
        sectionCount: sCount,
        wordCount: typeof ch.wordCount === 'number' && ch.wordCount > 0 ? ch.wordCount : (ch.content ? countWords(ch.content) : 0),
        characterCount: ch.characterCount,
      };
    });

    const totalWordCount = chapters.reduce((sum, ch) => sum + ch.wordCount, 0);
    const isZero = totalWordCount === 0;

    return {
      format,
      title: title || (chapters[0] ? chapters[0].title : 'Document'),
      author: author || 'Unknown Author',
      pageCount: 1,
      sectionCount: totalSections,
      tablesCount,
      chapters,
      totalWordCount,
      integrityStatus: isZero ? 'empty_content' : 'valid',
      integrityWarning: isZero ? 'Content extraction incomplete: document contained no readable text.' : '',
      licenses,
      allBlocks: classifiedBlocks,
      storedSections,
    };
  }

  /**
   * Draws a PDF's figure blocks. Each block gets its picture's name and size; the pictures are
   * for the caller to keep (bookFiles.keepFigures), as the book has no folder yet.
   */
  async drawFigures(fileBuffer, chapters) {
    const blocks = (chapters || []).flatMap((ch) => ch.canonicalBlocks || []).filter((b) => b.type === 'figure');
    const drawn = await drawPdfFigures(fileBuffer, blocks.map((b) => ({ page: b.sourcePage, box: b.box })));
    const pictures = new Map();
    blocks.forEach((block, i) => {
      delete block.box;
      const picture = drawn[i];
      if (!picture) return;
      // Named by what it holds: a dossier's sources cannot take each other's names.
      const hash = crypto.createHash('sha256').update(picture.data).digest('hex').slice(0, 24);
      Object.assign(block, { image: `${hash}.${picture.mime === 'image/png' ? 'png' : 'jpg'}`, width: picture.width, height: picture.height });
      pictures.set(block.image, picture.data);
    });
    if (blocks.length) console.log(`[Ingestion] PDF figures: ${drawn.filter(Boolean).length} of ${blocks.length} drawn`);
    return { pictures: [...pictures].map(([name, data]) => ({ name, data })), missing: drawn.filter((d) => !d).length };
  }

  /**
   * Detects whether input is Web URL, PDF, EPUB, Markdown, or Plain Text
   */
  detectFormat(text = '', filename = '', buffer = null, url = '') {
    if (url || (text && /^(https?:\/\/[^\s]+)$/.test(text.trim()))) {
      return 'web';
    }

    if (filename) {
      const ext = path.extname(filename).toLowerCase();
      if (ext === '.pdf') return 'pdf';
      if (ext === '.epub') return 'epub';
      if (ext === '.md' || ext === '.markdown') return 'markdown';
      if (ext === '.txt' || ext === '.text') return 'text';
    }

    if (buffer && buffer.length >= 4) {
      // PDF magic bytes: %PDF- (0x25, 0x50, 0x44, 0x46)
      if (buffer[0] === 0x25 && buffer[1] === 0x50 && buffer[2] === 0x44 && buffer[3] === 0x46) {
        return 'pdf';
      }
      // Zip magic bytes: PK\x03\x04 (0x50, 0x4B, 0x03, 0x04)
      if (buffer[0] === 0x50 && buffer[1] === 0x4b && buffer[2] === 0x03 && buffer[3] === 0x04) {
        const ext = filename ? path.extname(filename).toLowerCase() : '';
        if (ext === '.docx') return 'docx';
        if (ext === '.epub') return 'epub'; // EPUB is supported
        return 'unsupported_zip';           // reject .odt, .xlsx, .zip, etc.
      }
      // RTF magic bytes: {\rtf (0x7B, 0x5C, 0x72, 0x74, 0x66)
      if (buffer.length >= 5 && buffer[0] === 0x7b && buffer[1] === 0x5c && buffer[2] === 0x72 && buffer[3] === 0x74 && buffer[4] === 0x66) {
        return 'rtf';
      }
    }

    // Heuristic detection based on markdown signals
    if (text) {
      const hasMdHeadings = /^#{1,6}\s+/m.test(text);
      const hasMdCodeFences = /^```/m.test(text);
      const hasMdTables = /\|.*\|.*\|/m.test(text);
      const hasMdBlockquotes = /^>\s+/m.test(text);
      const hasMdLists = /^[-*+]\s+/m.test(text);

      if (hasMdHeadings || hasMdCodeFences || hasMdTables || (hasMdBlockquotes && hasMdLists)) {
        return 'markdown';
      }
    }

    return 'text';
  }
}

module.exports = new IngestionService();

