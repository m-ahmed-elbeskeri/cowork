import { defineConfig } from 'vite';
import { resolve } from 'node:path';

const renderer = resolve(__dirname, 'renderer');
const posix = (p) => p.replace(/\\/g, '/');

// ── consumer mode (build-time) ──────────────────────────────────────────────
//
// Master switch. When `true`, the renderer build:
//
//   1. Inlines `__CONSUMER_MODE__ = true` everywhere via `define`. Code
//      paths guarded by `if (!__CONSUMER_MODE__)` constant-fold away and
//      never reach the bundle. (Used by the typeahead command filter, the
//      project modal chip filter, and the resolver gate in
//      `lib/consumer-mode.js`.)
//
//   2. Swaps the three heavy coding modules for one-line no-op stubs via
//      a custom resolver plugin. Their transitive deps — including the
//      entire xterm.js terminal stack, the kanban board, the side-by-side
//      diff view, the rebase / commit / push / PR dialogs, and the git
//      status poller — never enter Rollup's module graph.
//
//   3. Hard-fails the build if anything still tries to import an `@xterm/*`
//      package directly. Defence in depth — the stubs already remove the
//      one legitimate import site, so this guard catches accidents (a
//      copy-paste, a future feature) at build time instead of shipping
//      ~250 kB of dead code to every user.
//
// Toggle via env var: `VITE_CONSUMER_MODE=false npm run build` keeps the
// developer experience exactly as it was. Default (no env var set) is
// consumer mode on, so the shipped app is always non-developer by default.
const CONSUMER_MODE = process.env.VITE_CONSUMER_MODE !== 'false';

// Map from "real module's normalised absolute path" to "stub module's
// absolute path". Vite normalises ids to forward slashes internally, so
// both sides of the equality check go through `posix()`.
const STUB_MAP = CONSUMER_MODE ? new Map([
  [
    posix(resolve(renderer, 'features/header/git-actions.js')),
    resolve(renderer, 'features/header/git-actions.consumer-stub.js')
  ],
  [
    posix(resolve(renderer, 'features/workspace-review/workspace-review.js')),
    resolve(renderer, 'features/workspace-review/workspace-review.consumer-stub.js')
  ],
  [
    posix(resolve(renderer, 'features/terminal/terminal-panel.js')),
    resolve(renderer, 'features/terminal/terminal-panel.consumer-stub.js')
  ]
]) : new Map();

const BLOCKED_PACKAGES = CONSUMER_MODE
  ? new Set(['@xterm/xterm', '@xterm/xterm/css/xterm.css', '@xterm/addon-fit', '@xterm/addon-web-links'])
  : new Set();

// Custom resolver: runs first, owns the consumer-mode decisions. Combining
// the stub redirect and the xterm block in one plugin (vs. using
// `resolve.alias` + a separate guard) avoids a `@rollup/plugin-alias`
// edge case where absolute-path string `find` entries silently fail to
// match resolved relative imports.
const consumerModePlugin = CONSUMER_MODE ? {
  name: 'cowork-consumer-mode',
  enforce: 'pre',
  async resolveId(source, importer) {
    if (BLOCKED_PACKAGES.has(source)) {
      this.error(
        `Consumer-mode build attempted to import "${source}". The xterm ` +
        `stack must be reached only via terminal-panel.js, which is ` +
        `aliased to a no-op stub. Update your import or set ` +
        `VITE_CONSUMER_MODE=false.`
      );
    }
    // Resolve the source against its importer to get an absolute path,
    // then check if it matches a stub target. `this.resolve` returns the
    // would-be resolved id without continuing the resolution pipeline.
    const resolved = await this.resolve(source, importer, { skipSelf: true });
    if (!resolved) return null;
    const stubFor = STUB_MAP.get(posix(resolved.id));
    if (stubFor) return stubFor;
    return null;
  }
} : null;

// Vite only builds the renderer. main.js and preload.js stay as plain Node CJS.
// Dev: vite serves renderer at http://localhost:5173 with HMR.
// Prod: renderer is built to ./renderer-dist/ and loaded via file://.
export default defineConfig({
  root: renderer,
  base: './',
  publicDir: resolve(renderer, 'public'),

  define: {
    __CONSUMER_MODE__: JSON.stringify(CONSUMER_MODE)
  },

  plugins: consumerModePlugin ? [consumerModePlugin] : [],

  build: {
    outDir: resolve(__dirname, 'renderer-dist'),
    emptyOutDir: true,
    target: 'chrome130',
    sourcemap: true,
    rollupOptions: {
      input: resolve(__dirname, 'renderer/index.html')
    }
  },

  server: {
    port: 5173,
    strictPort: true,
    host: '127.0.0.1'
  },

  // Features/services/state/etc. are addressed via relative imports from
  // main.js. The consumer-mode plugin above swaps coding-only modules for
  // stubs at build time; no other aliasing is in play.
  clearScreen: false
});
