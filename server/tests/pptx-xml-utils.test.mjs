import test from 'node:test';
import assert from 'node:assert/strict';
import {
  parseXml,
  serializeXml,
  findFirst,
  findAll,
  getAttr,
  setAttr,
  removeAttr,
  getText,
  setText,
  createElement
} from '../lib/pptx/xml-utils.js';

test('parseXml + serializeXml: simple roundtrip', () => {
  const src = '<root><child a="1">hi</child></root>';
  const doc = parseXml(src);
  const out = serializeXml(doc, { declaration: false });
  assert.equal(out, '<root><child a="1">hi</child></root>');
});

test('serializeXml uses self-closing for empty elements', () => {
  const doc = parseXml('<root><a/></root>');
  const out = serializeXml(doc, { declaration: false });
  assert.equal(out, '<root><a/></root>');
});

test('serializeXml escapes &, <, > in text', () => {
  const doc = parseXml('<root><t>a &amp; b &lt; c &gt; d</t></root>');
  const out = serializeXml(doc, { declaration: false });
  assert.equal(out, '<root><t>a &amp; b &lt; c &gt; d</t></root>');
});

test('serializeXml escapes & and < and " in attributes', () => {
  const doc = parseXml('<root x="a&amp;b&lt;c"/>');
  const out = serializeXml(doc, { declaration: false });
  assert.match(out, /x="a&amp;b&lt;c"/);
});

test('serializeXml adds xml:space=preserve for *:t with leading/trailing whitespace', () => {
  const doc = parseXml('<a:t xmlns:a="urn:a">  hello  </a:t>');
  const out = serializeXml(doc, { declaration: false });
  assert.match(out, /xml:space="preserve"/);
});

test('serializeXml does NOT add xml:space when *:t has none', () => {
  const doc = parseXml('<a:t xmlns:a="urn:a">hello</a:t>');
  const out = serializeXml(doc, { declaration: false });
  assert.ok(!out.includes('xml:space'));
});

test('findFirst by localName matches regardless of prefix', () => {
  const doc = parseXml('<r xmlns:a="urn:a"><a:foo>x</a:foo></r>');
  const node = findFirst(doc.documentElement, 'foo');
  assert.ok(node);
  assert.equal(node.tagName, 'a:foo');
});

test('findAll returns all matching descendants by path', () => {
  const doc = parseXml('<r><x><y>1</y><y>2</y></x></r>');
  const ys = findAll(doc.documentElement, 'x/y');
  assert.equal(ys.length, 2);
});

test('findFirst returns null when no match', () => {
  const doc = parseXml('<r><x/></r>');
  assert.equal(findFirst(doc.documentElement, 'y'), null);
});

test('getAttr/setAttr/removeAttr', () => {
  const doc = parseXml('<r><n a="1" b="2"/></r>');
  const n = findFirst(doc.documentElement, 'n');
  assert.equal(getAttr(n, 'a'), '1');
  setAttr(n, 'a', 'X');
  assert.equal(getAttr(n, 'a'), 'X');
  removeAttr(n, 'b');
  assert.equal(getAttr(n, 'b'), null);
});

test('getText / setText (replaces children)', () => {
  const doc = parseXml('<r><n>old<inner/></n></r>');
  const n = findFirst(doc.documentElement, 'n');
  assert.equal(getText(n), 'old');
  setText(n, 'new');
  assert.equal(getText(n), 'new');
});

test('createElement attaches attributes', () => {
  const doc = parseXml('<r/>');
  const el = createElement(doc, 'a:foo', { x: '1', y: '2' });
  assert.equal(el.tagName, 'a:foo');
  assert.equal(getAttr(el, 'x'), '1');
});
