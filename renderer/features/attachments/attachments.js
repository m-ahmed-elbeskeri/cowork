// Composer attachments — image previews + text-file passthrough.

import { state } from '../../state/store.js';
import { dom } from '../../ui/dom.js';
import { escapeHtml } from '../../lib/format.js';

export function handleAttachmentFiles(files) {
  if (!files || !files.length) return;
  Array.from(files).forEach((file) => {
    const id = `att_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    const isText = !file.type.startsWith('image/');
    const reader = new FileReader();
    reader.onload = (e) => {
      const dataUrl = e.target.result;
      state.attachments.push({
        id,
        name: file.name,
        type: file.type,
        dataUrl,
        size: file.size,
        textContent: isText
          ? (dataUrl.split(',')[1] ? atob(dataUrl.split(',')[1]) : null)
          : null
      });
      renderAttachmentStrip();
    };
    reader.readAsDataURL(file);
  });
}

export function renderAttachmentStrip() {
  if (!dom.attachmentStrip) return;
  if (!state.attachments.length) {
    dom.attachmentStrip.classList.add('hidden');
    dom.attachmentStrip.innerHTML = '';
    return;
  }
  dom.attachmentStrip.classList.remove('hidden');
  dom.attachmentStrip.innerHTML = state.attachments.map((att) => {
    const nameDisplay = att.name.length > 18 ? att.name.slice(0, 15) + '…' : att.name;
    const thumb = att.type.startsWith('image/')
      ? `<img src="${escapeHtml(att.dataUrl)}" alt="">`
      : `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" width="16" height="16"><path d="M21.44 11.05l-9.19 9.19a6 6 0 0 1-8.49-8.49l9.19-9.19a4 4 0 0 1 5.66 5.66l-9.2 9.19a2 2 0 0 1-2.83-2.83l8.49-8.48"/></svg>`;
    return `<div class="attachment-chip" data-att-id="${escapeHtml(att.id)}">${thumb}<span class="attachment-chip-name">${escapeHtml(nameDisplay)}</span><button class="att-remove" data-att-id="${escapeHtml(att.id)}" type="button">×</button></div>`;
  }).join('');
}
