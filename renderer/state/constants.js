// Shared constants used across features. Pure data, no side effects.

export const STORAGE_KEYS = {
  remotes: 'cowork.savedRemotes',
  activeRemote: 'cowork.activeRemote',
  preferredModel: 'cowork.preferredModel',
  theme: 'cowork.theme',
  collapsedPanels: 'cowork.collapsedPanels',
  sidebarCollapsed: 'cowork.sidebarCollapsed',
  sidebarMode: 'cowork.sidebarMode',
  collapsedProjects: 'cowork.collapsedProjects',
  selectedAgentProfile: 'cowork.selectedAgentProfile',
  pinnedSessions: 'cowork.pinnedSessions'
};

export const DISABLED_SKILLS_KEY = 'cowork.disabledSkills';

// Artifacts mode toggle. "off" = fence-detection only, no system-prompt
// addition, no per-turn context injection. "markers" = prompt model to emit
// <artifact> tags + inject current artifact state into every user turn.
// "tool" is reserved for a future tool-call-backed artifact system.
export const ARTIFACTS_MODES = ['off', 'markers'];
export const DEFAULT_ARTIFACTS_MODE = 'off';

// Heuristic fallback table used when the server's model registry doesn't
// report a `contextWindow` for the active model. First match wins, so keep
// specific entries above broader ones. The registry is authoritative —
// resolveContextWindowFrom() only consults this table if the registry has
// nothing to say.
export const CONTEXT_WINDOWS = [
  // Anthropic
  { match: /opus-4-7.*1m|\b1m\b/i, size: 1_000_000 },
  { match: /opus-4-[567]|sonnet-4-[567]|haiku-4-[567]|claude-(opus|sonnet|haiku)-4/i, size: 200_000 },
  { match: /claude-3[-.]5-haiku|haiku-3[-.]5/i, size: 200_000 },

  // OpenAI
  { match: /gpt-4\.1|gpt-4o|gpt-5|\bo[34](?:-(?:mini|preview|pro))?\b/i, size: 128_000 },

  // Google Gemini (pro + flash variants, 2.x and newer)
  { match: /gemini-.*(?:pro|flash)/i, size: 1_000_000 },

  // Mistral — specific before general (codestral/devstral are 256K; magistral 40K)
  { match: /\bcodestral\b|\bdevstral\b/i, size: 256_000 },
  { match: /\bmagistral\b/i, size: 40_000 },
  { match: /\bmistral-embed\b/i, size: 8_000 },
  { match: /open-mixtral-8x22b/i, size: 64_000 },
  { match: /open-(?:mistral|mixtral)/i, size: 32_000 },
  { match: /\bmistral-(?:large|medium|small|saba)|\bministral|\bpixtral/i, size: 128_000 },

  // xAI Grok
  { match: /\bgrok-4\b/i, size: 256_000 },
  { match: /\bgrok-[123]/i, size: 128_000 },

  // DeepSeek
  { match: /deepseek-(?:chat|reasoner|v3|r1|coder)/i, size: 64_000 },

  // Meta Llama
  { match: /llama-4/i, size: 1_000_000 },
  { match: /llama-3\.[123]|llama-3-70b|llama-3-8b/i, size: 128_000 }
];

export const DEFAULT_CONTEXT_WINDOW = 200_000;

export const THEMES = [
  { id: 'runner',   name: 'Runner',   tagline: 'Editorial paper',  accent: '#bf7743', bg: '#fbfbf9', surface: '#f6f4ef', ink: '#252116' },
  { id: 'terminal', name: 'Terminal', tagline: 'Phosphor CRT',     accent: '#50ffaa', bg: '#05110c', surface: '#0a1a13', ink: '#c8ffe0' },
  { id: 'noir',     name: 'Noir',     tagline: 'Cinematic serif',  accent: '#e8dcc4', bg: '#050505', surface: '#0b0b0b', ink: '#fafaf7' },
  { id: 'tokyo',    name: 'Tokyo',    tagline: 'Neon synthwave',   accent: '#bb9af7', bg: '#1a1b26', surface: '#24253a', ink: '#c0caf5' },
  { id: 'carbon',   name: 'Carbon',   tagline: 'Brutalist grid',   accent: '#facc15', bg: '#0f0f10', surface: '#16161a', ink: '#f1f1ec' }
];

