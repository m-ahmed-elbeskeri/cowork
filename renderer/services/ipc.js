// Thin, named wrapper around the `window.pi` bridge installed by preload.js.
// Features import `pi` from here rather than touching `window.pi` directly —
// so that tests can mock the surface, and any cross-cutting concern (retry,
// tracing, toast on error) has a single choke point.

const bridge = typeof window !== 'undefined' ? window.pi : null;

if (!bridge) {
  // Running outside Electron (e.g. a unit test). Export a proxy that throws
  // loudly so misuse is caught, instead of silently returning undefined.
  const stub = new Proxy({}, {
    get(_target, method) {
      return () => {
        throw new Error(`services/ipc: window.pi.${String(method)} not available (not running in Electron)`);
      };
    }
  });
  // eslint-disable-next-line no-undef
  globalThis.__coworkIpcStub = stub;
}

export const pi = bridge || globalThis.__coworkIpcStub;
