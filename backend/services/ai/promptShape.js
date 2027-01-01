'use strict';

/**
 * Shared prompt shaping for chat-style LLM providers (OpenRouter, Ollama).
 *
 * The pipeline sends two kinds of request through `provider.summarize()`:
 * - a full, self-contained prompt (synthesis, classifiers, bibliographer), flagged with
 *   `options.isPrompt` / `options.customPrompt` or recognisable by its grounding markers.
 *   It must reach the model unchanged and untruncated;
 * - plain text to summarise, which gets the generic summary system prompt.
 *
 * Both providers use this so they cannot drift apart again (the Ollama provider used to
 * wrap every pipeline prompt in a summary prompt cut to 15,000 characters).
 */

const SUMMARY_TEXT_LIMIT = 32000;

function isFullPrompt(text, options = {}) {
  return Boolean(
    options.isPrompt ||
      options.customPrompt ||
      text.includes('GROUNDING DIRECTIVE') ||
      text.includes('GROUNDED SOURCE MATERIAL')
  );
}

/**
 * @param {string} text
 * @param {string} [title]
 * @param {object} [options]
 * @returns {{ systemPrompt: string, userPrompt: string }}
 */
function buildPrompts(text, title = '', options = {}) {
  if (isFullPrompt(text, options)) {
    return {
      systemPrompt: 'You are DunneLens\'s intelligent reading assistant. Follow instructions precisely.',
      userPrompt: text,
    };
  }

  const taskType = options.task || 'summary';
  const contentType = options.contentType || 'work';

  const systemPrompt = `You are DunneLens's intelligent reading assistant.
Analyze the following ${contentType} material and provide an objective, grounded, and faithful ${taskType}.

Instructions:
- Ground your analysis strictly in the provided text.
- Do NOT hallucinate external facts or invent unmentioned details.
- Do NOT output raw HTML tags (e.g., <strong>, <em>, <b>, <i>, <p>, <br>).
- Do NOT output empty markdown markers (such as ### or *** alone).
- Use clear structural sections with markdown headers (## or ###) and bullet points where helpful.
- Avoid robotic or repetitive boilerplate phrases (e.g. "this document investigates", "in conclusion").`;

  const userPrompt = `${title ? `Document Title: ${title}\n\n` : ''}Text:\n"""\n${text.slice(0, SUMMARY_TEXT_LIMIT)}\n"""`;

  return { systemPrompt, userPrompt };
}

module.exports = { buildPrompts, isFullPrompt, SUMMARY_TEXT_LIMIT };
