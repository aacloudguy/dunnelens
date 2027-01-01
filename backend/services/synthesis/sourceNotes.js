'use strict';

/**
 * Footnotes, endnotes and reference lists. A note that only says where something comes from is not
 * content: it stays in the original and is left out of the Lens Reading (user decision 2026-12-27).
 * A note that explains something is content, so its explaining sentences stay.
 *
 * Found in code, by the heading the notes stand under. Nothing stored is changed: this is asked
 * whenever a chapter is planned, written, linked or listed.
 */

const F = require('./fidelity');

const NOTES_HEADING = /^(?:\d+[.)]?\s+)?(?:end\s?notes?|foot\s?notes?|notes|source notes|references|bibliography|works cited|(?:notes|references|bibliography|sources)\s+(?:and|&)\s+(?:source\s+)?(?:notes|references|bibliography|sources))\s*:?$/i;
const SECTION = /^\[Section:\s*([^\]]*)\]\s*/;
const NOTE_START = /^\s*(?:\[?\d{1,3}[.)\]]|[-•*])\s+/;
const CITES = /https?:\/\/|\baccessed\b|\bibid\b|\bdoi\b|\bPublic Law\b|\bU\.S\. Code\b|\bU\.S\.C\b|\bFederal Register\b|\bC\.?F\.?R\b|\bCongress, \w+ \d|\bpp?\. ?\d|\bvol\. ?\d|\b(?:19|20)\d\d\)/i;
/** Something is stated: a verb that a title or an address does not have. */
const STATES = /\b(?:is|are|was|were|be|been|has|have|had|would|could|should|can|may|might|must|do|does|did|will|not|because|although|while|they|it|this|these|which)\b/i;
/** "See also …", "Cited hereafter as …", "The document was updated in May." */
const POINTS = /^(?:see|cf\.|for (?:more|further|a|an|the|additional|example)\b.*\bsee|cited|quoted|emphasis|available|all (?:links|websites)|last (?:updated|accessed)|ibid)\b/i;

/** "AUTHOR'S NOTE: The preparation of this chapter was a collective enterprise …": thanks to helpers
 *  and whose views these are not. Left out wherever it stands (user decision 2026-12-27); a note of
 *  the author that explains something is content. */
const AUTHORS_NOTE = /^\s*(?:the\s+)?author(?:['’]s|s['’]?)?\s+note\s*[:.—–-]/i;
const THANKS = /\b(?:special (?:mention|thanks|recognition)|(?:like|wish(?:es)?) to thank|thanks (?:to|are|is)|grateful|gratitude|could not have been completed|no (?:particular )?(?:views?|policy statement)\b.{0,60}\b(?:expressed|attributed))\b/is;
const isThanks = (para) => AUTHORS_NOTE.test(para) && (THANKS.test(para) || /\bcontributors to this\b/i.test(para));

