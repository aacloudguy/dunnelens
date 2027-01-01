'use strict';
/**
 * A web search names the sources that did not answer: an error, a refusal (403) or no
 * reply in time is not "nothing found". Each comes with the address of its own search page.
 * fetch is stubbed: no network is needed.
 */
const assert = require('node:assert/strict');
const service = require('../services/web/webSearchService');

const realFetch = global.fetch;
const json = (body, status = 200) => new Response(JSON.stringify(body), { status });
const empty = (url) => {
  if (url.includes('wikipedia')) return json({ query: { search: [{ pageid: 1, title: 'Frankenstein', snippet: 'A novel' }] } });
  if (url.includes('openlibrary')) return json({ docs: [] });
  if (url.includes('crossref')) return json({ message: { items: [] } });
  if (url.includes('arxiv')) return new Response('<feed></feed>');
  if (url.includes('datatracker')) return json({ objects: [] });
  if (url.includes('duckduckgo')) return json({});
  return json({ results: [] });
};
const answer = (special) => { global.fetch = async (url) => (special(String(url)) || empty(String(url))); };

(async () => {
  try {
    answer(() => null);
    let r = await service.searchSources('frankenstein');
    assert.deepEqual(r.unanswered, [], 'a source with no hits has answered');
    assert.equal(r.results.length, 1);

    answer((url) => url.includes('openlibrary') && new Response('Just a moment...', { status: 403 }));
    r = await service.searchSources('jekyll & hyde');
    assert.deepEqual(r.unanswered, [{ name: 'Open Library', url: 'https://openlibrary.org/search?q=jekyll%20%26%20hyde' }], 'a refusal is named');
    assert.equal(r.results.length, 1, 'the other sources stay');
    assert.equal((await service.search('frankenstein')).length, 1, 'search() still gives a plain list');

    answer((url) => { if (url.includes('openlibrary')) throw new DOMException('timeout', 'TimeoutError'); return null; });
    r = await service.searchSources('frankenstein', { category: 'books' });
    assert.deepEqual(r.results, []);
    assert.deepEqual(r.unanswered.map((s) => s.name), ['Open Library'], 'no reply in time');

    // Project Gutenberg does not want programs to search it: it is linked, never asked.
    const asked = [];
    answer((url) => { asked.push(url); return null; });
    const gutenberg = [{ name: 'Project Gutenberg', url: 'https://www.gutenberg.org/ebooks/search/?query=frankenstein' }];
    assert.deepEqual((await service.searchSources('frankenstein')).elsewhere, gutenberg);
    assert.deepEqual((await service.searchSources('frankenstein', { category: 'books' })).elsewhere, gutenberg);
    assert.deepEqual((await service.searchSources('frankenstein', { category: 'research' })).elsewhere, []);
    assert.deepEqual((await service.searchSources('https://example.com/a')).elsewhere, [], 'not for a web address');
    assert.ok(asked.length > 0 && !asked.some((url) => /gutenberg|gutendex/.test(url)));

    assert.deepEqual(await service.searchSources(' '), { results: [], unanswered: [], elsewhere: [] });
    console.log('web_search_unanswered_test: passed');
  } finally {
    global.fetch = realFetch;
  }
})().catch((err) => { console.error(err); process.exit(1); });
