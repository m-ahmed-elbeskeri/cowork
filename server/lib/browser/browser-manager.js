// Per-chat browser session manager. Owns the lifecycle and IO of every
// chat-scoped Chromium-family session in the app.
//
// One BrowserManager instance per app (constructed once in server.js,
// re-constructed in tests). Each chat session can host AT MOST ONE browser
// (with multiple TABS inside it). One browser per chat fits the right-side
// dock UX: "this chat's browser", same as "this chat's transcript". Two
// concurrent browsers in the same chat would create UI ambiguity for no
// real benefit, but tabs cover the "open more pages" need.
//
// ── Profile model ────────────────────────────────────────────────────────
// Default mode is `user`: we point Playwright at the user's installed
// Chrome / Edge profile so the agent inherits their cookies, logins, and
// extensions. This is what the user asks for in 90% of the "go on my
// behalf" flows ("find oil suppliers and message them") — the agent is
// already signed into LinkedIn / Gmail / whatever, so it can act.
//
// The catch: Chrome and Edge lock the profile dir while the main browser
// is running. Two strategies are supported:
//
//   `user` (default, copy-on-launch): on first launch for this chat we
//   COPY the user's user-data-dir to a working dir under the agent dir,
//   then launch Chromium against that working dir. Cookies + logins
//   transfer. The user's main browser is never touched, doesn't have to
//   be closed, and our agent's actions don't leak back into it. After the
//   first copy, subsequent launches re-use the working dir so cookies
//   accumulate (the agent stays logged in across sessions).
//
//   `direct`: launch Chromium directly against the user's user-data-dir.
//   Faster (no copy), shares state bidirectionally — but the user MUST
//   close their main browser first or the launch fails. Surfaced as an
//   advanced toggle.
//
//   `sandbox`: isolated dir, no cookies. For privacy-sensitive flows or
//   when the user has neither Chrome nor Edge installed.
//
// ── Channel detection (Chrome vs Edge) ───────────────────────────────────
// Playwright's `channel` option drives which native browser binary is
// used. We detect Chrome first (most common), then Edge. The chosen
// channel is also what `launchPersistentContext` requires to read the
// user's existing profile (DPAPI/Keychain-encrypted blobs are tied to
// the same browser binary that wrote them).
//
// ── Tabs ─────────────────────────────────────────────────────────────────
// Tabs map 1:1 to Playwright `Page` objects in the same `BrowserContext`.
// We track them in `record.tabs[]` with the active index in
// `record.activeTabIndex`. The CDP screencast follows the active tab —
// switching tabs detaches CDP from the old page and attaches to the new
// one, restarting `Page.startScreencast`.
//
// ── Tool surface ─────────────────────────────────────────────────────────
// This module exposes ONE method per action (`navigate`, `click`, etc.).
// The agent doesn't see ten tools — it sees one tool (`browser_act`) and
// a `browser` skill that documents the action grammar. Keep the action
// list and the SKILL.md in sync; both are sources of truth.

import { EventEmitter } from 'node:events';
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, rm, cp } from 'node:fs/promises';
import { homedir, platform } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright';
import {
  buildAccessibilityTree,
  locatorForId,
  cleanupAccessibilityIds
} from './accessibility.js';

// How long a fetched a11y tree stays valid for re-use without
// re-querying CDP. Bumped on every state-changing action (click,
// type, navigate, …) by setting `tab.lastActionAt = now` — a cached
// tree only survives until the next mutation. Without this, an agent
// like Mistral Small that re-fetches `tree` after every step burns
// through redundant CDP calls.
const TREE_CACHE_TTL_MS = 1500;

const DEFAULT_VIEWPORT = { width: 1280, height: 800 };
const DEFAULT_TIMEOUT_MS = 15_000;
const NAVIGATION_TIMEOUT_MS = 30_000;
const MAX_SCREENCAST_QUALITY = 80;
const DEFAULT_SCREENCAST_QUALITY = 60;
const MAX_EVAL_TIMEOUT_MS = 5_000;
const MAX_EXTRACT_BYTES = 200_000;
const MAX_TABS_PER_SESSION = 8;

const VALID_CHAT_SESSION_ID = /^[A-Za-z0-9._-]{1,128}$/;

