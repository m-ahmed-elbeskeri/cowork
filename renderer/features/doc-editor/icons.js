// SVG icon registry for the document editor. Same conventions as the ppt
// editor's icons.js — outline strokes, currentColor, sized in em.

const NS = 'http://www.w3.org/2000/svg';
const BASE = `xmlns="${NS}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"`;
const BASE_FILL = `xmlns="${NS}" viewBox="0 0 24 24" fill="currentColor"`;

function svg(path, opts = {}) {
  const cls = opts.class ? ` class="${opts.class}"` : '';
  const sz = opts.size ? ` width="${opts.size}" height="${opts.size}"` : '';
  return `<svg ${BASE}${sz}${cls}>${path}</svg>`;
}

function svgFill(path, opts = {}) {
  const cls = opts.class ? ` class="${opts.class}"` : '';
  const sz = opts.size ? ` width="${opts.size}" height="${opts.size}"` : '';
  return `<svg ${BASE_FILL}${sz}${cls}>${path}</svg>`;
}

export const icons = {
  document: (opts) => svg(
    '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/>' +
    '<polyline points="14 2 14 8 20 8"/>' +
    '<line x1="8" y1="13" x2="16" y2="13"/>' +
    '<line x1="8" y1="17" x2="14" y2="17"/>',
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
  bold: (opts) => svg(
    '<path d="M6 4h7a4 4 0 1 1 0 8H6z"/><path d="M6 12h8a4 4 0 1 1 0 8H6z"/>',
    opts
  ),
  italic: (opts) => svg(
    '<line x1="19" y1="4" x2="10" y2="4"/><line x1="14" y1="20" x2="5" y2="20"/><line x1="15" y1="4" x2="9" y2="20"/>',
    opts
  ),
  underline: (opts) => svg(
    '<path d="M6 4v6a6 6 0 0 0 12 0V4"/><line x1="4" y1="20" x2="20" y2="20"/>',
    opts
  ),
  h1: (opts) => svg(
    '<path d="M4 5v14M14 5v14M4 12h10"/>' +
    '<path d="M19 9l-2 1v9"/>',
    opts
  ),
  h2: (opts) => svg(
    '<path d="M4 5v14M12 5v14M4 12h8"/>' +
    '<path d="M16 9.5a2.5 2.5 0 0 1 5 0c0 1.5-1 2-2.5 3.5L16 16h5"/>',
    opts
  ),
  h3: (opts) => svg(
    '<path d="M4 5v14M12 5v14M4 12h8"/>' +
    '<path d="M16 9h5l-3 4a2.5 2.5 0 1 1 -2.5 4"/>',
    opts
  ),
  list: (opts) => svg(
    '<line x1="9" y1="6" x2="20" y2="6"/><line x1="9" y1="12" x2="20" y2="12"/><line x1="9" y1="18" x2="20" y2="18"/>' +
    '<circle cx="4.5" cy="6" r="1"/><circle cx="4.5" cy="12" r="1"/><circle cx="4.5" cy="18" r="1"/>',
    opts
  ),
  alignLeft: (opts) => svg(
    '<line x1="3" y1="6" x2="21" y2="6"/><line x1="3" y1="12" x2="14" y2="12"/><line x1="3" y1="18" x2="18" y2="18"/>',
    opts
  ),
  alignCenter: (opts) => svg(
    '<line x1="3" y1="6" x2="21" y2="6"/><line x1="6" y1="12" x2="18" y2="12"/><line x1="4" y1="18" x2="20" y2="18"/>',
    opts
  ),
  alignRight: (opts) => svg(
    '<line x1="3" y1="6" x2="21" y2="6"/><line x1="10" y1="12" x2="21" y2="12"/><line x1="6" y1="18" x2="21" y2="18"/>',
    opts
  ),
  send: (opts) => svg('<path d="m22 2-7 20-4-9-9-4z"/><path d="M22 2 11 13"/>', opts),
  sparkle: (opts) => svg('<path d="M12 3v3m0 12v3M3 12h3m12 0h3M5.6 5.6l2 2m8.8 8.8 2 2M5.6 18.4l2-2m8.8-8.8 2-2"/>', opts),
  upload: (opts) => svg('<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="17 8 12 3 7 8"/><line x1="12" y1="3" x2="12" y2="15"/>', opts),
  trash: (opts) => svg('<path d="M3 6h18"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/><path d="M10 11v6M14 11v6"/>', opts),
  check: (opts) => svg('<polyline points="20 6 9 17 4 12"/>', opts),
  spinner: () => '<svg xmlns="' + NS + '" viewBox="0 0 24 24" class="doc-spinner" aria-hidden="true"><circle cx="12" cy="12" r="9" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-dasharray="40 60"/></svg>',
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
