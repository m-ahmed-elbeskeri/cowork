// Pinned messages zone — persists per-session in localStorage.

import { state } from '../../state/store.js';
import { dom } from '../../ui/dom.js';
import { loadJson, saveJson } from '../../lib/storage.js';
import { escapeHtml } from '../../lib/format.js';
import { extractText } from '../../lib/markdown.js';
import { inferMessageRole } from '../../state/helpers.js';

function pinnedKey() {
  return `cowork.pinned.${state.activeSessionId}`;
}

export function loadPinnedMessages() {
  state.pinnedMessages = loadJson(pinnedKey(), []);
}

export function savePinnedMessages() {
  saveJson(pinnedKey(), state.pinnedMessages);
}

export function pinMessage(index) {
  if (!state.activeSessionId) return;
  const message = state.transcript?.[index];
  if (!message) return;
  const role = inferMessageRole(message);
  const text = extractText(message) || (typeof message.content === 'string' ? message.content : JSON.stringify(message.content));
  state.pinnedMessages.push({ sessionId: state.activeSessionId, index, text: String(text || ''), role });
  savePinnedMessages();
  renderPinnedZone();
}

export function unpinMessage(index) {
  state.pinnedMessages = state.pinnedMessages.filter((p) => p.index !== index);
  savePinnedMessages();
  renderPinnedZone();
}

export function isMessagePinned(index) {
  return state.pinnedMessages.some((p) => p.index === index);
}

// Callers need to re-render messages after unpinning — they pass the callback in.
let onUnpinCallback = () => {};
export function onUnpin(fn) { onUnpinCallback = fn; }

export function renderPinnedZone() {
  if (!dom.pinnedZone) return;
  if (!state.pinnedMessages.length) {
    dom.pinnedZone.classList.add('hidden');
    dom.pinnedZone.innerHTML = '';
    return;
  }
  dom.pinnedZone.classList.remove('hidden');
  dom.pinnedZone.innerHTML = state.pinnedMessages.map((pin) => {
    const textDisplay = pin.text.length > 100 ? pin.text.slice(0, 97) + '…' : pin.text;
    return `
      <div class="pinned-item" data-pinned-index="${pin.index}">
        <span class="pinned-item-label">${escapeHtml(pin.role)}</span>
        <span class="pinned-item-text">${escapeHtml(textDisplay)}</span>
        <button class="pinned-unpin" type="button" data-unpin-index="${pin.index}" title="Unpin">×</button>
      </div>
    `;
  }).join('');

  dom.pinnedZone.querySelectorAll('.pinned-item').forEach((el) => {
    el.addEventListener('click', (e) => {
      const unpinBtn = e.target.closest('.pinned-unpin');
      if (unpinBtn) {
        const idx = Number(unpinBtn.dataset.unpinIndex);
        unpinMessage(idx);
        onUnpinCallback();
        return;
      }
      const idx = Number(el.dataset.pinnedIndex);
      scrollToMessage(idx);
    });
  });
}

function scrollToMessage(index) {
  const target = dom.messagesContainer?.querySelector(`[data-message-index="${index}"]`);
  if (!target) return;
  target.scrollIntoView({ behavior: 'smooth', block: 'center' });
  target.classList.add('message-flash');
  setTimeout(() => target.classList.remove('message-flash'), 900);
}
