import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PiDriver } from '../pi-driver.js';

let driver;
let tmpDir;
let workspaceId;

test.before(async () => {
  tmpDir = await mkdtemp(join(tmpdir(), 'pptx-conc-'));
  driver = new PiDriver({
    agentDir: join(tmpDir, 'agent'),
    catalogPath: join(tmpDir, 'catalog.json'),
    projectsRoot: join(tmpDir, 'projects'),
    chatsRoot: join(tmpDir, 'chats')
  });
  await driver.initialize();
  const ws = await driver.addWorkspace({
    title: 'concurrency-test',
    path: tmpDir
  });
  workspaceId = ws.id;
});

test.after(async () => {
  await rm(tmpDir, { recursive: true, force: true });
});

test('per-deck mutex serialises concurrent applyDeckOperation calls', async () => {
  const deck = await driver.createDeck({ workspaceId, ownerSessionId: 'fake-session', title: 'Race deck' });
  const N = 8;
  const promises = [];
  for (let i = 0; i < N; i++) {
    promises.push(driver.applyDeckOperation(deck.deckId, {
      op: 'addSlide', position: -1, title: `slide ${i}`, body: []
    }));
  }
  const results = await Promise.all(promises);
  assert.equal(results.length, N);

  // All slides should now be present
  const snapshot = await driver.getDeckSnapshot(deck.deckId);
  // 1 initial blank + N appended
  assert.equal(snapshot.slides.length, 1 + N);

  driver.closeDeck(deck.deckId);
});

test('per-deck mutex preserves submission order in the result', async () => {
  const deck = await driver.createDeck({ workspaceId, ownerSessionId: 'fake-session-2', title: 'Order deck' });

  const calls = [];
  for (let i = 0; i < 5; i++) {
    calls.push(driver.applyDeckOperation(deck.deckId, {
      op: 'addSlide', position: -1, title: `T${i}`, body: []
    }));
  }
  const results = await Promise.all(calls);
  // Each result has a slideId; the slide indices in the deck should reflect
  // submission order even when applied concurrently.
  const snapshot = await driver.getDeckSnapshot(deck.deckId);
  // Slide 0 = original blank; slides 1..5 = T0..T4
  for (let i = 0; i < 5; i++) {
    const view = snapshot.slides[1 + i].view;
    const text = view.elements.map((e) => (e.text && e.text.runs.map((r) => r.text).join('')) || '').join(' ');
    assert.match(text, new RegExp(`T${i}\\b`));
  }

  driver.closeDeck(deck.deckId);
});
