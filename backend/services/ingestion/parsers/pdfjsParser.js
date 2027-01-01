const { CanonicalDocument } = require('../models/canonicalContent');
const documentStructureAnalyzer = require('../structure/documentStructureAnalyzer');
const documentStructureEngine = require('../../structure/documentStructureEngine');
const pythonSidecarClient = require('../../ai/pythonSidecarClient');
const config = require('../../../config');
const { tablesByPage } = require('./pdfTables');
const { layoutPages, toLine } = require('./pdfLayout');

/** A page's lines from spans measured from its bottom, as pdfjs gives them. */
function pageFromSpans(spans, num, { width = 612, height } = {}) {
  const items = spans.filter((s) => String(s.text || '').trim());
  const top = height || Math.max(0, ...items.map((s) => s.y + 2 * (s.fontSize || 10)));
  return { num, width, height: top, lines: items.map((s) => toLine(s, top)) };
}

/** The lines of every page as pdfjs reads them: without styles, and with the PDF's own wrong letters. */
async function readLines(doc) {
  const pages = [];
  for (let num = 1; num <= doc.numPages; num += 1) {
    const page = await doc.getPage(num);
    const [left, bottom, right, top] = page.view;
    const spans = (await page.getTextContent()).items
      .filter((item) => item.str && item.str.trim())
      .map((item) => {
        const [, , c, d, x, y] = item.transform;
        return { text: item.str, fontSize: Math.round(10 * (Math.hypot(c, d) || item.height || 10)) / 10, x, y, width: item.width };
      })
      .filter((s) => s.x > left - s.width && s.x < right && s.y > bottom - s.fontSize && s.y < top);
    pages.push(pageFromSpans(spans, num, { width: right - left, height: top }));
    page.cleanup();
  }
  return pages;
}

/** What the reader should know is not in the book, in a sentence or two; empty when all is there. */
function describeLosses(report) {
  const list = (nums) => (nums.length > 12 ? `${nums.slice(0, 12).join(', ')} and ${nums.length - 12} more` : nums.join(', '));
  const pages = (nums) => `${nums.length === 1 ? 'Page' : 'Pages'} ${list(nums)}`;
  const of = (nums, one, many) => `${pages(nums)} ${nums.length === 1 ? one : many}`;
  if (report.ocr) return '';
  return [
    report.picturePages.length ? `${of(report.picturePages, 'is a picture', 'are pictures')} without text, so the words on ${report.picturePages.length === 1 ? 'it' : 'them'} are not in the book.` : '',
    report.failedPages.length ? `${of(report.failedPages, 'could', 'could')} not be read.` : '',
    report.missing ? `${report.missing} characters of the PDF's text did not reach the book.` : '',
    report.unreadable?.count ? `${report.unreadable.count} ${report.unreadable.count === 1 ? 'character' : 'characters'} could not be read and ${report.unreadable.count === 1 ? 'shows' : 'show'} as ⟨?⟩ (${report.unreadable.pages.length === 1 ? 'page' : 'pages'} ${list(report.unreadable.pages)}).` : '',
  ].filter(Boolean).join(' ');
}

/**
 * PDF parser (docs/PDF_IMPORT.md). The lines of the pages come from the sidecar
 * (options.pdfText) or, without it, from pdfjs; pdfLayout.js makes the book's blocks of them,
 * and the structure services its chapters. pdfjs also reads the title and author.
 */
