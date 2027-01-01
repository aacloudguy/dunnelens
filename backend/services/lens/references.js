'use strict';
/**
 * A book's own sources: the works, laws and court cases it cites, one entry each, with the
 * passages that cite it. Read-only, no model, nothing looked up online: worked out from the
 * stored text whenever it is asked for, so books imported earlier have it too.
 *
 * Read are lists of works ("Baddeley, A. (2000). The episodic buffer …"; "[3] Joan Daemen …"),
 * endnotes ("4. Name, “Title,” Journal, May 2020, https://…"), their marks in the text, and
 * "(Whitney & Mehlhaff, 1987)". An entry whose parts are not certain keeps its printed text
 * (`split: false`): a wrong author is worse than an entry that is not split.
 */
const { getDatabase } = require('../../db/database');
const { isNotesHeading } = require('../synthesis/sourceNotes');

const WORKS_HEADING = /references|bibliography|works cited/i;
const ITEM = /^\s*(?:\[(\d{1,3})\]|(\d{1,3})[.)]|[-•*](?!\*))\s+/;
const YEAR = /\b(?:1[5-9]|20)\d\d\b/;
const URL = /https?:\/\/[^\s<>“”"]+/g;
const MONTHS = /^(?:January|February|March|April|May|June|July|August|September|October|November|December|Spring|Summer|Autumn|Fall|Winter)$/;
const SUPER = '⁰¹²³⁴⁵⁶⁷⁸⁹';

const flats = new Map(); // a long report compares the same titles a million times; emptied after each book
function flat(t) {
  const text = String(t || '');
  let f = flats.get(text);
  if (f === undefined) flats.set(text, f = text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim());
  return f;
}
const tidy = (t) => t.replace(/\s+/g, ' ').replace(/\s+([,.;])/g, '$1').replace(/^[\s,.;:]+|[\s,;:]+$/g, '').trim();
const plain = (t) => t.replace(/\*+/g, '');
/** The commas and the full stop an address or the end of the note left behind; "U.S." keeps its own. */
const ended = (t) => tidy(t.replace(/(?:\s*,){2,}/g, ',')).replace(/,(?=[’”]$)/, '').replace(/\.(?:\s*\.)+$/, '.').replace(/(?<!\b\p{Lu}\.\p{Lu}|\b(?:Inc|Jr|Sr|al))\.$/u, '').replace(/[\s,;]+$/, '') || null;

/* ---------- addresses ---------- */

/** An address the PDF broke at a line end: "https://www. congress.gov/x", "subsidy. pdf (accessed". */
function mendUrls(text) {
  let t = text.replace(/\b(https?):\s*\/\/\s*/g, '$1://').replace(/(\S)\((accessed|last (?:accessed|updated|visited)) /g, '$1 ($2 ');
  for (let i = 0; i < 6; i++) {
    const next = t.replace(/(https?:\/\/\S*[./_=-])\s+(?!(?:and|see|in|at|p|pp|vol)\b)([a-z0-9][^\s“”"]*)(?=\s|$)/g, (all, url, more, at) => {
      const after = t.slice(at + all.length);
      const goesOn = /[/_%=]|\.[a-z]{2,}/.test(more) || /[-/_=]$/.test(url)
        || /^\s*(?:\((?:accessed|last)|$)/.test(after) || /[,;]$/.test(more);
      return goesOn && !/^\d{1,3}\.$/.test(more) ? url + more : all;
    })
      .replace(/(https?:\/\/\S+)\s+(?=[\w.-]*%[0-9A-F]{2})/g, '$1')
      .replace(/(https?:\/\/\S*(?:%20|[_/-]))\s+(?=[A-Za-z0-9][^\s“”"]*(?:[/_%]|\.(?:pdf|html?|aspx)\b))/g, '$1');
    if (next === t) break;
    t = next;
  }
  return t;
}

/** The address without what the sentence puts after it. */
function cleanUrl(url) {
  let u = url.replace(/[.,;:*\]]+$/, '');
  while (u.endsWith(')') && (u.match(/\)/g) || []).length > (u.match(/\(/g) || []).length) u = u.slice(0, -1).replace(/[.,;:*\]]+$/, '');
  return u;
}

/** Two spellings of one address are one. An address without a path names a site, not a work: ''. */
function urlKey(url) {
  const u = url.replace(/^https?:\/\/(?:www\.)?/i, '').replace(/#.*$/, '').replace(/\/+$/, '').toLowerCase();
  return u.includes('/') ? u : '';
}

/** 10.5061 is a store of data, not of the work. */
const doiOf = (text) => {
  const m = /\b(10\.(?!5061\/)\d{4,9}\/[^\s“”"<>,;]+)/.exec(text);
  return m ? cleanUrl(m[1]).replace(/\/(?:full|abstract|pdf)$/i, '').replace(/\/$/, '') : null;
};

/** The addresses in a text, each once, and the text without them. */
function takeLinks(text) {
  const links = [];
  const add = (label, raw) => {
    const url = cleanUrl(raw);
    if (!links.some((l) => l.url === url)) links.push({ label: label ? plain(label) : null, url });
  };
  const rest = text
    .replace(/\[([^\][]*)\]\((https?:\/\/(?:[^\s()]|\([^\s()]*\))*)\)/g, (_, label, url) => { add(label, url); return ' '; })
    .replace(URL, (url) => { add(null, url); return /[.;,]$/.test(url) ? `${url.slice(-1)} ` : ' '; })
    .replace(/\s\|(?=\s|$)/g, ' ')
    .replace(/\((?:last )?(?:accessed|updated|visited)\b[^)]*\)/gi, ' ')
    .replace(/\bAvailable (?:at|from)\s*[:.]?\s*(?=$|[.,;])/gi, ' ');
  return { links, rest };
}

/* ---------- one entry ---------- */

const LAW = /\bPublic Law\b|\bPub\. ?L\.|\bU\.S\. Code\b|\bU\.S\.C\b|\bUSC §|\b\d+ U\. ?S\. \d|\bC\.? ?F\.? ?R\b|\bCode of Federal Regulations\b|^\s*(?:H\. ?R\.|S\.|H\.J\. ?Res\.|S\.J\. ?Res\.|H\. ?Res\.|S\. ?Res\.) ?\d|\bConst(?:itution\b|\.),?\s+(?:[Aa]rt|[Aa]mend|pmbl|preamble)|\bS\. ?\d+, \d+th Cong|\bExecutive Order (?:No\. )?\d|\b\d+ Stat\. \d|\s(?:v|vs)\. \p{Lu}|\bFederal Register\b/u;
const LEAD = /^(?:(?:see|cf\.|compare)(?:,? (?:also|generally|e\.g\.|for (?:example|instance)))?,?|for (?:more|further|additional|an?|the)\b[^“”.]{0,60}?\bsee|(?:quoted|cited) in|(?:established|authorized|codified|enacted|amended) (?:under|by|at|in)|e\.g\.,|and|also)\s+/i;
/** A verb that a name or a title in a citation seldom has: the words are a sentence. */
const STATES = /\b(?:is|are|was|were|been|has|have|had|would|could|should|can|may|might|must|do|does|did|will|because|although|while|they|it|he|she|which|that)\b/;

/** "Baddeley, A. (2000). The episodic buffer: … *Trends in Cognitive Sciences*, 4(11), 417–423." */
function authorYearEntry(rest) {
  const m = /^(.{2,1200}?)\s*\(((?:1[5-9]|20)\d\d[a-z]?(?:\s*[/–-]\s*(?:1[5-9]|20)\d\d)?|n\.d\.|in press)(?:, [^)]*)?\)[.,:]?\s*(.+)$/s.exec(rest);
  if (!m) return null;
  const authors = tidy(plain(m[1]));
  if (!/^\p{L}/u.test(authors) || STATES.test(authors)) return null;
  const body = plain(m[3]).trim();
  const cut = titleEnd(body);
  const title = tidy(body.slice(0, cut)).replace(/^“|[.,]?”$/g, '');
  if (!title) return null;
  return { authors: /\p{Lu}$/u.test(authors) ? `${authors}.` : authors, year: m[2], title: ended(title) || title, published: ended(body.slice(cut)) };
}

/** Where the title ends: at a sentence end that is not an initial or an abbreviation. */
function titleEnd(body) {
  for (const m of body.matchAll(/[.?!]["”’]?(?=\s+["“(\p{Lu}\p{N}]|\s*$)/gu)) {
    if (m[0][0] === '.' && /(?:^|[\s.(])(?:\p{Lu}|vs?|vol|no|ed|eds|st|dr|mr|mrs|jr|inc)$/iu.test(body.slice(0, m.index))) continue;
    return m.index + m[0].length;
  }
  return body.length;
}

const NAME_WORDS = /^(?:\p{Lu}[\p{L}.'’-]*|\p{Lu}\.|and|&|et|al\.?|of|the|for|de|del|della|di|da|la|le|van|von|der|den|ten|Jr\.?|Sr\.?|I{2,3})$/u;

/** "[4] Michael Artin. Algebra. Pearson, second edition, 2017.": authors, title and the rest by full stops. */
function stopsEntry(rest) {
  const body = plain(rest).trim();
  const a = titleEnd(body);
  const authors = tidy(body.slice(0, a)).replace(/\.$/, '');
  if (a >= body.length || !authors.split(/[\s,]+/).filter(Boolean).every((w) => NAME_WORDS.test(w))) return null;
  const after = body.slice(a).trim();
  const b = titleEnd(after);
  let title = ended(after.slice(0, b));
  let published = ended(after.slice(b));
  if (!title) return null;
  const dated = /^(.*\S),\s*((?:1[5-9]|20)\d\d)$/.exec(title);
  let year = dated ? dated[2] : null;
  if (dated) [, title] = dated;
  if (!year && published) year = (published.match(new RegExp(YEAR, 'g')) || []).pop() || null;
  if (published === year) published = null;
  return { authors, year, title, published };
}

const FORM = /^(?:fact ?sheet|(?:\w+ )?(?:news|press) release|appendix|figure|table|chart|map|video|transcript|editorial|blog|testimony|memorandum|letter|remarks|speech|interview)\b/i;

/** "Lauren Smith, “Title,” Business Insider, March 5, 2020": the usual form of a note. */
function quotedEntry(rest) {
  const titles = [...rest.matchAll(/“((?:[^“”]|“[^“”]*”)+)”/g)].filter((q) => /[,.?!’]$/.test(q[1].trim()) || /^\s*,/.test(rest.slice(q.index + q[0].length)));
  const q = titles[0];
  if (!q || q[1].split(/\s+/).length > 45) return null;
  const before = ended(rest.slice(0, q.index)) || '';
  // A sentence before the title: whose work it is cannot be read off it.
  if (before && (STATES.test(before) || /[”:]|\p{Ll}{3,}\. |\)\./u.test(before) || !/^(?:\p{Lu}|[a-z]+ \p{Lu})/u.test(before) || before.split(/\s+/).length > 45)) return null;
  const smalls = before.split(/[\s,]+/).filter((w) => /^\p{Ll}/u.test(w) && !NAME_WORDS.test(w) && !/^(?:on|in|to|eds?\.?|with|at)$/.test(w));
  if ((smalls.length > 0 && !FORM.test(before)) || /^\p{Ll}/u.test(q[1])) return null; // 'He “dismissed” the claim'
  const after = ended(rest.slice(q.index + q[0].length)) || '';
  if (STATES.test(after.replace(/“[^”]*”/g, ' '))) return null;
  const form = FORM.test(before); // what it is, not who wrote it
  return { authors: form ? null : before || null, year: (YEAR.exec(after) || [null])[0], title: ended(q[1]) || q[1], published: [form && before, after].filter(Boolean).join(', ') || null };
}

/** A law, an order, a rule or a court case, by its name as printed. */
function lawEntry(rest) {
  const text = ended(rest) || '';
  const bare = text.replace(/“[^”]*”/g, (q) => '_'.repeat(q.length));
  if (STATES.test(bare) || /\p{Ll}{4,}\. \p{Lu}/u.test(bare.replace(/\b(?:Stat|Supp|Cong|Dist|Univ|Dept|Corp|Bros|Assn)\. /g, ''))) return null;
  if (/Federal Register/.test(bare) && !/Executive Order/.test(bare)) {
    return /“/.test(text) ? quotedEntry(rest) : { authors: null, year: (YEAR.exec(bare) || [null])[0], title: text, published: null };
  }
  const order = /Executive Order (?:No\. )?\d+(?:,? “[^”]+”)?/.exec(text);
  let authors = null;
  let from = 0;
  let end = text.length;
  if (order) {
    authors = ended(text.slice(0, order.index));
    if (authors && /“/.test(authors)) return quotedEntry(rest); // the title first, then the number
    if (authors && authors.split(' ').length > 8) return null;
    from = order.index;
    end = from + order[0].length;
  } else if (!/U\.S\. ?C(?:ode|\.)|C\.? ?F\.? ?R\b|Code of Federal/.test(bare)) {
    const m = /(?:,|_)\s*(?:Public Law|Pub\. ?L\.|\d+(?:st|nd|rd|th) Cong|[Aa]rt(?:\.|icle)|[Aa]mend|§|\d+ (?:U\. ?S\.|S\. ?Ct\.|F\. ?\d?[a-z]*|F\. Supp|Stat\.) |introduced|No\. \d|\()/.exec(bare);
    if (m) end = m.index + (m[0][0] === '_' ? 1 : 0);
    if (/^(?:H\. ?R\.|S\.|[HS]\.[\w. ]*Res\.) ?\d+$/.test(text.slice(0, end))) end = text.length; // "H.R. 1" is another bill in every Congress
  }
  const title = tidy(text.slice(from, end)).replace(/,”$/, '”');
  if (!order && /“/.test(title) && !/^(?:H\. ?R\.|S\.|Subtitle|Title)/.test(title)) return null;
  const published = ended(text.slice(end));
  const inBrackets = /\((?:[^()]*\s)?((?:1[5-9]|20)\d\d)\)/.exec(published || ''); // "141 S. Ct. 1761 (2021)"
  // The section of a code is no year: "7 U.S. Code § 2015(o)".
  const years = title.replace(/§.*?(?=\(\d{4}\)|$)/, ' ').match(new RegExp(YEAR, 'g')) || [];
  return { authors, year: inBrackets ? inBrackets[1] : (YEAR.exec(published || '') || [years.pop() || null])[0], title, published };
}

/** "(New York: Bombardier Books, 2022)" */
const BOOK = /\([^()]*\p{Lu}[^()]*:[^()]*,? ?(?:1[5-9]|20)\d\d\)/u;
/** Does the text name a source at all? */
const cites = (text, links) => links.length > 0 || BOOK.test(text) || LAW.test(text.replace(/“[^”]*”/g, ' ')) || /“[^”]+[,.?!]”|”,/.test(text)
  || (!STATES.test(text) && (YEAR.test(text) || /\bpp?\. ?\d/.test(text)));
/** "Pendley, Sagebrush Rebel.": may be a work given in full before; alone it says too little. */
const mayBeShort = (text) => /^\p{Lu}[\p{L}.'’ -]*, (?:\p{Lu}[\p{L}.'’–-]*:? ?|(?:of|the|on|in|and|for|to|a|an) ){1,12}$/u.test(text.trim());

/** One work out of its printed text, or null when it names none. */
function entryOf(printed, { list = false, numbered = false } = {}) {
  const text = tidy(printed.replace(ITEM, ''));
  const { links, rest: raw } = takeLinks(text);
  const rest = raw.replace(/\s+/g, ' ').trim();
  let body = rest;
  for (let i = 0; i < 3 && LEAD.test(body); i++) body = body.replace(LEAD, '');
  const weak = !list && !cites(body, links);
  if (weak && !mayBeShort(tidy(body).replace(/\.$/, ''))) return null;
  const law = LAW.test(body.replace(/“[^”]*”/g, ' '));
  let parts = null;
  if (list) parts = authorYearEntry(body) || (numbered ? stopsEntry(body) : null) || (/“/.test(body) ? quotedEntry(body) : null);
  else parts = law ? lawEntry(body) : quotedEntry(body);
  if (weak) return { weak, split: false, text: tidy(body), links, kind: 'work' };
  // A sentence or a quotation, not a work.
  if (!list && !law && links.length === 0) {
    if (!parts && !BOOK.test(body) && (STATES.test(body) || /^for (?:example|instance)/i.test(body) || !(YEAR.test(body) || /\bpp?\. ?\d/.test(body)))) return null;
    if (parts && !parts.authors && !parts.year) return null;
  }
  let said = text;
  for (let i = 0; i < 3 && LEAD.test(said); i++) said = said.replace(LEAD, '');
  const shown = tidy(plain(said.replace(/\[([^\][]*)\]\((?:[^\s()]|\([^\s()]*\))*\)/g, ' ').replace(/\s\|(?=\s|$)/g, ' ')).replace(/\((?:last )?accessed\b[^)]*\)/gi, ' '));
  return {
    kind: law ? 'law' : 'work', split: Boolean(parts), authors: null, year: null, title: null, published: null, ...parts,
    text: shown, doi: doiOf(links.map((l) => decodeSafe(l.url)).join(' ')) || doiOf(rest), links,
  };
}
const decodeSafe = (u) => { try { return decodeURI(u); } catch { return u; } };

/* ---------- notes ---------- */

/** A note may cite several works: "A, “X,” 2019; B, “Y,” 2020 (accessed May 1). See also C …". */
function segments(note) {
  const pieces = [];
  let depth = 0;
  note = note.replace(/\bIbid\.,? and (?=\p{Lu})/gu, 'Ibid.; ');
  let from = 0;
  for (let i = 0; i < note.length; i++) {
    const c = note[i];
    if (c === '(' || c === '“') depth++;
    else if (c === ')' || c === '”') depth = Math.max(0, depth - 1);
    const stop = c === '.' && /(?:\)|https?:\/\/\S+|”|\bibid)$/i.test(note.slice(Math.max(0, i - 400), i)) && /^\.\s+["“\p{Lu}\d]/u.test(note.slice(i, i + 4));
    const quoteStop = c === '”' && note[i - 1] === '.' && /^”\s+\p{Lu}/u.test(note.slice(i, i + 4));
    // "…, https://…, and U.S. Department of Defense, …"; "“Title,” last updated …, and “Title,” …".
    const and = c === ',' && depth === 0 ? /^, and (?=(?:\p{Lu}[^“”;]{0,160}, )?“|[\p{Lu}\d§])/u.exec(note.slice(i, i + 200)) : null;
    const another = and && (/https?:\/\/\S+(?: \([^)]*\))?$/.test(note.slice(from, i)) || (/”/.test(note.slice(from, i)) && /^, and (?:\p{Lu}[^“”;]{0,160}, )?“/u.test(note.slice(i, i + 200))));
    if (depth === 0 && ((c === ';' && /\s/.test(note[i + 1] || '')) || stop || quoteStop || another)) {
      pieces.push(note.slice(from, i + (c === ';' || c === ',' ? 0 : 1)));
      from = i + (another ? and[0].length : 1);
    }
  }
  pieces.push(note.slice(from));
  const code = /^\D{0,20}(\d+ (?:U\.S\. ?C(?:ode|\.)|C\.? ?F\.? ?R\.?))/;
  let title = null;
  return pieces.flatMap(withoutProse).map((p) => p.trim()).filter(Boolean).map((p) => {
    title = code.exec(p)?.[1] || (PART.test(p) ? title : null);
    return title && PART.test(p) ? `${title} ${p.replace(/^and /, '')}` : p; // "42 U.S.C. § 8253; § 8255"
  });
}

/** Sentences of the note's own go before the work they lead to: "The index tracks prices. See S&P, “…”". */
function withoutProse(piece) {
  let rest = piece;
  for (;;) {
    const m = /[\p{Ll}\d)”]{2,}[.!?]”?\s+(?=["“\p{Lu}\d])/u.exec(rest);
    if (!m) break;
    const first = rest.slice(0, m.index + m[0].length);
    const own = first.replace(/“[^”]*”/g, ' ');
    const leads = /^see\s/i.test(rest.slice(first.length)) && !/“/.test(first);
    if (/https?:/.test(first) || !(STATES.test(own) || leads) || own.split(/\s+/).length < 6) break;
    rest = rest.slice(first.length);
  }
  const see = /^[^“”]*?[,.] (?=see (?:also |generally )?(?:\p{Lu}|“))/u.exec(rest);
  if (see && STATES.test(see[0]) && !/https?:/.test(see[0])) rest = rest.slice(see[0].length);
  return [rest];
}

const IBID = /\bibid\b|^id\./i;
const PART = /^(?:and )?(?:§|\d+\.\d+\()/;
const NOTE_REF = /\b(?:supra|infra)?,?\s*\bnotes?\s+(\d{1,3})\b/i;
const INSIDE = /\b(?:infra|supra)\b|^(?:see )?chapter \d+/i;

/** Notes stuck to the end of the one before: "… regulation-clinical. 6. U.S. Department of …". */
function unglue(notes, marks) {
  const out = [];
  notes.forEach((note, i) => {
    out.push(note);
    const next = notes[i + 1]?.n;
    let last = note;
    while (last.n !== null && (next ? next > last.n + 1 : marks.has(last.n + 1))) {
      const at = last.text.search(new RegExp(`(?<=[.)”\\w])\\s${last.n + 1}\\. (?=["“\\p{Lu}])`, 'u'));
      if (at < 0) break;
      const rest = { ...last, n: last.n + 1, text: last.text.slice(at).trim() };
      last.text = last.text.slice(0, at);
      out.push(rest);
      last = rest;
    }
  });
  return out;
}

/* ---------- the book ---------- */

/** The passages as paragraphs in reading order, each known to be a note or the book's text. */
function paragraphs(passages) {
  const out = [];
  let notes = false;
  let works = false;
  for (const p of passages) {
    const text = String(p.text || '');
    if (!/^\[Section:/m.test(text)) {
      notes = isNotesHeading(p.heading);
      works = notes && WORKS_HEADING.test(p.heading);
    }
    for (const para of text.split(/\n\s*\n|\n(?=\[Section:)|\n(?=\s*(?:\[?\d{1,3}[.)\]]|[-•*])\s+\S)/)) {
      const section = /^\s*\[Section:\s*([^\]]*)\]\s*/.exec(para);
      if (section) {
        notes = isNotesHeading(section[1]);
        works = notes && WORKS_HEADING.test(section[1]);
      }
      const body = section ? para.slice(section[0].length) : para;
      if (body.trim()) out.push({ text: body, chunkId: p.id, chapter: p.chapter || null, notes, works });
      else if (section) out.push({ text: '', chunkId: p.id, chapter: p.chapter || null, notes, works });
    }
  }
  return out;
}

/** Raised numbers and "[2, 3]" in the text. An exponent is no mark: "10⁸", "x²", "5 m²". */
function marksIn(text) {
  const found = [];
  for (const m of text.matchAll(new RegExp(`[${SUPER}]+(?:[,–-][${SUPER}]+)*`, 'g'))) {
    const before = text.slice(Math.max(0, m.index - 6), m.index);
    const weak = /[⁻⁺]$|(?:^|[^\p{L}])(?:\p{L}|km|cm|mm|ft|mi|kg)$/u.test(before) || (/\d$/.test(before) && !/\b(?:1[5-9]|20)\d\d$/.test(before));
    for (const n of numbersOf([...m[0]].map((c) => (SUPER.includes(c) ? SUPER.indexOf(c) : c)).join(''))) found.push({ n, raised: true, weak });
  }
  for (const m of text.matchAll(/(?<![\p{L}\p{N}\])])\[(\d{1,3}(?:\s*[,–-]\s*\d{1,3})*)(?:,\s*(?:pp?|sec|ch|§|theorem|table)\b[^\]]{0,20})?\](?!\()|(?<=\p{L})\[(\d{1,3}(?:\s*[,–-]\s*\d{1,3})*)\](?!\()/giu)) {
    for (const n of numbersOf(m[1] || m[2])) found.push({ n, raised: false });
  }
  return found;
}
function numbersOf(text) {
  return text.split(',').flatMap((part) => {
    const [a, b] = part.split(/[–-]/).map((x) => parseInt(x, 10));
    return b > a && b - a < 30 ? Array.from({ length: b - a + 1 }, (_, i) => a + i) : [a];
  }).filter((n) => n > 0);
}

const SURNAME = "(?:(?:van|von|der|den|de|del|di|da|la|le|ten|ter|Van|Von|De|Le|La)\\s+)*\\p{Lu}[\\p{L}'’]+(?:-\\p{Lu}[\\p{L}'’]+)*";
const NAMES = `(${SURNAME}(?:,\\s+(?!&|and\\b)${SURNAME})*(?:,?\\s+(?:&|and)\\s+${SURNAME})?(?:,?\\s+et al\\.?)?)`;
const YEARS = '((?:1[5-9]|20)\\d\\d[a-z]?(?:,\\s*(?:1[5-9]|20)\\d\\d[a-z]?)*)';
const IN_BRACKETS = new RegExp(`(?:^|[;,([]\\s*|\\b(?:such as|like|see|see also|e\\.g\\.,|cf\\.|by|from|in|and|after)\\s+)${NAMES},?\\s+${YEARS}(?![\\d-])`, 'gu');
const IN_SENTENCE = new RegExp(`(\\p{Lu}[\\p{L}.'’-]*\\s+)?(?<![\\p{L}*-])${NAMES}(?:['’]s)?\\s+[([]${YEARS}(?=[,;)\\]])`, 'gu');

/** "(Reichle et al., 2003; Kintsch, 1988)" and "Ehri (2008)": who and when. */
function authorYearCites(text) {
  const out = [];
  const add = (printed, years, sure, at, end) => {
    const names = printed.replace(/^\p{Lu}\p{Ll}+(?:ly|er|over),\s+/u, '').replace(/['’]s$/, '');
    if (/^\S+, (?:&|and) /.test(names) || /^\p{Lu}{2,}$/u.test(names)) return; // its first name was not read; "DLT"
    const surnames = names.replace(/,?\s+et al\.?$/, '').split(/,\s+(?:&|and)\s+|,\s+|\s+(?:&|and)\s+/).filter(Boolean);
    if (surnames.some((s) => MONTHS.test(s))) return;
    for (const year of years.split(/,\s*/)) out.push({ names: tidy(names), surnames, year, sure, at, end });
  };
  // Links and emphasis keep their length, so a place here is a place in the text.
  const t = text.replace(/\]\((?:[^\s()]|\([^\s()]*\))*\)/g, (m) => `]${' '.repeat(m.length - 1)}`);
  const clear = t.replace(/[*_]/g, ' ');
  for (const b of clear.matchAll(/[([][^()[\]]*(?:[([][^()[\]]*[)\]][^()[\]]*)*[)\]]/g)) {
    for (const m of b[0].matchAll(IN_BRACKETS)) add(m[1], m[2], true, b.index + m.index, b.index + m.index + m[0].length);
  }
  for (const m of t.matchAll(IN_SENTENCE)) {
    if (out.some((c) => m.index < c.end && c.at < m.index + m[0].length)) continue;
    add(m[2], m[3], /&|\band\b|et al/.test(m[2]) || !m[1], m.index, m.index + m[0].length);
  }
  return out;
}

const surnameOf = (authors) => flat((authors || '').split(/,|\s+(?:&|and)\s+/)[0]).split(' ').filter((w) => w.length > 1).join(' ');

/**
 * @param {Array<{id, text, heading, chapter}>} passages in reading order
 * @returns {Array<{kind, split, authors, year, title, published, text, doi, links, listed, chunkId, cites}>}
 */
function findReferences(passages) {
  const paras = paragraphs(passages);
  const entries = [];
  const byKey = new Map();

  /** The entry this one is, when the book leaves no doubt; else a new one. */
  const place = (e, chunkId, listed = true) => {
    const urls = e.links.map((l) => urlKey(l.url)).filter(Boolean).map((u) => `url ${u}`);
    const title = flat(e.title);
    const number = e.kind === 'law' ? /Public Law (?:No\. ?)?(\d+)\s?[-–—]\s?(\d+)/.exec(e.text) : null;
    const keys = [e.doi && `doi ${e.doi.toLowerCase()}`, ...urls, number && `pl ${number[1]} ${number[2]}`,
      e.split && title && (e.kind === 'law' || title.length >= 25) && `title ${title}`, !e.split && `text ${flat(e.text)}`].filter(Boolean);
    const agrees = (o, key) => {
      if (key.startsWith('text ') || key.startsWith('pl ')) return true;
      if (o.kind !== e.kind && key.startsWith('title ')) return false;
      const other = flat(o.title);
      if (key.startsWith('title ')) return e.kind === 'law' || ((!o.year || !e.year || o.year === e.year) && (!o.authors || !e.authors || surnameOf(o.authors) === surnameOf(e.authors)));
      return !title || !other || title.includes(other) || other.includes(title);
    };
    let one = null;
    for (const key of keys) {
      const o = (byKey.get(key) || []).find((x) => agrees(x, key));
      if (o) { one = o; break; }
    }
    if (!one) {
      one = { ...e, listed, chunkId, cites: [] };
      entries.push(one);
    } else {
      if (!one.split && e.split) for (const k of ['split', 'authors', 'year', 'title', 'published', 'text', 'kind']) one[k] = e[k];
      for (const l of e.links) if (!one.links.some((x) => urlKey(x.url) === urlKey(l.url))) one.links.push(l);
      one.doi ||= e.doi;
    }
    for (const key of keys) {
      const all = byKey.get(key) || [];
      if (!all.includes(one)) byKey.set(key, [...all, one]);
    }
    return one;
  };
  const cite = (entry, at) => {
    if (!entry.cites.some((c) => c.chunkId === at.chunkId)) entry.cites.push({ chunkId: at.chunkId, chapter: at.chapter });
  };

  /* Notes and lists, each with the marks that stand before it. */
  let runs = []; // numbers in the text; a new run where the counting starts again
  let notes = [];
  const close = () => {
    if (notes.length) readNotes(notes, runs);
    if (notes.some((x) => x.n !== null)) runs = [];
    notes = [];
  };
  for (const p of paras) {
    if (!p.notes) {
      close();
      for (const { n, raised, weak } of marksIn(p.text)) {
        let run = runs[runs.length - 1];
        if (weak && run?.[run.length - 1]?.n !== n - 1) continue; // "$300⁵" after note 4 is one, "10⁸" is not
        if (!run || (n === 1 && raised && run.some((m) => m.n > 1))) runs.push(run = []);
        run.push({ n, raised, at: p });
      }
      continue;
    }
    const item = ITEM.exec(p.text);
    if (item) notes.push({ n: item[1] || item[2] ? Number(item[1] || item[2]) : null, bracket: Boolean(item[1]), text: p.text.trim(), at: p, works: p.works });
    else if (p.text.trim() && notes.length && !notes[notes.length - 1].whole) notes[notes.length - 1].text += ` ${p.text.trim()}`;
    else if (p.text.trim() && p.works) notes.push({ n: null, text: p.text.trim(), at: p, works: true, whole: true });
  }
  close();

  function readNotes(all, marks) {
    const groups = [];
    for (const note of all) {
      const g = groups[groups.length - 1];
      const before = g?.[g.length - 1];
      if (!g || (note.n !== null && note.n <= 2 && before.n !== null && note.n <= before.n)) groups.push([note]);
      // A line that happens to begin with a number: "… Vol. 88, No.\n9. (January 13, 2023)".
      else if (note.n !== null && before.n !== null && (note.n <= before.n || note.n > before.n + 5)) before.text += ` ${note.text}`;
      else g.push(note);
    }
    groups.forEach((group, i) => {
      // Several groups of notes and as many runs of marks belong together in order; otherwise it is not known.
      const mine = groups.length === 1 ? marks.flat() : marks.length === groups.length ? marks[i] : [];
      readGroup(group, mine);
    });
  }

  function readGroup(group, marks) {
    const brackets = group.some((x) => x.bracket);
    const mine = marks.filter((m) => !brackets || !m.raised);
    const list = unglue(group, new Set(mine.map((m) => m.n)));
    const worksOf = new Map();
    const later = [];
    let last = null; // for "Ibid."
    for (const note of list) {
      const text = mendUrls(note.text).replace(ITEM, '');
      const found = [];
      const isList = note.works;
      for (const piece of isList ? [text] : segments(text)) {
        if (IBID.test(piece) && !/https?:/.test(piece)) { if (last) found.push(last); continue; }
        const ref = NOTE_REF.exec(piece);
        if (ref && !/https?:|“/.test(piece)) { later.push({ note, n: Number(ref[1]) }); continue; }
        if (!isList && INSIDE.test(piece)) continue;
        const e = entryOf(piece, { list: isList, numbered: note.n !== null });
        if (!e) continue;
        const known = shortForm(e);
        if (e.weak && !known) continue;
        last = known || place(e, note.at.chunkId);
        found.push(last);
      }
      if (note.n !== null) worksOf.set(note.n, [...(worksOf.get(note.n) || []), ...found]);
    }
    for (const { note, n } of later) if (n !== note.n) worksOf.get(note.n)?.push(...(worksOf.get(n) || []));
    for (const m of mine) for (const e of worksOf.get(m.n) || []) cite(e, m.at);
  }

  /** "Goldman, “Cyber Diplomacy.”": the work given in full before. Only when there is one. */
  function shortForm(e) {
    if (e.links.length || e.year || e.kind === 'law') return null;
    const [who, what] = e.split ? [e.authors, e.title] : /^([^,]+), (.+)$/.exec(e.text)?.slice(1) || [];
    if (!who || !what || flat(what).length < 8) return null;
    const words = flat(who);
    const fits = entries.filter((o) => (o.split ? flat(o.title).startsWith(flat(what)) && ` ${flat(o.authors)} `.includes(` ${words} `)
      : o !== e && ` ${flat(o.text)} `.includes(` ${words} `) && flat(o.text).includes(flat(what)) && o.text.length > e.text.length));
    return fits.length === 1 ? fits[0] : null;
  }

  /* "(Baddeley, 2000)". In a book with numbered notes a year in brackets is something else. */
  const numbered = entries.length > 0 && paras.some((p) => p.notes && /^\s*\[?\d/.test(p.text));
  if (!numbered) {
    const listed = [...entries];
    const other = new Map();
    let clear = 0;
    for (const p of paras) {
      if (p.notes) continue;
      for (const [, , url] of p.text.matchAll(/\[([^\][]*)\]\((https?:\/\/(?:[^\s()]|\([^\s()]*\))*)\)/g)) {
        const key = urlKey(cleanUrl(url));
        const e = key && listed.find((x) => x.links.some((l) => urlKey(l.url) === key));
        if (e) cite(e, p);
      }
      for (const c of authorYearCites(p.text)) {
        const first = flat(c.surnames[0]);
        const same = listed.filter((e) => surnameOf(e.authors) === first && (e.year || '').includes(c.year)
          && c.surnames.slice(1).every((s) => ` ${flat(e.authors)} `.includes(` ${flat(s)} `)));
        if (same.length === 1) { cite(same[0], p); continue; }
        if (same.length > 1 || !c.sure) continue;
        if (c.surnames.length > 1 || /et al/.test(c.names)) clear++;
        const link = /\]\((https?:\/\/(?:[^\s()]|\([^\s()]*\))*)\)/.exec(p.text.slice(c.at, c.end + 300));
        const near = link && p.text.slice(c.at, c.at + link.index).length <= c.end - c.at + 2 ? cleanUrl(link[1]) : null;
        const key = `${first} ${c.year}`;
        if (!other.has(key)) other.set(key, []);
        const known = other.get(key).find((o) => o.surnames.length === c.surnames.length || /et al/.test(o.names + c.names));
        const at = { chunkId: p.chunkId, chapter: p.chapter };
        if (known) { known.at.push(at); if (c.surnames.length > known.surnames.length) Object.assign(known, { names: c.names, surnames: c.surnames }); known.url ||= near; }
        else other.get(key).push({ ...c, url: near, at: [at] });
      }
    }
    // Without a list of works, a few names with years are more likely something else.
    if (listed.length > 0 || clear >= 3) {
      for (const o of [...other.values()].flat()) {
        const e = { kind: 'work', split: true, authors: o.names, year: o.year, title: null, published: null, text: `${o.names}, ${o.year}`, doi: o.url ? doiOf(o.url) : null,
          links: o.url ? [{ label: null, url: o.url }] : [], listed: false, chunkId: o.at[0].chunkId, cites: [] };
        o.at.forEach((at) => cite(e, at));
        entries.push(e);
      }
    }
  }

  flats.clear();
  const nameOf = (e) => (e.split ? [e.authors, e.title, e.year].filter(Boolean).join(' ') : e.text).replace(/^(?:the|an?)\s|^["“‘']/i, '');
  const byNumber = (e) => Number(/^\d/.test(nameOf(e))); // "5 U.S. Code § 1201" comes after the names
  return entries.sort((a, b) => byNumber(a) - byNumber(b) || nameOf(a).localeCompare(nameOf(b), 'en', { sensitivity: 'base', numeric: true }));
}

const cache = new Map(); // book id -> { stamp, entries }

/** The sources of a stored book. Kept until its passages change. */
function getReferences(bookId) {
  const db = getDatabase();
  const { n, last } = db.prepare('SELECT COUNT(*) AS n, MAX(updated_at) AS last FROM semantic_chunks WHERE book_id = ?').get(bookId);
  const stamp = `${n}|${last}`;
  const known = cache.get(bookId);
  if (known?.stamp === stamp) return known.entries;
  const entries = n === 0 ? [] : findReferences(db.prepare(`
    SELECT sc.id, sc.text_content AS text, sc.section_heading AS heading, c.title AS chapter FROM semantic_chunks sc
    LEFT JOIN chapters c ON c.id = sc.chapter_id
    WHERE sc.book_id = ? ORDER BY COALESCE(c.number, 0), sc.sequence
  `).all(bookId));
  if (cache.size >= 8) cache.delete(cache.keys().next().value);
  cache.set(bookId, { stamp, entries });
  return entries;
}

module.exports = { getReferences, findReferences };