// ─── project types ──────────────────────────────────────────────────────────
//
// Per-workspace "modes" that drive UI gating, accent colour, welcome copy,
// and starter prompts. A workspace can be tagged with one or more types
// (multi-select); the resolver in renderer/lib/project-types.js takes the
// **union** of every selected type's defaults, with explicit per-feature
// overrides on the workspace winning over the union.
//
// Adding a new type? Five slots to fill:
//   id       — short slug, must round-trip through PROJECT_TYPES on the server
//   name     — human label shown in chips and modals
//   tagline  — one-liner on the chip / modal
//   accent   — CSS colour, used as `--accent` when this type wins (first selected)
//   defaults — every key in FEATURE_KEYS must appear (see resolver contract)
//   welcome  — { headline, sub } shown on the empty welcome view
//   starters — array of { label, hint, prompt, icon } objects rendered as
//              starter-prompt buttons on the welcome view (icon SVG path string)
//
// Defaults are unioned across selected types — set a key to `true` to make
// the feature available when this type is selected; `false` means "this
// type doesn't add the feature, but a co-selected type might".

export const FEATURE_KEYS = [
  'git', 'review', 'artifacts', 'minimap',
  'devScripts', 'starters', 'terminal', 'presentations', 'browser'
];

// Inline SVG path strings keep the registry self-contained and avoid a
// new icon-by-name lookup table. Each path renders inside a 24x24 viewBox.
const STARTER_ICONS = {
  folder:    '<path d="M3 9l9-7 9 7v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/><polyline points="9 22 9 12 15 12 15 22"/>',
  bug:       '<path d="M12 22c5.523 0 10-4.477 10-10S17.523 2 12 2 2 6.477 2 12s4.477 10 10 10z"/><line x1="12" y1="8" x2="12" y2="12"/><line x1="12" y1="16" x2="12.01" y2="16"/>',
  doc:       '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="9" y1="15" x2="15" y2="15"/><line x1="9" y1="11" x2="11" y2="11"/>',
  plus:      '<line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/>',
  search:    '<circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/>',
  book:      '<path d="M4 4h11a3 3 0 0 1 3 3v13a2 2 0 0 0-2-2H4z"/><path d="M4 4v15"/>',
  pen:       '<path d="M12 19l7-7 3 3-7 7-3-3z"/><path d="M18 13l-1.5-7.5L2 2l3.5 14.5L13 18z"/><line x1="2" y1="2" x2="22" y2="22"/>',
  outline:   '<line x1="8" y1="6" x2="21" y2="6"/><line x1="8" y1="12" x2="21" y2="12"/><line x1="8" y1="18" x2="21" y2="18"/><line x1="3" y1="6" x2="3.01" y2="6"/><line x1="3" y1="12" x2="3.01" y2="12"/><line x1="3" y1="18" x2="3.01" y2="18"/>',
  scissors:  '<circle cx="6" cy="6" r="3"/><circle cx="6" cy="18" r="3"/><line x1="20" y1="4" x2="8.12" y2="15.88"/><line x1="14.47" y1="14.48" x2="20" y2="20"/><line x1="8.12" y1="8.12" x2="12" y2="12"/>',
  slides:    '<rect x="2" y="4" width="20" height="14" rx="2"/><line x1="2" y1="10" x2="22" y2="10"/><line x1="9" y1="4" x2="9" y2="18"/>',
  mic:       '<path d="M12 1a3 3 0 0 0-3 3v8a3 3 0 0 0 6 0V4a3 3 0 0 0-3-3z"/><path d="M19 10v2a7 7 0 0 1-14 0v-2"/><line x1="12" y1="19" x2="12" y2="23"/><line x1="8" y1="23" x2="16" y2="23"/>',
  shield:    '<path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/>',
  arc:       '<path d="M3 17c4-8 14-8 18 0"/><circle cx="3" cy="17" r="1.5"/><circle cx="21" cy="17" r="1.5"/><circle cx="12" cy="11" r="1.5"/>',
  compare:   '<rect x="3" y="3" width="8" height="18" rx="1"/><rect x="13" y="3" width="8" height="18" rx="1"/>',
  link:      '<path d="M10 13a5 5 0 0 0 7 0l3-3a5 5 0 0 0-7-7l-1 1"/><path d="M14 11a5 5 0 0 0-7 0l-3 3a5 5 0 0 0 7 7l1-1"/>'
};

