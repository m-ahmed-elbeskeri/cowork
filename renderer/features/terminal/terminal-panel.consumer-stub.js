// Consumer-mode stub for terminal-panel.js. Aliased in by
// `vite.config.js` when CONSUMER_MODE is on. The real module imports
// xterm.js (`@xterm/xterm` + `@xterm/addon-fit` + `@xterm/addon-web-links`
// — ~250 kB minified plus its CSS) and a custom WebSocket client; the
// stub drops all of that from the bundle.
//
// The terminal tab inside the workspace board is gated by the `terminal`
// feature key (forced off in consumer mode by `lib/project-types.js`);
// the board itself is also stubbed (see workspace-review.consumer-stub.js).
// Belt-and-suspenders: even if some path tries to mount a terminal, the
// stub silently does nothing.

export function workspaceTerminalsEnabled() { return false; }
export async function mountTerminalSection() {}
export async function unmountAllTerminalSections() {}
export function disposeTerminalSection() {}
