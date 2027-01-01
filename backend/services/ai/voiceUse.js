/**
 * backend/services/ai/voiceUse.js
 *
 * Whether read aloud is in use. The voice and the source check share one graphics chip, and a
 * check in the background can hold it for a minute or more, so the catch-up
 * (semantic/sourceCheckCatchUp.js) gives way while someone is listening.
 */

'use strict';

/** A listener asks for a sentence every few seconds; after this long without one they have stopped. */
const QUIET_MS = 2 * 60 * 1000;

let lastAsked = -Infinity;

function noteVoiceUse(now = Date.now()) {
  lastAsked = now;
}

function isVoiceInUse(now = Date.now()) {
  return now - lastAsked < QUIET_MS;
}

module.exports = { QUIET_MS, noteVoiceUse, isVoiceInUse };
