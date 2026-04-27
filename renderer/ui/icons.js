// Inline SVG icon factory. Keeps the many identical `<svg>` snippets in one
// place so adding a stroke-width tweak doesn't require a grep-and-replace.
// Each icon is exported as a raw string — features interpolate it into their
// innerHTML templates.

const OPEN = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true">';
// Header-grade icons standardise on stroke-width 1.6 at 16x16. Any feature
// that wants a finer line uses OPEN_FINE; everything else uses OPEN.
const OPEN_FINE = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true">';

export const CLOSE = `${OPEN}<line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>`;

export const PLUS = `${OPEN}<line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>`;

export const CARET = `<svg class="caret" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><polyline points="6 9 12 15 18 9"/></svg>`;

export const DOWNLOAD = `${OPEN}<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>`;

export const COPY = `${OPEN}<rect x="9" y="9" width="12" height="12" rx="2"/><path d="M5 15V5a2 2 0 0 1 2-2h10"/></svg>`;

export const FULLSCREEN = `${OPEN}<polyline points="15 3 21 3 21 9"/><polyline points="9 21 3 21 3 15"/><line x1="21" y1="3" x2="14" y2="10"/><line x1="3" y1="21" x2="10" y2="14"/></svg>`;

export const SEARCH = `${OPEN}<circle cx="11" cy="11" r="7"/><line x1="20" y1="20" x2="16.5" y2="16.5"/></svg>`;

export const SEND_ARROW = `${OPEN}<line x1="5" y1="12" x2="19" y2="12"/><polyline points="12 5 19 12 12 19"/></svg>`;

export const SETTINGS_GEAR = `${OPEN}<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1A2 2 0 1 1 4.3 17l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1A1.7 1.7 0 0 0 4.6 9a1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/></svg>`;

export const PENCIL = `${OPEN}<path d="M12 20h9"/><path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z"/></svg>`;

export const CHECK = `${OPEN}<polyline points="20 6 9 17 4 12"/></svg>`;

export const TRASH = `${OPEN}<polyline points="3 6 5 6 21 6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/><line x1="10" y1="11" x2="10" y2="17"/><line x1="14" y1="11" x2="14" y2="17"/></svg>`;

export const REVEAL = `${OPEN}<polyline points="15 10 20 15 15 20"/><path d="M4 4v7a4 4 0 0 0 4 4h12"/></svg>`;

export const CHEVRON_DOWN = `${OPEN}<polyline points="6 9 12 15 18 9"/></svg>`;

export const RESTORE = `${OPEN}<polyline points="1 4 1 10 7 10"/><path d="M3.51 15a9 9 0 1 0 2.13-9.36L1 10"/></svg>`;

export const DIFF = `${OPEN}<path d="M10 3 4 9l6 6"/><path d="M14 21l6-6-6-6"/></svg>`;

export const EYE = `${OPEN}<path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/></svg>`;

export const PHONE = `${OPEN}<rect x="7" y="2" width="10" height="20" rx="2"/><line x1="11" y1="18" x2="13" y2="18"/></svg>`;

export const TABLET = `${OPEN}<rect x="4" y="2" width="16" height="20" rx="2"/><line x1="11" y1="18" x2="13" y2="18"/></svg>`;

export const MONITOR = `${OPEN}<rect x="2" y="3" width="20" height="14" rx="2"/><line x1="8" y1="21" x2="16" y2="21"/><line x1="12" y1="17" x2="12" y2="21"/></svg>`;

// ─── header-grade icons (16x16, stroke 1.6) ──────────────────────────────────
// These are the canonical glyphs used in the chat header redesign. Keep them
// here so any tweak to weight/proportions cascades through the whole strip.

// Slim fork: a Y. Two diverging strokes into one trunk, plus three tiny dots
// to read as nodes at the ends. Reads as "branch" at 16x16 better than the
// three-circle diagram the old toolbar used.
export const BRANCH = `${OPEN_FINE}<circle cx="6" cy="5" r="1.6"/><circle cx="6" cy="19" r="1.6"/><circle cx="18" cy="9" r="1.6"/><path d="M6 6.6v10.8"/><path d="M6 13.5c0-3.5 12-1.6 12-5"/></svg>`;

// Pull request: GitHub octicon style. Two parallel branch lines, the right
// one with an arrowhead at the bottom.
export const PR = `${OPEN_FINE}<circle cx="6" cy="5" r="1.6"/><circle cx="6" cy="19" r="1.6"/><circle cx="18" cy="19" r="1.6"/><path d="M6 6.6v10.8"/><path d="M18 17.4V8.5"/><polyline points="15 11 18 8 21 11"/></svg>`;

// Commit: a single dot on a horizontal line — the canonical "git commit" glyph.
export const COMMIT = `${OPEN_FINE}<circle cx="12" cy="12" r="3"/><line x1="3" y1="12" x2="9" y2="12"/><line x1="15" y1="12" x2="21" y2="12"/></svg>`;

// Push: cloud-free arrow over baseline.
export const PUSH = `${OPEN_FINE}<path d="M12 5v12"/><polyline points="6 11 12 5 18 11"/><line x1="4" y1="20" x2="20" y2="20"/></svg>`;

// Three-vertical-dot kebab. Drawn as filled circles so it reads as a glyph,
// not a stroked outline.
export const KEBAB = `<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><circle cx="12" cy="6" r="1.6"/><circle cx="12" cy="12" r="1.6"/><circle cx="12" cy="18" r="1.6"/></svg>`;

// Folder for the breadcrumb prefix. Slimmer than the sidebar version.
export const FOLDER = `${OPEN_FINE}<path d="M3 7.5A2 2 0 0 1 5 5.5h4l2 2h6.5A2 2 0 0 1 19.5 9.5v6.5A2 2 0 0 1 17.5 18h-12A2 2 0 0 1 3.5 16z"/></svg>`;

// Breadcrumb separator. A single chevron-right at 1.4 weight so it whispers
// rather than competing with content.
export const BREADCRUMB_SEP = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.4" aria-hidden="true"><polyline points="9 6 15 12 9 18"/></svg>`;

// Tiny pencil for the title's edit affordance — a quieter version of PENCIL.
export const PENCIL_SMALL = `${OPEN_FINE}<path d="M14.5 4.5a1.7 1.7 0 0 1 2.4 2.4L7 17l-3 1 1-3z"/></svg>`;

// Filled archive box for the chat menu.
export const ARCHIVE = `${OPEN_FINE}<rect x="3" y="5" width="18" height="4" rx="1"/><path d="M5 9v9a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V9"/><line x1="10" y1="13" x2="14" y2="13"/></svg>`;

// Sparkle for "Regenerate title" — distinct from the magic-wand icon used
// elsewhere so the chat menu items are easy to scan.
export const SPARKLE = `${OPEN_FINE}<path d="M12 3l1.6 4.4L18 9l-4.4 1.6L12 15l-1.6-4.4L6 9l4.4-1.6z"/><path d="M19 14l.9 2.1L22 17l-2.1.9L19 20l-.9-2.1L16 17l2.1-.9z"/></svg>`;