function clampInt(value, fallback, { min = 1, max = 4096 } = {}) {
  const n = Math.floor(Number(value));
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

// ─── installed-browser detection ─────────────────────────────────────────
//
// Two independent signals decide whether Chrome / Edge "counts as
// installed":
//
//   1. The browser EXECUTABLE — what we actually launch. This is the
//      authoritative "is it installed" signal. A user who installed Chrome
//      yesterday and never opened it still has the executable but no
//      profile dir, and we should still detect them as Chrome users.
//
//   2. The USER-DATA DIR — what we mirror into our working dir for
//      mode='user' so the agent inherits cookies and logins. May be
//      missing even when the executable is present (fresh install, or the
//      user wiped the profile).
//
// `detectInstalledBrowser()` returns both; callers that previously read
// just `channel` / `label` / `userDataDir` continue to work, and new
// callers can also read `executablePath` / `hasUserData` to decide
// whether mirroring is possible. Returning null means "neither browser
// is installed at all" — auto mode falls back to Playwright's bundled
// Chromium in that case.
//
// We prefer Chrome over Edge when both are present because Chrome is the
// more familiar default for "act on my behalf" flows.

// Per-channel profile-dir paths. Each Chromium-family browser stores
// its user-data root in a different canonical location; the schema
// inside (Local State, Cookies, Login Data, Preferences, Default/,
// Profile N/) is the same across all of them, so the same
// mirrorUserProfile() helper handles every variant.
function chromeProfileDir() {
  if (platform() === 'win32') {
    const localAppData = process.env.LOCALAPPDATA;
    if (!localAppData) return null;
    const dir = join(localAppData, 'Google', 'Chrome', 'User Data');
    return existsSync(dir) ? dir : null;
  }
  if (platform() === 'darwin') {
    const dir = join(homedir(), 'Library', 'Application Support', 'Google', 'Chrome');
    return existsSync(dir) ? dir : null;
  }
  const dir = join(homedir(), '.config', 'google-chrome');
  return existsSync(dir) ? dir : null;
}

function edgeProfileDir() {
  if (platform() === 'win32') {
    const localAppData = process.env.LOCALAPPDATA;
    if (!localAppData) return null;
    const dir = join(localAppData, 'Microsoft', 'Edge', 'User Data');
    return existsSync(dir) ? dir : null;
  }
  if (platform() === 'darwin') {
    const dir = join(homedir(), 'Library', 'Application Support', 'Microsoft Edge');
    return existsSync(dir) ? dir : null;
  }
  const dir = join(homedir(), '.config', 'microsoft-edge');
  return existsSync(dir) ? dir : null;
}

function braveProfileDir() {
  if (platform() === 'win32') {
    const localAppData = process.env.LOCALAPPDATA;
    if (!localAppData) return null;
    const dir = join(localAppData, 'BraveSoftware', 'Brave-Browser', 'User Data');
    return existsSync(dir) ? dir : null;
  }
  if (platform() === 'darwin') {
    const dir = join(homedir(), 'Library', 'Application Support', 'BraveSoftware', 'Brave-Browser');
    return existsSync(dir) ? dir : null;
  }
  const dir = join(homedir(), '.config', 'BraveSoftware', 'Brave-Browser');
  return existsSync(dir) ? dir : null;
}

// Opera is the odd one out: on Windows the profile lives under
// %APPDATA%\Opera Software\Opera Stable (not LOCALAPPDATA), and the
// stable channel's profile dir IS the user-data dir (no extra "User
// Data" wrapper). The launch arg expects the same path either way.
function operaProfileDir() {
  if (platform() === 'win32') {
    const appData = process.env.APPDATA;
    if (!appData) return null;
    const dir = join(appData, 'Opera Software', 'Opera Stable');
    return existsSync(dir) ? dir : null;
  }
  if (platform() === 'darwin') {
    const dir = join(homedir(), 'Library', 'Application Support', 'com.operasoftware.Opera');
    return existsSync(dir) ? dir : null;
  }
  const dir = join(homedir(), '.config', 'opera');
  return existsSync(dir) ? dir : null;
}

function vivaldiProfileDir() {
  if (platform() === 'win32') {
    const localAppData = process.env.LOCALAPPDATA;
    if (!localAppData) return null;
    const dir = join(localAppData, 'Vivaldi', 'User Data');
    return existsSync(dir) ? dir : null;
  }
  if (platform() === 'darwin') {
    const dir = join(homedir(), 'Library', 'Application Support', 'Vivaldi');
    return existsSync(dir) ? dir : null;
  }
  const dir = join(homedir(), '.config', 'vivaldi');
  return existsSync(dir) ? dir : null;
}

// Arc is macOS-first; the Windows beta uses the same User Data layout
// but under a different parent. We probe both so beta-Windows users
// are still picked up.
function arcProfileDir() {
  if (platform() === 'darwin') {
    const dir = join(homedir(), 'Library', 'Application Support', 'Arc', 'User Data');
    return existsSync(dir) ? dir : null;
  }
  if (platform() === 'win32') {
    const localAppData = process.env.LOCALAPPDATA;
    if (!localAppData) return null;
    const dir = join(localAppData, 'Arc', 'User Data');
    return existsSync(dir) ? dir : null;
  }
  return null; // Arc has no Linux build at the moment.
}

// Probe canonical install paths first (covers ~99% of installs without
// shelling out). Returns the first existing path or null.
function firstExistingPath(candidates) {
  for (const p of candidates) {
    if (typeof p === 'string' && p.length > 0 && existsSync(p)) return p;
  }
  return null;
}

// Windows fallback: query `App Paths` registry key. Both Chrome and Edge
// register themselves there at install time so MSI / per-user installs
// in non-standard dirs are still found. HKCU wins over HKLM for per-user
// installs. The reg.exe shell-out is bounded by a short timeout — if it
// hangs (corporate AV scanning the binary, etc.) we just return null and
// fall through to the user-data-dir signal.
function findWindowsExecutableViaRegistry(exeName) {
  for (const root of ['HKCU', 'HKLM']) {
    let stdout;
    try {
      stdout = execFileSync(
        'reg',
        ['query', `${root}\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\App Paths\\${exeName}`, '/ve'],
        { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 1500 }
      );
    } catch {
      continue; // key not present under this root
    }
    // The default value line looks like:
    //   (Default)    REG_SZ    C:\Program Files\Google\Chrome\Application\chrome.exe
    const match = /REG_(?:EXPAND_)?SZ\s+(.+?)\s*$/m.exec(stdout);
    if (!match) continue;
    const path = match[1].trim().replace(/^"+|"+$/g, '');
    if (path && existsSync(path)) return path;
  }
  return null;
}

function chromeExecutable() {
  const p = platform();
  if (p === 'win32') {
    const direct = firstExistingPath([
      process.env['PROGRAMFILES'] && join(process.env['PROGRAMFILES'], 'Google', 'Chrome', 'Application', 'chrome.exe'),
      process.env['PROGRAMFILES(X86)'] && join(process.env['PROGRAMFILES(X86)'], 'Google', 'Chrome', 'Application', 'chrome.exe'),
      process.env.LOCALAPPDATA && join(process.env.LOCALAPPDATA, 'Google', 'Chrome', 'Application', 'chrome.exe')
    ]);
    return direct || findWindowsExecutableViaRegistry('chrome.exe');
  }
  if (p === 'darwin') {
    return firstExistingPath([
      '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      join(homedir(), 'Applications', 'Google Chrome.app', 'Contents', 'MacOS', 'Google Chrome')
    ]);
  }
  // Linux — covers the major package layouts. Snap / flatpak / nix users
  // tend to have one of these symlinked into PATH already.
  return firstExistingPath([
    '/usr/bin/google-chrome',
    '/usr/bin/google-chrome-stable',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    '/opt/google/chrome/google-chrome',
    '/snap/bin/google-chrome',
    '/snap/bin/chromium'
  ]);
}

function edgeExecutable() {
  const p = platform();
  if (p === 'win32') {
    // Edge ships only as a 32-bit installer on x64 Windows, so PROGRAMFILES(X86)
    // is the canonical location. PROGRAMFILES is the ARM64 location.
    const direct = firstExistingPath([
      process.env['PROGRAMFILES(X86)'] && join(process.env['PROGRAMFILES(X86)'], 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
      process.env['PROGRAMFILES'] && join(process.env['PROGRAMFILES'], 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
      process.env.LOCALAPPDATA && join(process.env.LOCALAPPDATA, 'Microsoft', 'Edge', 'Application', 'msedge.exe')
    ]);
    return direct || findWindowsExecutableViaRegistry('msedge.exe');
  }
  if (p === 'darwin') {
    return firstExistingPath([
      '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
      join(homedir(), 'Applications', 'Microsoft Edge.app', 'Contents', 'MacOS', 'Microsoft Edge')
    ]);
  }
  return firstExistingPath([
    '/usr/bin/microsoft-edge',
    '/usr/bin/microsoft-edge-stable',
    '/opt/microsoft/msedge/msedge'
  ]);
}

function braveExecutable() {
  const p = platform();
  if (p === 'win32') {
    const direct = firstExistingPath([
      process.env['PROGRAMFILES'] && join(process.env['PROGRAMFILES'], 'BraveSoftware', 'Brave-Browser', 'Application', 'brave.exe'),
      process.env['PROGRAMFILES(X86)'] && join(process.env['PROGRAMFILES(X86)'], 'BraveSoftware', 'Brave-Browser', 'Application', 'brave.exe'),
      process.env.LOCALAPPDATA && join(process.env.LOCALAPPDATA, 'BraveSoftware', 'Brave-Browser', 'Application', 'brave.exe')
    ]);
    return direct || findWindowsExecutableViaRegistry('brave.exe');
  }
  if (p === 'darwin') {
    return firstExistingPath([
      '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser',
      join(homedir(), 'Applications', 'Brave Browser.app', 'Contents', 'MacOS', 'Brave Browser')
    ]);
  }
  return firstExistingPath([
    '/usr/bin/brave-browser',
    '/usr/bin/brave',
    '/opt/brave.com/brave/brave-browser',
    '/snap/bin/brave'
  ]);
}

function operaExecutable() {
  const p = platform();
  if (p === 'win32') {
    // Opera installs per-user by default → look under LOCALAPPDATA
    // first, then the system-wide Program Files locations.
    const direct = firstExistingPath([
      process.env.LOCALAPPDATA && join(process.env.LOCALAPPDATA, 'Programs', 'Opera', 'launcher.exe'),
      process.env.LOCALAPPDATA && join(process.env.LOCALAPPDATA, 'Programs', 'Opera', 'opera.exe'),
      process.env['PROGRAMFILES'] && join(process.env['PROGRAMFILES'], 'Opera', 'launcher.exe'),
      process.env['PROGRAMFILES(X86)'] && join(process.env['PROGRAMFILES(X86)'], 'Opera', 'launcher.exe')
    ]);
    return direct || findWindowsExecutableViaRegistry('opera.exe') || findWindowsExecutableViaRegistry('launcher.exe');
  }
  if (p === 'darwin') {
    return firstExistingPath([
      '/Applications/Opera.app/Contents/MacOS/Opera',
      join(homedir(), 'Applications', 'Opera.app', 'Contents', 'MacOS', 'Opera')
    ]);
  }
  return firstExistingPath([
    '/usr/bin/opera',
    '/usr/bin/opera-stable',
    '/snap/bin/opera'
  ]);
}

function vivaldiExecutable() {
  const p = platform();
  if (p === 'win32') {
    // Vivaldi defaults to per-user under LOCALAPPDATA, with optional
    // system-wide install in Program Files.
    const direct = firstExistingPath([
      process.env.LOCALAPPDATA && join(process.env.LOCALAPPDATA, 'Vivaldi', 'Application', 'vivaldi.exe'),
      process.env['PROGRAMFILES'] && join(process.env['PROGRAMFILES'], 'Vivaldi', 'Application', 'vivaldi.exe'),
      process.env['PROGRAMFILES(X86)'] && join(process.env['PROGRAMFILES(X86)'], 'Vivaldi', 'Application', 'vivaldi.exe')
    ]);
    return direct || findWindowsExecutableViaRegistry('vivaldi.exe');
  }
  if (p === 'darwin') {
    return firstExistingPath([
      '/Applications/Vivaldi.app/Contents/MacOS/Vivaldi',
      join(homedir(), 'Applications', 'Vivaldi.app', 'Contents', 'MacOS', 'Vivaldi')
    ]);
  }
  return firstExistingPath([
    '/usr/bin/vivaldi',
    '/usr/bin/vivaldi-stable',
    '/opt/vivaldi/vivaldi'
  ]);
}

function arcExecutable() {
  const p = platform();
  if (p === 'darwin') {
    return firstExistingPath([
      '/Applications/Arc.app/Contents/MacOS/Arc',
      join(homedir(), 'Applications', 'Arc.app', 'Contents', 'MacOS', 'Arc')
    ]);
  }
  if (p === 'win32') {
    const direct = firstExistingPath([
      process.env.LOCALAPPDATA && join(process.env.LOCALAPPDATA, 'Microsoft', 'WindowsApps', 'TheBrowserCompanyArc.Arc_8wekyb3d8bbwe', 'Arc.exe'),
      process.env.LOCALAPPDATA && join(process.env.LOCALAPPDATA, 'Programs', 'Arc', 'Arc.exe'),
      process.env.LOCALAPPDATA && join(process.env.LOCALAPPDATA, 'Arc', 'Arc.exe')
    ]);
    return direct || findWindowsExecutableViaRegistry('Arc.exe');
  }
  return null; // No Linux build.
}

// Catalog row for one detectable browser. `channel` matches the
// renderer's CARD_DEFS id and the engine enum value; `playwrightChannel`
// is the string we hand to chromium.launch({channel}) — only set for
// the two browsers Playwright ships with built-in channel support
// (Chrome, Edge). For Brave/Opera/Vivaldi/Arc, Playwright launches by
// `executablePath` instead, with `channel: undefined`.
const BROWSER_CATALOG = [
  { channel: 'chrome', label: 'Google Chrome', playwrightChannel: 'chrome', exeFn: chromeExecutable, dirFn: chromeProfileDir },
  { channel: 'msedge', label: 'Microsoft Edge', playwrightChannel: 'msedge', exeFn: edgeExecutable, dirFn: edgeProfileDir },
  { channel: 'brave', label: 'Brave', playwrightChannel: null, exeFn: braveExecutable, dirFn: braveProfileDir },
  { channel: 'opera', label: 'Opera', playwrightChannel: null, exeFn: operaExecutable, dirFn: operaProfileDir },
  { channel: 'vivaldi', label: 'Vivaldi', playwrightChannel: null, exeFn: vivaldiExecutable, dirFn: vivaldiProfileDir },
  { channel: 'arc', label: 'Arc', playwrightChannel: null, exeFn: arcExecutable, dirFn: arcProfileDir }
];

// One probe per channel. A channel is "installed" if EITHER the
// executable or the user-data-dir is found (the latter implies the
// former in practice, even when our exe-path heuristics miss the binary
// — e.g. a non-standard install dir on a platform we don't query the
// registry for).
//
// For non-Playwright-channel browsers (Brave, Opera, Vivaldi, Arc) the
// executable is REQUIRED — without it Playwright can't launch them
// (we'd have nothing to put in `executablePath`). A bare profile dir
// without an executable would be unusable, so we skip the row.
function probeOne(entry) {
  const executablePath = entry.exeFn();
  const userDataDir = entry.dirFn();
  if (!executablePath && !userDataDir) return null;
  if (!entry.playwrightChannel && !executablePath) return null;
  return {
    channel: entry.channel,
    label: entry.label,
    executablePath: executablePath || null,
    userDataDir: userDataDir || null,
    hasUserData: !!userDataDir,
    playwrightChannel: entry.playwrightChannel || null
  };
}

// Returns the array of every installed browser, in preference order
// (Chrome > Edge > Brave > Opera > Vivaldi > Arc). Empty when nothing
// is installed. The renderer's settings panel uses this to decide
// WHICH cards to show — without it, a user with both Chrome and Brave
// installed would only ever see Chrome (because detectInstalledBrowser
// short-circuits on the first hit).
export function detectAllInstalledBrowsers() {
  const out = [];
  for (const entry of BROWSER_CATALOG) {
    const probe = probeOne(entry);
    if (probe) out.push(probe);
  }
  return out;
}

export function detectInstalledBrowser() {
  const all = detectAllInstalledBrowsers();
  return all[0] || null;
}

// Look up one specific channel's install state. Returns the same shape
// as detectInstalledBrowser, or null if that channel isn't installed.
// Used by BrowserManager.open when the user pins to a specific browser
// (`engine: 'brave'`, etc.) so we don't re-probe everything.
export function detectInstalledBrowserByChannel(channel) {
  const entry = BROWSER_CATALOG.find((e) => e.channel === channel);
  if (!entry) return null;
  return probeOne(entry);
}

// Exported for the launcher path: which Playwright channel (if any)
// goes with this engine? `null` means "launch via executablePath".
export function playwrightChannelFor(channel) {
  const entry = BROWSER_CATALOG.find((e) => e.channel === channel);
  return entry ? entry.playwrightChannel : null;
}

// Translate the engine-selector knob into the BROWSER_CATALOG channel
// id we'll launch (or undefined for the bundled fallback).
//
//   · 'bundled'                       → undefined (Playwright bundled chromium)
//   · 'chrome' | 'msedge' | 'brave' |
//     'opera'  | 'vivaldi' | 'arc'    → that channel iff `installed.channel`
//                                       matches; otherwise null (caller errors)
//   · 'auto'                          → installed.channel if anything is
//                                       installed, otherwise undefined
//
// `installed` is the SINGLE preferred install (typically the first hit
// in BROWSER_CATALOG order). For specific-engine selections, the caller
// passes `detectInstalledBrowserByChannel(engine)` so the match check
// is meaningful (vs. comparing against whichever browser happened to
// win the auto-pick).
//
// Exported for unit testing — the resolution table is the kind of
// thing that breaks subtly when refactored, so locking it in is cheap
// insurance.
const SPECIFIC_ENGINES = new Set(['chrome', 'msedge', 'brave', 'opera', 'vivaldi', 'arc']);
const VALID_ENGINES = new Set([...SPECIFIC_ENGINES, 'auto', 'bundled']);

export function resolveChannel(engine, installed) {
  if (engine === 'bundled') return undefined;
  if (SPECIFIC_ENGINES.has(engine)) {
    return installed && installed.channel === engine ? engine : null;
  }
  // engine === 'auto'
  return installed ? installed.channel : undefined;
}

// Working dir path that holds a copy of the user's profile for this chat.
// Persisted under the agent dir so cookies accumulate across launches in
// the same chat (the agent stays logged in). Removed when the chat is
// deleted via `clearProfile`.
function workingProfileDir(agentDir, chatSessionId) {
  return join(agentDir, 'browser-profiles', chatSessionId);
}

// One-shot copy of the user's profile into our working dir. We DON'T
// recurse into `Cache`, `Code Cache`, `GPUCache`, etc. — those are huge,
// regenerated on launch, and copying them would slow first-launch by
// 10s of seconds for no benefit. Cookies / Local Storage / Login Data /
// extensions / preferences are what carry the auth state we want.
async function mirrorUserProfile(srcDir, dstDir) {
  const KEEP_TOP = new Set([
    'Local State',                  // master cookie key
    'First Run'
  ]);
  const KEEP_PROFILE = new Set([
    'Cookies', 'Cookies-journal',
    'Login Data', 'Login Data-journal', 'Login Data For Account',
    'Web Data', 'Web Data-journal',
    'Preferences', 'Secure Preferences',
    'Network', 'Local Storage', 'Session Storage', 'IndexedDB',
    'Bookmarks', 'History', 'History-journal',
    'Extension Cookies', 'Extensions', 'Extension Rules', 'Extension State',
    'Extension Scripts', 'Local Extension Settings', 'Sync Extension Settings'
  ]);
  await mkdir(dstDir, { recursive: true });

  const { readdir, stat } = await import('node:fs/promises');

  // Top-level files.
  for (const entry of await readdir(srcDir).catch(() => [])) {
    const srcPath = join(srcDir, entry);
    let s;
    try { s = await stat(srcPath); } catch { continue; }
    if (s.isFile() && KEEP_TOP.has(entry)) {
      await cp(srcPath, join(dstDir, entry), { force: true }).catch(() => {});
    }
  }

  // Profile subdirs ("Default", "Profile 1", "Profile 2", …) — copy the
  // auth-bearing files inside each.
  for (const entry of await readdir(srcDir, { withFileTypes: true }).catch(() => [])) {
    if (!entry.isDirectory()) continue;
    if (!/^(Default|Profile \d+)$/.test(entry.name)) continue;
    const srcProfile = join(srcDir, entry.name);
    const dstProfile = join(dstDir, entry.name);
    await mkdir(dstProfile, { recursive: true });
    for (const inner of await readdir(srcProfile, { withFileTypes: true }).catch(() => [])) {
      if (!KEEP_PROFILE.has(inner.name)) continue;
      const srcInner = join(srcProfile, inner.name);
      const dstInner = join(dstProfile, inner.name);
      await cp(srcInner, dstInner, { recursive: true, force: true }).catch(() => {});
    }
  }
}

export class BrowserManager extends EventEmitter {
  // `detectInstalled` and `detectAllInstalled` are injection seams:
  // tests pass stubs so they can exercise the open() branches that depend
  // on the install-state shape (no profile dir, no installed browser,
  // etc.) without needing a real Chrome / Edge install on the test
  // runner. If only `detectInstalled` is supplied, `detectAllInstalled`
  // wraps it into a single-element array (or empty array on null) so
  // existing test stubs keep working.
  //
  // `lookupInstalledByChannel` is a per-channel probe used when the
  // user pins a specific engine ('brave', 'opera', etc.) — it lets the
  // launch path ask "is THIS specific browser installed?" instead of
  // hoping the global preferred-pick happens to match. Defaults to
  // searching `detectAllInstalled`'s output by channel id, so test
  // stubs only need to populate the array form.
  constructor({ agentDir, logger, detectInstalled, detectAllInstalled, lookupInstalledByChannel } = {}) {
    super();
    if (!agentDir) throw new Error('BrowserManager: agentDir is required');
    this._agentDir = agentDir;
    this._logger = logger || { info() {}, warn() {}, error() {} };
    this._detectInstalled = typeof detectInstalled === 'function'
      ? detectInstalled
      : detectInstalledBrowser;
    this._detectAllInstalled = typeof detectAllInstalled === 'function'
      ? detectAllInstalled
      : (typeof detectInstalled === 'function'
          ? () => { const r = detectInstalled(); return r ? [r] : []; }
          : detectAllInstalledBrowsers);
    this._lookupInstalledByChannel = typeof lookupInstalledByChannel === 'function'
      ? lookupInstalledByChannel
      : (channel) => {
          const list = this._detectAllInstalled() || [];
          return list.find((b) => b.channel === channel) || null;
        };
    this._sessions = new Map();   // chatSessionId → record
    this._closed = false;
  }

  // ─── lifecycle ────────────────────────────────────────────────────────────

  list() {
    const out = [];
    for (const record of this._sessions.values()) out.push(this.#snapshot(record));
    return out;
  }

  describe(chatSessionId) {
    const record = this._sessions.get(chatSessionId);
    return record ? this.#snapshot(record) : null;
  }

  detectInstalled() {
    return this._detectInstalled();
  }

  detectAllInstalled() {
    return this._detectAllInstalled();
  }

  // Open a browser for the given chat session. Idempotent — returns the
  // existing snapshot if one is already running. `mode` is one of:
  //   'user'      (default) — mirror user's profile into a working dir
  //   'incognito' — non-persistent context; nothing carries between runs
  //   'sandbox'   — isolated working dir, persists within this app
  //   'direct'    — launch against user's profile dir (requires their
  //                 browser to be closed)
  // `engine` selects which Chromium-family browser to launch:
  //   'auto'                — detect first available, fall back to bundled
  //   'chrome' | 'msedge'   — force Chrome or Edge via Playwright channel
  //   'brave'  | 'opera' |
  //   'vivaldi' | 'arc'     — force one of the Chromium-based variants;
  //                           Playwright launches them via executablePath
  //   'bundled'             — Playwright's own bundled Chromium binary
  async open({
    chatSessionId,
    mode = 'user',
    engine = 'auto',
    viewportWidth,
    viewportHeight,
    screencastQuality
  } = {}) {
    if (this._closed) throw new Error('BrowserManager: closed');
    if (typeof chatSessionId !== 'string' || !VALID_CHAT_SESSION_ID.test(chatSessionId)) {
      throw new Error('BrowserManager.open: invalid chatSessionId');
    }
    if (!['user', 'incognito', 'direct', 'sandbox'].includes(mode)) {
      throw new Error(`BrowserManager.open: unknown mode '${mode}'`);
    }
    if (!VALID_ENGINES.has(engine)) {
      throw new Error(`BrowserManager.open: unknown engine '${engine}'`);
    }

    const existing = this._sessions.get(chatSessionId);
    if (existing && !existing.destroyed) return this.#snapshot(existing);

    const viewport = {
      width: clampInt(viewportWidth, DEFAULT_VIEWPORT.width, { min: 320, max: 2560 }),
      height: clampInt(viewportHeight, DEFAULT_VIEWPORT.height, { min: 240, max: 1600 })
    };
    const quality = clampInt(screencastQuality, DEFAULT_SCREENCAST_QUALITY, {
      min: 20, max: MAX_SCREENCAST_QUALITY
    });

    // Resolve which browser binary + profile dir to use.
    //
    // For `engine='auto'` we use the global preferred-pick (first hit
    // in BROWSER_CATALOG order). For a specific engine we re-probe THAT
    // channel directly — the auto pick might be Chrome even when the
    // user explicitly asked for Brave, so comparing against the wrong
    // install would always falsely report "not installed". The
    // dedicated lookup goes through detectInstalledBrowserByChannel so
    // the test seam still works (no real probe in unit tests).
    const installed = engine !== 'auto' && SPECIFIC_ENGINES.has(engine)
      ? this._lookupInstalledByChannel(engine)
      : this._detectInstalled();
    let channel = resolveChannel(engine, installed);
    if (SPECIFIC_ENGINES.has(engine) && channel !== engine) {
      const labelByEngine = {
        chrome: 'Google Chrome', msedge: 'Microsoft Edge',
        brave: 'Brave', opera: 'Opera', vivaldi: 'Vivaldi', arc: 'Arc'
      };
      throw new Error(
        `BrowserManager.open: engine='${engine}' requested but ${labelByEngine[engine] || engine} is not installed.`
      );
    }

    let userDataDir;
    let usingRealProfile = false;
    let profileSource = null;
    let isIncognito = false;

    if (mode === 'incognito') {
      // Incognito = non-persistent. We launch a regular browser process
      // and create a fresh BrowserContext with no storageState. Cookies,
      // localStorage, IndexedDB — all gone when the session closes.
      isIncognito = true;
      userDataDir = null;
      profileSource = installed?.label || null;
    } else if (mode === 'sandbox') {
      userDataDir = workingProfileDir(this._agentDir, chatSessionId);
      await mkdir(userDataDir, { recursive: true });
    } else if (mode === 'direct') {
      if (!installed) {
        throw new Error(
          "BrowserManager.open: mode='direct' requires an installed Chrome or Edge profile."
        );
      }
      if (!installed.userDataDir) {
        // The browser binary is installed but has never run, so there's
        // no profile dir to point Chromium at directly. The user picked
        // direct mode expecting their own profile — silently substituting
        // a sandbox would surprise them ("where are my logins?"), so we
        // surface a clean explanation instead.
        throw new Error(
          `BrowserManager.open: mode='direct' requires an existing ${installed.label} profile, but none was found. ` +
          `Launch ${installed.label} once to create a profile, or pick a different mode.`
        );
      }
      // Direct mode pegs the channel to whichever binary owns the
      // user-data-dir we're about to launch against — DPAPI / Keychain
      // blobs are tied to the writing binary.
      channel = installed.channel;
      userDataDir = installed.userDataDir;
      usingRealProfile = true;
      profileSource = installed.label;
    } else {
      // mode === 'user' (default): mirror the user's profile.
      if (!installed) {
        // No Chrome / Edge to mirror — fall through to a sandbox dir so
        // the user gets *something* working. Logged so debug can tell.
        this._logger.warn({ chatSessionId }, 'browser.no_installed_browser_falling_back_to_sandbox');
        userDataDir = workingProfileDir(this._agentDir, chatSessionId);
        await mkdir(userDataDir, { recursive: true });
      } else if (!installed.userDataDir) {
        // Installed but no existing profile to mirror (fresh install or
        // wiped). Still launch THIS user's actual Chrome/Edge binary —
        // just with a fresh sandbox profile instead of bundled Chromium,
        // because picking the wrong binary would force them to re-trust
        // every site at the system level.
        this._logger.info(
          { chatSessionId, profileSource: installed.label },
          'browser.installed_but_no_profile_using_fresh_sandbox'
        );
        userDataDir = workingProfileDir(this._agentDir, chatSessionId);
        await mkdir(userDataDir, { recursive: true });
        channel = installed.channel;
        profileSource = installed.label;
      } else {
        userDataDir = workingProfileDir(this._agentDir, chatSessionId);
        const alreadyMirrored = existsSync(join(userDataDir, 'Local State'));
        if (!alreadyMirrored) {
          try {
            await mirrorUserProfile(installed.userDataDir, userDataDir);
            this._logger.info(
              { chatSessionId, profileSource: installed.label },
              'browser.profile_mirrored'
            );
          } catch (err) {
            this._logger.warn(
              { err, chatSessionId },
              'browser.profile_mirror_failed_falling_back_to_sandbox'
            );
          }
        }
        // Pin the channel to the source we mirrored — Chromium decrypts
        // cookies with the same DPAPI / Keychain key that wrote them.
        channel = installed.channel;
        profileSource = installed.label;
      }
    }

    // ── Launch flags that make the browser look like the user's real one ──
    //
    // Playwright's defaults are tuned for headless test runs, not for an
    // agent acting on the user's behalf. By default it passes
    // `--enable-automation` (shows the "Chrome is being controlled by
    // automated test software" infobar AND sets `navigator.webdriver`),
    // `--disable-extensions` (drops uBlock / 1Password / Bitwarden /
    // etc.), and `--disable-component-extensions-with-background-pages`
    // (breaks Hangouts, some Google features). We strip those so the
    // window looks indistinguishable from the user's own Chrome/Edge.
    //
    // The list mirrors what tools like puppeteer-extra-plugin-stealth do
    // for the same reason — sites that probe `navigator.webdriver` or
    // look for the automation infobar treat the agent as a real user.
    const launchArgs = [
      '--disable-blink-features=AutomationControlled',
      `--window-size=${viewport.width},${viewport.height}`
    ];

    // Strip the Playwright defaults that turn the browser into a
    // visibly "stripped down test runner". We're conservative — only
    // the flags that materially change what the user sees.
    const ignoreDefaultArgs = [
      // Removes the "Chrome is being controlled by automated test
      // software" infobar AND helps clear `navigator.webdriver`
      // (combined with the stealth init script).
      '--enable-automation',
      // Lets the user's installed extensions load (uBlock, 1Password,
      // dark reader, …). Tradeoff: a misbehaving extension can interfere
      // with automation; for a guaranteed-clean run, use
      // `mode: "incognito"` which builds a fresh context.
      '--disable-extensions',
      // Component extensions are how Chrome ships built-in features
      // like Hangouts / Cast / the New-Tab-Page. Killing them is most
      // of what makes Playwright Chrome look "stripped".
      '--disable-component-extensions-with-background-pages',
      // Restores the apps shelf / default-apps menu.
      '--disable-default-apps'
    ];

    // Build the Playwright launch options. For browsers with a
    // first-class Playwright channel (Chrome, Edge) we pass `channel:
    // 'chrome' | 'msedge'` and let Playwright resolve the binary. For
    // every other Chromium-family browser (Brave, Opera, Vivaldi, Arc)
    // there is no Playwright channel — we hand it the absolute
    // executablePath we discovered during detection. `channel` and
    // `executablePath` are mutually exclusive in Playwright's API, so
    // we set exactly one (or neither, for the bundled fallback).
    const launchOptions = {
      headless: false,
      args: launchArgs,
      ignoreDefaultArgs,
      timeout: NAVIGATION_TIMEOUT_MS
    };
    if (channel) {
      const pwChannel = playwrightChannelFor(channel);
      if (pwChannel) {
        launchOptions.channel = pwChannel;
      } else if (installed && installed.executablePath) {
        // No Playwright channel — point at the binary we discovered.
        launchOptions.executablePath = installed.executablePath;
      }
      // else: channel resolved to something we have no path for; let
      // Playwright try its bundled chromium and fail loudly if that's
      // not what the user wanted (the resolveChannel guard above
      // should have caught this for SPECIFIC_ENGINES).
    }

    let context;
    let browserHandle = null;   // Only set in incognito mode (non-persistent path).
    try {
      if (isIncognito) {
        // Non-persistent: launch the browser, build a fresh context.
        // We hold the Browser handle so we can close it on session
        // teardown — context.close() alone doesn't kill the process.
        browserHandle = await chromium.launch(launchOptions);
        context = await browserHandle.newContext({ viewport });
      } else {
        context = await chromium.launchPersistentContext(userDataDir, {
          ...launchOptions,
          viewport
        });
      }
    } catch (err) {
      const lockedHint = mode === 'direct'
        ? ` (mode='direct' uses your installed ${profileSource || 'browser'} profile — close all ${profileSource || 'browser'} windows first, or use mode='user' which copies the profile)`
        : '';
      throw new Error(`BrowserManager.open: failed to launch Chromium${lockedHint}: ${err.message}`);
    }

    let firstPage = context.pages()[0];
    if (!firstPage) firstPage = await context.newPage();

    let cdp;
    try {
      cdp = await context.newCDPSession(firstPage);
    } catch (err) {
      await context.close().catch(() => {});
      throw new Error(`BrowserManager.open: failed to attach CDP session: ${err.message}`);
    }

    const tab0 = {
      page: firstPage,
      cdp,
      url: firstPage.url() || 'about:blank',
      title: '',
      screencasting: false,
      // Latest accessibility-tree id-map; populated by accessibilityTree()
      // and consumed by clickById / typeById / etc. Per-tab so multi-tab
      // verbs don't cross-resolve ids from another page.
      latestIdMap: null,
      latestTreeAt: 0,
      // Cached tree XML + metadata so accessibilityTree() can serve
      // a back-to-back call without re-querying CDP. Invalidated on
      // every state-changing action via #bumpAction.
      latestTreeXml: null,
      latestTreeTitle: null,
      latestTreeUrl: null,
      latestTreeTruncated: false,
      // Timestamp of the last state-changing call on this tab. The
      // tree cache is fresh iff `latestTreeAt >= lastActionAt`.
      lastActionAt: 0
    };

    const record = {
      chatSessionId,
      mode,
      engine,
      usingRealProfile,
      profileSource,
      isIncognito,
      channel: channel || null,
      viewport,
      quality,
      context,
      // Only set in incognito mode. Persistent contexts own the browser
      // process implicitly (closing the context closes the process); the
      // non-persistent path holds the Browser handle separately so we
      // can shut it down on session teardown.
      browserHandle,
      tabs: [tab0],
      activeTabIndex: 0,
      queue: Promise.resolve(),
      createdAt: Date.now(),
      lastActivityAt: Date.now(),
      destroyed: false,
      // Tab auto-switch poller (Magnitude pattern). Filled in by
      // #installTabActivityTracker; cleared on shutdown.
      tabActivityTimer: null,
      tabActivityEnabled: false
    };

    this._sessions.set(chatSessionId, record);
    this.#wireContext(record);
    this.#wireTab(record, tab0);

    await this.#installStealthInitScript(record);
    await this.#startScreencast(record, tab0);
    await this.#installTabActivityTracker(record);

    this._logger.info(
      { chatSessionId, mode, profileSource, channel, viewport },
      'browser.session_opened'
    );
    this.emit('opened', this.#snapshot(record));
    return this.#snapshot(record);
  }

  async close(chatSessionId) {
    const record = this._sessions.get(chatSessionId);
    if (!record) return false;
    await this.#destroyRecord(record);
    return true;
  }

  async shutdown() {
    if (this._closed) return;
    this._closed = true;
    const records = [...this._sessions.values()];
    await Promise.allSettled(records.map((r) => this.#destroyRecord(r)));
  }

  // ─── tabs ────────────────────────────────────────────────────────────────

  async newTab(chatSessionId, { url } = {}) {
    return this.#withLock(chatSessionId, async (record) => {
      if (record.tabs.length >= MAX_TABS_PER_SESSION) {
        throw new Error(`newTab: max ${MAX_TABS_PER_SESSION} tabs reached. Close one first.`);
      }
      const page = await record.context.newPage();
      const cdp = await record.context.newCDPSession(page);
      const tab = {
        page, cdp,
        url: 'about:blank', title: '', screencasting: false,
        latestIdMap: null, latestTreeAt: 0
      };
      record.tabs.push(tab);
      this.#wireTab(record, tab);
      if (url) {
        await page.goto(normalizeUrl(url), { waitUntil: 'load', timeout: NAVIGATION_TIMEOUT_MS });
        tab.url = page.url();
        tab.title = await safeTitle(page);
      }
      // Switch to it so the user sees their new tab without an extra step.
      await this.#switchActiveTab(record, record.tabs.length - 1);
      return { tabIndex: record.tabs.length - 1, totalTabs: record.tabs.length };
    });
  }

  async switchTab(chatSessionId, { index } = {}) {
    return this.#withLock(chatSessionId, async (record) => {
      const i = clampInt(index, 0, { min: 0, max: record.tabs.length - 1 });
      await this.#switchActiveTab(record, i);
      return { activeTabIndex: i };
    });
  }

  async closeTab(chatSessionId, { index } = {}) {
    return this.#withLock(chatSessionId, async (record) => {
      if (record.tabs.length <= 1) {
        throw new Error('closeTab: cannot close the last tab. Use browser_act close instead.');
      }
      const i = clampInt(index, record.activeTabIndex, { min: 0, max: record.tabs.length - 1 });
      const tab = record.tabs[i];
      if (tab.screencasting) {
        try { await tab.cdp.send('Page.stopScreencast'); } catch { /* ignore */ }
      }
      try { await tab.cdp.detach(); } catch { /* ignore */ }
      try { await tab.page.close(); } catch { /* ignore */ }
      record.tabs.splice(i, 1);
      const newActive = Math.max(0, Math.min(record.activeTabIndex, record.tabs.length - 1));
      await this.#switchActiveTab(record, newActive);
      return { activeTabIndex: newActive, totalTabs: record.tabs.length };
    });
  }

  // ─── operations on the active tab ────────────────────────────────────────

  async navigate(chatSessionId, { url, waitUntil = 'load' } = {}) {
    if (typeof url !== 'string' || !url.trim()) throw new Error('navigate: url is required');
    const target = normalizeUrl(url);
    return this.#withLock(chatSessionId, async (record) => {
      const tab = record.tabs[record.activeTabIndex];
      const response = await tab.page.goto(target, { waitUntil, timeout: NAVIGATION_TIMEOUT_MS });
      tab.url = tab.page.url();
      tab.title = await safeTitle(tab.page);
      // Stale `data-occ-id` markers from a prior navigation can resolve
      // to different elements on the new page. Clear them so an a11y id
      // built before this navigate can't accidentally drive a wrong
      // element. Cheap (single evaluate); ignore failures.
      tab.latestIdMap = null;
      tab.latestTreeAt = 0;
      await cleanupAccessibilityIds(tab.page).catch(() => {});
      this.#bumpAction(tab);
      this.emit('updated', this.#snapshot(record));
      return { url: tab.url, title: tab.title, status: response?.status() ?? null };
    });
  }

  async click(chatSessionId, { selector, x, y, button = 'left', clickCount = 1 } = {}) {
    return this.#withLock(chatSessionId, async (record) => {
      const tab = record.tabs[record.activeTabIndex];
      let result;
      if (typeof selector === 'string' && selector.trim()) {
        await tab.page.click(selector, { button, clickCount, timeout: DEFAULT_TIMEOUT_MS });
        result = { clicked: { selector } };
      } else {
        const px = Number(x), py = Number(y);
        if (!Number.isFinite(px) || !Number.isFinite(py)) {
          throw new Error('click: provide either selector or numeric x/y coordinates');
        }
        await tab.page.mouse.click(px, py, { button, clickCount });
        result = { clicked: { x: px, y: py } };
      }
      this.#bumpAction(tab);
      return result;
    });
  }

  async type(chatSessionId, { selector, text, delay = 25 } = {}) {
    if (typeof text !== 'string') throw new Error('type: text must be a string');
    if (text.length > 5_000) throw new Error('type: text too long (max 5000 chars)');
    return this.#withLock(chatSessionId, async (record) => {
      const tab = record.tabs[record.activeTabIndex];
      const safeDelay = clampInt(delay, 25, { min: 0, max: 200 });
      let result;
      if (typeof selector === 'string' && selector.trim()) {
        await tab.page.fill(selector, '', { timeout: DEFAULT_TIMEOUT_MS });
        await tab.page.type(selector, text, { delay: safeDelay, timeout: DEFAULT_TIMEOUT_MS });
        result = { typed: { selector, length: text.length } };
      } else {
        await tab.page.keyboard.type(text, { delay: safeDelay });
        result = { typed: { length: text.length } };
      }
      this.#bumpAction(tab);
      return result;
    });
  }

  async press(chatSessionId, { key } = {}) {
    if (typeof key !== 'string' || !key) throw new Error('press: key is required');
    return this.#withLock(chatSessionId, async (record) => {
      const tab = record.tabs[record.activeTabIndex];
      await tab.page.keyboard.press(key);
      this.#bumpAction(tab);
      return { pressed: key };
    });
  }

  async scroll(chatSessionId, { x, y, deltaX = 0, deltaY = 0 } = {}) {
    return this.#withLock(chatSessionId, async (record) => {
      const tab = record.tabs[record.activeTabIndex];
      const targetX = Number.isFinite(Number(x)) ? Number(x) : record.viewport.width / 2;
      const targetY = Number.isFinite(Number(y)) ? Number(y) : record.viewport.height / 2;
      await tab.page.mouse.move(targetX, targetY);
      await tab.page.mouse.wheel(Number(deltaX) || 0, Number(deltaY) || 0);
      this.#bumpAction(tab);
      return { scrolled: { x: targetX, y: targetY, deltaX, deltaY } };
    });
  }

  async screenshot(chatSessionId, { fullPage = false, type = 'png' } = {}) {
    return this.#withLock(chatSessionId, async (record) => {
      const tab = record.tabs[record.activeTabIndex];
      const buf = await tab.page.screenshot({
        fullPage: Boolean(fullPage),
        type: type === 'jpeg' ? 'jpeg' : 'png'
      });
      return {
        url: tab.page.url(),
        bytes: buf.length,
        mime: type === 'jpeg' ? 'image/jpeg' : 'image/png',
        base64: buf.toString('base64')
      };
    });
  }

  async extract(chatSessionId, { selector, kind = 'text' } = {}) {
    return this.#withLock(chatSessionId, async (record) => {
      const tab = record.tabs[record.activeTabIndex];
      const sel = typeof selector === 'string' && selector.trim() ? selector : 'body';
      const locator = tab.page.locator(sel).first();
      let value;
      if (kind === 'html') value = await locator.innerHTML({ timeout: DEFAULT_TIMEOUT_MS });
      else if (kind === 'href') value = await locator.getAttribute('href', { timeout: DEFAULT_TIMEOUT_MS });
      else if (kind === 'value') value = await locator.inputValue({ timeout: DEFAULT_TIMEOUT_MS });
      else value = await locator.innerText({ timeout: DEFAULT_TIMEOUT_MS });
      const truncated = typeof value === 'string' && value.length > MAX_EXTRACT_BYTES
        ? value.slice(0, MAX_EXTRACT_BYTES) + '\n…[truncated]'
        : value;
      return { selector: sel, kind, value: truncated };
    });
  }

  async waitFor(chatSessionId, { selector, state = 'visible', timeoutMs = DEFAULT_TIMEOUT_MS } = {}) {
    if (typeof selector !== 'string' || !selector.trim()) {
      throw new Error('waitFor: selector is required');
    }
    const safeState = ['visible', 'hidden', 'attached', 'detached'].includes(state) ? state : 'visible';
    const safeTimeout = clampInt(timeoutMs, DEFAULT_TIMEOUT_MS, { min: 100, max: 60_000 });
    return this.#withLock(chatSessionId, async (record) => {
      const tab = record.tabs[record.activeTabIndex];
      await tab.page.locator(selector).first().waitFor({ state: safeState, timeout: safeTimeout });
      return { selector, state: safeState };
    });
  }

  async evaluate(chatSessionId, { expression } = {}) {
    if (typeof expression !== 'string' || !expression.trim()) {
      throw new Error('evaluate: expression must be a non-empty string');
    }
    if (expression.length > 4_000) {
      throw new Error('evaluate: expression too long (max 4000 chars)');
    }
    return this.#withLock(chatSessionId, async (record) => {
      const tab = record.tabs[record.activeTabIndex];
      const evalPromise = tab.page.evaluate((src) => {
        try {
          // eslint-disable-next-line no-new-func
          const fn = new Function(`return (async () => { return (${src}); })()`);
          return fn();
        } catch (err) {
          return { __evalError: true, message: String((err && err.message) || err) };
        }
      }, expression);

      const timeout = new Promise((_resolve, reject) => {
        const t = setTimeout(() => reject(new Error('evaluate: timed out')), MAX_EVAL_TIMEOUT_MS);
        t.unref?.();
      });

      const value = await Promise.race([evalPromise, timeout]);
      const safe = JSON.parse(JSON.stringify(value ?? null));
      return { value: safe };
    });
  }

  // ─── accessibility tree + id-resolved actions ─────────────────────────────
  //
  // The agent reads `tree` to get a compact XML where every interactive
  // element has a small integer `id`, then drives the page by passing
  // those ids to `clickById`/`typeById`/etc. The id-map is cached on
  // the active tab and invalidated by navigate(); attempting to use a
  // stale id surfaces a clean error rather than silently driving the
  // wrong element.

  async accessibilityTree(chatSessionId, { maxBytes = 64_000 } = {}) {
    return this.#withLock(chatSessionId, async (record) => {
      const tab = record.tabs[record.activeTabIndex];
      const now = Date.now();
      const currentUrl = tab.page.url();

      // Cache check: if we built a tree very recently AND nothing
      // state-changing happened since, the cached XML is still valid.
      // This catches the common Mistral-Small pattern of fetching tree
      // back-to-back after every action — burns LLM tokens for no
      // information gain. We invalidate aggressively (any state change
      // bumps `lastActionAt` past `latestTreeAt`).
      const cacheFresh =
        tab.latestTreeXml &&
        tab.latestIdMap &&
        tab.latestTreeUrl === currentUrl &&
        tab.latestTreeAt &&
        tab.latestTreeAt >= (tab.lastActionAt || 0) &&
        now - tab.latestTreeAt < TREE_CACHE_TTL_MS;
      if (cacheFresh) {
        // Re-truncate to the requested maxBytes (the caller may ask
        // for a smaller size than the previous fetch).
        let xml = tab.latestTreeXml;
        let truncated = tab.latestTreeTruncated;
        if (typeof xml === 'string' && xml.length > maxBytes) {
          const cut = xml.lastIndexOf('\n', maxBytes);
          xml = (cut > 0 ? xml.slice(0, cut) : xml.slice(0, maxBytes))
            + '\n<!-- …truncated; raise maxBytes or focus extract on a sub-tree -->';
          truncated = true;
        }
        return {
          url: currentUrl,
          title: tab.latestTreeTitle || '',
          nodeCount: tab.latestIdMap.size,
          truncated,
          cached: true,
          ageMs: now - tab.latestTreeAt,
          xml
        };
      }

      const result = await buildAccessibilityTree(tab.cdp);
      tab.latestIdMap = result.idMap;
      tab.latestTreeAt = now;
      tab.latestTreeUrl = currentUrl;
      tab.latestTreeTitle = await safeTitle(tab.page);
      let xml = result.xml;
      let truncated = false;
      if (typeof xml === 'string' && xml.length > maxBytes) {
        const cut = xml.lastIndexOf('\n', maxBytes);
        xml = (cut > 0 ? xml.slice(0, cut) : xml.slice(0, maxBytes))
          + '\n<!-- …truncated; raise maxBytes or focus extract on a sub-tree -->';
        truncated = true;
      }
      // Cache the *post-truncation* xml so subsequent calls of equal or
      // smaller maxBytes can hit cache without rebuilding. We also
      // store the original untruncated length so a larger-maxBytes call
      // can decide if it needs to rebuild.
      tab.latestTreeXml = xml;
      tab.latestTreeTruncated = truncated;
      return {
        url: currentUrl,
        title: tab.latestTreeTitle,
        nodeCount: result.nodeCount,
        truncated,
        cached: false,
        xml
      };
    });
  }

  async clickById(chatSessionId, { id, button = 'left', clickCount = 1, force = false } = {}) {
    const numericId = Number(id);
    if (!Number.isFinite(numericId)) throw new Error('clickById: id must be a number');
    return this.#withLock(chatSessionId, async (record) => {
      const tab = record.tabs[record.activeTabIndex];
      this.#mustHaveIdMap(tab, 'clickById');
      const result = await this.#withStaleIdRecovery(tab, numericId, 'clickById', async (locator, idForResult) => {
        await locator.click({ button, clickCount, timeout: DEFAULT_TIMEOUT_MS, force });
        return { clicked: { id: idForResult } };
      });
      this.#bumpAction(tab);
      return result;
    });
  }

  async typeById(chatSessionId, { id, text, clear = true, delay = 25 } = {}) {
    if (typeof text !== 'string') throw new Error('typeById: text must be a string');
    if (text.length > 5_000) throw new Error('typeById: text too long (max 5000 chars)');
    const numericId = Number(id);
    if (!Number.isFinite(numericId)) throw new Error('typeById: id must be a number');
    return this.#withLock(chatSessionId, async (record) => {
      const tab = record.tabs[record.activeTabIndex];
      this.#mustHaveIdMap(tab, 'typeById');
      const safeDelay = clampInt(delay, 25, { min: 0, max: 200 });
      const result = await this.#withStaleIdRecovery(tab, numericId, 'typeById', async (locator, idForResult) => {
        // Fill clears the field synchronously, but doesn't trigger
        // `keydown`/`keyup` listeners many SPA inputs rely on. After the
        // clear, type each character via the keyboard so autocomplete
        // and validation states fire as expected.
        if (clear) {
          await locator.fill('', { timeout: DEFAULT_TIMEOUT_MS });
        } else {
          await locator.click({ timeout: DEFAULT_TIMEOUT_MS, force: true });
        }
        await locator.pressSequentially(text, { delay: safeDelay });
        return { typed: { id: idForResult, length: text.length } };
      });
      this.#bumpAction(tab);
      return result;
    });
  }

  async pressById(chatSessionId, { id, key } = {}) {
    if (typeof key !== 'string' || !key) throw new Error('pressById: key is required');
    const numericId = Number(id);
    if (!Number.isFinite(numericId)) throw new Error('pressById: id must be a number');
    return this.#withLock(chatSessionId, async (record) => {
      const tab = record.tabs[record.activeTabIndex];
      this.#mustHaveIdMap(tab, 'pressById');
      const result = await this.#withStaleIdRecovery(tab, numericId, 'pressById', async (locator, idForResult) => {
        await locator.press(key, { timeout: DEFAULT_TIMEOUT_MS });
        return { pressed: key, id: idForResult };
      });
      this.#bumpAction(tab);
      return result;
    });
  }

  async scrollIntoView(chatSessionId, { id } = {}) {
    const numericId = Number(id);
    if (!Number.isFinite(numericId)) throw new Error('scrollIntoView: id must be a number');
    return this.#withLock(chatSessionId, async (record) => {
      const tab = record.tabs[record.activeTabIndex];
      this.#mustHaveIdMap(tab, 'scrollIntoView');
      const result = await this.#withStaleIdRecovery(tab, numericId, 'scrollIntoView', async (locator, idForResult) => {
        await locator.scrollIntoViewIfNeeded({ timeout: DEFAULT_TIMEOUT_MS });
        return { scrolledIntoView: idForResult };
      });
      // Scrolling can change which elements are in/out of viewport but
      // doesn't mutate the DOM — bump anyway so a subsequent `tree`
      // call refreshes (the `name`/`role` of nodes won't change but
      // off-screen elements may now matter).
      this.#bumpAction(tab);
      return result;
    });
  }

  async hoverById(chatSessionId, { id } = {}) {
    const numericId = Number(id);
    if (!Number.isFinite(numericId)) throw new Error('hoverById: id must be a number');
    return this.#withLock(chatSessionId, async (record) => {
      const tab = record.tabs[record.activeTabIndex];
      this.#mustHaveIdMap(tab, 'hoverById');
      const result = await this.#withStaleIdRecovery(tab, numericId, 'hoverById', async (locator, idForResult) => {
        await locator.hover({ timeout: DEFAULT_TIMEOUT_MS });
        return { hovered: idForResult };
      });
      this.#bumpAction(tab);
      return result;
    });
  }

  // ─── stability + batched actions ──────────────────────────────────────────
  //
  // After any mutation (click, type, navigate, …) we wait for the page
  // to "settle" before the next observation. The strategy is borrowed
  // from magnitude-browser-agent's `PageStabilityAnalyzer` (Apache 2.0):
  //   · domcontentloaded — usually instant, costs nothing
  //   · network-idle for `networkIdleMs` — best-effort, soft-fails
  //   · plus a hard `timeoutMs` ceiling so streaming sites don't lock us
  //
  // We deliberately skip the visual-pixel-diff check (also in magnitude
  // but disabled by default for cost reasons).

  async waitForStability(chatSessionId, { timeoutMs = 5_000, networkIdleMs = 500 } = {}) {
    const safeTimeout = clampInt(timeoutMs, 5_000, { min: 100, max: 30_000 });
    const safeIdle = clampInt(networkIdleMs, 500, { min: 0, max: 10_000 });
    return this.#withLock(chatSessionId, async (record) => {
      const tab = record.tabs[record.activeTabIndex];
      const start = Date.now();
      try {
        await Promise.race([
          (async () => {
            try { await tab.page.waitForLoadState('domcontentloaded', { timeout: safeTimeout }); }
            catch { /* may already be loaded */ }
            if (safeIdle > 0) {
              try { await tab.page.waitForLoadState('networkidle', { timeout: safeIdle }); }
              catch { /* network never settled — common on sites with telemetry; not an error */ }
            }
          })(),
          new Promise((resolve) => {
            const t = setTimeout(resolve, safeTimeout);
            t.unref?.();
          })
        ]);
      } catch {
        // Stability is best-effort. Falling through is the right move
        // for the agent loop.
      }
      return { waitedMs: Date.now() - start };
    });
  }

  // Run an array of actions sequentially, waiting for stability after
  // each. Returns per-step results so the caller can see what worked
  // and what didn't. By default, an action error halts the batch; set
  // `continueOnError: true` to log + continue (used by the high-level
  // verbs which want to know about every failure but still drive the
  // page forward).
  //
  // Each `step` is a `{ action: string, ...args }` object matching the
  // single-action signatures elsewhere in this file. `wait` (string
  // selector or `{ ms: number }`) is also accepted.
  async runActions(chatSessionId, steps, { continueOnError = false, stabilityTimeoutMs = 4_000 } = {}) {
    if (!Array.isArray(steps) || !steps.length) {
      throw new Error('runActions: steps must be a non-empty array');
    }
    if (steps.length > 25) {
      throw new Error('runActions: too many steps (max 25)');
    }
    const results = [];
    for (let i = 0; i < steps.length; i++) {
      const step = steps[i];
      const action = step && typeof step === 'object' ? String(step.action || '') : '';
      try {
        let result;
        switch (action) {
          case 'click':           result = await this.click(chatSessionId, step); break;
          case 'click_id':        result = await this.clickById(chatSessionId, step); break;
          case 'type':            result = await this.type(chatSessionId, step); break;
          case 'type_id':         result = await this.typeById(chatSessionId, step); break;
          case 'press':           result = await this.press(chatSessionId, step); break;
          case 'press_id':        result = await this.pressById(chatSessionId, step); break;
          case 'scroll':          result = await this.scroll(chatSessionId, step); break;
          case 'scroll_into_view': result = await this.scrollIntoView(chatSessionId, step); break;
          case 'hover_id':        result = await this.hoverById(chatSessionId, step); break;
          case 'navigate':        result = await this.navigate(chatSessionId, step); break;
          case 'wait_selector':   result = await this.waitFor(chatSessionId, step); break;
          case 'wait_ms': {
            const ms = clampInt(step.ms, 500, { min: 0, max: 10_000 });
            await new Promise((r) => { const t = setTimeout(r, ms); t.unref?.(); });
            result = { waitedMs: ms };
            break;
          }
          default:
            throw new Error(`runActions: unknown step action "${action}"`);
        }
        results.push({ index: i, action, ok: true, result });
      } catch (err) {
        results.push({ index: i, action, ok: false, error: err.message });
        if (!continueOnError) {
          return { completed: false, stoppedAt: i, steps: results };
        }
      }
      await this.waitForStability(chatSessionId, { timeoutMs: stabilityTimeoutMs }).catch(() => {});
    }
    return { completed: true, steps: results };
  }

  // ─── content snapshot (for the `extract` verb) ───────────────────────────
  //
  // Returns the active page's HTML with same-origin iframe bodies
  // inlined (see `getFullPageContent` at the bottom of this file). The
  // verb pipes this through a markdown serializer + the screenshot to
  // give the LLM a "what's on this page" view richer than the a11y
  // tree alone.
  async getPageContent(chatSessionId, { maxBytes = 200_000 } = {}) {
    return this.#withLock(chatSessionId, async (record) => {
      const tab = record.tabs[record.activeTabIndex];
      const result = await getFullPageContent(tab.page, { maxBytes });
      return {
        url: tab.page.url(),
        title: await safeTitle(tab.page),
        ...result
      };
    });
  }

  // ─── helpers used by the id-resolved actions ──────────────────────────────
  #mustHaveIdMap(tab, opName) {
    if (!tab.latestIdMap || !tab.latestIdMap.size) {
      throw new Error(
        `${opName}: no accessibility tree on this tab. Call \`accessibilityTree\` (action: "tree") first.`
      );
    }
    // Maps older than 60s on a long-lived page are usually still valid
    // (alumnium re-fetches per step rather than caching at all). We
    // expose `latestTreeAt` in the tab snapshot but don't auto-expire —
    // that's the verb's job.
  }

  // Bump `lastActionAt` so the next `accessibilityTree` call invalidates
  // any cached tree. Also clears `latestTreeXml` outright so a stale
  // cached XML can't accidentally be returned by a different code path.
  #bumpAction(tab) {
    tab.lastActionAt = Date.now();
    tab.latestTreeXml = null;
    tab.latestTreeTitle = null;
    tab.latestTreeUrl = null;
    tab.latestTreeTruncated = false;
  }

  // Run an id-resolved action with stale-id auto-recovery.
  //
  // The agent passes a simplified id from the most recent tree. By the
  // time the click actually fires, the page may have re-rendered (a
  // common React pattern after an autocomplete update, modal close,
  // etc.) and the id no longer resolves. Without recovery, we'd
  // surface an opaque Playwright timeout and force the agent to spend
  // a turn re-fetching the tree.
  //
  // Strategy:
  //   1. Resolve the locator from the current id-map. If the backend
  //      node is gone (`pushNodesByBackendIdsToFrontend` returns no
  //      nodeId), step 3 fires immediately.
  //   2. Run the user's action. If Playwright reports timeout / not
  //      attached / detached, step 3 fires.
  //   3. Refresh the tree once. Try to find the same element by
  //      `backendDOMNodeId` first (DOM nodes that survived the
  //      re-render keep the same backend id) then fall back to
  //      `role+name` match (handles the React unmount-and-remount case
  //      where the node identity actually changed but the accessible
  //      label didn't).
  //   4. If found, retry once with the new locator. If still missing,
  //      surface a clear "id was: <role> '<name>'; not in refreshed
  //      tree" error so the agent knows what they were targeting.
  //
  // The retry result includes `{ retriedFrom, refreshed: true }` so the
  // tool layer can render the recovery in the dock activity log.
  async #withStaleIdRecovery(tab, simplifiedId, opName, runWithLocator) {
    let firstError;
    try {
      const locator = await locatorForId(tab.page, tab.latestIdMap, tab.cdp, simplifiedId);
      return await runWithLocator(locator, simplifiedId);
    } catch (err) {
      firstError = err;
    }

    // Auto-refresh once. We deliberately bypass the cache TTL — a
    // failure means the cached tree is wrong by definition.
    const oldEntry = tab.latestIdMap.get(simplifiedId);
    let result;
    try {
      result = await buildAccessibilityTree(tab.cdp);
    } catch {
      throw firstError;
    }
    tab.latestIdMap = result.idMap;
    tab.latestTreeAt = Date.now();
    tab.latestTreeUrl = tab.page.url();
    tab.latestTreeXml = result.xml;
    tab.latestTreeTitle = await safeTitle(tab.page);
    tab.latestTreeTruncated = false;

    if (!oldEntry) throw firstError;

    // Find the same element in the refreshed tree.
    let newId = null;
    if (oldEntry.backendDOMNodeId != null) {
      for (const [simpId, entry] of result.idMap) {
        if (entry.backendDOMNodeId === oldEntry.backendDOMNodeId) {
          newId = simpId;
          break;
        }
      }
    }
    if (newId == null && oldEntry.name && oldEntry.role) {
      // Match by role+name. If multiple nodes match (rare), prefer the
      // first one — it's almost always the right element since the
      // agent referenced one specific id.
      for (const [simpId, entry] of result.idMap) {
        if (entry.role === oldEntry.role && entry.name === oldEntry.name) {
          newId = simpId;
          break;
        }
      }
    }
    if (newId == null) {
      const desc = oldEntry.name
        ? `${oldEntry.role} "${oldEntry.name}"`
        : oldEntry.role || 'element';
      throw new Error(
        `${opName}: id ${simplifiedId} (was: ${desc}) is no longer in the page. ` +
        `The tree has been refreshed automatically — call \`tree\` to see current ids.`
      );
    }

    // Retry once with the new id.
    const retryLocator = await locatorForId(tab.page, tab.latestIdMap, tab.cdp, newId);
    const retryResult = await runWithLocator(retryLocator, newId);
    return {
      ...retryResult,
      retriedFrom: simplifiedId,
      refreshed: true
    };
  }

  // Live mouse from the renderer's canvas. Bypasses the op queue — these
  // are cheap fire-and-forget CDP calls and serialising them would make
  // the live view feel laggy.
  async dispatchMouse(chatSessionId, { type, x, y, button = 'left', clickCount = 1, deltaX = 0, deltaY = 0 } = {}) {
    const record = this.#mustGet(chatSessionId);
    const tab = record.tabs[record.activeTabIndex];
    const map = {
      move: 'mouseMoved',
      down: 'mousePressed',
      up: 'mouseReleased',
      wheel: 'mouseWheel'
    };
    const cdpType = map[type];
    if (!cdpType) throw new Error(`dispatchMouse: unknown type '${type}'`);
    const params = {
      type: cdpType,
      x: clampInt(x, 0, { min: 0, max: 4096 }),
      y: clampInt(y, 0, { min: 0, max: 4096 }),
      button,
      clickCount: clampInt(clickCount, 1, { min: 0, max: 3 })
    };
    if (cdpType === 'mouseWheel') {
      params.deltaX = Number(deltaX) || 0;
      params.deltaY = Number(deltaY) || 0;
    }
    await tab.cdp.send('Input.dispatchMouseEvent', params);
    record.lastActivityAt = Date.now();
  }

  async dispatchKey(chatSessionId, { type, key, code, text, modifiers = 0 } = {}) {
    const record = this.#mustGet(chatSessionId);
    const tab = record.tabs[record.activeTabIndex];
    const cdpType =
      type === 'down' ? 'keyDown' :
      type === 'up' ? 'keyUp' :
      type === 'char' ? 'char' :
      null;
    if (!cdpType) throw new Error(`dispatchKey: unknown type '${type}'`);
    await tab.cdp.send('Input.dispatchKeyEvent', {
      type: cdpType,
      key: typeof key === 'string' ? key : undefined,
      code: typeof code === 'string' ? code : undefined,
      text: typeof text === 'string' ? text : undefined,
      modifiers: Number(modifiers) || 0
    });
    record.lastActivityAt = Date.now();
  }

  async resize(chatSessionId, { width, height } = {}) {
    return this.#withLock(chatSessionId, async (record) => {
      const w = clampInt(width, record.viewport.width, { min: 320, max: 2560 });
      const h = clampInt(height, record.viewport.height, { min: 240, max: 1600 });
      if (w === record.viewport.width && h === record.viewport.height) return record.viewport;
      record.viewport = { width: w, height: h };
      // Resize every tab so switching tabs doesn't snap back to old size.
      for (const tab of record.tabs) {
        try { await tab.page.setViewportSize({ width: w, height: h }); } catch { /* page closed */ }
      }
      const active = record.tabs[record.activeTabIndex];
      if (active && active.screencasting) {
        try { await active.cdp.send('Page.stopScreencast'); } catch { /* ignore */ }
        await this.#startScreencast(record, active);
      }
      return record.viewport;
    });
  }

  async ackScreencastFrame(chatSessionId, frameId) {
    const record = this._sessions.get(chatSessionId);
    if (!record || record.destroyed) return;
    const tab = record.tabs[record.activeTabIndex];
    if (!tab) return;
    try {
      await tab.cdp.send('Page.screencastFrameAck', { sessionId: Number(frameId) });
    } catch (err) {
      if (!/Target closed|session closed|protocol error/i.test(err.message || '')) {
        this._logger.warn({ err }, 'browser.ack_failed');
      }
    }
  }

  async clearProfile(chatSessionId) {
    if (typeof chatSessionId !== 'string' || !VALID_CHAT_SESSION_ID.test(chatSessionId)) {
      throw new Error('clearProfile: invalid chatSessionId');
    }
    const inUse = this._sessions.get(chatSessionId);
    if (inUse && !inUse.destroyed) {
      throw new Error('clearProfile: close the session first');
    }
    const dir = workingProfileDir(this._agentDir, chatSessionId);
    if (existsSync(dir)) await rm(dir, { recursive: true, force: true });
    return { cleared: true, dir };
  }

  // ─── internal ─────────────────────────────────────────────────────────────

  #mustGet(chatSessionId) {
    const record = this._sessions.get(chatSessionId);
    if (!record) throw new Error(`No browser session for chat ${chatSessionId}. Open one first.`);
    if (record.destroyed) throw new Error(`Browser session for chat ${chatSessionId} is closed.`);
    return record;
  }

  async #withLock(chatSessionId, fn) {
    const record = this.#mustGet(chatSessionId);
    const next = (record.queue || Promise.resolve()).then(() => fn(record));
    record.queue = next.catch(() => {});
    record.lastActivityAt = Date.now();
    try {
      const out = await next;
      // Sync URL/title for the active tab so the snapshot stays fresh.
      try {
        const tab = record.tabs[record.activeTabIndex];
        if (tab) {
          tab.url = tab.page.url();
          tab.title = await safeTitle(tab.page);
        }
      } catch { /* page may have closed */ }
      this.emit('updated', this.#snapshot(record));
      return out;
    } catch (err) {
      err.chatSessionId = chatSessionId;
      throw err;
    }
  }

  async #startScreencast(record, tab) {
    try {
      await tab.cdp.send('Page.startScreencast', {
        format: 'jpeg',
        quality: record.quality,
        maxWidth: record.viewport.width,
        maxHeight: record.viewport.height,
        everyNthFrame: 1
      });
      tab.screencasting = true;
    } catch (err) {
      this._logger.warn({ err }, 'browser.screencast_start_failed');
    }
  }

  async #switchActiveTab(record, index) {
    if (index === record.activeTabIndex) return;
    const old = record.tabs[record.activeTabIndex];
    if (old && old.screencasting) {
      try { await old.cdp.send('Page.stopScreencast'); } catch { /* ignore */ }
      old.screencasting = false;
    }
    record.activeTabIndex = index;
    const next = record.tabs[index];
    await this.#startScreencast(record, next);
    this.emit('updated', this.#snapshot(record));
  }

  #wireContext(record) {
    record.context.on('close', () => {
      this.#destroyRecord(record).catch(() => {});
    });
    // Auto-track `window.open` / target=_blank style new pages so they
    // appear as tabs in the renderer instead of being orphaned.
    record.context.on('page', async (page) => {
      // Skip the initial page — it's already in record.tabs.
      if (record.tabs.some((t) => t.page === page)) return;
      if (record.tabs.length >= MAX_TABS_PER_SESSION) {
        try { await page.close(); } catch { /* ignore */ }
        return;
      }
      let cdp;
      try { cdp = await record.context.newCDPSession(page); }
      catch { return; }
      const tab = {
        page, cdp,
        url: page.url(), title: '', screencasting: false,
        latestIdMap: null, latestTreeAt: 0
      };
      record.tabs.push(tab);
      this.#wireTab(record, tab);
      this.emit('updated', this.#snapshot(record));
    });
  }

  #wireTab(record, tab) {
    tab.cdp.on('Page.screencastFrame', (payload) => {
      record.lastActivityAt = Date.now();
      // Only emit frames from the active tab — switching tabs starts a
      // fresh screencast on the new one and stops the old one.
      if (record.tabs[record.activeTabIndex] !== tab) return;
      this.emit('frame', {
        chatSessionId: record.chatSessionId,
        frameId: payload.sessionId,
        data: payload.data,
        metadata: payload.metadata
      });
    });
    tab.page.on('framenavigated', (frame) => {
      if (frame !== tab.page.mainFrame()) return;
      tab.url = tab.page.url();
      this.emit('updated', this.#snapshot(record));
    });
    tab.page.on('close', () => {
      // User clicked the tab's [x] in the actual Chrome window — drop it
      // from our model. Don't dispose the whole session.
      const i = record.tabs.indexOf(tab);
      if (i < 0) return;
      record.tabs.splice(i, 1);
      if (record.tabs.length === 0) {
        // No tabs left → close the whole session. Same as if Chrome itself
        // had been closed.
        this.#destroyRecord(record).catch(() => {});
        return;
      }
      const newActive = Math.max(0, Math.min(record.activeTabIndex, record.tabs.length - 1));
      this.#switchActiveTab(record, newActive).catch(() => {});
    });
  }

  async #destroyRecord(record) {
    if (record.destroyed) return;
    record.destroyed = true;
    this._sessions.delete(record.chatSessionId);

    if (record.tabActivityTimer) {
      clearInterval(record.tabActivityTimer);
      record.tabActivityTimer = null;
    }

    for (const tab of record.tabs) {
      if (tab.screencasting) {
        try { await tab.cdp.send('Page.stopScreencast'); } catch { /* ignore */ }
        tab.screencasting = false;
      }
      try { await tab.cdp.detach(); } catch { /* ignore */ }
    }
    try { await record.context.close(); } catch { /* ignore */ }
    // Incognito mode owns its own Browser handle (chromium.launch()
    // returns one). Persistent-context mode doesn't — closing the
    // context kills the process. Close the handle explicitly so the
    // chromium subprocess actually exits.
    if (record.browserHandle) {
      try { await record.browserHandle.close(); } catch { /* ignore */ }
    }

    this._logger.info({ chatSessionId: record.chatSessionId }, 'browser.session_closed');
    this.emit('closed', { chatSessionId: record.chatSessionId });
  }

  // ─── tab auto-switch tracker (B4) ────────────────────────────────────────
  //
  // Borrowed from magnitude-browser-agent's `tabs.ts`: we inject a tiny
  // init-script that records `window.__occLastActivity = Date.now()` on
  // every mousedown / keydown / scroll / visibilitychange. Then we poll
  // every 200ms across all tabs and snap the agent's "active tab" to
  // whichever page had the most recent activity.
  //
  // This solves the "click opens a new tab and the agent keeps acting
  // on the original one" bug. The most recent activity wins, so a new
  // tab opening from an OAuth flow or a `target=_blank` redirect
  // automatically becomes the agent's focus.
  //
  // Off-switch: pass `tabAutoSwitch: false` in settings.browser to skip
  // installing the tracker. Some agents legitimately drive multiple
  // tabs in parallel (price comparison, ticket multi-buy) and would be
  // confused by auto-switch.
  // ─── stealth init script ──────────────────────────────────────────────────
  //
  // Even with `--enable-automation` stripped, Playwright still leaves a
  // few breadcrumbs that bot-detection scripts look for:
  //   · `navigator.webdriver` is `true` on some Chromium builds.
  //   · `navigator.plugins.length` is 0 on a freshly-launched profile.
  //   · `navigator.languages` is empty.
  //   · `window.chrome` is missing or stub-only.
  //
  // We patch the obvious ones in an init-script. This is the same
  // pattern as puppeteer-extra-plugin-stealth (which we don't depend
  // on — too heavy, too many transitive deps for the small win). The
  // patches run before any page script, so site detection scripts see
  // the patched values.
  async #installStealthInitScript(record) {
    try {
      await record.context.addInitScript(() => {
        // navigator.webdriver — the most common detection vector.
        try {
          Object.defineProperty(Navigator.prototype, 'webdriver', {
            get: () => undefined,
            configurable: true
          });
        } catch { /* property may already be patched / locked */ }

        // navigator.languages — empty array on a fresh profile.
        try {
          if (!navigator.languages || navigator.languages.length === 0) {
            Object.defineProperty(Navigator.prototype, 'languages', {
              get: () => ['en-US', 'en'],
              configurable: true
            });
          }
        } catch { /* ignore */ }

        // window.chrome — present on real Chrome, missing on stripped
        // builds. Detection scripts check for `window.chrome.runtime`
        // (or just `window.chrome`). Provide a minimal stub.
        try {
          if (!window.chrome) {
            // eslint-disable-next-line no-undef
            window.chrome = { runtime: {} };
          } else if (!window.chrome.runtime) {
            window.chrome.runtime = {};
          }
        } catch { /* ignore */ }

        // Permissions API quirk: Notification permission returns
        // 'denied' on automated Chrome but 'default' on real Chrome
        // until the user actually denies. Patch only when the page
        // queries for it.
        try {
          const orig = navigator.permissions && navigator.permissions.query;
          if (orig) {
            navigator.permissions.query = (params) => (
              params && params.name === 'notifications'
                ? Promise.resolve({ state: Notification.permission })
                : orig.call(navigator.permissions, params)
            );
          }
        } catch { /* ignore */ }
      });
    } catch (err) {
      this._logger.warn({ err }, 'browser.stealth_init_script_failed');
    }
  }

  async #installTabActivityTracker(record) {
    try {
      await record.context.addInitScript(() => {
        if (window.__occLastActivity != null) return;   // double-injection guard
        window.__occLastActivity = Date.now();
        const bump = () => { window.__occLastActivity = Date.now(); };
        const opts = { capture: true, passive: true };
        for (const ev of ['mousedown', 'keydown', 'scroll', 'visibilitychange', 'click', 'input']) {
          window.addEventListener(ev, bump, opts);
        }
      });
    } catch (err) {
      this._logger.warn({ err }, 'browser.tab_tracker_install_failed');
      return;
    }

    record.tabActivityEnabled = true;
    record.tabActivityTimer = setInterval(() => {
      this.#checkTabActivity(record).catch(() => {});
    }, 200);
    record.tabActivityTimer.unref?.();
  }

  async #checkTabActivity(record) {
    if (record.destroyed || !record.tabActivityEnabled) return;
    if (record.tabs.length < 2) return;        // single-tab → nothing to switch to
    let bestIdx = record.activeTabIndex;
    let bestTs = -1;
    // Read each tab's most-recent activity timestamp. Iterating
    // serially keeps CDP traffic light; 200ms cadence is plenty.
    for (let i = 0; i < record.tabs.length; i++) {
      const tab = record.tabs[i];
      if (!tab || !tab.page || tab.page.isClosed?.()) continue;
      try {
        const ts = await tab.page.evaluate(() => window.__occLastActivity || 0);
        if (typeof ts === 'number' && ts > bestTs) {
          bestTs = ts;
          bestIdx = i;
        }
      } catch {
        // Page may be navigating. Skip; we'll try again on the next tick.
      }
    }
    if (bestIdx !== record.activeTabIndex) {
      // Acquire the lock briefly so we don't race a concurrent agent
      // action on the current active tab.
      await this.#withLock(record.chatSessionId, async () => {
        if (record.destroyed) return;
        if (bestIdx === record.activeTabIndex) return;
        await this.#switchActiveTab(record, bestIdx);
      }).catch(() => {});
    }
  }

  #snapshot(record) {
    return {
      chatSessionId: record.chatSessionId,
      mode: record.mode,
      engine: record.engine,
      isIncognito: record.isIncognito,
      usingRealProfile: record.usingRealProfile,
      profileSource: record.profileSource,
      channel: record.channel,
      // Convenience flag for the dock / `status` action: are we on
      // the user's installed Chrome/Edge (true), or did we fall back
      // to Playwright's bundled Chromium binary (false)?
      usingBundledChromium: !record.channel,
      viewport: record.viewport,
      quality: record.quality,
      activeTabIndex: record.activeTabIndex,
      tabs: record.tabs.map((tab, i) => ({
        index: i,
        url: tab.url,
        title: tab.title,
        active: i === record.activeTabIndex,
        // True iff the tab has a fresh accessibility id-map cached, so
        // the renderer can show "tree ready" / "tree stale" hints if
        // we ever surface that. Doesn't expose the map itself.
        hasTree: !!tab.latestIdMap,
        treeAgeMs: tab.latestTreeAt ? Date.now() - tab.latestTreeAt : null
      })),
      createdAt: record.createdAt,
      lastActivityAt: record.lastActivityAt,
      destroyed: record.destroyed
    };
  }
}