class PDFJSParser {
  /**
   * Parses a PDF buffer into structured chapters and canonical content
   * @param {Buffer} buffer
   * @param {object} options
   */
  async parse(buffer, options = {}) {
    if (!buffer || buffer.length === 0) {
      throw new Error('Empty PDF file buffer provided.');
    }

    const pdfjsLib = await import('pdfjs-dist/legacy/build/pdf.mjs');
    const data = new Uint8Array(buffer);
    const loadingTask = pdfjsLib.getDocument({
      data,
      useSystemFonts: true,
      disableFontFace: true,
    });

    let doc;
    try {
      doc = await loadingTask.promise;
    } catch (err) {
      throw new Error(`Failed to load PDF document: ${err.message}`);
    }

    let pageCount = doc.numPages;
    const linePages = options.pdfText || await readLines(doc);
    // Ruled tables the sidecar found (roadmap 5b; ingestionService asks for them).
    const { blocks: allBlocks, report, pageTexts } = layoutPages(linePages, tablesByPage(options.pdfTables));
    let pages = linePages.map((p, i) => ({ num: p.num, text: pageTexts[i] }));

    // Check for selectable text vs scanned / image-only PDF (< 20 chars)
    let combinedRawText = pages.map((p) => p.text || '').join('\n\f\n').trim();

    if (combinedRawText.length >= 20) {
      console.log(
        `[Routing: Ingestion] Format: PDF | Decision: NODE_PARSER | SelectableChars: ${combinedRawText.length} | Reason: Text extraction threshold met (>= 20 chars)`
      );
    } else {
      const sidecarUrl = process.env.PYTHON_SIDECAR_URL || config.PYTHON_SIDECAR_URL;
      console.log(
        `[Routing: Ingestion] Format: PDF | Decision: PYTHON_OCR | SelectableChars: ${combinedRawText.length} | Reason: Scanned/image-only PDF (< 20 chars) | SidecarUrl: ${sidecarUrl}`
      );

      let ocrSuccess = false;
      let ocrErr = null;

      try {
        const ocrStatus = await pythonSidecarClient.checkOcrReady();
        if (!ocrStatus.ready) {
          if (ocrStatus.state === 'DOWN') {
            throw new Error('The reading models are not running, so the scanned pages could not be read. Restart DunneLens, then retry the import.');
          }
          console.warn(
            `[Routing: Ingestion] Format: PDF | Decision: OCR_SIDECAR_WARMING | State: ${ocrStatus.state || 'unloaded'} — waiting for warmup`
          );
          const warmed = await pythonSidecarClient.warmOcr();
          if (!warmed.ready) {
            throw new Error('OCR warmup failed');
          }
        }

        const dynamicTimeoutMs = options.ocrTimeoutMs || Math.max(
          config.PYTHON_SIDECAR_TIMEOUT_MS || 120000,
          pageCount * 25000 + 60000
        );
        console.log(
          `[Routing: Ingestion] Format: PDF | Decision: PYTHON_OCR_INVOKE | Pages: ${pageCount} | Timeout: ${Math.round(dynamicTimeoutMs / 1000)}s`
        );
        const ocrResult = await pythonSidecarClient.ocrPdf(buffer, {
          pageCount,
          timeoutMs: dynamicTimeoutMs,
        });
        if (ocrResult && Array.isArray(ocrResult.pages) && ocrResult.pages.length > 0) {
          pages = ocrResult.pages.map((p, idx) => ({
            num: typeof p.num === 'number' ? p.num : idx + 1,
            text: p.text || '',
          }));
          pageCount = pages.length;
          combinedRawText = pages.map((p) => p.text || '').join('\n\n').trim();
          allBlocks.length = 0;
          report.ocr = true;
          ocrSuccess = true;

          if (combinedRawText.length < 20) {
            console.warn(
              `[Routing: Ingestion] Format: PDF | Decision: OCR_EMPTY_OUTPUT | SelectableChars: ${combinedRawText.length} | Action: Rejecting with honest failure`
            );
            throw new Error(
              'This PDF document contains little or no selectable text. OCR via the Python sidecar returned no usable text. The document may be blank, corrupted, or in a format the OCR engine cannot process.'
            );
          }
        } else {
          ocrErr = new Error('OCR returned no pages');
        }
      } catch (err) {
        if (err.code === 'OCR_LANGUAGE_UNSUPPORTED') {
          throw new Error(
            "This PDF document contains little or no selectable text. OCR was attempted but the document's language is not yet supported (currently English and Chinese)."
          );
        }
        if (err.code === 'OCR_TIMEOUT') {
          throw new Error(
            `This PDF document contains little or no selectable text and requires OCR. However, OCR processing timed out for ${pageCount} pages. Please retry or adjust timeout settings.`
          );
        }
        if (err.code === 'OCR_PROCESSING_FAILED') {
          throw new Error(
            `This PDF document contains little or no selectable text. OCR processing failed in the sidecar engine: ${err.message}`
          );
        }
        if (ocrSuccess) {
          throw err;
        }
        ocrErr = err;
      }

      if (!ocrSuccess) {
        if (ocrErr && ocrErr.code === 'OCR_PROCESSING_FAILED') {
          throw new Error(
            `This PDF document contains little or no selectable text. OCR processing failed in the sidecar engine: ${ocrErr.message}`
          );
        }
        const failureErr = ocrErr || new Error('Sidecar unavailable');
        console.warn(
          `[Routing: Ingestion] Format: PDF | Decision: OCR_FAILED_FALLBACK | Error: ${failureErr.message} | Action: Rejecting with honest failure`
        );
        throw new Error(
          'This PDF document contains little or no selectable text. It may be a scanned image or bitmap document. OCR via the Python sidecar was attempted but is unavailable — please ensure the sidecar is running and retry.'
        );
      }
    }

    let pdfMetaAuthor = null;
    let pdfMetaTitle = null;
    try {
      const meta = await doc.getMetadata();
      if (meta?.info) {
        if (typeof meta.info.Author === 'string') {
          const a = meta.info.Author.replace(/\0/g, '').trim();
          if (a && !/^(?:unknown|anonymous|none|null|n\/a|undefined)$/i.test(a)) {
            pdfMetaAuthor = a;
          }
        }
        if (typeof meta.info.Title === 'string') {
          const t = meta.info.Title.replace(/\0/g, '').trim();
          if (t && !/^(?:untitled(?:\s+document)?|none|null|undefined)$/i.test(t)) {
            pdfMetaTitle = t;
          }
        }
      }
      if (!pdfMetaAuthor && meta?.metadata?.has?.('dc:creator')) {
        const creator = String(meta.metadata.get('dc:creator') || '').replace(/\0/g, '').trim();
        if (creator && !/^(?:unknown|anonymous|none|null|n\/a|undefined)$/i.test(creator)) {
          pdfMetaAuthor = creator;
        }
      }
      if (!pdfMetaTitle && meta?.metadata?.has?.('dc:title')) {
        const t = String(meta.metadata.get('dc:title') || '').replace(/\0/g, '').trim();
        if (t && !/^(?:untitled(?:\s+document)?|none|null|undefined)$/i.test(t)) {
          pdfMetaTitle = t;
        }
      }
    } catch (_) {}

    let docTitle = options.title || pdfMetaTitle || '';
    let docAuthor = options.author || pdfMetaAuthor || '';

    // If title was not found, search for first heading
    if (!docTitle && allBlocks.length > 0) {
      const firstHeading = allBlocks.find((b) => b.type === 'heading' && b.level === 1);
      if (firstHeading && firstHeading.text && firstHeading.text.length < 100) {
        docTitle = firstHeading.text.replace(/^Chapter\s+\d+[:.]?\s*/i, '');
      }
    }

    // 5.8.0j.1: chat-log routing gate — runs AFTER native extraction and
    // after OCR, so it sees whatever text the pipeline actually produced.
    const { detectChatLog } = require('../chatLogDetector');
    const { parseChatLog } = require('./chatLogParser');

    const gateBlocks = allBlocks.length > 0
      ? allBlocks.map((b) => (b.type === 'list' ? { ...b, text: b.items.join('\n') } : b))
      : pages.flatMap((p) =>
          String(p.text || '')
            .split('\n')
            .filter((l) => l.trim())
            .map((line) => ({ text: line }))
        );

    const detection = detectChatLog(gateBlocks);

    console.log(
      '[Routing: Ingestion] Format: PDF | Decision: ' +
      (detection.parseMode === 'chat_log' ? 'CHAT_LOG_PARSER' : 'BOOK_PARSER') +
      ' | Confidence: ' + detection.confidence.toFixed(3) +
      ' | NativeBlocks: ' + allBlocks.length +
      ' | GateBlocks: ' + gateBlocks.length
    );

    if (detection.parseMode === 'chat_log') {
      const parsed = parseChatLog(gateBlocks, {
        parse_confidence: detection.confidence,
        signals: detection.signals,
      });
      return {
        title: docTitle || options.originalFilename || 'Imported Chat Log',
        author: docAuthor || 'Unknown Author',
        pageCount,
        chapterCount: parsed.chapters.length,
        sectionCount: parsed.chapters.length,
        tablesCount: 0,
        chapters: parsed.chapters,
        totalWordCount: parsed.chapters.reduce(
          (sum, c) => sum + (c.wordCount || 0),
          0,
        ),
        fullText: combinedRawText,
        integrityStatus: 'valid',
        integrityWarning: '',
        parse_mode: 'chat_log',
        parse_confidence: detection.confidence,
        signals: detection.signals,
      };
    }

    // F32.3: Check if PyMuPDF detected an embedded TOC
    const structureMap = options.structureMap;
    let analysis = null;

    if (structureMap && structureMap.method === 'toc' && Array.isArray(structureMap.toc) && structureMap.toc.length >= 3) {
      try {
        const tocChapters = documentStructureEngine.buildChaptersFromToc(
          structureMap.toc,
          allBlocks,
          {
            title: docTitle || options.originalFilename,
            author: docAuthor,
          }
        );

        if (tocChapters && tocChapters.length > 0) {
          console.log(`[Ingestion] Structure: TOC-driven chapter build (${structureMap.toc.length} entries)`);

          let totalSectionCount = 0;
          let totalTablesCount = 0;

          const chapters = tocChapters.map((ch, idx) => {
            const tables = (ch.canonicalBlocks || ch.blocks || []).filter((b) => b.type === 'table');
            totalTablesCount += tables.length;
            const { sections } = documentStructureEngine.buildNestedSectionHierarchy(ch.blocks || []);
            const secCount = documentStructureEngine.countTotalSections(sections || []);
            totalSectionCount += secCount;
            const canonicalDoc = new CanonicalDocument(ch.blocks || []);

            const startPage = ch.pageStart || 1;
            const endPage = ch.pageEnd || startPage;

            return {
              number: idx + 1,
              title: ch.title,
              structuralRole: 'chapter',
              startPage,
              endPage,
              canonicalBlocks: ch.blocks,
              sections: sections || [],
              sectionCount: secCount,
              content: canonicalDoc.toPlainText(),
              wordCount: canonicalDoc.calculateWordCount(),
              confidence: 0.95,
              sourceLocation: {
                startOffset: ch.blocks[0]?.startOffset || 0,
                endOffset: ch.blocks[ch.blocks.length - 1]?.endOffset || 0,
                startPage,
                endPage,
              },
              metadata: {
                startPage,
                endPage,
                sectionsCount: secCount,
                tablesCount: tables.length,
                structuralRole: 'chapter',
                confidence: 0.95,
              },
            };
          });

          analysis = {
            documentType: 'textbook',
            pageCount,
            chapterCount: chapters.length,
            sectionCount: totalSectionCount,
            tablesCount: totalTablesCount,
            totalWordCount: chapters.reduce((sum, ch) => sum + (ch.wordCount || 0), 0),
            chapters,
            tocDetected: true,
            confidence: 0.95,
            integrityStatus: 'valid',
            integrityWarning: '',
          };
        }
      } catch (tocErr) {
        console.warn(`[Ingestion] TOC chapter build failed, falling back to heuristic: ${tocErr.message}`);
        analysis = null;
      }
    }

    if (!analysis) {
      // Perform structural analysis via DocumentStructureAnalyzer (fallback)
      analysis = documentStructureAnalyzer.analyze({
        format: 'pdf',
        pages,
        blocks: allBlocks,
        rawText: combinedRawText,
        laidOut: true,
        metadata: {
          title: docTitle || options.originalFilename || 'Imported PDF Document',
          author: docAuthor || 'Unknown Author',
        },
      });
    }

    const finalTitle = docTitle || analysis.chapters[0]?.title || 'Imported PDF Document';

    return {
      title: finalTitle,
      author: docAuthor || 'Unknown Author',
      pageCount,
      chapterCount: analysis.chapterCount,
      sectionCount: analysis.sectionCount,
      tablesCount: analysis.tablesCount || allBlocks.filter((b) => b.type === 'table').length,
      chapters: analysis.chapters,
      totalWordCount: analysis.totalWordCount,
      fullText: combinedRawText,
      integrityStatus: analysis.integrityStatus,
      integrityWarning: analysis.integrityWarning || describeLosses(report),
      importReport: report,
      parse_mode: 'book',
      parse_confidence: detection.confidence,
    };
  }

