/**
 * aiRetryGuard.js - Centralized word-count validation and retry guard for LLM generation
 * Phase 5.6: Validation and Refine Loops
 *
 * Enforces:
 * 1. Word count bounds [hardFloor, hardCeiling]; hardCeiling Infinity means no upper limit
 * 2. Structural integrity (sentence terminators and lexical diversity to reject placeholder text)
 * 3. Corrective re-prompting with explicit violation feedback
 * 4. Transparent logging: [aiRetryGuard] contextLabel | attempt N | words: X (bounds [F, C]) | violation: TYPE | retried: bool
 */

const { findMathSpans, unbalancedMath } = require('../../utils/mathSpans');
const { countWords: countWordsCjk } = require('../../utils/wordCount');

// Chinese, Japanese and Korean text has no spaces between words.
const CJK = /[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uac00-\ud7af\uf900-\ufaff]/;

/** Words in one stretch when the variety of a text is measured. */
const DIVERSITY_STRETCH = 400;

class AIRetryGuard {
  /**
   * Count words in string using standard whitespace tokenizer.
   * @param {string} text
   * @returns {number}
   */
  countWords(text) {
    if (!text || typeof text !== 'string') return 0;
    if (CJK.test(text)) return countWordsCjk(text);
    return text.trim().split(/\s+/).filter(Boolean).length;
  }

