// Minimal open/close helpers for the `.modal-overlay.hidden` pattern used by
// the tools, skills, and project modals. Features pass the overlay element in
// and get back stable open/close functions.

export function openOverlay(el) {
  if (!el) return;
  el.classList.remove('hidden');
}

export function closeOverlay(el) {
  if (!el) return;
  el.classList.add('hidden');
}

export function toggleOverlay(el) {
  if (!el) return false;
  if (el.classList.contains('hidden')) {
    el.classList.remove('hidden');
    return true;
  }
  el.classList.add('hidden');
  return false;
}

// Bind common "click the backdrop or Escape to close" behavior.
export function bindOverlayDismiss(el, onClose) {
  if (!el) return;
  el.addEventListener('mousedown', (event) => {
    if (event.target === el) onClose();
  });
}
