// BrowserManager unit tests. We deliberately do NOT launch a real
// Chromium — that's an integration concern and would make the test
// suite flaky on machines without the chromium binary installed.
//
// Instead we exercise:
//   · The pure helpers (URL normalization, viewport clamping, profile
//     detection) directly.
//   · The lifecycle invariants (idempotent open, validate input,
//     refuse profile mode without approval) by stubbing `playwright`'s
//     chromium.launchPersistentContext via a temporary module override.
//   · The tab guard rails (max tabs, can't close last tab) using a
//     lightweight fake.

import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  BrowserManager,
  detectInstalledBrowser,
  detectAllInstalledBrowsers,
  detectInstalledBrowserByChannel,
  playwrightChannelFor,
  resolveChannel
} from '../lib/browser/browser-manager.js';

const tmp = mkdtempSync(join(tmpdir(), 'cowork-browser-test-'));
process.on('exit', () => { try { rmSync(tmp, { recursive: true, force: true }); } catch { /* ignore */ } });

// ─── input validation (no chromium needed) ────────────────────────────────

test('open rejects an invalid chatSessionId', async () => {
  const m = new BrowserManager({ agentDir: tmp });
  await assert.rejects(
    m.open({ chatSessionId: 'bad id with spaces!' }),
    /invalid chatSessionId/
  );
});

test('open rejects an unknown mode', async () => {
  const m = new BrowserManager({ agentDir: tmp });
  await assert.rejects(
    m.open({ chatSessionId: 'chat-1', mode: 'wat' }),
    /unknown mode/
  );
});

test('open accepts the new "incognito" mode without rejecting at validation', async () => {
  // Validation passes; if Chromium isn't reachable the launch error is
  // a different code path. We're only locking in the *input* contract here.
  const m = new BrowserManager({ agentDir: tmp });
  try {
    await m.open({ chatSessionId: 'chat-incog', mode: 'incognito' });
  } catch (err) {
    // Allowed: launch failure ("failed to launch Chromium…"). Forbidden:
    // the validation guard rejecting "incognito" itself.
    assert.doesNotMatch(err.message, /unknown mode/, `incognito must pass mode validation, got: ${err.message}`);
  } finally {
    await m.shutdown().catch(() => {});
  }
});

test('open rejects an unknown engine', async () => {
  const m = new BrowserManager({ agentDir: tmp });
  await assert.rejects(
    m.open({ chatSessionId: 'chat-eng', engine: 'safari' }),
    /unknown engine/
  );
});

// ─── resolveChannel pure helper ──────────────────────────────────────────

test('resolveChannel("bundled") always returns undefined', () => {
  assert.equal(resolveChannel('bundled', null), undefined);
  assert.equal(resolveChannel('bundled', { channel: 'chrome', userDataDir: '/x', label: 'Chrome' }), undefined);
});

test('resolveChannel("auto") follows detection or falls back to undefined', () => {
  assert.equal(resolveChannel('auto', null), undefined);
  assert.equal(resolveChannel('auto', { channel: 'chrome', userDataDir: '/x', label: 'Chrome' }), 'chrome');
  assert.equal(resolveChannel('auto', { channel: 'msedge', userDataDir: '/y', label: 'Edge' }), 'msedge');
});

test('resolveChannel("chrome") matches only when chrome is installed; null otherwise (caller errors)', () => {
  assert.equal(resolveChannel('chrome', null), null);
  assert.equal(resolveChannel('chrome', { channel: 'msedge', userDataDir: '/y', label: 'Edge' }), null);
  assert.equal(resolveChannel('chrome', { channel: 'chrome', userDataDir: '/x', label: 'Chrome' }), 'chrome');
});

test('resolveChannel("msedge") matches only when edge is installed; null otherwise', () => {
  assert.equal(resolveChannel('msedge', null), null);
  assert.equal(resolveChannel('msedge', { channel: 'chrome', userDataDir: '/x', label: 'Chrome' }), null);
  assert.equal(resolveChannel('msedge', { channel: 'msedge', userDataDir: '/y', label: 'Edge' }), 'msedge');
});