  /**
   * Check structural integrity of generated text.
   * Requires:
   * - At least 3 sentence terminators (. ! ?)
   * - Distinct word ratio above threshold to prevent uniform repetition
   *
   * @param {string} text
   * @param {number} wordCount
   * @returns {boolean} true if structurally valid
   */
  checkStructure(text, wordCount) {
    if (!text || typeof text !== 'string') return false;
    if (wordCount < 20) {
      return false;
    }

    // Roadmap 5a: a formula is one token, not a run of LaTeX commands (which would look like
    // repetitive placeholder text), and a display formula ends a statement like a full stop.
    const spans = findMathSpans(text);
    let prose = text;
    let displayCount = 0;
    const mathTokens = [];
    if (spans.length) {
      prose = '';
      let last = 0;
      spans.forEach((sp, n) => {
        prose += text.slice(last, sp.start) + ' ';
        last = sp.end;
        if (sp.display) displayCount++;
        mathTokens.push(`math${n}`);
      });
      prose += text.slice(last);
    }

    const terminators = prose.match(/[.!?](\s+|$|["'”’])|[。！？]/g) || [];
    if (terminators.length + displayCount < 3) {
      return false;
    }

    const tokens = (prose.toLowerCase().match(/\b[a-z0-9_-]+\b/g) || []).concat(mathTokens);
    if (tokens.length >= 20) {
      // In stretches: the longer a good text is, the more its words come back.
      const ratios = [];
      for (let i = 0; i < tokens.length; i += DIVERSITY_STRETCH) {
        const stretch = tokens.slice(i, i + DIVERSITY_STRETCH);
        if (i === 0 || stretch.length >= DIVERSITY_STRETCH / 2) ratios.push(new Set(stretch).size / stretch.length);
      }
      const diversityRatio = ratios.reduce((sum, r) => sum + r, 0) / ratios.length;
      if (diversityRatio < 0.25 || new Set(tokens).size < 8) {
        return false;
      }
    }

    return true;
  }

  /**
   * A model that has lost its way says the same sentences again and again. This, not length,
   * is what is wrong with a text that runs on.
   * @param {string} text
   * @returns {boolean}
   */
  repeatsItself(text) {
    const sentences = String(text || '').replace(/\[Sources?[^\]]*\]/gi, '').split(/\n+|(?<=[.!?。！？])\s*/)
      .map((s) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()).filter((s) => s.length >= 25);
    const repeated = sentences.length - new Set(sentences).size;
    return repeated >= 3 && repeated / sentences.length > 0.1;
  }

  /**
   * Execute generation with word count, structural validation, and retry loop.
   */
  async executeWithWordCountGuard({
    generateFn,
    prompt,
    tightenedPrompt,
    bounds,
    maxRetries = 1,
    contextLabel = '[AI Guard]',
    structuralCheck = true,
    mathCheck = false,
    repeatCheck = false,
    skipRetry = false,
  }) {
    if (typeof generateFn !== 'function') {
      throw new Error('[aiRetryGuard] generateFn must be a callable function');
    }

    const { targetWords = 250, hardFloor = 180, hardCeiling = 360 } = bounds || {};
    let currentPrompt = prompt;
    let attempt = 0;
    let retried = false;
    let lastResult = null;
    let lastText = '';
    let lastWordCount = 0;
    let finishReason = 'stop';
    let violation = false;
    let violationType = null;

    while (attempt <= maxRetries) {
      attempt++;
      // violationType still holds the previous attempt's fault until this attempt is checked.
      violation = false;

      let genResponse;
      try {
        genResponse = await generateFn(currentPrompt);
      } catch (err) {
        // The retry of a draft whose only fault was its length failed (the model stopped
        // answering, or timed out): the draft is still a usable reading, so it is kept and
        // marked (user decision 2026-12-13). Placeholder text or broken formulas are
        // not usable, and the first call's own error is the caller's to handle.
        if (!retried || violationType !== 'word_count') throw err;
        console.warn(`[aiRetryGuard] ${contextLabel} | attempt ${attempt} failed (${err.message}); keeping the ${lastWordCount}-word draft`);
        return {
          text: lastText,
          wordCount: lastWordCount,
          violation: true,
          retried,
          finishReason,
          attempt,
          violationType,
          rawResponse: lastResult,
          retrySkipped: false,
          retryError: err,
        };
      }
      lastResult = genResponse;

      violationType = null;
      const text = (genResponse && (genResponse.text || genResponse.summary || genResponse.content || '')) || '';
      lastText = typeof text === 'string' ? text : String(text);
      lastWordCount = this.countWords(lastText);
      finishReason = (genResponse && genResponse.finish_reason) || (genResponse && genResponse.finishReason) || 'stop';

      if (structuralCheck && !this.checkStructure(lastText, lastWordCount)) {
        violation = true;
        violationType = 'structural_placeholder';
      }

      // Roadmap 5a: a $$, \( or \[ opened and never closed would show as raw LaTeX.
      if (!violation && mathCheck && unbalancedMath(lastText).length > 0) {
        violation = true;
        violationType = 'math_unbalanced';
      }

      if (!violation && repeatCheck && this.repeatsItself(lastText)) {
        violation = true;
        violationType = 'repetition';
      }

      if (!violation && (lastWordCount < hardFloor || lastWordCount > hardCeiling)) {
        violation = true;
        violationType = 'word_count';
      }

      const logMsg = `[aiRetryGuard] ${contextLabel} | attempt ${attempt} | words: ${lastWordCount} (bounds [${hardFloor}, ${hardCeiling}]) | violation: ${violationType || 'none'} | retried: ${retried}`;
      if (violation) {
        console.warn(logMsg);
      } else {
        console.log(logMsg);
      }

      if (!violation) {
        return {
          text: lastText,
          wordCount: lastWordCount,
          violation: false,
          retried,
          finishReason,
          attempt,
          violationType: null,
          rawResponse: lastResult,
          retrySkipped: false,
        };
      }

      if (skipRetry) {
        return {
          text: lastText,
          wordCount: lastWordCount,
          violation: true,
          retried,
          finishReason,
          attempt,
          violationType,
          rawResponse: lastResult,
          retrySkipped: true,
        };
      }

      if (attempt <= maxRetries) {
        retried = true;
        if (typeof tightenedPrompt === 'function') {
          currentPrompt = tightenedPrompt(lastWordCount, bounds, violationType, lastText);
        } else if (typeof tightenedPrompt === 'string' && tightenedPrompt.trim().length > 0) {
          currentPrompt = tightenedPrompt;
        } else if (violationType === 'math_unbalanced') {
          currentPrompt = `${prompt}\n\nIMPORTANT CONSTRAINT CORRECTION: Your previous output opened a formula ($$, \\( or \\[) and never closed it. Copy every formula exactly as the source writes it, with both delimiters. Required word count: ${targetWords}. Floor: ${hardFloor}, Ceiling: ${hardCeiling}.`;
        } else if (violationType === 'structural_placeholder') {
          currentPrompt = `${prompt}\n\nIMPORTANT CONSTRAINT CORRECTION: Your previous output lacked normal sentence structure or vocabulary variety. Write in complete, natural English sentences with standard punctuation (. ! ?) and distinct prose paragraphs. Required word count: ${targetWords}. Floor: ${hardFloor}, Ceiling: ${hardCeiling}.`;
        } else {
          const draftSection = lastText && lastText.trim().length > 0
            ? ` Here is the draft you produced:\n===\n${lastText.trim()}\n===\n`
            : ' ';
          currentPrompt = `${prompt}\n\nIMPORTANT CONSTRAINT CORRECTION: Your previous attempt was ${lastWordCount} words, which violates the required length.${draftSection}Return exactly ${targetWords} words. Do not exceed ${hardCeiling} words. Hard bounds: ${hardFloor} minimum, ${hardCeiling} maximum.`;
        }
      }
    }

    return {
      text: lastText,
      wordCount: lastWordCount,
      violation: true,
      retried,
      finishReason,
      attempt,
      violationType,
      rawResponse: lastResult,
      retrySkipped: false,
    };
  }
}

module.exports = new AIRetryGuard();