// ─── tiny helpers ───────────────────────────────────────────────────────────

function normalizeUrl(input) {
  const value = String(input).trim();
  if (/^about:/i.test(value)) return value;
  if (/^https?:\/\//i.test(value)) return value;
  // Bare hostname → assume https. Cleartext http requires explicit `http://`.
  return `https://${value}`;
}

async function safeTitle(page) {
  try { return await page.title(); }
  catch { return ''; }
}

// ─── helpers exported for the agent verbs ────────────────────────────────────
//
// These let `agent-verbs.js` reach into a session without pulling in
// half of `browser-manager.js`'s state. They're written as free
// functions over a Playwright `Page`/`Frame` so tests can call them
// without spinning up a manager.

// Inline same-origin iframe bodies into the parent page's HTML.
// Borrowed conceptually from magnitude's `getFullPageContent` (Apache
// 2.0 — see `reference/magnitude-browser-agent/.../browserAgent.ts`).
// Cross-origin iframes return null content via `frame.content()` on
// most pages and are skipped silently.
//
// Used by the `extract` verb so embedded checkout / video / form
// widgets don't disappear from the markdown view we hand to the LLM.
export async function getFullPageContent(page, { maxBytes = 200_000 } = {}) {
  // Build a {selector → inlined HTML body} map by walking child frames.
  // We use frame URL as the key because Playwright doesn't expose CDP
  // frameIds; identical URLs collapse, which is fine — duplicate
  // iframes carry the same content.
  const inlines = [];
  const frames = page.frames().filter((f) => f !== page.mainFrame());
  for (const frame of frames) {
    try {
      const body = await frame.evaluate(() => document.body?.innerHTML || '');
      if (!body) continue;
      const url = frame.url() || '';
      inlines.push({ url, body });
    } catch {
      // Cross-origin or detached. Skip.
    }
  }

  let html;
  try {
    html = await page.content();
  } catch (err) {
    return { html: '', truncated: false, error: err.message };
  }

  if (!inlines.length) {
    if (html.length > maxBytes) {
      return { html: html.slice(0, maxBytes) + '\n<!-- truncated -->', truncated: true };
    }
    return { html, truncated: false };
  }

  // Replace every <iframe …src="<url>"…> tag with a marker div carrying
  // the inlined body. We don't try to do this in DOM-land via cheerio
  // — it'd be a heavy dep just for this. The regex covers the common
  // cases (single-line and multi-line `<iframe>` tags); rare attribute
  // orderings just survive as their original tag.
  for (const { url, body } of inlines) {
    if (!url) continue;
    const escapedUrl = url.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const re = new RegExp(`<iframe[^>]*src=["']${escapedUrl}["'][^>]*>[^<]*</iframe>`, 'gi');
    html = html.replace(
      re,
      `<div data-was-iframe="${url.replace(/"/g, '&quot;')}">${body}</div>`
    );
  }

  if (html.length > maxBytes) {
    return { html: html.slice(0, maxBytes) + '\n<!-- truncated -->', truncated: true };
  }
  return { html, truncated: false };
}