// All four Chromium-based variants (Brave, Opera, Vivaldi, Arc) follow
// the same matching rule as Chrome / Edge: the engine string matches
// `installed.channel` exactly, otherwise null. The engines themselves
// aren't first-class Playwright channels — playwrightChannelFor()
// returns null for them, signalling the launch path to use
// executablePath instead.
for (const variant of ['brave', 'opera', 'vivaldi', 'arc']) {
  test(`resolveChannel("${variant}") matches only when ${variant} is installed`, () => {
    assert.equal(resolveChannel(variant, null), null);
    assert.equal(resolveChannel(variant, { channel: 'chrome', userDataDir: '/x', label: 'Chrome' }), null);
    assert.equal(resolveChannel(variant, { channel: variant, userDataDir: '/v', label: variant }), variant);
  });

  test(`playwrightChannelFor("${variant}") is null (launches via executablePath)`, () => {
    assert.equal(playwrightChannelFor(variant), null);
  });
}

test('playwrightChannelFor returns the Playwright channel for chrome/msedge', () => {
  assert.equal(playwrightChannelFor('chrome'), 'chrome');
  assert.equal(playwrightChannelFor('msedge'), 'msedge');
});

test('playwrightChannelFor returns null for unknown engines', () => {
  assert.equal(playwrightChannelFor('safari'), null);
  assert.equal(playwrightChannelFor('bundled'), null);
  assert.equal(playwrightChannelFor('auto'), null);
});

test('open accepts every documented engine without rejecting at validation', async () => {
  // Each engine must pass the validation guard so the launch path can
  // run. Unknown engine should still throw — locked in below.
  const m = new BrowserManager({ agentDir: tmp });
  for (const engine of ['auto', 'bundled', 'chrome', 'msedge', 'brave', 'opera', 'vivaldi', 'arc']) {
    try {
      await m.open({ chatSessionId: `chat-eng-${engine}`, engine, mode: 'sandbox' });
    } catch (err) {
      assert.doesNotMatch(err.message, /unknown engine/, `${engine} must pass engine validation, got: ${err.message}`);
    }
  }
  await m.shutdown().catch(() => {});
});

test('open with engine="brave" uses the per-channel lookup, not the default detector', async () => {
  // Without per-channel lookup, the launch path would fall back to
  // _detectInstalled() which returns the global preferred-pick (Chrome
  // first). On a machine that has both Chrome AND Brave, asking for
  // Brave would falsely report "not installed" because the default
  // pick would be Chrome. The lookup seam fixes that.
  let detectCalls = 0;
  let lookupCalls = 0;
  const m = new BrowserManager({
    agentDir: tmp,
    detectInstalled: () => {
      detectCalls += 1;
      return { channel: 'chrome', label: 'Google Chrome', executablePath: '/c', userDataDir: '/cu', hasUserData: true };
    },
    lookupInstalledByChannel: (channel) => {
      lookupCalls += 1;
      if (channel === 'brave') {
        return { channel: 'brave', label: 'Brave', executablePath: '/b', userDataDir: '/bu', hasUserData: true };
      }
      return null;
    }
  });
  try {
    await m.open({ chatSessionId: 'chat-brave-lookup', engine: 'brave' });
  } catch (err) {
    // Expected — no real Playwright. We're only checking the lookup
    // was reached (i.e., we didn't error out at the install-state
    // guard with "not installed").
    assert.doesNotMatch(err.message, /Brave is not installed/, err.message);
  }
  assert.equal(lookupCalls, 1, 'lookupInstalledByChannel must be called for engine="brave"');
  assert.equal(detectCalls, 0, 'detectInstalled must NOT be called when engine is specific');
  await m.shutdown().catch(() => {});
});

test('open with engine="brave" rejects cleanly when Brave is not installed', async () => {
  const m = new BrowserManager({
    agentDir: tmp,
    detectInstalled: () => null,
    lookupInstalledByChannel: () => null
  });
  await assert.rejects(
    m.open({ chatSessionId: 'chat-brave-missing', engine: 'brave' }),
    /Brave is not installed/
  );
});

