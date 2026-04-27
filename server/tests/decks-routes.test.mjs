import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../server.js';
import { PiDriver } from '../pi-driver.js';

let baseUrl;
let httpServer;
let tmpDir;
let driver;
let workspaceId;

test.before(async () => {
  tmpDir = await mkdtemp(join(tmpdir(), 'decks-routes-'));
  driver = new PiDriver({
    agentDir: join(tmpDir, 'agent'),
    catalogPath: join(tmpDir, 'catalog.json'),
    projectsRoot: join(tmpDir, 'projects'),
    chatsRoot: join(tmpDir, 'chats')
  });
  await driver.initialize();
  const ws = await driver.addWorkspace({ title: 'decks-routes', path: tmpDir });
  workspaceId = ws.id;

  const app = createApp(driver);
  await new Promise((resolve, reject) => {
    httpServer = app.listen(0, '127.0.0.1', (err) => err ? reject(err) : resolve());
    httpServer.once('error', reject);
  });
  baseUrl = `http://127.0.0.1:${httpServer.address().port}`;
});

test.after(async () => {
  await new Promise((r) => httpServer.close(r));
  await rm(tmpDir, { recursive: true, force: true });
});

async function api(method, path, body) {
  const opts = { method, headers: { 'Content-Type': 'application/json' } };
  if (body !== undefined) opts.body = JSON.stringify(body);
  const res = await fetch(`${baseUrl}${path}`, opts);
  return res;
}

test('POST /api/decks creates a deck', async () => {
  const res = await api('POST', '/api/decks', { workspaceId, ownerSessionId: 'sess-1', title: 'Routes deck' });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.ok(body.deckId);
  assert.ok(Array.isArray(body.slides));
  assert.equal(body.dirty, true);
});

test('POST /api/decks rejects missing fields', async () => {
  const res = await api('POST', '/api/decks', { workspaceId });
  assert.equal(res.status, 400);
});

test('POST /api/decks/:deckId/operation applies addSlide', async () => {
  const create = await api('POST', '/api/decks', { workspaceId, ownerSessionId: 'sess-2', title: 'Op deck' });
  const { deckId } = await create.json();
  const op = await api('POST', `/api/decks/${deckId}/operation`, {
    op: 'addSlide', title: 'Inserted', body: ['line']
  });
  assert.equal(op.status, 200);
  const snap = await api('GET', `/api/decks/${deckId}/snapshot`);
  const data = await snap.json();
  assert.equal(data.slides.length, 2);
});

test('POST /api/decks/:deckId/save writes file + upserts catalog', async () => {
  const create = await api('POST', '/api/decks', { workspaceId, ownerSessionId: 'sess-3', title: 'Save Deck' });
  const { deckId } = await create.json();
  const save = await api('POST', `/api/decks/${deckId}/save`, { relativePath: 'presentations/test.pptx' });
  assert.equal(save.status, 200);
  const body = await save.json();
  assert.equal(body.relativePath, 'presentations/test.pptx');
  assert.ok(body.bytes > 1000);

  const list = await api('GET', `/api/workspaces/${workspaceId}/decks`);
  const decks = (await list.json()).decks;
  assert.ok(decks.some((d) => d.relativePath === 'presentations/test.pptx'));
});

test('POST /api/decks/open re-opens a saved deck', async () => {
  const create = await api('POST', '/api/decks', { workspaceId, ownerSessionId: 'sess-4', title: 'ReopenDeck' });
  const { deckId } = await create.json();
  await api('POST', `/api/decks/${deckId}/save`, { relativePath: 'presentations/reopen.pptx' });

  const open = await api('POST', '/api/decks/open', {
    workspaceId, ownerSessionId: 'sess-5', relativePath: 'presentations/reopen.pptx'
  });
  assert.equal(open.status, 200);
  const body = await open.json();
  assert.ok(body.deckId);
  assert.ok(body.deckId !== deckId);
});

test('POST /api/decks/open rejects path traversal', async () => {
  const res = await api('POST', '/api/decks/open', {
    workspaceId, ownerSessionId: 'sess-x', relativePath: '../../escape.pptx'
  });
  assert.ok(res.status >= 400);
});

