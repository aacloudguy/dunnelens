const { splitTableCells, protectMath } = require('../../../utils/mathSpans');
const { CanonicalDocument } = require('../models/canonicalContent');
const { decodeTextBuffer } = require('./textParser');

/**
 * Markdown Parser for DunneLens
 * Transforms Markdown documents into structured CanonicalDocument blocks
 * so that formatting artifacts (#, ##, *, -, >, ---) do not leak into the reading experience.
 */
// A list item marker: indent, then -, * or + or a number with . or ), then a space.
const LIST_MARKER = /^(\s*)([-*+]|\d{1,9}[.)])\s+/;

function indentOf(line) {
  const m = String(line).match(/^[ \t]*/)[0];
  return m.replace(/\t/g, '    ').length;
}

/** Does this line start a block of its own (so it cannot continue a list item)? */
function isBlockStart(line, nextLine, isTableDelimiter) {
  const t = String(line).trim();
  return /^#{1,6}\s/.test(t) || t.startsWith('>') || t.startsWith('```') ||
    /^(?:[-*_]\s*){3,}$/.test(t) ||
    (t.includes('|') && typeof nextLine === 'string' && isTableDelimiter(nextLine.trim()));
}

class MarkdownParser {
  /**
   * Parses markdown text or buffer into CanonicalDocument
   * @param {string|Buffer} input
   * @param {Object} [options]
   * @returns {CanonicalDocument}
   */
  parse(input, options = {}) {
    const opts = typeof options === 'string'
      ? { originalFilename: options }
      : (options || {});
    const originalFilename = opts.originalFilename || '';
    // keepInline: leave **bold**, links, `code` and $math$ verbatim (the import path: the Reader
    // renders them, and the Research view must show the source unchanged).
    const keepInline = opts.keepInline === true;
    const clean = (t) => (keepInline ? String(t || '').trim() : this.cleanInlineMarkdown(t));

    let markdownText = '';
    if (Buffer.isBuffer(input) || ArrayBuffer.isView(input) || input instanceof ArrayBuffer) {
      markdownText = decodeTextBuffer(input, opts);
    } else if (typeof input === 'string') {
      markdownText = input;
    } else if (input) {
      markdownText = String(input);
    }
    const doc = new CanonicalDocument();
    if (!markdownText || markdownText.trim() === '') {
      return doc;
    }

    const lines = markdownText.split('\n');
    let i = 0;

    while (i < lines.length) {
      const before = i;
      const line = lines[i];
      const trimmedLine = line.trim();

      // 1. Skip empty lines
      if (!trimmedLine) {
        i++;
        continue;
      }

      // 2. Fenced code block
      const codeMatch = trimmedLine.match(/^```(\w*)/);
      if (codeMatch) {
        const language = codeMatch[1] || '';
        const codeLines = [];
        i++;
        while (i < lines.length && !lines[i].trim().startsWith('```')) {
          codeLines.push(lines[i]);
          i++;
        }
        if (i < lines.length && lines[i].trim().startsWith('```')) {
          i++; // Skip closing ```
        }
        doc.addBlock({
          type: 'code',
          language,
          text: codeLines.join('\n'),
        });
        continue;
      }

      // 3. Separator / Horizontal Rule (---, ***, ___)
      if (/^(?:[-*_]\s*){3,}$/.test(trimmedLine)) {
        doc.addBlock({ type: 'separator' });
        i++;
        continue;
      }

      // 4. ATX Headings (# Heading)
      const headingMatch = trimmedLine.match(/^(#{1,6})\s+(.+)$/);
      if (headingMatch) {
        const level = headingMatch[1].length;
        const text = clean(headingMatch[2]);
        doc.addBlock({
          type: 'heading',
          level,
          text,
        });
        i++;
        continue;
      }

      // 5. Blockquote (> quote) or Callout (> [NOTE], > **Abstract:**)
      if (trimmedLine.startsWith('>')) {
        const quoteLines = [];
        while (i < lines.length && lines[i].trim().startsWith('>')) {
          const content = lines[i].trim().replace(/^>\s?/, '');
          quoteLines.push(content);
          i++;
        }
        const fullQuote = quoteLines.join(' ').trim();
        
        // Check for Callout pattern (> **Abstract:** ..., > **Abstract**: ..., > [!NOTE] ..., > **Warning:** ...)
        const calloutMatch = fullQuote.match(/^(?:\[!(NOTE|TIP|WARNING|IMPORTANT|CAUTION)\]|\*\*(Abstract|Note|Tip|Warning|Summary|Key Insight):?\*\*|\*\*(Abstract|Note|Tip|Warning|Summary|Key Insight)\*\*:?)\s*(.+)$/is);
        if (calloutMatch) {
          const matchedTitle = (calloutMatch[1] || calloutMatch[2] || calloutMatch[3] || 'Note').replace(/:$/, '');
          const rawType = matchedTitle.toLowerCase();
          let tone = 'info';
          if (rawType.includes('warn') || rawType.includes('caution')) tone = 'warning';
          else if (rawType.includes('tip')) tone = 'tip';
          else if (rawType.includes('abstract')) tone = 'abstract';

          doc.addBlock({
            type: 'callout',
            tone,
            title: matchedTitle,
            text: clean(calloutMatch[4].trim()),
          });
        } else {
          doc.addBlock({
            type: 'quote',
            text: clean(fullQuote),
          });
        }
        continue;
      }

      // 6. Markdown Table (| Header | Header |)
      if (trimmedLine.includes('|') && i + 1 < lines.length) {
        const nextTrimmed = lines[i + 1].trim();
        if (this.isTableDelimiter(nextTrimmed)) {
          const headers = this.parseTableRow(trimmedLine, clean);
          const align = this.parseTableAlign(nextTrimmed, headers.length);
          const rows = [];
          const tableStart = i;
          i += 2; // skip header and separator row

          while (i < lines.length && lines[i].trim().includes('|') && lines[i].trim() !== '') {
            const rowCells = this.parseTableRow(lines[i].trim(), clean);
            if (rowCells.length > 0) {
              while (rowCells.length < headers.length) rowCells.push('');
              rows.push(rowCells);
            }
            i++;
          }

          doc.addBlock({
            type: 'table',
            headers,
            rows,
            align,
            ...(keepInline ? { text: lines.slice(tableStart, i).map((l) => l.trim()).join('\n') } : {}),
          });
          continue;
        }
      }

      // 7-8. Lists (- * + bullets, 1. 1) numbers): continuation lines, nesting by indent,
      // loose lists (blank lines between items). A nested run becomes its own list block with a
      // depth; the parent list continues in a further block with its next number as start.
      if (LIST_MARKER.test(line)) {
        const { blocks, next } = this.parseList(lines, i, clean);
        for (const b of blocks) {
          if (!keepInline) delete b.text;
          doc.addBlock(b);
        }
        i = next;
        continue;
      }

      // 9. Regular Paragraph (gather lines until blank line or block marker)
      const paraLines = [];
      while (
        i < lines.length &&
        lines[i].trim() !== '' &&
        !/^#{1,6}\s+/.test(lines[i].trim()) &&
        !lines[i].trim().startsWith('>') &&
        !lines[i].trim().startsWith('```') &&
        !LIST_MARKER.test(lines[i]) &&
        !/^(?:[-*_]\s*){3,}$/.test(lines[i].trim()) &&
        !(lines[i].trim().includes('|') && i + 1 < lines.length && this.isTableDelimiter(lines[i + 1].trim()))
      ) {
        paraLines.push(lines[i].trim());
        i++;
      }

      if (paraLines.length > 0) {
        const paraText = clean(paraLines.join(' '));
        doc.addBlock({
          type: 'paragraph',
          text: paraText,
          ...(keepInline ? { sourceLines: paraLines.length } : {}),
        });
      }

      if (i === before) {
        // No handler consumed this line - prevent infinite loop
        console.warn(`[MarkdownParser] Unhandled line at ${i}: ${lines[i].slice(0, 60)}`);
        doc.addBlock({
          type: 'paragraph',
          text: clean(lines[i].trim()),
        });
        i++;
      }
    }

    return doc;
  }

  /**
   * Cleans inline markdown artifacts (like **bold**, *italic*, `code`, [link](url))
   * so reading typography is elegant without bracket and asterisks clutter
   */
  cleanInlineMarkdown(str) {
    if (!str) return '';
    // Mathematics is kept whole: its _ and * are LaTeX, not emphasis (roadmap 5a).
    const p = protectMath(str);
    return p.restore(this._stripInlineMarkdown(p.text));
  }

  _stripInlineMarkdown(str) {
    return str
      // Links: [Text](url) -> Text
      .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
      // Images: ![Alt](url) -> Alt
      .replace(/!\[([^\]]*)\]\([^)]+\)/g, '$1')
      // Bold & Italic: ***text*** -> text
      .replace(/\*\*\*([^*]+)\*\*\*/g, '$1')
      // Bold: **text** or __text__ -> text
      .replace(/\*\*([^*]+)\*\*/g, '$1')
      .replace(/__([^_]+)__/g, '$1')
      // Italic: *text* or _text_ -> text
      .replace(/\*([^*]+)\*/g, '$1')
      .replace(/_([^_]+)_/g, '$1')
      // Inline code: `code` -> code
      .replace(/`([^`]+)`/g, '$1')
      // Strikethrough: ~~text~~ -> text
      .replace(/~~([^~]+)~~/g, '$1')
      .trim();
  }

  /**
   * Deterministic linear validator for Markdown table delimiter rows (e.g. |:---|:---:|).
   * Replaces polynomial/exponential regexes to eliminate ReDoS.
   */
  isTableDelimiter(line) {
    if (!line || typeof line !== 'string') return false;
    const trimmed = line.trim();
    if (!trimmed.includes('-')) return false;

    let s = trimmed;
    if (s.startsWith('|')) s = s.slice(1);
    if (s.endsWith('|')) s = s.slice(0, -1);
    s = s.trim();
    if (!s) return false;

    const cells = s.split('|');
    if (cells.length === 0) return false;

    for (const cell of cells) {
      const c = cell.trim();
      if (!/^:?-+:?$/.test(c)) {
        return false;
      }
    }
    return true;
  }

  parseTableRow(line, clean = (t) => this.cleanInlineMarkdown(t)) {
    let raw = line.trim();
    if (raw.startsWith('|')) raw = raw.slice(1);
    if (raw.endsWith('|') && !raw.endsWith('\\|')) raw = raw.slice(0, -1);
    return splitTableCells(raw).map((cell) => clean(cell.trim()));
  }

  /**
   * A list starting at lines[start]: items with their continuation lines, nested runs by indent,
   * blank lines inside the list. Returns list blocks (each with the source lines as text).
   */
  parseList(lines, start, clean) {
    const entries = []; // { depth, ordered, num, text, from, to }
    const indents = [];
    let i = start;
    let last = start;
    while (i < lines.length) {
      const line = lines[i];
      if (!line.trim()) {
        // A blank line stays inside the list only if a marker or an indented line follows.
        let k = i + 1;
        while (k < lines.length && !lines[k].trim()) k++;
        if (k < lines.length && (LIST_MARKER.test(lines[k]) || (entries.length && indentOf(lines[k]) > indents[0]))) {
          i = k;
          continue;
        }
        break;
      }
      const m = line.match(LIST_MARKER);
      if (m) {
        const indent = indentOf(line);
        if (!indents.length || indent > indents[indents.length - 1]) indents.push(indent);
        else while (indents.length > 1 && indent < indents[indents.length - 1]) indents.pop();
        const ordered = /\d/.test(m[2]);
        entries.push({
          depth: indents.length - 1,
          ordered,
          num: ordered ? parseInt(m[2], 10) : null,
          text: line.slice(m[0].length).trim(),
          from: i,
          to: i,
        });
      } else if (entries.length && (indentOf(line) > indents[0] || !isBlockStart(line, lines[i + 1], (l) => this.isTableDelimiter(l)))) {
        // Continuation of the last item: an indented line, or a wrapped line that starts no block.
        entries[entries.length - 1].text += ` ${line.trim()}`;
        entries[entries.length - 1].to = i;
      } else {
        break;
      }
      last = i;
      i++;
    }

    const blocks = [];
    for (const e of entries) {
      const prev = blocks[blocks.length - 1];
      if (prev && prev._depth === e.depth && prev.ordered === e.ordered && prev._open) {
        prev.items.push(clean(e.text));
        prev._lines.push(...lines.slice(e.from, e.to + 1));
        continue;
      }
      if (prev) prev._open = false;
      // A new run: the first, a nested one, or the parent list continuing after a nested run.
      const block = {
        type: 'list',
        ordered: e.ordered,
        items: [clean(e.text)],
        _depth: e.depth,
        _open: true,
        _lines: lines.slice(e.from, e.to + 1),
      };
      if (e.depth > 0) block.depth = e.depth;
      if (e.ordered && e.num !== 1) block.start = e.num;
      if (blocks.length) block.continues = true;
      blocks.push(block);
    }
    for (const b of blocks) {
      b.text = b._lines.map((l) => l.trim()).join('\n');
      delete b._depth;
      delete b._open;
      delete b._lines;
    }
    return { blocks, next: last + 1 };
  }

  parseTableAlign(sepLine, expectedCols) {
    let raw = sepLine.trim();
    if (raw.startsWith('|')) raw = raw.slice(1);
    if (raw.endsWith('|')) raw = raw.slice(0, -1);
    const parts = raw.split('|').map((p) => p.trim());
    return parts.map((p) => {
      const left = p.startsWith(':');
      const right = p.endsWith(':');
      if (left && right) return 'center';
      if (right) return 'right';
      return 'left';
    });
  }
}

module.exports = new MarkdownParser();