export const PROJECT_TYPES = [
  {
    id: 'code',
    name: 'Code',
    tagline: 'Build & ship software',
    accent: '#bf7743',
    defaults: {
      git: true, review: true, artifacts: true, minimap: true,
      devScripts: true, starters: true, terminal: true, presentations: true,
      browser: true
    },
    welcome: {
      headline: 'Ready when you are.',
      sub: 'Type a message below to begin.'
    },
    starters: [
      {
        label: 'Explore my codebase',
        hint: 'Map structure, key files, and how pieces connect',
        prompt: "Explore my codebase and give me a clear summary of how it's structured — the main directories, key files, and how the pieces fit together.",
        icon: STARTER_ICONS.folder
      },
      {
        label: 'Debug an issue',
        hint: 'Trace errors to root cause and get a fix',
        prompt: 'Help me debug this issue: ',
        icon: STARTER_ICONS.bug
      },
      {
        label: 'Review my code',
        hint: 'Bugs, security gaps, and concrete improvements',
        prompt: 'Review my code for bugs, performance issues, security concerns, and improvements. Be thorough and specific.',
        icon: STARTER_ICONS.doc
      },
      {
        label: 'Plan a feature',
        hint: 'Break requirements into a concrete implementation',
        prompt: 'Help me plan and implement a new feature: ',
        icon: STARTER_ICONS.plus
      }
    ]
  },
  {
    id: 'research',
    name: 'Research',
    tagline: 'Read, summarize, synthesize',
    accent: '#3a8e8e',
    defaults: {
      git: false, review: false, artifacts: true, minimap: false,
      devScripts: false, starters: true, terminal: false, presentations: false,
      browser: true
    },
    welcome: {
      headline: 'What are you looking into?',
      sub: "Drop a paper, a question, or a topic and I'll help you map it."
    },
    // Research mode surfaces editor entry points (Presentation / Document)
    // through the welcome-tools row in the hero-card instead of starter
    // prompts. The starters array is intentionally empty — the
    // `feat-off-starters` body class then hides the entire grid via
    // styles/components/project-types.css, which keeps the hero-card
    // focused on the headline + tools without an empty 2x2 ghost grid.
    starters: []
  },
  {
    id: 'writing',
    name: 'Writing',
    tagline: 'Long-form drafts & docs',
    accent: '#a45fb1',
    defaults: {
      git: false, review: false, artifacts: true, minimap: false,
      devScripts: false, starters: true, terminal: false, presentations: true,
      browser: true
    },
    welcome: {
      headline: 'What are you writing?',
      sub: 'Outline, draft, or polish — start anywhere.'
    },
    starters: [
      {
        label: 'Outline a piece',
        hint: 'Working structure with section headings and beats',
        prompt: 'Help me outline a piece on this topic. Give me a working structure with section headings, the beat for each section, and the central tension I should drive at: ',
        icon: STARTER_ICONS.outline
      },
      {
        label: 'Draft from notes',
        hint: 'Turn my rough notes into clean prose',
        prompt: "Turn my rough notes into a clean first draft. Keep my voice, fix the structure, and don't add new claims. Notes: ",
        icon: STARTER_ICONS.pen
      },
      {
        label: 'Tighten a paragraph',
        hint: 'Cut filler, sharpen the verbs, keep the meaning',
        prompt: 'Tighten this paragraph — cut filler, sharpen the verbs, and preserve every load-bearing claim. Paragraph: ',
        icon: STARTER_ICONS.scissors
      },
      {
        label: 'Critique a section',
        hint: 'Honest read on argument, flow, and weak spots',
        prompt: 'Read this section and give me an honest critique — argument, flow, weak spots, places where a skeptical reader would push back. Section: ',
        icon: STARTER_ICONS.doc
      }
    ]
  },
  {
    id: 'presentation',
    name: 'Presentation',
    tagline: 'Slides & speaker notes',
    accent: '#d97742',
    defaults: {
      git: false, review: false, artifacts: true, minimap: false,
      devScripts: false, starters: true, terminal: false, presentations: true,
      browser: true
    },
    welcome: {
      headline: 'What are you presenting?',
      sub: 'Outline a deck, draft slides, or red-team an existing one.'
    },
    starters: [
      {
        label: 'Outline a deck',
        hint: '10-slide structure with narrative arc',
        prompt: 'Outline a 10-slide deck on this topic. Open with the hook, build the argument, end with the ask. Topic: ',
        icon: STARTER_ICONS.slides
      },
      {
        label: 'Draft speaker notes',
        hint: 'Conversational notes per slide, with timing',
        prompt: 'Draft speaker notes for these slides. Conversational tone, one beat per slide, ~30 seconds each. Slide titles: ',
        icon: STARTER_ICONS.mic
      },
      {
        label: 'Red-team my slides',
        hint: 'Catch weak claims and missing evidence before the room does',
        prompt: 'Red-team my slides before I present them. Find weak claims, missing evidence, slides a skeptical exec will challenge, and the question I most want to avoid. Slides or outline: ',
        icon: STARTER_ICONS.shield
      },
      {
        label: 'Tighten the arc',
        hint: 'Cut filler slides, find the through-line',
        prompt: "Help me tighten the narrative arc of this deck — find the through-line, cut filler slides, and tell me where the audience will lose the thread. Deck outline: ",
        icon: STARTER_ICONS.arc
      }
    ]
  }
];

