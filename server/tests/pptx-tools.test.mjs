import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PiDriver } from '../pi-driver.js';
import { createPresentationTools } from '../lib/pptx/tools.js';

let driver;
let tmpDir;
let workspaceId;
let sessionRef;
let tools;

test.before(async () => {
  tmpDir = await mkdtemp(join(tmpdir(), 'pptx-tools-'));
  driver = new PiDriver({
    agentDir: join(tmpDir, 'agent'),
    catalogPath: join(tmpDir, 'catalog.json'),
    projectsRoot: join(tmpDir, 'projects'),
    chatsRoot: join(tmpDir, 'chats')
  });
  await driver.initialize();
  const ws = await driver.addWorkspace({ title: 'tool-test', path: tmpDir });
  workspaceId = ws.id;

  // Stub a session record so getSessionRecord works without a real agent
  driver.sessions.set('stub-session', {
    sessionId: 'stub-session',
    workspaceId,
    history: [],
    pendingApprovals: new Map(),
    pendingUserInputs: new Map(),
    suggestions: []
  });
  sessionRef = { current: 'stub-session' };
  tools = createPresentationTools({ driver, sessionRef });
});

test.after(async () => {
  await rm(tmpDir, { recursive: true, force: true });
});

function tool(name) {
  const t = tools.find((x) => x.name === name);
  if (!t) throw new Error(`tool not found: ${name}`);
  return t;
}

test('presentation_create_deck and presentation_get_outline', async () => {
  const create = await tool('presentation_create_deck').execute('id1', { title: 'Tooled' });
  assert.ok(create.content[0].text.includes('Created'));

  const outline = await tool('presentation_get_outline').execute('id2', {});
  assert.match(outline.content[0].text, /Outline for 1 slide/);
});

test('presentation_add_slide adds a new slide', async () => {
  const r = await tool('presentation_add_slide').execute('id3', { title: 'Two', body: ['line a', 'line b'] });
  assert.match(r.content[0].text, /Slide added/);
  const outline = await tool('presentation_get_outline').execute('id4', {});
  assert.match(outline.content[0].text, /Outline for 2 slide/);
});

test('presentation_set_text replaces a text element', async () => {
  // Add a slide, find a text element, update it
  await tool('presentation_add_slide').execute('id5', { title: 'For text edit', body: ['a'] });
  const outline = JSON.parse(stripPrefix((await tool('presentation_get_outline').execute('id6', {})).content[0].text));
  const slide = outline.slides[outline.slides.length - 1];
  const elementId = slide.elementIds[0];
  const r = await tool('presentation_set_text').execute('id7', {
    slide_id: slide.slideId,
    element_id: elementId,
    paragraphs: ['Replaced via tool']
  });
  assert.match(r.content[0].text, /Text updated/);
});

test('presentation_save_deck persists', async () => {
  const r = await tool('presentation_save_deck').execute('id8', { relative_path: 'presentations/by-tools.pptx' });
  assert.match(r.content[0].text, /Deck saved/);
});

test('presentation_list_decks lists saved decks', async () => {
  const r = await tool('presentation_list_decks').execute('id9', {});
  assert.match(r.content[0].text, /Found \d+ deck/);
  const json = JSON.parse(stripPrefix(r.content[0].text));
  assert.ok(json.some((p) => p.relativePath === 'presentations/by-tools.pptx'));
});

test('presentation_delete_slide deletes', async () => {
  const outline = JSON.parse(stripPrefix((await tool('presentation_get_outline').execute('id10', {})).content[0].text));
  const target = outline.slides[outline.slides.length - 1];
  const r = await tool('presentation_delete_slide').execute('id11', { slide_id: target.slideId });
  assert.match(r.content[0].text, /Slide deleted/);
});

test('presentation_open_deck reopens a saved file', async () => {
  // Drop the existing active deck so opening sets a fresh one for the same session
  const existing = driver.getActiveDeckForSession('stub-session');
  if (existing) driver.closeDeck(existing);
  const r = await tool('presentation_open_deck').execute('id12', { relative_path: 'presentations/by-tools.pptx' });
  assert.match(r.content[0].text, /Opened deck/);
});

function stripPrefix(text) {
  // Tools return a header line + "\n" + JSON; helper strips the header to leave JSON body
  const idx = text.indexOf('\n');
  return idx >= 0 ? text.slice(idx + 1) : text;
}
