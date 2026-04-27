// Thin wrapper over pi.deck.* — keeps the rest of the editor decoupled from
// the IPC layer. Errors propagate (callers handle).
//
// The Electron preload exposes the bridge as window.pi (see preload.js
// `contextBridge.exposeInMainWorld('pi', api)`). The shared services/ipc.js
// is the canonical accessor — it handles the "not running in Electron"
// fallback the rest of the codebase relies on.

import { pi } from '../../services/ipc.js';

export async function listDecks(workspaceId) {
  const res = await pi.deck.list(workspaceId);
  return res.decks || [];
}

export async function listWorkspacePptxFiles(workspaceId) {
  const res = await pi.listWorkspaceTree(workspaceId, { limit: 5000 });
  const all = (res && res.files) || [];
  return all
    .filter((f) => /\.pptx$/i.test(f.path || f.relativePath || ''))
    .map((f) => f.path || f.relativePath || '');
}

export function createDeck(workspaceId, ownerSessionId, title) {
  return pi.deck.create(workspaceId, ownerSessionId, title);
}

export function openDeck(workspaceId, ownerSessionId, relativePath) {
  return pi.deck.open(workspaceId, ownerSessionId, relativePath);
}

export function closeDeck(deckId) {
  return pi.deck.close(deckId);
}

export function applyOperation(deckId, op) {
  return pi.deck.operation(deckId, op);
}

export function saveDeck(deckId, relativePath) {
  return pi.deck.save(deckId, relativePath);
}

export function uploadMedia(deckId, base64, mime, originalName) {
  return pi.deck.media(deckId, base64, mime, originalName);
}

export function getSnapshot(deckId) {
  return pi.deck.snapshot(deckId);
}

export function getOutline(deckId) {
  return pi.deck.outline(deckId);
}

export function writeBinary(workspaceId, relativePath, base64) {
  return pi.writeWorkspaceFileBinary(workspaceId, relativePath, base64);
}

export function readBinary(workspaceId, relativePath) {
  return pi.readWorkspaceFileBinary(workspaceId, relativePath);
}

// Convert a File (from <input type="file">) into base64 for the binary endpoints.
export async function fileToBase64(file) {
  const arrayBuffer = await file.arrayBuffer();
  const bytes = new Uint8Array(arrayBuffer);
  // Chunked btoa to avoid blowing the call stack on large files.
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

export function slugifyName(input) {
  return String(input || 'deck')
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^\w\s.-]/g, '')
    .trim()
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60) || 'deck';
}