export const PROJECT_TYPES_BY_ID = Object.fromEntries(PROJECT_TYPES.map((type) => [type.id, type]));
export const PROJECT_TYPE_IDS = new Set(PROJECT_TYPES.map((type) => type.id));
export const DEFAULT_PROJECT_TYPES = ['code'];

// ─── consumer mode ──────────────────────────────────────────────────────────
//
// Master switch that hides every coding-related surface in the renderer
// (git toolbar, workspace board, terminal, dev/setup scripts, conversation
// minimap, the "Code" project-type chip, coding starter prompts, and the
// `/init` / `/review` / `/security-review` typeahead commands).
//
// The value is sourced from the build-time `__CONSUMER_MODE__` global
// injected by `vite.config.js`. That same flag also drives `resolve.alias`
// to swap heavy coding-only modules (`git-actions.js`,
// `workspace-review.js`, `terminal-panel.js`) for stub files, so xterm
// and the kanban / diff / git surface never reach the bundle.
//
// In Node-based unit tests `__CONSUMER_MODE__` is undefined, so this
// constant evaluates to `false` and the resolver behaves exactly as it
// did before — preserving the test contract pinned in
// `tests/project-types-resolver.test.mjs`.
//
// Toggle the build-time flag with `VITE_CONSUMER_MODE=false npm run
// build` (or `dev`) to restore the developer experience exactly as it
// was. Default with no env var set is consumer mode on.
//
// The try/catch handles the `ReferenceError` raised in Node-based unit
// tests where `__CONSUMER_MODE__` is not defined. Vite's `define`
// substitutes the bare identifier with a literal at build time, so the
// try block succeeds and reflects the configured value.
export const CONSUMER_MODE = (() => {
  try { return Boolean(__CONSUMER_MODE__); }
  catch { return false; }
})();

export const SEARCH_DELAY_MS = 180;
export const SESSION_REFRESH_DELAY_MS = 140;

// DOMPurify options — forbid executable tags/attrs in LLM-generated markdown.
export const DOMPURIFY_CONFIG = {
  FORBID_TAGS: ['script', 'style', 'iframe', 'object', 'embed', 'form', 'input'],
  FORBID_ATTR: [
    'onerror', 'onload', 'onmouseover', 'onclick', 'onfocus', 'onblur',
    'onchange', 'onsubmit', 'onkeydown', 'onkeyup', 'onkeypress',
    'onmouseenter', 'onmouseleave', 'onmousedown', 'onmouseup',
    'onpointerdown', 'onpointerup'
  ],
  ALLOW_DATA_ATTR: false
};
