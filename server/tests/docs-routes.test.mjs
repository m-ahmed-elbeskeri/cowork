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
  tmpDir = await mkdtemp(join(tmpdir(), 'docs-routes-'));
  driver = new PiDriver({
    agentDir: join(tmpDir, 'agent'),
    catalogPath: join(tmpDir, 'catalog.json'),
    projectsRoot: join(tmpDir, 'projects'),
    chatsRoot: join(tmpDir, 'chats')
  });
  await driver.initialize();
  const ws = await driver.addWorkspace({ title: 'docs-routes', path: tmpDir });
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

test('POST /api/docs creates a document', async () => {
  const res = await api('POST', '/api/docs', { workspaceId, ownerSessionId: 'sess-1', title: 'Routes doc' });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.ok(body.docId);
  assert.ok(Array.isArray(body.paragraphs));
  assert.equal(body.dirty, true);
});

test('POST /api/docs rejects missing fields', async () => {
  const res = await api('POST', '/api/docs', { workspaceId });
  assert.equal(res.status, 400);
});

test('POST /api/docs/:docId/operation applies insertParagraph', async () => {
  const create = await api('POST', '/api/docs', { workspaceId, ownerSessionId: 'sess-2', title: 'Op doc' });
  const { docId } = await create.json();
  const op = await api('POST', `/api/docs/${docId}/operation`, {
    op: 'insertParagraph',
    afterParagraphId: null,
    style: 'Heading1',
    text: 'Inserted heading'
  });
  assert.equal(op.status, 200);
  const snap = await api('GET', `/api/docs/${docId}/snapshot`);
  const data = await snap.json();
  assert.ok(data.paragraphs.length >= 2);
  assert.ok(data.paragraphs.some((p) => p.style === 'Heading1'));
});

test('POST /api/docs/:docId/save writes file + upserts catalog', async () => {
  const create = await api('POST', '/api/docs', { workspaceId, ownerSessionId: 'sess-3', title: 'SaveDoc' });
  const { docId } = await create.json();
  const save = await api('POST', `/api/docs/${docId}/save`, { relativePath: 'documents/test.docx' });
  assert.equal(save.status, 200);
  const body = await save.json();
  assert.equal(body.relativePath, 'documents/test.docx');
  assert.ok(body.bytes > 1000);

  const list = await api('GET', `/api/workspaces/${workspaceId}/docs`);
  const docs = (await list.json()).docs;
  assert.ok(docs.some((d) => d.relativePath === 'documents/test.docx'));
});

test('POST /api/docs/open re-opens a saved document', async () => {
  const create = await api('POST', '/api/docs', { workspaceId, ownerSessionId: 'sess-4', title: 'ReopenDoc' });
  const { docId } = await create.json();
  await api('POST', `/api/docs/${docId}/save`, { relativePath: 'documents/reopen.docx' });

  const open = await api('POST', '/api/docs/open', {
    workspaceId, ownerSessionId: 'sess-5', relativePath: 'documents/reopen.docx'
  });
  assert.equal(open.status, 200);
  const body = await open.json();
  assert.ok(body.docId);
  assert.notEqual(body.docId, docId);
});

test('POST /api/docs/open returns 404 for missing file', async () => {
  const res = await api('POST', '/api/docs/open', {
    workspaceId, ownerSessionId: 'sess-6', relativePath: 'documents/missing.docx'
  });
  assert.equal(res.status, 404);
});

test('GET /api/docs/:docId/outline returns paragraph metadata', async () => {
  const create = await api('POST', '/api/docs', { workspaceId, ownerSessionId: 'sess-7', title: 'Outline doc' });
  const { docId } = await create.json();
  await api('POST', `/api/docs/${docId}/operation`, {
    op: 'insertParagraph', style: 'Heading1', text: 'Section A'
  });
  const outline = await api('GET', `/api/docs/${docId}/outline`);
  assert.equal(outline.status, 200);
  const body = await outline.json();
  assert.equal(body.docId, docId);
  assert.ok(body.paragraphs.some((p) => p.style === 'Heading1' && p.text === 'Section A'));
});

test('undo/redo round-trips a setParagraphText', async () => {
  const create = await api('POST', '/api/docs', { workspaceId, ownerSessionId: 'sess-8', title: 'UndoDoc' });
  const { docId, paragraphs } = await create.json();
  const firstId = paragraphs[0].id;

  const op = await api('POST', `/api/docs/${docId}/operation`, {
    op: 'setParagraphText', paragraphId: firstId, runs: [{ text: 'after edit' }]
  });
  assert.equal(op.status, 200);

  const undo = await api('POST', `/api/docs/${docId}/operation`, { op: 'undo' });
  assert.equal(undo.status, 200);
  const after = await api('GET', `/api/docs/${docId}/snapshot`);
  const snap = await after.json();
  // After undo, the paragraph should be back to empty (blank template).
  const p = snap.paragraphs[0];
  const text = (p.runs || []).map((r) => r.text || '').join('');
  assert.equal(text, '');

  const redo = await api('POST', `/api/docs/${docId}/operation`, { op: 'redo' });
  assert.equal(redo.status, 200);
  const after2 = await api('GET', `/api/docs/${docId}/snapshot`);
  const snap2 = await after2.json();
  const text2 = (snap2.paragraphs[0].runs || []).map((r) => r.text || '').join('');
  assert.equal(text2, 'after edit');
});
