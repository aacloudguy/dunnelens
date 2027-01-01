'use strict';
const crypto = require('crypto');
const { countWords } = require('../../utils/wordCount');
const { maskMath } = require('../../utils/mathSpans');

const MAX_CHUNK_CHARS = 8000;
const MAX_CHUNK_SPLIT_ATTEMPTS = 3;
// Sections the editorial plan leaves out (synthesis/sectionFilter.js, editorialService.js).
const EXCLUDED_ROLES = new Set(['front_matter', 'back_matter', 'index', 'appendix']);

// Regex matching sentence terminators (. ! ? 。 ！ ？) and paragraph breaks
const SENTENCE_BOUNDARY_REGEX = /(?:[.!?]["'”’)]?(?:\s+|\n)|(?:\r?\n){2,}|[。！？]["'”’)]?\s*)/g;

function findLastSentenceBoundary(text, limit) {
  // Never inside mathematics: the boundary is looked for with formulas masked (same length).
  const candidate = maskMath(text).slice(0, limit);
  let lastIndex = -1;
  let match;
  SENTENCE_BOUNDARY_REGEX.lastIndex = 0;
  while ((match = SENTENCE_BOUNDARY_REGEX.exec(candidate)) !== null) {
    const end = match.index + match[0].length;
    if (text.slice(0, end).trim().length > 0 && text.slice(end).trim().length > 0) {
      lastIndex = end;
    }
  }
  return lastIndex;
}

class SemanticChunker {
  constructor(options = {}) {
    this.targetMinTokens = options.targetMinTokens || 80;   // ~60 words activated (1b)
    this.targetMaxTokens = options.targetMaxTokens || 350;
    this.hardMaxTokens = options.hardMaxTokens || 550;
    this.minWordCount = options.minWordCount || 75; // post-pass merge threshold (1c)
    this.maxChunkChars = options.maxChunkChars || MAX_CHUNK_CHARS;
    this.maxChunkSplitAttempts = options.maxChunkSplitAttempts || MAX_CHUNK_SPLIT_ATTEMPTS;
  }

  chunkPreprocessedUnits(units, bookMetadata = {}) {
    if (!Array.isArray(units) || units.length === 0) return [];

    const chunks = [];
    let currentAccumulator = null;
    let pendingHeading = false;   // (1a) heading glue flag
    let chunkSequence = 0;

    const flushAccumulator = (forceEmit = false) => {
      if (!currentAccumulator) return;
      const combinedText = currentAccumulator.textParts.join('\n\n').trim();
      if (!combinedText) {
        currentAccumulator = null;
        pendingHeading = false;
        return;
      }

      const tokenCount = this.estimateTokens(combinedText);

      // (1b) carry forward if below min and not forced
      if (!forceEmit && tokenCount < this.targetMinTokens) return;

      const chunkId = `chk-${currentAccumulator.bookId.slice(0, 8)}-${Date.now()}-${Math.random().toString(36).substring(2, 6)}-${chunkSequence}`;
      const hash = this.hashContent(`${currentAccumulator.sectionHeading}:${combinedText}`);

      chunks.push({
        id: chunkId,
        bookId: currentAccumulator.bookId,
        chapterId: currentAccumulator.chapterId,
        sequence: chunkSequence++,
        sectionHeading: currentAccumulator.sectionHeading,
        contentType: currentAccumulator.contentType,
        textContent: combinedText,
        canonicalBlock: currentAccumulator.canonicalBlocks.length === 1
          ? currentAccumulator.canonicalBlocks[0]
          : { type: 'composite', blocks: currentAccumulator.canonicalBlocks },
        sourceReference: currentAccumulator.sourceReference,
        sourcePage: currentAccumulator.sourcePage || null,
        structuralRole: currentAccumulator.structuralRole || 'chapter',
        tokenCount,
        contentHash: hash,
        metadata: currentAccumulator.metadata || {},
      });

      currentAccumulator = null;
      pendingHeading = false;
    };

    const commitAccumulator = () => flushAccumulator(true);

    for (let i = 0; i < units.length; i++) {
      const unit = units[i];
      if (!unit || !unit.textContent) continue;

      const isAtomic = ['table', 'callout', 'quote', 'list'].includes(unit.contentType);

      if (isAtomic) {
        commitAccumulator();
        const chunkId = `chk-${(unit.bookId || 'bk').slice(0, 8)}-${Date.now()}-${Math.random().toString(36).substring(2, 6)}-${chunkSequence}`;
        chunks.push({
          id: chunkId,
          bookId: unit.bookId,
          chapterId: unit.chapterId,
          sequence: chunkSequence++,
          sectionHeading: unit.sectionHeading,
          contentType: unit.contentType,
          textContent: unit.textContent,
          canonicalBlock: unit.canonicalBlock,
          sourceReference: unit.sourceReference,
          sourcePage: unit.sourcePage || null,
          structuralRole: unit.structuralRole || 'chapter',
          tokenCount: unit.tokenCount || this.estimateTokens(unit.textContent),
          contentHash: unit.contentHash || this.hashContent(`${unit.sectionHeading}:${unit.textContent}`),
          metadata: {},
        });
        continue;
      }

      // (1a) Heading glue invariant: headings NEVER emitted standalone.
      if (unit.contentType === 'heading') {
        commitAccumulator();
        currentAccumulator = {
          bookId: unit.bookId,
          chapterId: unit.chapterId,
          sectionHeading: unit.sectionHeading,
          contentType: 'paragraph',
          sourceReference: unit.sourceReference,
          sourcePage: unit.sourcePage || null,
          structuralRole: unit.structuralRole || 'chapter',
          textParts: [`[Section: ${unit.textContent}]`],
          canonicalBlocks: [unit.canonicalBlock],
          approxTokens: unit.tokenCount || this.estimateTokens(unit.textContent),
          metadata: {},
        };
        pendingHeading = true;
        continue;
      }

      // Paragraphs / other content
      const unitTokens = unit.tokenCount || this.estimateTokens(unit.textContent);

      if (unitTokens > this.hardMaxTokens) {
        commitAccumulator();
        const sentenceSplits = this.splitBySentences(unit.textContent, this.targetMaxTokens);
        for (const sentenceGroup of sentenceSplits) {
          const chunkId = `chk-${(unit.bookId || 'bk').slice(0, 8)}-${Date.now()}-${Math.random().toString(36).substring(2, 6)}-${chunkSequence}`;
          chunks.push({
            id: chunkId,
            bookId: unit.bookId,
            chapterId: unit.chapterId,
            sequence: chunkSequence++,
            sectionHeading: unit.sectionHeading,
            contentType: 'paragraph',
            textContent: sentenceGroup,
            canonicalBlock: unit.canonicalBlock,
            sourceReference: unit.sourceReference,
            sourcePage: unit.sourcePage || null,
            structuralRole: unit.structuralRole || 'chapter',
            tokenCount: this.estimateTokens(sentenceGroup),
            contentHash: this.hashContent(`${unit.sectionHeading}:${sentenceGroup}`),
            metadata: {},
          });
        }
        continue;
      }

      if (
        currentAccumulator &&
        currentAccumulator.sectionHeading === unit.sectionHeading &&
        currentAccumulator.approxTokens + unitTokens <= this.targetMaxTokens
      ) {
        currentAccumulator.textParts.push(unit.textContent);
        currentAccumulator.canonicalBlocks.push(unit.canonicalBlock);
        currentAccumulator.approxTokens += unitTokens;
        if (!currentAccumulator.sourcePage && unit.sourcePage) {
          currentAccumulator.sourcePage = unit.sourcePage;
        }
        pendingHeading = false;
      } else {
        commitAccumulator();
        currentAccumulator = {
          bookId: unit.bookId,
          chapterId: unit.chapterId,
          sectionHeading: unit.sectionHeading,
          contentType: 'paragraph',
          sourceReference: unit.sourceReference,
          sourcePage: unit.sourcePage || null,
          structuralRole: unit.structuralRole || 'chapter',
          textParts: [unit.textContent],
          canonicalBlocks: [unit.canonicalBlock],
          approxTokens: unitTokens,
          metadata: {},
        };
        pendingHeading = false;
      }
    }

    // End-of-stream: handle pending heading (merge backward or emit heading_only).
    if (currentAccumulator && pendingHeading) {
      const combinedText = currentAccumulator.textParts.join('\n\n').trim();
      if (chunks.length > 0) {
        const prev = chunks[chunks.length - 1];
        prev.textContent = prev.textContent + '\n\n' + combinedText;
        prev.tokenCount = this.estimateTokens(prev.textContent);
        prev.contentHash = this.hashContent(`${prev.sectionHeading}:${prev.textContent}`);
        currentAccumulator = null;
        pendingHeading = false;
      } else {
        console.warn('[semanticChunker] heading-only chapter emitted as fallback');
        if (currentAccumulator) currentAccumulator.metadata = { merged_from: 'heading_only' };
        commitAccumulator();
      }
    }

    commitAccumulator();

    // (1c) Post-pass merge: a chunk with fewer than minWordCount words joins a neighbour, whole.
    // Atomic chunks (table, callout, quote, list) are never split.
    const atomicTypes = new Set(['table', 'callout', 'quote', 'list']);
    const excluded = (c) => EXCLUDED_ROLES.has(String(c.structuralRole || '').toLowerCase());

    // The chunk that short chunk i joins: -1 for none. In order of weight:
    //   1. one with room for it (over the size limit it would be cut off again);
    //   2. one that is compressed, or left out, as it is: body text must not vanish into an
    //      appendix, nor an appendix turn up in the Lens Reading;
    //   3. its own chapter, so that a source link opens the right one;
    //   4. prose rather than a table or list;
    //   5. between two tables or lists, the one in its own section;
    //   6. the next one for prose (a heading or lead-in introduces what follows), the one
    //      before for a table or list.
    const neighbourFor = (arr, i) => {
      const c = arr[i];
      const isAtomic = atomicTypes.has(c.contentType);
      const score = (j) => {
        const n = arr[j];
        if (!n) return -1;
        const prose = !atomicTypes.has(n.contentType);
        const sameChapter = n.chapterId === c.chapterId;
        let points = 0;
        if (c.textContent.length + n.textContent.length + 2 <= this.maxChunkChars) points += 32;
        if (excluded(n) === excluded(c)) points += 16;
        if (sameChapter) points += 8;
        if (prose) points += 4;
        else if (!isAtomic && sameChapter && n.sectionHeading === c.sectionHeading) points += 2;
        if ((j > i) !== isAtomic) points += 1;
        return points;
      };
      const before = score(i - 1);
      const after = score(i + 1);
      if (before < 0 && after < 0) return -1;
      return after > before ? i + 1 : i - 1;
    };

    // Joins two neighbouring chunks, in reading order. The result keeps the identity (id,
    // chapter, heading, type) of the chunk that was joined, except across chapters, where the
    // chapter with more of the words keeps it. It lists the source blocks of both, so a source
    // link highlights every paragraph the text came from.
    const join = (first, second, joined) => {
      const textContent = `${first.textContent}\n\n${second.textContent}`.trim();
      const other = joined === first ? second : first;
      const keep = first.chapterId !== second.chapterId && countWords(other.textContent) > countWords(joined.textContent)
        ? other : joined;
      return {
        ...keep,
        textContent,
        canonicalBlock: this.combineBlocks(first.canonicalBlock, second.canonicalBlock, keep.canonicalBlock),
        tokenCount: this.estimateTokens(textContent),
        contentHash: this.hashContent(`${keep.sectionHeading}:${textContent}`),
      };
    };

    const postPassMerge = (arr) => {
      if (arr.length === 0) return arr;
      const wordCount = (c) => countWords(c.textContent);
      let changed = true;
      while (changed) {
        changed = false;
        for (let i = 0; i < arr.length; i++) {
          if (wordCount(arr[i]) >= this.minWordCount) continue;
          const into = neighbourFor(arr, i);
          if (into === -1) break; // single chunk: nothing to join
          const at = Math.min(i, into);
          arr.splice(at, 2, join(arr[at], arr[at + 1], arr[into]));
          changed = true;
          break;
        }
      }
      // What is still too short here is the only chunk there is: the whole text is under the
      // threshold, with nothing to join and nothing to compress.
      const filtered = [];
      for (let i = 0; i < arr.length; i++) {
        const c = arr[i];
        const count = wordCount(c);
        if (count < this.minWordCount && !atomicTypes.has(c.contentType)) {
          const seq = c.sequence !== undefined ? c.sequence : i;
          console.warn(`[SemanticChunker] Dropping undersized lone fragment (${count}w) at sequence ${seq} — below 75w threshold with no merge target`);
        } else {
          filtered.push(c);
        }
      }
      filtered.forEach((c, idx) => { c.sequence = idx; });
      return filtered;
    };

    return this.enforceMaxChunkSize(postPassMerge(chunks));
  }

  /** The source blocks of two joined chunks, each once, in reading order. */
  combineBlocks(first, second, keep) {
    const listOf = (cb) => (cb ? (Array.isArray(cb.blocks) ? cb.blocks : [cb]) : []);
    const seen = new Set();
    const blocks = [...listOf(first), ...listOf(second)].filter((b) => {
      if (!b) return false;
      if (!b.id) return true;
      if (seen.has(b.id)) return false;
      seen.add(b.id);
      return true;
    });
    if (blocks.length === 0) return keep || null;
    if (blocks.length === 1) return blocks[0];
    const displayTitle = keep && keep.displayTitle;
    return { type: 'composite', ...(displayTitle ? { displayTitle } : {}), blocks };
  }

  enforceMaxChunkSize(chunks) {
    if (!Array.isArray(chunks) || chunks.length === 0) return chunks;
    const maxChars = this.maxChunkChars || MAX_CHUNK_CHARS;
    const maxAttempts = this.maxChunkSplitAttempts || MAX_CHUNK_SPLIT_ATTEMPTS;
    const result = [];

    for (let i = 0; i < chunks.length; i++) {
      const chunk = chunks[i];
      const text = chunk.textContent || '';
      const seq = chunk.sequence !== undefined ? chunk.sequence : i;

      if (text.length <= maxChars) {
        result.push(chunk);
        continue;
      }

      let remainingText = text;
      let attempts = 0;
      const splitParts = [];

      while (remainingText.length > maxChars) {
        if (attempts >= maxAttempts) {
          console.warn(
            `[SemanticChunker] Chunk seq ${seq} still ${remainingText.length} chars after ${attempts} attempts. Rejecting — see CHUNK_TOO_LARGE error.`
          );
          throw new Error(
            `CHUNK_TOO_LARGE: chunk ${seq} remained ${remainingText.length} chars ` +
            `after ${maxAttempts} split attempts ` +
            `(limit ${maxChars}). Source material may lack ` +
            `sentence boundaries — check encoding or preprocessing.`
          );
        }

        const splitIdx = findLastSentenceBoundary(remainingText, maxChars);
        if (splitIdx <= 0) {
          console.warn(
            `[SemanticChunker] Chunk seq ${seq} still ${remainingText.length} chars after ${maxAttempts} attempts. Rejecting — see CHUNK_TOO_LARGE error.`
          );
          throw new Error(
            `CHUNK_TOO_LARGE: chunk ${seq} remained ${remainingText.length} chars ` +
            `after ${maxAttempts} split attempts ` +
            `(limit ${maxChars}). Source material may lack ` +
            `sentence boundaries — check encoding or preprocessing.`
          );
        }

        attempts++;
        const part1 = remainingText.slice(0, splitIdx).trim();
        const part2 = remainingText.slice(splitIdx).trim();

        console.log(
          `[SemanticChunker] Split oversized chunk (seq ${seq}, ${remainingText.length} chars) at sentence boundary → ${part1.length} chars + ${part2.length} chars`
        );

        splitParts.push(part1);
        remainingText = part2;
      }

      if (remainingText.length > 0) {
        splitParts.push(remainingText);
      }

      for (let pIdx = 0; pIdx < splitParts.length; pIdx++) {
        const partText = splitParts[pIdx];
        result.push({
          ...chunk,
          id: chunk.id ? `${chunk.id}-p${pIdx}` : `chk-p${pIdx}-${Date.now()}`,
          textContent: partText,
          tokenCount: this.estimateTokens(partText),
          contentHash: this.hashContent(`${chunk.sectionHeading || chunk.section_heading || ''}:${partText}`),
        });
      }
    }

    result.forEach((c, idx) => {
      c.sequence = idx;
    });

    return result;
  }

  splitBySentences(text, maxTokensPerGroup) {
    if (!text) return [];
    // Multilingual sentence matching: English [.!?] followed by whitespace/newline/EOF or closing brackets before CJK,
    // CJK/Japanese [。！？] followed by optional quotes/whitespace/newline/EOF, or line breaks.
    // Handles decimals (e.g. $3.00) and embedded periods without dropping text.
    const CJK_LOOKAHEAD = '(?=[\\u3000-\\u303F\\u3040-\\u309F\\u30A0-\\u30FF\\u4E00-\\u9FFF\\uAC00-\\uD7AF]|$)';
    const TERMINATOR_PATTERN = `(?:` +
      `[.!?]["'”’)\\]」』】）〉》〕］]+(?:\\s+|\\r?\\n|${CJK_LOOKAHEAD})` +
      `|[.!?]["'”’)\\]]?(?:\\s+|\\r?\\n|$)` +
      `|[\\u3002\\uFF01\\uFF1F]["'”’)\\]」』】）〉》〕］]?\\s*` +
      `|(?:\\r?\\n)+` +
    `)`;
    const NON_TERMINATOR = `(?:[^.!?\\u3002\\uFF01\\uFF1F\\r\\n]|[.!?](?!["'”’)\\]」』】）〉》〕］]*(?:\\s|\\r?\\n|[\\u3000-\\u303F\\u3040-\\u309F\\u30A0-\\u30FF\\u4E00-\\u9FFF\\uAC00-\\uD7AF]|$)))`;
    const regex = new RegExp(
      `${NON_TERMINATOR}+${TERMINATOR_PATTERN}|${NON_TERMINATOR}+$`,
      'g'
    );
    // Boundaries come from a copy with mathematics masked (same length), so a display
    // equation is never cut in two; the sentences are sliced from the real text.
    const masked = maskMath(text);
    const rawSentences = [];
    for (const m of masked.matchAll(regex)) rawSentences.push(text.slice(m.index, m.index + m[0].length));
    if (rawSentences.length === 0) rawSentences.push(text);
    const groups = [];
    let currentGroup = [];
    let currentTokens = 0;

    const joinGroup = (group) => {
      return group.reduce((acc, s, idx) => {
        if (idx === 0) return s;
        const prev = group[idx - 1];
        const isPrevCjk = /[\u3000-\u303F\u3040-\u309F\u30A0-\u30FF\u4E00-\u9FFF]$/.test(prev);
        const isCurrCjk = /^[\u3000-\u303F\u3040-\u309F\u30A0-\u30FF\u4E00-\u9FFF]/.test(s);
        return (isPrevCjk || isCurrCjk) ? acc + s : acc + ' ' + s;
      }, '');
    };

    for (const raw of rawSentences) {
      const sentence = raw.trim();
      if (!sentence) continue;
      const sentenceTokens = this.estimateTokens(sentence);

      if (currentTokens + sentenceTokens > maxTokensPerGroup && currentGroup.length > 0) {
        groups.push(joinGroup(currentGroup));
        currentGroup = [sentence];
        currentTokens = sentenceTokens;
      } else {
        currentGroup.push(sentence);
        currentTokens += sentenceTokens;
      }
    }

    if (currentGroup.length > 0) {
      groups.push(joinGroup(currentGroup));
    }

    return groups;
  }

  estimateTokens(text) {
    if (!text) return 0;
    return Math.max(1, Math.ceil(text.length / 4));
  }

  hashContent(content) {
    return crypto.createHash('sha256').update(content || '', 'utf8').digest('hex');
  }
}

SemanticChunker.MAX_CHUNK_CHARS = MAX_CHUNK_CHARS;
SemanticChunker.MAX_CHUNK_SPLIT_ATTEMPTS = MAX_CHUNK_SPLIT_ATTEMPTS;

const chunkerInstance = new SemanticChunker();
chunkerInstance.MAX_CHUNK_CHARS = MAX_CHUNK_CHARS;
chunkerInstance.MAX_CHUNK_SPLIT_ATTEMPTS = MAX_CHUNK_SPLIT_ATTEMPTS;

module.exports = chunkerInstance;
