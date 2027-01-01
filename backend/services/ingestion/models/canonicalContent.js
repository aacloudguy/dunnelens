const { countWords } = require('../../../utils/wordCount');


class CanonicalDocument {
  constructor(blocks = []) {
    this.blocks = Array.isArray(blocks) ? blocks : [];
  }

  /**
   * Adds a block to the document
   * Supported types: 'paragraph', 'heading', 'quote', 'list', 'separator', 'code', 'table', 'callout', 'figure'
   * (a PDF's figure: image, width, height, and sourceText, the words inside it)
   */
  addBlock(block) {
    if (!block || !block.type) return;
    if (!block.id) {
      block.id = `blk-${this.blocks.length + 1}-${Math.random().toString(36).substring(2, 6)}`;
    }
    this.blocks.push(block);
  }

  getBlocks() {
    return this.blocks;
  }

  /**
   * Converts canonical blocks into clean plain text (useful for AI prompts and full-text search)
   */
  toPlainText() {
    const textSegments = [];

    for (const block of this.blocks) {
      switch (block.type) {
        case 'heading':
          textSegments.push(`\n${block.text}\n`);
          break;
        case 'paragraph':
          textSegments.push(block.text);
          break;
        case 'quote':
          textSegments.push(`"${block.text}"`);
          break;
        case 'callout':
          textSegments.push(`[${block.title || 'Note'}]: ${block.text}`);
          break;
        case 'list':
          if (Array.isArray(block.items)) {
            const listText = block.items
              .map((item, idx) => '  '.repeat(block.depth || 0) +
                (block.ordered ? `${(block.start || 1) + idx}. ${item}` : `• ${item}`))
              .join('\n');
            textSegments.push(listText);
          }
          break;
        case 'code':
          textSegments.push(block.text);
          break;
        case 'table':
          // DOCX/RTF tables arrive with rows only (no headers): their first row stands in as
          // the header line, so the text stays a valid pipe table and is not dropped.
          if (Array.isArray(block.rows) || Array.isArray(block.headers)) {
            const tableLines = [];
            let headers = Array.isArray(block.headers) ? block.headers : [];
            let rows = Array.isArray(block.rows) ? block.rows : [];
            if (headers.length === 0 && rows.length > 0 && Array.isArray(rows[0])) {
              headers = rows[0];
              rows = rows.slice(1);
            }
            if (block.caption) tableLines.push(`Table: ${block.caption}`);
            if (headers.length > 0) {
              tableLines.push(`| ${headers.join(' | ')} |`);
              tableLines.push(`| ${headers.map(() => '---').join(' | ')} |`);
            }
            for (const row of rows) {
              if (Array.isArray(row)) {
                tableLines.push(`| ${row.join(' | ')} |`);
              }
            }
            textSegments.push(tableLines.join('\n'));
          }
          break;
        case 'separator':
          textSegments.push('\n---\n');
          break;
        default:
          if (block.text) textSegments.push(block.text);
      }
    }

    return textSegments.join('\n\n').trim();
  }

  /**
   * Calculates total word count across all text blocks
   */
  calculateWordCount() {
    const plain = this.toPlainText();
    if (!plain) return 0;
    return countWords(plain);
  }

  toJSON() {
    return this.blocks;
  }

  static fromJSON(blocksJson) {
    if (!blocksJson) return new CanonicalDocument([]);
    try {
      const parsed = typeof blocksJson === 'string' ? JSON.parse(blocksJson) : blocksJson;
      return new CanonicalDocument(Array.isArray(parsed) ? parsed : []);
    } catch {
      return new CanonicalDocument([]);
    }
  }

  /**
   * Fallback converter: converts raw plain text into basic canonical paragraphs
   */
  static fromPlainText(rawText) {
    if (!rawText) return new CanonicalDocument([]);
    const paragraphs = rawText
      .split(/\n\s*\n/)
      .map((p) => p.trim())
      .filter(Boolean);

    const blocks = paragraphs.map((text) => ({
      type: 'paragraph',
      text,
    }));

    return new CanonicalDocument(blocks);
  }
}

module.exports = {
  CanonicalDocument,
};
