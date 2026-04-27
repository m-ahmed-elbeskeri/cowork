// Manifest XML structural tests. Office's host validator is strict —
// missing tags, invalid GUIDs, or wrong host enums all silently break
// sideload. We use @xmldom/xmldom (already a server dep) so the tests
// run without any browser-only DOMParser stub.

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import { DOMParser } from '@xmldom/xmldom';

const __dirname = dirname(fileURLToPath(import.meta.url));
// Resolves server/tests -> server -> repo root -> office-addin/manifest.xml.
// (Test sits under server/tests/ so it can resolve @xmldom/xmldom from the
// server's node_modules — that's why the .. count is one deeper than the
// other office-bridge tests.)
const MANIFEST_PATH = resolve(__dirname, '..', '..', 'office-addin', 'manifest.xml');

let manifestXml = '';
let manifestDoc = null;

// `test.before` runs once before any test in the file, which guarantees
// `manifestDoc` is populated regardless of how the runner schedules the
// individual test() bodies. Using a top-level test for the parse step
// would race the sibling tests (node's runner does not guarantee
// declaration order).
test.before(async () => {
  manifestXml = await readFile(MANIFEST_PATH, 'utf8');

  // @xmldom/xmldom@0.9 dropped the `errorHandler` constructor option in
  // favour of `onError`. We treat warnings as info, hard-fail on errors
  // and fatals so a malformed manifest doesn't slip through.
  const parser = new DOMParser({
    locator: true,
    onError: (level, msg) => {
      if (level === 'warning') return;
      throw new Error(`xml ${level}: ${msg}`);
    }
  });
  manifestDoc = parser.parseFromString(manifestXml, 'text/xml');
});

test('manifest.xml exists, parses without error, and is an OfficeApp', () => {
  assert.ok(manifestXml.length > 100, 'manifest.xml should be non-trivial');
  assert.ok(manifestDoc, 'manifestDoc populated by test.before');
  assert.ok(manifestDoc.documentElement, 'document element resolved');
  assert.equal(manifestDoc.documentElement.tagName, 'OfficeApp');
});

test('manifest declares xsi:type="TaskPaneApp"', () => {
  const root = manifestDoc.documentElement;
  // xmldom returns the namespaced attribute via getAttribute when the prefix
  // is declared on the root, which it is here.
  assert.equal(root.getAttribute('xsi:type'), 'TaskPaneApp');
});

test('manifest Id is a valid lowercase UUID', () => {
  const idEl = manifestDoc.getElementsByTagName('Id')[0];
  assert.ok(idEl, 'Id element present');
  const id = idEl.textContent.trim();
  assert.match(id, /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
  assert.equal(id, id.toLowerCase(), 'Office requires the GUID lowercase');
});

test('manifest targets BOTH Document and Presentation hosts', () => {
  const hosts = Array.from(manifestDoc.getElementsByTagName('Host'))
    .map((h) => h.getAttribute('Name'))
    .filter(Boolean);
  // Filter out the VersionOverrides nested Host elements (they have xsi:type)
  // by deduplicating; the base Hosts/Host carry only Name attributes.
  const set = new Set(hosts);
  assert.ok(set.has('Document'), 'must include Document (Word)');
  assert.ok(set.has('Presentation'), 'must include Presentation (PowerPoint)');
});

test('manifest Permissions is ReadWriteDocument', () => {
  const p = manifestDoc.getElementsByTagName('Permissions')[0];
  assert.ok(p, 'Permissions element present');
  assert.equal(p.textContent.trim(), 'ReadWriteDocument');
});

test('manifest SourceLocation points at the cowork backend taskpane URL', () => {
  // DefaultSettings/SourceLocation drives the legacy host fallback.
  const settings = manifestDoc.getElementsByTagName('DefaultSettings')[0];
  assert.ok(settings, 'DefaultSettings element present');
  const src = settings.getElementsByTagName('SourceLocation')[0];
  assert.ok(src, 'SourceLocation element present');
  const url = src.getAttribute('DefaultValue');
  assert.match(url, /^https?:\/\/[^/]+\/office-addin\/taskpane\.html$/,
    `SourceLocation should reference the cowork taskpane URL, got: ${url}`);
});

test('every manifest URL uses http(s) and resolves under /office-addin/', () => {
  // Walk every attribute called DefaultValue that looks like a URL.
  const all = manifestDoc.getElementsByTagName('*');
  const urls = [];
  for (let i = 0; i < all.length; i++) {
    const el = all.item(i);
    const v = el.getAttribute && el.getAttribute('DefaultValue');
    if (v && /^https?:\/\//.test(v)) urls.push(v);
  }
  assert.ok(urls.length >= 4, `expected several URLs in manifest, got ${urls.length}`);
  // All add-in-served URLs share the /office-addin/ prefix; the support
  // URL is the only allowed exception (points at the github repo).
  for (const u of urls) {
    assert.ok(
      /\/office-addin\//.test(u) || /github\.com/.test(u),
      `unexpected URL in manifest: ${u}`
    );
  }
});

test('manifest AppDomains include localhost:3001 and its https variant', () => {
  const domains = Array.from(manifestDoc.getElementsByTagName('AppDomain'))
    .map((d) => d.textContent.trim());
  assert.ok(domains.includes('http://localhost:3001'));
  assert.ok(domains.includes('https://localhost:3001'));
});

test('VersionOverrides contains a ribbon button per host', () => {
  // Both the Word and PowerPoint extension points should declare a Cowork
  // ShowTaskpane control.
  const buttons = Array.from(manifestDoc.getElementsByTagName('Control'))
    .filter((c) => c.getAttribute('xsi:type') === 'Button');
  assert.ok(buttons.length >= 2, `expected at least 2 ribbon buttons, got ${buttons.length}`);
  const ids = buttons.map((b) => b.getAttribute('id'));
  assert.ok(ids.includes('Cowork.OpenSidebar.Word'), `Word button id missing — got ${JSON.stringify(ids)}`);
  assert.ok(ids.includes('Cowork.OpenSidebar.PowerPoint'), `PowerPoint button id missing — got ${JSON.stringify(ids)}`);
});

test('every Resources/bt:Image is referenced from at least one button Icon', () => {
  // Sanity check that we don't ship orphaned image resources that would
  // otherwise inflate the manifest without serving anything.
  //
  // Both the declarations and the references use the prefixed `bt:Image`
  // tag — declarations carry an `id`, references inside <Icon> carry a
  // `resource` attribute. Distinguish by which attribute is present.
  const resourceImages = [];
  const referencedImages = new Set();
  for (const img of Array.from(manifestDoc.getElementsByTagName('bt:Image'))) {
    const id = img.getAttribute('id');
    const ref = img.getAttribute('resource');
    if (id) resourceImages.push(id);
    if (ref) referencedImages.add(ref);
  }
  assert.ok(resourceImages.length > 0, 'expected at least one bt:Image resource declaration');
  assert.ok(referencedImages.size > 0, 'expected at least one bt:Image resource reference');
  for (const id of resourceImages) {
    assert.ok(referencedImages.has(id), `resource image "${id}" declared but never referenced`);
  }
});
