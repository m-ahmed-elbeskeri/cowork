// Quick visual debug for the "empty chat shows compact bar" issue.
// Opens the renderer (with the same pi polyfill the smoke tests use), starts a
// fresh chat, screenshots the result, and dumps the visibility/state of every
// element that could plausibly be the "empty bar" the user is seeing.

import { chromium } from 'playwright';
import { setTimeout as sleep } from 'node:timers/promises';
import { mkdir, writeFile, readFile } from 'node:fs/promises';

const BACKEND_URL = 'http://localhost:3001';
const RENDERER_URL = 'http://127.0.0.1:5173/';
const OUT = 'scripts/.smoke';

// Reuse the polyfill from playwright-visual-debug.mjs so we don't drift.
const polyfillModule = await readFile('scripts/playwright-visual-debug.mjs', 'utf8');
const polyfillMatch = polyfillModule.match(/const piPolyfillSrc = `([\s\S]*?)`;/);
if (!polyfillMatch) throw new Error('Could not extract piPolyfillSrc.');
const piPolyfillSrc = polyfillMatch[1];

await mkdir(OUT, { recursive: true });
const browser = await chromium.launch({ headless: true });
const context = await browser.newContext({ viewport: { width: 1600, height: 1000 }, deviceScaleFactor: 1 });
await context.addInitScript({ content: piPolyfillSrc });
const page = await context.newPage();

const consoleEvents = [];
page.on('console', m => consoleEvents.push({ type: m.type(), text: m.text() }));
page.on('pageerror', e => consoleEvents.push({ type: 'pageerror', text: e.message }));

await page.goto(RENDERER_URL, { waitUntil: 'domcontentloaded' });
await page.waitForSelector('#composerInput');
await sleep(1500);

await page.screenshot({ path: `${OUT}/empty-chat.png`, fullPage: false });

// Trigger a render explicitly and probe again — the suspected bug is in the
// renderAutomationsOverlay path which runs on every render and may re-show
// the contextWarning by mistake.
const renderProbe = await page.evaluate(async () => {
  const out = {};
  const { render } = await import('/state/store.js');
  const auto = await import('/features/automations/automations.js');
  const cw = document.getElementById('contextWarning');
  out['1_initial'] = cw?.className;
  render();
  out['2_afterRender'] = cw?.className;
  auto.renderAutomationsOverlay();  // simulates the bug path
  out['3_afterAutoRenderOnClosed'] = cw?.className;
  // Open + close cycle should still restore contextWarning to whatever it
  // was before the panel opened (still hidden, since no session).
  auto.openAutomationsOverlay();
  out['4_afterOpen'] = cw?.className;
  auto.closeAutomationsOverlay();
  out['5_afterClose'] = cw?.className;
  // And another no-op render after close shouldn't strip 'hidden' either.
  auto.renderAutomationsOverlay();
  out['6_afterAutoRenderOnClosedAgain'] = cw?.className;

  // Inverse case: when contextWarning IS legitimately visible (e.g., a real
  // session at 95% context), opening + closing the schedules panel must
  // restore that visibility — otherwise we'd silently swallow the warning.
  cw.classList.remove('hidden');
  out['7_manuallyShown'] = cw?.className;
  auto.openAutomationsOverlay();
  out['8_openHidesIt'] = cw?.className;
  auto.closeAutomationsOverlay();
  out['9_closeRestoresIt'] = cw?.className;
  return out;
});
console.log('--- RENDER PROBE ---');
console.log(JSON.stringify(renderProbe, null, 2));
await sleep(200);
await page.screenshot({ path: `${OUT}/empty-chat-after-render.png`, fullPage: false });

// Probe every element near the composer that could be a stray bar.
const candidates = [
  'contextWarning', 'pinnedZone', 'subagentsPanelMount',
  'liveToolBar', 'suggestionsRow', 'composerQueue',
  'slashCommandHint', 'attachmentStrip', 'welcomeView', 'messagesContainer'
];

const probe = await page.evaluate((ids) => {
  const out = {};
  for (const id of ids) {
    const el = document.getElementById(id);
    if (!el) { out[id] = { exists: false }; continue; }
    const rect = el.getBoundingClientRect();
    const cs = getComputedStyle(el);
    out[id] = {
      exists: true,
      classes: el.className,
      hasHidden: el.classList.contains('hidden'),
      display: cs.display,
      visibility: cs.visibility,
      width: rect.width,
      height: rect.height,
      top: rect.top,
      childCount: el.children.length,
      innerTextLen: (el.innerText || '').length,
    };
  }
  return out;
}, candidates);

const stateProbe = await page.evaluate(async () => {
  try {
    const mod = await import('/state/store.js');
    const s = mod.state;
    return {
      activeSessionId: s.activeSessionId,
      transcriptLen: (s.transcript || []).length,
      transcriptStats: s.transcriptStats,
      preferredModelKey: s.preferredModelKey,
      isStreaming: s.isStreaming,
    };
  } catch (e) { return { err: e.message }; }
});

console.log('--- STATE ---');
console.log(JSON.stringify(stateProbe, null, 2));
console.log('--- CANDIDATE ELEMENTS ---');
console.log(JSON.stringify(probe, null, 2));
console.log('--- console events (last 15) ---');
for (const ev of consoleEvents.slice(-15)) console.log(`[${ev.type}]`, ev.text);

await writeFile(`${OUT}/empty-chat-probe.json`, JSON.stringify({ stateProbe, probe, consoleEvents }, null, 2));

await browser.close();