test('DELETE /api/decks/:deckId closes the deck', async () => {
  const create = await api('POST', '/api/decks', { workspaceId, ownerSessionId: 'sess-6', title: 'Bye' });
  const { deckId } = await create.json();
  const del = await api('DELETE', `/api/decks/${deckId}`);
  assert.equal(del.status, 200);
  // Subsequent ops should 4xx
  const op = await api('POST', `/api/decks/${deckId}/operation`, { op: 'addSlide' });
  assert.ok(op.status >= 400);
});

test('GET /api/decks/:deckId/outline returns slide list', async () => {
  const create = await api('POST', '/api/decks', { workspaceId, ownerSessionId: 'sess-7', title: 'Outline' });
  const { deckId } = await create.json();
  await api('POST', `/api/decks/${deckId}/operation`, { op: 'addSlide', title: 'Two' });
  const r = await api('GET', `/api/decks/${deckId}/outline`);
  assert.equal(r.status, 200);
  const out = await r.json();
  assert.equal(out.slides.length, 2);
});

test('GET /api/workspaces/:id/decks returns presentations', async () => {
  const r = await api('GET', `/api/workspaces/${workspaceId}/decks`);
  assert.equal(r.status, 200);
  const body = await r.json();
  assert.ok(Array.isArray(body.decks));
});

test('undo / redo restore prior deck state through the HTTP route', async () => {
  const create = await api('POST', '/api/decks', { workspaceId, ownerSessionId: 'sess-undo', title: 'Undo' });
  const { deckId } = await create.json();

  // addSlide; then delete it; undo brings it back; redo deletes it again.
  await api('POST', `/api/decks/${deckId}/operation`, { op: 'addSlide', title: 'Two', body: [] });
  let snap = await (await api('GET', `/api/decks/${deckId}/snapshot`)).json();
  assert.equal(snap.slides.length, 2);
  assert.equal(snap.undoDepth, 1);

  const targetSlideId = snap.slides[1].slideId;
  await api('POST', `/api/decks/${deckId}/operation`, { op: 'deleteSlide', slideId: targetSlideId });
  snap = await (await api('GET', `/api/decks/${deckId}/snapshot`)).json();
  assert.equal(snap.slides.length, 1);
  assert.equal(snap.undoDepth, 2);

  // Undo: slide comes back
  const u1 = await api('POST', `/api/decks/${deckId}/operation`, { op: 'undo' });
  assert.equal(u1.status, 200);
  snap = await (await api('GET', `/api/decks/${deckId}/snapshot`)).json();
  assert.equal(snap.slides.length, 2);
  assert.equal(snap.undoDepth, 1);
  assert.equal(snap.redoDepth, 1);

  // Redo: slide goes away again
  const r1 = await api('POST', `/api/decks/${deckId}/operation`, { op: 'redo' });
  assert.equal(r1.status, 200);
  snap = await (await api('GET', `/api/decks/${deckId}/snapshot`)).json();
  assert.equal(snap.slides.length, 1);
  assert.equal(snap.undoDepth, 2);
  assert.equal(snap.redoDepth, 0);
});

test('undo with empty stack returns 4xx', async () => {
  const create = await api('POST', '/api/decks', { workspaceId, ownerSessionId: 'sess-empty-undo', title: 'X' });
  const { deckId } = await create.json();
  const res = await api('POST', `/api/decks/${deckId}/operation`, { op: 'undo' });
  assert.ok(res.status >= 400);
});

test('a fresh edit clears the redo stack', async () => {
  const create = await api('POST', '/api/decks', { workspaceId, ownerSessionId: 'sess-redo-clear', title: 'X' });
  const { deckId } = await create.json();
  await api('POST', `/api/decks/${deckId}/operation`, { op: 'addSlide', title: 'A', body: [] });
  await api('POST', `/api/decks/${deckId}/operation`, { op: 'addSlide', title: 'B', body: [] });
  await api('POST', `/api/decks/${deckId}/operation`, { op: 'undo' });
  let snap = await (await api('GET', `/api/decks/${deckId}/snapshot`)).json();
  assert.equal(snap.redoDepth, 1);
  // A new edit drops the redo
  await api('POST', `/api/decks/${deckId}/operation`, { op: 'addSlide', title: 'C', body: [] });
  snap = await (await api('GET', `/api/decks/${deckId}/snapshot`)).json();
  assert.equal(snap.redoDepth, 0);
});
