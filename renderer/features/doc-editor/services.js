// Thin wrapper over pi.doc.* — keeps the rest of the doc editor decoupled
// from the IPC layer. Mirrors features/ppt-editor/services.js exactly.

import { pi } from '../../services/ipc.js';

export async function listDocs(workspaceId) {
  const res = await pi.doc.list(workspaceId);
  return res.docs || [];
}

export async function listWorkspaceDocxFiles(workspaceId) {
  const res = await pi.listWorkspaceTree(workspaceId, { limit: 5000 });
  const all = (res && res.files) || [];
  return all
    .filter((f) => /\.docx$/i.test(f.path || f.relativePath || ''))
    .map((f) => f.path || f.relativePath || '');
}

export function createDoc(workspaceId, ownerSessionId, title) {
  return pi.doc.create(workspaceId, ownerSessionId, title);
}

export function openDoc(workspaceId, ownerSessionId, relativePath) {
  return pi.doc.open(workspaceId, ownerSessionId, relativePath);
}

export function closeDoc(docId) {
  return pi.doc.close(docId);
}

export function applyOperation(docId, op) {
  return pi.doc.operation(docId, op);
}

export function saveDoc(docId, relativePath) {
  return pi.doc.save(docId, relativePath);
}

export function getSnapshot(docId) {
  return pi.doc.snapshot(docId);
}

export function getOutline(docId) {
  return pi.doc.outline(docId);
}

export function writeBinary(workspaceId, relativePath, base64) {
  return pi.writeWorkspaceFileBinary(workspaceId, relativePath, base64);
}

export async function fileToBase64(file) {
  const arrayBuffer = await file.arrayBuffer();
  const bytes = new Uint8Array(arrayBuffer);
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

export function slugifyName(input) {
  return String(input || 'document')
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^\w\s.-]/g, '')
    .trim()
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60) || 'document';
}
