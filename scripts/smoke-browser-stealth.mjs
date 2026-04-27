// Manual smoke test: launch a session, navigate to a known
// bot-detection probe site, and dump the values it reports.
//
//   node scripts/smoke-browser-stealth.mjs
//
// Expected after the stealth fixes:
//   navigator.webdriver = undefined
//   navigator.languages = ['en-US', 'en'] (or whatever Chrome's profile says)
//   window.chrome.runtime is present
//   No "Chrome is being controlled by automated test software" infobar
//
// This is NOT part of `npm test` — it requires a working Chromium and
// is meant for eyeballing once after a stealth-related change.

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BrowserManager } from '../server/lib/browser/browser-manager.js';

const dir = mkdtempSync(join(tmpdir(), 'cowork-stealth-smoke-'));
const m = new BrowserManager({ agentDir: dir });
const id = 'smoke-1';
let probeOk = false;

try {
  await m.open({ chatSessionId: id, mode: 'sandbox' });
  await m.navigate(id, { url: 'https://example.com', waitUntil: 'domcontentloaded' });

  // Inspect the values that bot-detection scripts care about.
  const probe = await m.evaluate(id, {
    expression: `({
      webdriver: navigator.webdriver,
      languages: navigator.languages,
      hasChrome: typeof window.chrome === 'object',
      hasChromeRuntime: !!(window.chrome && window.chrome.runtime),
      pluginsLength: navigator.plugins ? navigator.plugins.length : null,
      userAgent: navigator.userAgent
    })`
  });

  console.log('Stealth probe values:');
  console.log(JSON.stringify(probe.value, null, 2));

  if (probe.value.webdriver === undefined && probe.value.hasChrome) {
    probeOk = true;
    console.log('\n[OK] navigator.webdriver is hidden and window.chrome is present.');
  } else {
    console.error('\n[FAIL] stealth values are not what we expect.');
    process.exitCode = 1;
  }
} finally {
  await m.shutdown().catch(() => {});
  rmSync(dir, { recursive: true, force: true });
}

if (!probeOk) process.exit(1);
