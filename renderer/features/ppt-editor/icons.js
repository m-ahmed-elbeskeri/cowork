// Centralised SVG icon registry for the presentation editor.
//
// Every icon is a self-contained <svg> string sized 1em-tall so it inherits
// the surrounding font-size. Stroke colour follows currentColor. We use
// outline (stroke-only) icons rather than filled glyphs to match the rest
// of the host app's icon language (composer-icon-btn, header sticky menu, …).
//
// Adding a new icon: register it here, never inline an <svg> elsewhere — the
// rest of the editor reaches into this module so a future re-skin (or a
// switch to a real icon font) is a single-file change.

const NS = 'http://www.w3.org/2000/svg';
const BASE = `xmlns="${NS}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"`;

function svg(path, opts = {}) {
  const cls = opts.class ? ` class="${opts.class}"` : '';
  const sz = opts.size ? ` width="${opts.size}" height="${opts.size}"` : '';
  return `<svg ${BASE}${sz}${cls}>${path}</svg>`;
}

// Filled icon variant — used for the small status dot next to the deck
// title and the tool-call card markers.
const BASE_FILL = `xmlns="${NS}" viewBox="0 0 24 24" fill="currentColor"`;
function svgFill(path, opts = {}) {
  const cls = opts.class ? ` class="${opts.class}"` : '';
  const sz = opts.size ? ` width="${opts.size}" height="${opts.size}"` : '';
  return `<svg ${BASE_FILL}${sz}${cls}>${path}</svg>`;
}

export const icons = {
  deck: (opts) => svg(
    '<rect x="3" y="4" width="18" height="13" rx="1.5"/>' +
    '<path d="M7 21h10"/><path d="M12 17v4"/>' +
    '<path d="M7 9h6"/><path d="M7 12h10"/>',
    opts
  ),
  plus: (opts) => svg('<path d="M12 5v14M5 12h14"/>', opts),
  save: (opts) => svg(
    '<path d="M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11l5 5v11a2 2 0 0 1-2 2z"/>' +
    '<path d="M17 21v-8H7v8"/><path d="M7 3v5h8"/>',
    opts
  ),
  close: (opts) => svg('<path d="M18 6 6 18M6 6l12 12"/>', opts),
  undo: (opts) => svg(
    '<path d="M3 7v6h6"/>' +
    '<path d="M3.51 13a9 9 0 1 0 2.13-9.36L3 7"/>',
    opts
  ),
  redo: (opts) => svg(
    '<path d="M21 7v6h-6"/>' +
    '<path d="M20.49 13a9 9 0 1 1-2.13-9.36L21 7"/>',
    opts
  ),
  text: (opts) => svg('<path d="M4 7V5h16v2"/><path d="M9 5v14"/><path d="M15 5v14"/><path d="M9 19h6"/>', opts),
  shape: (opts) => svg('<rect x="3" y="3" width="8" height="8" rx="1"/><circle cx="17" cy="7" r="4"/><path d="M5 14l-2 7h7l-2-7z"/><rect x="13" y="13" width="8" height="8" rx="1"/>', opts),
  duplicate: (opts) => svg('<rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/>', opts),
  trash: (opts) => svg('<path d="M3 6h18"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/><path d="M10 11v6M14 11v6"/>', opts),
  drag: (opts) => svg('<circle cx="9" cy="6" r="1"/><circle cx="15" cy="6" r="1"/><circle cx="9" cy="12" r="1"/><circle cx="15" cy="12" r="1"/><circle cx="9" cy="18" r="1"/><circle cx="15" cy="18" r="1"/>', opts),
  pin: (opts) => svg('<path d="M12 17v5"/><path d="M9 10.76V6h6v4.76l3 3.74H6z"/>', opts),
  unpin: (opts) => svg('<path d="M12 17v5"/><path d="M9 10.76V6h6v4.76l3 3.74H6z" stroke-dasharray="3 3"/>', opts),
  send: (opts) => svg('<path d="m22 2-7 20-4-9-9-4z"/><path d="M22 2 11 13"/>', opts),
  sparkle: (opts) => svg('<path d="M12 3v3m0 12v3M3 12h3m12 0h3M5.6 5.6l2 2m8.8 8.8 2 2M5.6 18.4l2-2m8.8-8.8 2-2"/>', opts),
  bullet: (opts) => svgFill('<circle cx="12" cy="12" r="3"/>', opts),
  check: (opts) => svg('<polyline points="20 6 9 17 4 12"/>', opts),
  hide: (opts) => svg('<path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94"/><path d="M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19"/><line x1="1" y1="1" x2="23" y2="23"/>', opts),
  upload: (opts) => svg('<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="17 8 12 3 7 8"/><line x1="12" y1="3" x2="12" y2="15"/>', opts),
  open: (opts) => svg('<path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/>', opts),
  spinner: () => '<svg xmlns="' + NS + '" viewBox="0 0 24 24" class="ppt-spinner" aria-hidden="true"><circle cx="12" cy="12" r="9" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-dasharray="40 60"/></svg>',

  // Tiny dot used for "saved" / "unsaved" / "live" status indicators.
  dot: (opts) => svgFill('<circle cx="12" cy="12" r="5"/>', opts),
  cpu: (opts) => svg(
    '<circle cx="12" cy="12" r="3.5"/>' +
    '<path d="M12 4v2M12 18v2M4 12h2M18 12h2M5.6 5.6l1.4 1.4M17 17l1.4 1.4M5.6 18.4 7 17M17 7l1.4-1.4"/>',
    opts
  ),
  brain: (opts) => svg(
    '<path d="M9 18v-1a4 4 0 0 1-1.5-7.7A5 5 0 1 1 16.5 9.3 4 4 0 0 1 15 17v1"/>' +
    '<line x1="9" y1="21" x2="15" y2="21"/>',
    opts
  ),
  shield: (opts) => svg(
    '<path d="M12 3l7 4v5c0 4.5-3 7.5-7 9-4-1.5-7-4.5-7-9V7z"/>' +
    '<path d="M9 12l2 2 4-5"/>',
    opts
  )
};
