'use strict';
/**
 * Web pages and e-book pages that are built to hurt (utils/htmlDepth.js) and addresses that hide a
 * private one (services/web/webFetcher.js). No network.
 */
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { assertShallow, MAX_DEPTH } = require('../utils/htmlDepth');
const { loadPage } = require('../services/ingestion/parsers/htmlBlocks');
const webExtractor = require('../services/web/webExtractor');
const { isRestrictedHost } = require('../services/web/webFetcher');

const nested = (open, close, n) => `<html><body>${open.repeat(n)}<p>text</p>${close.repeat(n)}</body></html>`;
const refused = { code: 'HTML_TOO_DEEP' };

test('deeply nested pages are refused at once, whatever the tags', () => {
  const t0 = Date.now();
  for (const html of [
    nested('<div>', '</div>', 100_000),
    nested('<div></span>', '</div>', 100_000), // a stray end tag does not hide the depth
    nested('<span><div></span>', '', 100_000), // nor one that can't close across a block
    nested('<div/>', '', 100_000), // in HTML this is a start tag
    nested('<span/>', '', 100_000),
    nested('<p><font size="1">', '', 100_000),
    nested('<DIV a="b">', '</DIV>', 100_000),
  ]) assert.throws(() => assertShallow(html), refused, html.slice(12, 50));
  assert.ok(Date.now() - t0 < 1500, `took ${Date.now() - t0} ms`);
});

test('ordinary pages pass, sloppy ones too', () => {
  for (const html of [
    nested('<div>', '</div>', 200),
    '<ul>' + '<li>one<br>two'.repeat(5000) + '</ul>',
    '<table>' + '<tr><td>a<td>b'.repeat(5000) + '</table>',
    '<p>one'.repeat(5000),
    '<div><span>never closed</div>'.repeat(5000),
    '<svg>' + '<path d="M0 0"/>'.repeat(5000) + '</svg>',
    `<script>const s = "${'<div>'.repeat(5000)}";</script><p>x</p>`,
    `<!-- ${'<div>'.repeat(5000)} --><p>x</p>`,
    '<img src="a.png">'.repeat(5000),
    'a < b and c <', '<', '<div', '',
  ]) assert.doesNotThrow(() => assertShallow(html), html.slice(0, 40));
  assert.doesNotThrow(() => assertShallow('<a id="x"/>'.repeat(5000), { selfClosing: true }), 'XHTML');
  assert.ok(MAX_DEPTH >= 300);
});

test('both importers use it', () => {
  assert.throws(() => loadPage(nested('<div>', '</div>', 20_000)), refused);
  const extract = webExtractor.extract || webExtractor.extractContent;
  assert.throws(() => extract.call(webExtractor, nested('<div>', '</div>', 20_000), 'https://example.com/'), refused);
});

test('an IPv6 address that carries a private IPv4 address is private', () => {
  for (const h of [
    '64:ff9b::7f00:1', '64:ff9b::10.0.0.1', '[64:ff9b::c0a8:101]', '64:ff9b:1::a00:1', // NAT64
    '2002:7f00:1::', '2002:c0a8:0101::1', // 6to4
    '::7f00:1', '::127.0.0.1', '0:0:0:0:0:ffff:7f00:1', // IPv4-compatible and written-out mapped
    'ff02::1', 'fec0::1', 'fd00::1', 'fe80::1', '::1', '::',
  ]) assert.equal(isRestrictedHost(h), true, h);
  for (const h of ['64:ff9b::808:808', '2002:808:808::1', '2606:4700::6810:84e5', '::ffff:8.8.8.8', 'example.com']) assert.equal(isRestrictedHost(h), false, h);
});