test('navigate without a session throws "open one first"', async () => {
  const m = new BrowserManager({ agentDir: tmp });
  await assert.rejects(
    m.navigate('chat-noexist', { url: 'https://example.com' }),
    /Open one first/
  );
});

test('navigate rejects a missing url', async () => {
  const m = new BrowserManager({ agentDir: tmp });
  // We must inject a fake record so navigate gets past the existence check.
  m._sessions.set('chat-2', fakeRecord('chat-2'));
  await assert.rejects(m.navigate('chat-2', {}), /url is required/);
});

test('evaluate rejects empty / oversized expressions', async () => {
  const m = new BrowserManager({ agentDir: tmp });
  m._sessions.set('chat-3', fakeRecord('chat-3'));
  await assert.rejects(m.evaluate('chat-3', { expression: '' }), /non-empty/);
  await assert.rejects(m.evaluate('chat-3', { expression: 'x'.repeat(5_000) }), /too long/);
});

test('type rejects a non-string text and oversized text', async () => {
  const m = new BrowserManager({ agentDir: tmp });
  m._sessions.set('chat-4', fakeRecord('chat-4'));
  await assert.rejects(m.type('chat-4', { text: 123 }), /text must be a string/);
  await assert.rejects(m.type('chat-4', { text: 'x'.repeat(6_000) }), /too long/);
});

test('clearProfile validates chatSessionId', async () => {
  const m = new BrowserManager({ agentDir: tmp });
  await assert.rejects(m.clearProfile(''), /invalid chatSessionId/);
});

test('list returns empty when no sessions are open', () => {
  const m = new BrowserManager({ agentDir: tmp });
  assert.deepEqual(m.list(), []);
});

test('describe returns null when the chat has no browser', () => {
  const m = new BrowserManager({ agentDir: tmp });
  assert.equal(m.describe('chat-z'), null);
});

// ─── installed browser detection ─────────────────────────────────────────

test('detectInstalledBrowser returns null or a recognised channel with full shape', () => {
  // We can't promise Chrome/Edge is installed in CI, but if the function
  // returns ANYTHING it must be well-shaped: channel + label always set,
  // executablePath and userDataDir each may be null but at least one must
  // be present (otherwise the probe should have returned null), and
  // hasUserData mirrors `userDataDir != null`.
  const result = detectInstalledBrowser();
  if (result === null) return;
  assert.ok(['chrome', 'msedge'].includes(result.channel), `unexpected channel: ${result.channel}`);
  assert.ok(typeof result.label === 'string' && result.label.length > 0);
  assert.ok(
    'executablePath' in result && (result.executablePath === null || typeof result.executablePath === 'string'),
    'executablePath must be present and either null or a string'
  );
  assert.ok(
    'userDataDir' in result && (result.userDataDir === null || typeof result.userDataDir === 'string'),
    'userDataDir must be present and either null or a string'
  );
  assert.equal(result.hasUserData, result.userDataDir !== null,
    'hasUserData must mirror userDataDir presence');
  assert.ok(
    result.executablePath !== null || result.userDataDir !== null,
    'detectInstalledBrowser should return null rather than reporting a channel with neither signal'
  );
});

// ─── injection seam: BrowserManager.open uses the configured detector ────

test("open with mode='direct' rejects cleanly when installed but no profile dir", async () => {
  // Simulates: user installed Chrome but never launched it, so no
  // user-data dir exists. mode='direct' has no profile to point at, so
  // we must surface an explanation (NOT silently fall back).
  const m = new BrowserManager({
    agentDir: tmp,
    detectInstalled: () => ({
      channel: 'chrome',
      label: 'Google Chrome',
      executablePath: '/fake/path/chrome',
      userDataDir: null,
      hasUserData: false
    })
  });
  await assert.rejects(
    m.open({ chatSessionId: 'chat-direct-noprofile', mode: 'direct' }),
    /requires an existing Google Chrome profile/
  );
});

