'use strict';
/**
 * The sources of a book as BibTeX. Only what the book prints: an entry is an @article or a @book
 * when its printed place of publication has exactly that form, else @misc with the place as
 * printed; one whose parts are not certain is a @misc with its printed text as the note.
 *
 * BibTeX wants names one by one. A printed string is split only when its form leaves no doubt;
 * otherwise it stays whole, in braces, which prints right and sorts by its first word.
 */
const { mapText } = require('./common');

const SPECIAL = {
  '\\': '{\\textbackslash}', '{': '{\\textbraceleft}', '}': '{\\textbraceright}', '~': '{\\textasciitilde}', '^': '{\\textasciicircum}',
  $: '\\$', '&': '\\&', '%': '\\%', '#': '\\#', _: '\\_',
};
const escapePlain = (t) => t.replace(/[\\{}~^$&%#_]/g, (c) => SPECIAL[c]);
/** Braces must pair up in the whole file; a formula in which they do not is escaped like text. */
const tex = (text) => {
  const out = mapText(text, escapePlain);
  let depth = 0;
  for (const c of out) {
    if (c === '{') depth++;
    else if (c === '}' && --depth < 0) break;
  }
  return depth === 0 ? out : escapePlain(String(text).replace(/\s+/g, ' ').trim());
};
/** An address goes in as it is; only what would break the field is encoded. */
const address = (url) => url.replace(/[\\{}\s]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase().padStart(2, '0')}`);

/* ---------- names ---------- */

const NOT_A_PERSON = /\b(?:Academy|Administration|Agency|Alliance|America|American|Army|Assembly|Associated|Association|Attorneys?|Authority|Bank|Board|Bureau|Business|Cent(?:er|re)|Coalition|College|Commission(?:er)?|Committee|Company|Congress|Corporation|Council|Court|Department|Director|Editorial|Federal|Federation|Force|Foundation|Fund|General|Government|Group|House|Inc|Institut\p{L}*|International|Journal|Judge|Justice|Laboratory|Library|Ministry|Museum|National|Navy|Network|News|Office|Organi[sz]ation|Partners|Party|Poll|Post|President|Press|Professor|Program|Project|Research|Reserve|School|Secretary|Senator|Services?|Society|Staff|States|Studies|System|Team|Times|Trust|Union|United|University)\b/u;
const WORD = "\\p{Lu}[\\p{L}'’]*\\p{Ll}[\\p{L}'’]*(?:-\\p{Lu}[\\p{L}'’]+)*";
const PARTICLES = '(?:(?:van|von|der|den|de|del|della|di|da|du|la|le|ten|ter|Van|Von|De|Le|La|Del) )*';
const INITIALS = '(?:\\p{Lu}\\.[ -]?)+';
const LAST_FIRST = new RegExp(`^(${PARTICLES}${WORD}(?: ${WORD})?), (${INITIALS})$`, 'u');
/** "Paul C. Van Oorschot", "E. Dinerstein": what follows the last initial is the surname. */
const WITH_INITIAL = new RegExp(`^((?:${WORD} )*${INITIALS}) ?(${PARTICLES}${WORD})(?:,? (Jr\\.|Sr\\.|II|III))?$`, 'u');
/** BibTeX itself reads a small "de" as part of the surname, a capital "Le" not. */
const FIRST_LAST = new RegExp(`^${WORD} (?:(?:van|von|der|den|de|del|della|di|da|du|la|le|ten|ter) )*${WORD}$`, 'u');
/** "Astrid Le Roy", "José Luis Montiel Olea": a person, but where the surname begins is not said. */
const LONGER = new RegExp(`^(?:${WORD}|\\p{Lu}\\.)(?: ${PARTICLES}${WORD}){2,3}$`, 'u');

/** The names in BibTeX's form, or null when the string leaves a doubt. */
function splitNames(printed) {
  let text = printed.trim();
  const others = /,? et al\.?$/.test(text);
  if (others) text = text.replace(/,? et al\.?$/, '');
  const done = (names) => [...names, ...(others ? ['others'] : [])].join(' and ');

  // "Moreau, P. A., & Okafor, D. M."
  const pairs = text.split(/(?<=\p{Lu}\.),? (?:& |and )|(?<=\p{Lu}\.), /u);
  if (pairs.every((p) => LAST_FIRST.test(p))) return done(pairs);

  if (NOT_A_PERSON.test(text)) return null;
  const names = text.split(/,? (?:and|&) |, (?!(?:Jr|Sr)\.)/);
  // Commas alone may lead to an office or an employer: "Devin Watkins, Harbor Works".
  if (names.length > 1 && !/ (?:and|&) \S+(?: \S+)*$/.test(text) && !others) return null;
  const out = [];
  for (const n of names) {
    const m = WITH_INITIAL.exec(n);
    if (m) out.push([m[2], m[3], m[1].trim()].filter(Boolean).join(', '));
    // Alone, two words may just as well name an organization: "Payment Accuracy".
    else if (names.length > 1 && FIRST_LAST.test(n)) out.push(n);
    else if (names.length > 1 && LONGER.test(n)) out.push(`{${n}}`);
    else return null;
  }
  return done(out);
}

/** "Adeyemi & Holt", "Ferro et al.": the surnames of a citation in the text, already read one by one. */
const surnames = (printed) => printed.split(/,? (?:&|and) |, (?!et al)|,? (?=et al\.?$)/).map((n) => (/^et al\.?$/.test(n) ? 'others' : `{${tex(n)}}`)).join(' and ');

function authorField(e) {
  if (!e.authors) return null;
  if (!e.listed) return surnames(e.authors);
  return splitNames(e.authors) || `{${tex(e.authors)}}`;
}

/* ---------- entries ---------- */

const PAGES = '[A-Za-z]?\\d+(?:[–-][A-Za-z]?\\d+)?';
/** "Hearing Research, 19(1), 85–88" */
const VOLUME = new RegExp(`^(\\p{L}[^\\d]*?), (\\d{1,3})(?:\\(([^()]+)\\))?, (${PAGES})$`, 'u');
/** "Cato Journal, Vol. 32, No. 2 (Spring 2012), pp. 333–347" */
const VOL_NO = new RegExp(`^(\\p{L}[^\\d]*?), Vol\\. (\\d+)(?:, No\\. ([\\d–-]+))? \\(([^()]*\\d{4})\\)(?:, pp?\\. (${PAGES}))?$`, 'u');
/** Not a journal: papers of a conference, or a date, "Harbor Institute, December 13, 2022". */
const NO_JOURNAL = /\b(?:Proceedings|Advances in|Conference|Symposium|Workshop|(?:January|February|March|April|May|June|July|August|September|October|November|December)$)/;
const PUBLISHER = /^([^,.:“”]*\b(?:Press|Publishers?|Publishing|Books|Verlag))(?:, ([\p{L}\d]+) edition)?(?:, (?:1[5-9]|20)\d\d)?$/u;

/** The type of an entry and the fields its place of publication gives. */
function placeOf(e) {
  const p = e.published;
  if (!p) return ['misc', {}];
  if (e.kind === 'work' && e.authors && e.year) {
    const a = VOLUME.exec(p) || VOL_NO.exec(p);
    if (a && !NO_JOURNAL.test(a[1])) {
      const dated = a.length === 6;
      const [issue, when, pages] = dated ? [a[3], a[4], a[5]] : [a[3], null, a[4]];
      return ['article', { journal: tex(a[1]), volume: a[2], number: issue && tex(issue), pages: pages && pages.replace(/[–-]/, '--'), note: when && when !== e.year ? tex(when) : null }];
    }
    const b = PUBLISHER.exec(p);
    // A title in quotation marks is a part of something, and "Associated Press" is no publisher.
    if (b && !/“/.test(e.text) && !/^(?:Associated|Free) Press$/.test(b[1])) return ['book', { publisher: tex(b[1]), edition: b[2] && tex(b[2]) }];
  }
  return ['misc', { howpublished: tex(p) }];
}

const ascii = (t) => String(t || '').normalize('NFD').replace(/\p{M}/gu, '').replace(/['’]/g, '').toLowerCase().replace(/ß/g, 'ss').replace(/ø/g, 'o').replace(/ł/g, 'l').replace(/æ/g, 'ae');
const words = (t) => ascii(t).split(/[^a-z0-9]+/).filter((w) => w && !/^(?:the|an?|of|on|in|and|for|to|https?|www)$/.test(w));

function keyBase(e) {
  const names = e.authors && e.listed ? splitNames(e.authors) : null;
  const first = names ? names.split(' and ')[0].replace(/[{}]/g, '') : e.authors;
  const who = !first ? [] : names && first.includes(',') ? words(first.split(',')[0]).slice(-1)
    : names ? words(first).slice(-1) : words(first).slice(0, e.listed ? 2 : 1);
  const what = words(e.split ? e.title : e.text.replace(/https?:\/\/\S+/g, ''));
  const year = /\d{4}/.exec(e.year || (e.split ? '' : e.text.replace(/https?:\/\/\S+/g, ''))) || [''];
  const key = who.length ? who.join('') + year[0] + (what[0] || '') : what.slice(0, 3).join('') + year[0];
  return (/^[a-z]/.test(key) ? key : `ref${key}`).slice(0, 60);
}

/** One key each, made over the whole list, so an entry has the same one in every export of it. */
function keysOf(all) {
  const used = new Set();
  return all.map((e) => {
    const base = keyBase(e);
    let key = base;
    for (let n = 2; used.has(key); n++) key = `${base}-${n}`;
    used.add(key);
    return key;
  });
}

function entry(e, key) {
  const [type, place] = e.split ? placeOf(e) : ['misc', { note: tex(e.text) }];
  // The letter of "2001a" is the style's to give; "n.d." and "1999/2000" go into the note.
  const year = e.split && e.year ? /^(\d{4})[a-z]?$/.exec(e.year)?.[1] || null : null;
  const notes = [place.note, e.split && e.year && !year && tex(e.year), !e.listed && 'Cited in the text, not in the book’s list'].filter(Boolean);
  const fields = {
    author: e.split ? authorField(e) : null,
    title: e.split && e.title ? `{${tex(e.title)}}` : null, // braces keep its capitals
    year,
    ...place,
    note: notes.join('. ').replace(/\.\. /g, '. ') || null,
    doi: e.doi && address(e.doi),
    url: e.links[0] && address(e.links[0].url),
  };
  const lines = Object.entries(fields).filter(([, v]) => v).map(([k, v]) => `  ${k} = {${v}}`);
  return `@${type}{${key},\n${lines.join(',\n')}\n}`;
}

function renderBibtex(bookTitle, all, chosen) {
  const keys = keysOf(all);
  const about = `% The sources cited in ${String(bookTitle || 'this book').replace(/\s+/g, ' ').replace(/@/g, '(at)')}, as the book gives them.\n`
    + `% Collected by DunneLens; nothing was looked up online.${chosen.length < all.length ? ` ${chosen.length} of ${all.length} references.` : ''}\n`;
  return `${about}\n${chosen.map((i) => entry(all[i], keys[i])).join('\n\n')}\n`;
}

module.exports = { renderBibtex, splitNames };