  /** Blocks of one page given as pdfjs-like spans (y up). For tests. */
  extractBlocksFromSpans(spans, pageNum, tables = []) {
    return layoutPages([pageFromSpans(spans, pageNum)], new Map([[pageNum, tables]])).blocks;
  }

  /**
   * Compatibility method for synthetic page fixtures (e.g. from unit tests)
   */
  parseFromPages(pages, options = {}) {
    const linePages = pages.map((p) => pageFromSpans(
      p.spans?.length ? p.spans : (p.text || '').split('\n').map((text, i) => ({ text, fontSize: 12, x: 0, y: 5000 - i * 15 })),
      p.num || 1,
    ));
    const { blocks: allBlocks } = layoutPages(linePages);
    const combinedRawText = pages.map((p) => p.text || '').join('\n\n').trim();

    const analysis = documentStructureAnalyzer.analyze({
      format: 'pdf',
      pages,
      blocks: allBlocks,
      rawText: combinedRawText,
      laidOut: true,
      metadata: {
        title: options.title || 'Document',
        author: options.author || 'Unknown Author',
      },
    });

    return {
      title: options.title || analysis.chapters[0]?.title || 'Document',
      author: options.author || 'Unknown Author',
      pageCount: options.totalPageCount || pages.length,
      chapterCount: analysis.chapterCount,
      sectionCount: analysis.sectionCount,
      tablesCount: analysis.tablesCount || 0,
      chapters: analysis.chapters,
      totalWordCount: analysis.totalWordCount,
      fullText: combinedRawText,
      integrityStatus: analysis.integrityStatus,
      integrityWarning: analysis.integrityWarning,
    };
  }
}

module.exports = new PDFJSParser();
module.exports.describeLosses = describeLosses;
