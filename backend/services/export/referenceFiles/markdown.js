'use strict';
/** The sources of a book as a Markdown list, in the words of the References card. */
const { escapeText } = require('../lensFiles/markdown');
const { mapText } = require('./common');

const GROUPS = [
  { title: 'Works', is: (e) => e.kind === 'work' && e.listed },
  { title: 'Laws and court cases', is: (e) => e.kind === 'law' },
  { title: 'Cited, not in the book’s list', is: (e) => e.kind === 'work' && !e.listed },
];

const md = (text) => mapText(text, escapeText);
const stop = (text) => (/[.?!…]["”’)]?$/.test(text) ? text : `${text}.`);
const linkOf = (l) => {
  const url = l.url.replace(/[\\<>()\s]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase().padStart(2, '0')}`);
  return l.label ? `[${escapeText(l.label)}](${url})` : `<${url}>`;
};

function line(e) {
  const links = e.links.map(linkOf);
  if (!e.split) return [md(e.text.replace(/,?\s*https?:\/\/\S+/g, '')), ...links].join(' ');
  const who = [e.authors, e.year && (e.kind === 'work' ? `(${e.year})` : e.authors ? `(${e.year})` : null)].filter(Boolean).join(' ');
  const out = [who && stop(md(who)), e.title && `**${md(e.title)}**${/[.?!]$/.test(e.title) ? '' : '.'}`, e.published && stop(md(e.published))];
  // A law's year is printed in its name or its place; only what neither says is added.
  if (e.kind === 'law' && !e.authors && e.year && !`${e.title} ${e.published}`.includes(e.year)) out.push(`(${e.year}).`);
  return [...out.filter(Boolean), ...links].join(' ');
}

function renderMarkdown(bookTitle, all, chosen) {
  const entries = chosen.map((i) => all[i]);
  const out = [`# References: ${md(bookTitle)}`,
    `The sources this book cites, as the book gives them, collected by DunneLens. Nothing was looked up online.${entries.length < all.length ? ` This file has ${entries.length} of ${all.length} references.` : ''}`];
  for (const g of GROUPS) {
    const mine = entries.filter(g.is);
    if (mine.length) out.push(`## ${g.title}`, mine.map((e) => `- ${line(e)}`).join('\n'));
  }
  return `${out.join('\n\n')}\n`;
}

module.exports = { renderMarkdown };
