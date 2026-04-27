// Ephemeral status messages. Mount point is #toastRegion in index.html.

import { dom } from './dom.js';

export function showToast(message, tone = 'neutral') {
  const region = dom.toastRegion;
  if (!region) {
    console.warn('[toast] toastRegion not ready:', message);
    return;
  }
  const toast = document.createElement('div');
  toast.className = `toast toast-${tone}`;
  toast.textContent = String(message);
  region.appendChild(toast);

  setTimeout(() => {
    toast.classList.add('fade-out');
    setTimeout(() => toast.remove(), 240);
  }, 2800);
}