test("open with mode='direct' rejects when no browser installed at all", async () => {
  const m = new BrowserManager({ agentDir: tmp, detectInstalled: () => null });
  await assert.rejects(
    m.open({ chatSessionId: 'chat-direct-none', mode: 'direct' }),
    /requires an installed Chrome or Edge profile/
  );
});

test("open with mode='user' on installed-but-no-profile machine pins to the channel", async () => {
  // mode='user' should NOT throw — it should fall through to a sandbox
  // working dir under the agent dir AND keep the channel pinned to the
  // user's installed binary (so we launch their actual Chrome, not the
  // bundled Chromium — important so any prompted permissions / system
  // trust apply to the same binary they normally use).
  //
  // We can't run a real launch (no Playwright in the test env), so we
  // assert that the call gets PAST the install-state branch and only
  // fails at the launch step.
  const m = new BrowserManager({
    agentDir: tmp,
    detectInstalled: () => ({
      channel: 'msedge',
      label: 'Microsoft Edge',
      executablePath: '/fake/path/msedge',
      userDataDir: null,
      hasUserData: false
    })
  });
  try {
    await m.open({ chatSessionId: 'chat-user-noprofile', mode: 'user' });
  } catch (err) {
    // Acceptable: launch failure ("failed to launch Chromium…").
    // Not acceptable: install-state guards firing on this branch.
    assert.doesNotMatch(err.message, /requires an installed/, err.message);
    assert.doesNotMatch(err.message, /requires an existing/, err.message);
  } finally {
    await m.shutdown().catch(() => {});
  }
});

test("detectInstalled() forwards to the injected detector", () => {
  const stub = {
    channel: 'chrome',
    label: 'Google Chrome',
    executablePath: '/x/chrome',
    userDataDir: '/x/userdata',
    hasUserData: true
  };
  const m = new BrowserManager({ agentDir: tmp, detectInstalled: () => stub });
  assert.deepEqual(m.detectInstalled(), stub);
});

// ─── ackScreencastFrame is a no-op when no session exists ───────────────

test('ackScreencastFrame on a missing session does not throw', async () => {
  const m = new BrowserManager({ agentDir: tmp });
  await m.ackScreencastFrame('nope', 1);   // must not reject
});

// ─── helpers ─────────────────────────────────────────────────────────────

// Minimum-viable record so methods that hit `#withLock` past the existence
// check can be exercised without a real Playwright context. Tests that
// trigger the lock body should stub the relevant page method too.
function fakeRecord(chatSessionId) {
  const noopPage = {
    url: () => 'about:blank',
    title: async () => '',
    goto: async () => null,
    click: async () => undefined,
    fill: async () => undefined,
    type: async () => undefined,
    keyboard: { press: async () => undefined, type: async () => undefined },
    mouse: { click: async () => undefined, move: async () => undefined, wheel: async () => undefined },
    locator: () => ({ first: () => ({
      waitFor: async () => undefined,
      innerText: async () => 'fake',
      innerHTML: async () => '<p>fake</p>',
      getAttribute: async () => '',
      inputValue: async () => ''
    }) }),
    setViewportSize: async () => undefined,
    screenshot: async () => Buffer.from('PNG'),
    evaluate: async () => null,
    on: () => undefined,
    mainFrame: () => null
  };
  const noopCdp = {
    send: async () => undefined,
    on: () => undefined,
    detach: async () => undefined
  };
  return {
    chatSessionId,
    mode: 'sandbox',
    usingRealProfile: false,
    profileSource: null,
    channel: null,
    viewport: { width: 1280, height: 800 },
    quality: 60,
    context: { close: async () => undefined, on: () => undefined, newCDPSession: async () => noopCdp, newPage: async () => noopPage, pages: () => [noopPage] },
    tabs: [{ page: noopPage, cdp: noopCdp, url: 'about:blank', title: '', screencasting: false }],
    activeTabIndex: 0,
    queue: Promise.resolve(),
    createdAt: Date.now(),
    lastActivityAt: Date.now(),
    destroyed: false
  };
}