const headingOf = (chunk) => String(chunk.sectionHeading || chunk.section_heading || '').trim();
const textOf = (chunk) => String(chunk.textContent || chunk.text_content || chunk.content || '');
const isNotesHeading = (heading) => NOTES_HEADING.test(String(heading || '').replace(/[*#]/g, '').trim());

/** "Baddeley, A. (2000). The episodic buffer …": an entry of a list of works, whatever its title says. */
const WORK_ENTRY = /^[^.]{0,20}[^()]{0,160}\((?:1[89]|20)\d\d[a-z]?\)/;

/** Alone, such a sentence speaks of something the reader does not see: "This code is …", "Similarly, …". */
const LEANS = /^(?:this|these|that|those|it|they|he|she|similarly|likewise|however|also|the (?:house|senate|bill|act|report|article|author|court|rule|document|study) (?:version )?)\b/i;

/** The sentences of a note that explain something, without its references; '' when there are none. */
function explaining(note, listOfWorks = false) {
  if (listOfWorks && WORK_ENTRY.test(note.replace(NOTE_START, '').replace(/\*/g, ''))) return '';
  const bare = note.replace(NOTE_START, '')
    .replace(/https?:\/\/\S+(?:\s+[\w%.~-]*[/_%][^\s,;)]*)*/g, (url) => (url.endsWith('.') ? '. ' : ' ')) // an address the PDF broke at a line end
    .replace(/\((?:accessed|cited|hereafter|last)[^)]*\)/gi, ' ')
    .replace(/ (v|U\.S)\. /g, ' $1.\u2060')
    .replace(/\s+([,.;])/g, '$1').replace(/\s+/g, ' ');
  const kept = F.sentencesOf(bare).filter((sentence) => {
    // The title of a work is no statement of the note's own.
    const own = sentence.replace(/“[^”]*”|"[^"]*"/g, (q) => (q.split(' ').length > 12 && !/[,.]["”]$/.test(q) ? q : ' T '));
    const words = own.match(/\p{L}+/gu) || [];
    const small = words.filter((w) => /^\p{Ll}/u.test(w)).length;
    return words.length >= 9 && small / words.length > 0.6 && STATES.test(own) && !POINTS.test(sentence) && !CITES.test(own);
  });
  if (kept.length === 1 && LEANS.test(kept[0])) return '';
  return kept.join(' ').replace(/\u2060/g, ' ');
}

function withoutThanks(text) {
  const paras = text.split(/\n\s*\n/);
  const kept = paras.filter((p) => !isThanks(p));
  if (kept.length === paras.length) return text;
  return kept.every((p) => !p.trim() || /^\[Section:[^\]]*\]$/.test(p.trim())) ? '' : kept.join('\n\n').trim();
}

/** The text of a passage that is content. Without notes it is the text itself, unchanged. */
function contentText(chunk) {
  const text = withoutThanks(textOf(chunk));
  const heading = headingOf(chunk);
  const inside = [...text.matchAll(/^\[Section:\s*([^\]]*)\]/gm)].map((m) => m[1].trim());
  if (!isNotesHeading(heading) && !inside.some(isNotesHeading)) return text;
  // The heading stored with a passage is that of its last section; before the first one marked
  // inside it, the text may belong to the section before.
  let notes = isNotesHeading(heading) && inside.length === 0;
  const isWorks = (h) => /references|bibliography|works cited/i.test(h);
  let works = isWorks(heading);
  const out = [];
  let note = null;
  const close = () => {
    const kept = note && explaining(note, works);
    if (kept) out.push(kept);
    note = null;
  };
  for (const para of text.split(/\n\s*\n|\n(?=\s*(?:\[?\d{1,3}[.)\]]|[-•*])\s+\S)/)) {
    const section = SECTION.exec(para.trim());
    if (section) {
      close();
      notes = isNotesHeading(section[1]);
      works = isWorks(section[1]);
      if (!notes) out.push(para);
      else if (para.trim().length > section[0].length) note = para.trim().slice(section[0].length);
    } else if (notes) {
      if (NOTE_START.test(para)) close();
      note = note === null ? para : `${note} ${para.trim()}`;
    } else if (!(inside.length > 0 && /^\s*\d{1,3}\. /.test(para) && CITES.test(para) && !explaining(para))) out.push(para);
  }
  close();
  return out.join('\n\n').trim();
}

/** The passages with their content only; those without any are left out. */
function withoutCitations(chunks) {
  return chunks.flatMap((chunk) => {
    const text = contentText(chunk);
    if (text === textOf(chunk)) return [chunk];
    return text ? [{ ...chunk, textContent: text, text_content: text, content: text }] : [];
  });
}

/** Of these passage ids, those with content. An id that is not known stays. */
function contentIds(ids, getChunk) {
  return ids.filter((id) => {
    const chunk = getChunk(id);
    return !chunk || !textOf(chunk).trim() || contentText(chunk) !== '';
  });
}

module.exports = { contentIds, isNotesHeading, contentText, withoutCitations };
