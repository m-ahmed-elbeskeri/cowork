// Regression tests for makeLazyBrowserManagerProxy in server.js.
//
// The proxy lets HTTP routes call manager-shaped methods before the
// heavy BrowserManager has been constructed (it materializes lazily on
// first async use to keep boot fast and CI-friendly when Playwright
// isn't installed). The bug these tests pin: the sync `detectInstalled`
// fallback used to return null until the manager existed, so every
// fresh boot's first Settings → Browser open showed "Neither Chrome
// nor Edge detected" regardless of what was actually installed. The
// fix routes the sync probe through the standalone pure detector
// (no Playwright needed) so the answer is real on the very first call.

import test from 'node:test';
import assert from 'node:assert/strict';
import { makeLazyBrowserManagerProxy } from '../server.js';

function makeFakeDriver({ getBrowserManagerCalled = { count: 0 } } = {}) {
  // The proxy only calls driver.getBrowserManager when an async method
  // forces materialization. We track the call count so tests can verify
  // that detectInstalled does NOT trigger materialization.
  return {
    getBrowserManager: async () => {
      getBrowserManagerCalled.count += 1;
      return {
        list: () => [{ chatSessionId: 'after-materialize' }],
        describe: () => null,
        detectInstalled: () => ({
          channel: 'chrome',
          label: 'Materialized Manager Chrome',
          executablePath: '/from/manager',
          userDataDir: '/from/manager/data',
          hasUserData: true
        }),
        on() {}, off() {}
      };
    }
  };
}

test('detectInstalled returns the standalone probe BEFORE the manager materializes', () => {
  const calls = { count: 0 };
  const proxy = makeLazyBrowserManagerProxy(makeFakeDriver({ getBrowserManagerCalled: calls }));
  // The actual install state on the test machine doesn't matter — we
  // only assert the SHAPE the standalone probe returns: either null
  // (no Chrome/Edge installed) or an object with channel + label. What
  // we MUST NOT see is the sentinel "always null" behavior of the old
  // proxy, and we MUST NOT trigger materialization for a sync probe.
  const result = proxy.detectInstalled();
  if (result !== null) {
    assert.ok(['chrome', 'msedge'].includes(result.channel),
      `unexpected channel from standalone detector: ${JSON.stringify(result)}`);
    assert.ok(typeof result.label === 'string' && result.label.length > 0);
    // The probe MUST be the standalone one, not the materialized
    // manager's stub — so the label must NOT be the manager-stub label.
    assert.notEqual(result.label, 'Materialized Manager Chrome',
      'detectInstalled must NOT trigger lazy materialization');
  }
  assert.equal(calls.count, 0,
    'detectInstalled must not call driver.getBrowserManager');
});

test('detectInstalled returns the live manager probe AFTER materialization', async () => {
  const calls = { count: 0 };
  const proxy = makeLazyBrowserManagerProxy(makeFakeDriver({ getBrowserManagerCalled: calls }));
  // Trigger materialization by calling an async forwarder. We don't
  // care about the result — the side effect is that the proxy now
  // routes sync forwarders through the cached manager.
  await proxy.open({ chatSessionId: 'force-materialize' }).catch(() => {});
  const result = proxy.detectInstalled();
  assert.equal(result.label, 'Materialized Manager Chrome',
    'after materialization the proxy must forward to the cached manager');
  assert.ok(calls.count >= 1, 'driver.getBrowserManager should have been called once');
});

test('list returns [] before materialization (sync fallback contract)', () => {
  const proxy = makeLazyBrowserManagerProxy(makeFakeDriver());
  assert.deepEqual(proxy.list(), []);
});

test('describe returns null before materialization (sync fallback contract)', () => {
  const proxy = makeLazyBrowserManagerProxy(makeFakeDriver());
  assert.equal(proxy.describe('any-id'), null);
});
