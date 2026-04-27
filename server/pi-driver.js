import {
  AuthStorage,
  ModelRegistry,
  SessionManager,
  createAgentSessionFromServices,
  createAgentSessionServices,
  getAgentDir
} from '@mariozechner/pi-coding-agent';
import { mkdir, readFile, writeFile, readdir, stat, unlink, rm } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { homedir, hostname } from 'node:os';
import { dirname, join, resolve, sep } from 'node:path';
import { randomUUID } from 'node:crypto';
import { execFile, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const PI_DRIVER_DIR = dirname(fileURLToPath(import.meta.url));
const BLANK_TEMPLATE_PATH = resolve(PI_DRIVER_DIR, 'lib', 'pptx', 'blank-template.pptx');
import { createApprovalExtension, createRequestUserInputTool } from './session-enhancers.js';
import { createAgentTool, createGetSubagentResultTool, createSteerSubagentTool } from './subagent-tools.js';
import { createPresentationTools } from './lib/pptx/tools.js';
import { ZipFs } from './lib/pptx/zip-fs.js';
import { readSlideOrder, readRels } from './lib/pptx/parts.js';
import { validateDeckZip } from './lib/pptx/validate.js';
import { buildSlideView, readDeckLayout } from './lib/pptx/thumbnails.js';
import * as deckOps from './lib/pptx/operations.js';
import { createDocumentTools } from './lib/docx/tools.js';
import { createOfficeBridgeTools } from './lib/office-bridge/office-tools.js';
import { createBrowserTools } from './lib/browser/browser-tools.js';
import { completeSimple } from '@mariozechner/pi-ai';
import { ZipFs as DocxZipFs } from './lib/docx/zip-fs.js';
import { readParagraphs, readDocTitle, buildDocView, paragraphPlainText } from './lib/docx/parts.js';
import { validateDocxZip } from './lib/docx/validate.js';
import { buildBlankDocxBuffer } from './lib/docx/blank-template.js';
import {
  applyDocOperationInternal as applyDocOperationDispatch,
  describeOp as describeDocOp
} from './lib/docx/operations.js';
import { SubagentManager } from './subagent-manager.js';
import { refreshRegistry, getAgentConfig, listAgents } from './agent-registry.js';
import { generateTitle, shouldAutoTitle, hasEnoughTranscript } from './title-generator.js';
import { generateSuggestions } from './suggestions-generator.js';
import { pickCheapModel } from './cheap-model.js';
import { logger } from './logger.js';
import {
  normalizeAutomation,
  computeNextRunAt as computeAutomationNextRunAt,
  pickDueAutomations,
  applyRunResult as applyAutomationResult,
  previewNextRuns as previewAutomationNextRuns,
  snapshotAutomation
} from './lib/automations.js';

const MAX_HISTORY_EVENTS_PER_SESSION = 500;
const MAX_SSE_SUBSCRIBERS = 20;
const MAX_COMMAND_OUTPUT = 240_000;
const DEV_SERVER_LOG_LIMIT = 120_000;

const KANBAN_COLUMNS = [
  { id: 'backlog', title: 'Backlog' },
  { id: 'ready', title: 'Ready' },
  { id: 'running', title: 'Running' },
  { id: 'review', title: 'Review' },
  { id: 'done', title: 'Done' }
];

const DEFAULT_AGENT_PROFILES = [
  {
    id: 'default',
    name: 'Default',
    description: 'Use the selected model and normal chat settings.',
    model: null,
    thinkingLevel: '',
    systemPrompt: ''
  },
  {
    id: 'planner',
    name: 'Planner',
    description: 'Bias toward up-front plans, risks, and small execution steps.',
    model: null,
    thinkingLevel: 'high',
    systemPrompt: 'Start substantial coding work with a concise implementation plan, then execute incrementally. Surface risks and verification steps before making broad changes.'
  },
  {
    id: 'reviewer',
    name: 'Reviewer',
    description: 'Focus on bugs, regressions, and review-quality feedback.',
    model: null,
    thinkingLevel: 'high',
    systemPrompt: 'Review code with a bug-first stance. Prioritize correctness, security, regressions, missing tests, and concrete file references. Keep summaries secondary to findings.'
  },
  {
    id: 'fast-fix',
    name: 'Fast fix',
    description: 'Prefer narrow patches and quick verification.',
    model: null,
    thinkingLevel: 'medium',
    systemPrompt: 'Prefer the smallest coherent fix. Avoid unrelated refactors. Verify with the fastest relevant checks.'
  }
];

const ARTIFACTS_MODES = new Set(['off', 'markers']);

// Per-workspace "project type" — controls which UI panels and starter prompts
// the renderer surfaces for that project. Multi-select: a workspace can be
// tagged with one or more types (union semantics in the renderer's resolver).
// Default is `code` so every existing workspace keeps current dev-tool chrome.
export const PROJECT_TYPES = new Set(['code', 'research', 'writing', 'presentation']);
export const DEFAULT_PROJECT_TYPES = ['code'];

// Per-workspace feature override allow-list. The renderer resolves each
// feature as: explicit override > union of selected types' defaults. Stored
// sparsely — a missing key means "use the type-derived default".
export const FEATURE_KEYS = new Set([
  'git', 'review', 'artifacts', 'minimap',
  'devScripts', 'starters', 'browser'
]);

// Bumped when the on-disk catalog format changes in a way that requires a
// data wipe. v2 = projects must have a user-selected folder; folderless
// "Standalone" / sandboxed workspaces are no longer valid.
const CATALOG_SCHEMA_VERSION = 2;

export function normalizeSettings(raw) {
  const source = raw && typeof raw === 'object' ? raw : {};
  const rawMode = typeof source.artifactsMode === 'string' ? source.artifactsMode : 'off';
  return {
    autoTitleEnabled: source.autoTitleEnabled !== false,
    autoSuggestionsEnabled: source.autoSuggestionsEnabled !== false,
    artifactsMode: ARTIFACTS_MODES.has(rawMode) ? rawMode : 'off',
    browser: normalizeBrowserSettings(source.browser)
  };
}

// Browser config nested under `settings.browser`. Lives outside
// normalizeSettings so the test suite can exercise it directly and the
// shape of the returned object stays stable when new fields are added.
//
//   engine — `auto` (default), `chrome`, `msedge`, or `bundled`. Drives
//            which Chromium binary BrowserManager.open launches; `auto`
//            falls through to the platform-detected install with a final
//            fallback to Playwright's bundled chromium.
//   mode   — `user` (default), `incognito`, `sandbox`, or `direct`.
//            Controls how cookies / sessions persist. See
//            `.claude/skills/browser/SKILL.md` for the user-facing
//            descriptions.
const BROWSER_ENGINES = new Set([
  'auto', 'bundled',
  'chrome', 'msedge',
  'brave', 'opera', 'vivaldi', 'arc'
]);
const BROWSER_MODES = new Set(['user', 'incognito', 'sandbox', 'direct']);
function normalizeBrowserSettings(raw) {
  const source = raw && typeof raw === 'object' ? raw : {};
  return {
    engine: BROWSER_ENGINES.has(source.engine) ? source.engine : 'auto',
    mode: BROWSER_MODES.has(source.mode) ? source.mode : 'user'
  };
}

function normalizeWorkspace(raw) {
  const ws = raw && typeof raw === 'object' ? { ...raw } : {};
  ws.id = ws.id || randomUUID();
  ws.title = String(ws.title || 'Project');
  ws.path = ws.path ? resolve(ws.path) : ws.path;
  ws.dataDir = ws.dataDir ? resolve(ws.dataDir) : (ws.path ? resolve(ws.path) : ws.path);
  ws.linked = Boolean(ws.linked);
  ws.createdAt = ws.createdAt || new Date().toISOString();
  ws.devScript = typeof ws.devScript === 'string' ? ws.devScript : '';
  ws.setupScript = typeof ws.setupScript === 'string' ? ws.setupScript : '';
  ws.cleanupScript = typeof ws.cleanupScript === 'string' ? ws.cleanupScript : '';
  ws.defaultBranch = typeof ws.defaultBranch === 'string' ? ws.defaultBranch : '';
  ws.kanbanIssueIds = Array.isArray(ws.kanbanIssueIds) ? ws.kanbanIssueIds.filter(Boolean) : [];
  ws.notes = typeof ws.notes === 'string' ? ws.notes : '';
  ws.worktree = ws.worktree && typeof ws.worktree === 'object'
    ? {
        sourceRepo: typeof ws.worktree.sourceRepo === 'string' ? ws.worktree.sourceRepo : '',
        branch: typeof ws.worktree.branch === 'string' ? ws.worktree.branch : '',
        createdBranch: Boolean(ws.worktree.createdBranch)
      }
    : null;
  ws.projectTypes = normalizeProjectTypes(ws.projectTypes);
  ws.featureOverrides = normalizeFeatureOverrides(ws.featureOverrides);
  ws.presentations = Array.isArray(ws.presentations)
    ? ws.presentations.map(normalizePresentationRef).filter(Boolean)
    : [];
  ws.documents = Array.isArray(ws.documents)
    ? ws.documents.map(normalizeDocumentRef).filter(Boolean)
    : [];
  return ws;
}

function applyDeckOperationInternal(record, op) {
  switch (op.op) {
    case 'addSlide':
      return deckOps.addSlide(record, { position: op.position, title: op.title, body: op.body });
    case 'duplicateSlide':
      return deckOps.duplicateSlide(record, op.slideId);
    case 'deleteSlide':
      return deckOps.deleteSlide(record, op.slideId);
    case 'restoreSlide':
      return deckOps.restoreSlide(record, op.snapshot);
    case 'reorderSlide':
      return deckOps.reorderSlide(record, op.slideId, op.toIndex);
    case 'setSlideHidden':
      return deckOps.setSlideHidden(record, op.slideId, op.hidden);
    case 'setTitle':
      return deckOps.setTitle(record, op.title);
    case 'setText':
      return deckOps.setText(record, op.slideId, op.elementId, op.paragraphs);
    case 'moveElement':
      return deckOps.moveElement(record, op.slideId, op.elementId, {
        x: op.x, y: op.y, w: op.w, h: op.h, rot: op.rot
      });
    case 'removeElement':
      return deckOps.removeElement(record, op.slideId, op.elementId);
    case 'restoreElement':
      return deckOps.restoreElement(record, op.snapshot);
    case 'addTextBox':
      return deckOps.addTextBox(record, op.slideId, {
        x: op.x, y: op.y, w: op.w, h: op.h, text: op.text
      });
    case 'addShape':
      return deckOps.addShape(record, op.slideId, {
        x: op.x, y: op.y, w: op.w, h: op.h, kind: op.kind
      });
    case 'addImage':
      return deckOps.addImage(record, op.slideId, {
        x: op.x, y: op.y, w: op.w, h: op.h, mediaPart: op.mediaPart, mime: op.mime
      });
    default:
      throw new Error(`Unknown deck op: ${op.op}`);
  }
}

// Build a short, human-friendly label for an op so the UI can show a
// timeline (e.g. "Move element", "Add slide"). Used in the deck:patch event
// payload and in the renderer's history overlay.
function describeOp(op) {
  if (!op || typeof op !== 'object') return '';
  switch (op.op) {
    case 'addSlide':       return 'Add slide';
    case 'duplicateSlide': return 'Duplicate slide';
    case 'deleteSlide':    return 'Delete slide';
    case 'restoreSlide':   return 'Restore slide';
    case 'reorderSlide':   return 'Reorder slide';
    case 'setSlideHidden': return op.hidden ? 'Hide slide' : 'Show slide';
    case 'setTitle':       return 'Set deck title';
    case 'setText':        return 'Edit text';
    case 'moveElement':    return 'Move element';
    case 'removeElement':  return 'Remove element';
    case 'restoreElement': return 'Restore element';
    case 'addTextBox':     return 'Add text box';
    case 'addShape':       return 'Add shape';
    case 'addImage':       return 'Add image';
    case 'undo':           return 'Undo';
    case 'redo':           return 'Redo';
    default:               return op.op || '';
  }
}

function deckTitle(record) {
  try {
    const dom = record.zip.getXmlDom('docProps/core.xml');
    const t = dom.getElementsByTagName('dc:title');
    if (!t || !t.length) return '';
    let out = '';
    for (let i = 0; i < t[0].childNodes.length; i++) {
      const k = t[0].childNodes[i];
      if (k.nodeType === 3 || k.nodeType === 4) out += k.nodeValue || '';
    }
    return out;
  } catch {
    return '';
  }
}

function slugify(input) {
  return String(input || 'deck')
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^\w\s-]/g, '')
    .trim()
    .replace(/[\s_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60) || 'deck';
}

function existingCreatedAt(ws, relativePath) {
  if (!ws || !Array.isArray(ws.presentations)) return null;
  const found = ws.presentations.find((p) => p.relativePath === relativePath);
  return found ? found.createdAt : null;
}

function guessMimeFromExt(ext) {
  switch ((ext || '').toLowerCase()) {
    case 'png': return 'image/png';
    case 'jpg':
    case 'jpeg': return 'image/jpeg';
    case 'gif': return 'image/gif';
    case 'svg': return 'image/svg+xml';
    case 'bmp': return 'image/bmp';
    default: return 'application/octet-stream';
  }
}

function normalizePresentationRef(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const id = typeof raw.id === 'string' ? raw.id : randomUUID();
  const relativePath = typeof raw.relativePath === 'string' ? raw.relativePath : null;
  if (!relativePath) return null;
  return {
    id,
    relativePath,
    title: typeof raw.title === 'string' ? raw.title : '',
    sessionId: typeof raw.sessionId === 'string' ? raw.sessionId : null,
    createdAt: typeof raw.createdAt === 'string' ? raw.createdAt : new Date().toISOString(),
    lastModifiedAt: typeof raw.lastModifiedAt === 'string' ? raw.lastModifiedAt : new Date().toISOString(),
    slideCount: Number.isFinite(Number(raw.slideCount)) ? Number(raw.slideCount) : 0
  };
}

function normalizeDocumentRef(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const id = typeof raw.id === 'string' ? raw.id : randomUUID();
  const relativePath = typeof raw.relativePath === 'string' ? raw.relativePath : null;
  if (!relativePath) return null;
  return {
    id,
    relativePath,
    title: typeof raw.title === 'string' ? raw.title : '',
    sessionId: typeof raw.sessionId === 'string' ? raw.sessionId : null,
    createdAt: typeof raw.createdAt === 'string' ? raw.createdAt : new Date().toISOString(),
    lastModifiedAt: typeof raw.lastModifiedAt === 'string' ? raw.lastModifiedAt : new Date().toISOString(),
    paragraphCount: Number.isFinite(Number(raw.paragraphCount)) ? Number(raw.paragraphCount) : 0
  };
}

function existingDocumentCreatedAt(ws, relativePath) {
  if (!ws || !Array.isArray(ws.documents)) return null;
  const found = ws.documents.find((d) => d.relativePath === relativePath);
  return found ? found.createdAt : null;
}

// Filter to known project types; dedupe; default to ['code'] when empty or
// non-array. Existing workspaces lacking the field also land here, so the
// catalog stays backward-compatible without a schema bump.
export function normalizeProjectTypes(raw) {
  if (!Array.isArray(raw)) return [...DEFAULT_PROJECT_TYPES];
  const seen = new Set();
  const out = [];
  for (const entry of raw) {
    if (typeof entry !== 'string') continue;
    if (!PROJECT_TYPES.has(entry)) continue;
    if (seen.has(entry)) continue;
    seen.add(entry);
    out.push(entry);
  }
  return out.length ? out : [...DEFAULT_PROJECT_TYPES];
}

// Sparse override map. Only keys in FEATURE_KEYS are kept; null/undefined
// values are dropped (they signal "unset → use type default" in the resolver),
// everything else is coerced to a boolean so a future renderer can never
// receive a non-boolean here.
export function normalizeFeatureOverrides(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out = {};
  for (const [key, value] of Object.entries(raw)) {
    if (!FEATURE_KEYS.has(key)) continue;
    if (value === null || value === undefined) continue;
    out[key] = Boolean(value);
  }
  return out;
}

function normalizeKanbanColumns(raw) {
  if (!Array.isArray(raw) || !raw.length) return KANBAN_COLUMNS.map((column) => ({ ...column }));
  const seen = new Set();
  const columns = raw
    .map((column) => ({
      id: String(column?.id || '').trim(),
      title: String(column?.title || column?.id || '').trim()
    }))
    .filter((column) => column.id && column.title && !seen.has(column.id) && seen.add(column.id));
  return columns.length ? columns : KANBAN_COLUMNS.map((column) => ({ ...column }));
}

function normalizeKanbanIssue(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const id = String(raw.id || randomUUID());
  const title = String(raw.title || '').trim();
  if (!title) return null;
  const now = new Date().toISOString();
  return {
    id,
    title,
    description: String(raw.description || ''),
    status: String(raw.status || 'backlog'),
    priority: String(raw.priority || 'normal'),
    workspaceId: raw.workspaceId ? String(raw.workspaceId) : null,
    sessionId: raw.sessionId ? String(raw.sessionId) : null,
    createdAt: raw.createdAt || now,
    updatedAt: raw.updatedAt || now,
    order: Number.isFinite(Number(raw.order)) ? Number(raw.order) : Date.now()
  };
}

function normalizeAgentProfiles(raw) {
  const byId = new Map(DEFAULT_AGENT_PROFILES.map((profile) => [profile.id, { ...profile }]));
  if (Array.isArray(raw)) {
    for (const profile of raw) {
      const normalized = normalizeAgentProfile(profile);
      if (normalized) byId.set(normalized.id, normalized);
    }
  }
  return Array.from(byId.values());
}

function normalizeAgentProfile(profile) {
  if (!profile || typeof profile !== 'object') return null;
  const id = String(profile.id || '').trim();
  const name = String(profile.name || '').trim();
  if (!id || !name) return null;
  return {
    id,
    name,
    description: String(profile.description || ''),
    model: profile.model && typeof profile.model === 'object'
      ? { provider: String(profile.model.provider || ''), id: String(profile.model.id || '') }
      : null,
    thinkingLevel: typeof profile.thinkingLevel === 'string' ? profile.thinkingLevel : '',
    systemPrompt: typeof profile.systemPrompt === 'string' ? profile.systemPrompt : ''
  };
}

function trimCommandOutput(value, max = MAX_COMMAND_OUTPUT) {
  const text = String(value || '');
  if (text.length <= max) return text;
  return `${text.slice(0, max)}\n\n[output truncated at ${max} characters]`;
}

function execFileLimited(command, args, options = {}) {
  return new Promise((resolvePromise) => {
    execFile(command, args, {
      windowsHide: true,
      maxBuffer: MAX_COMMAND_OUTPUT + 32_000,
      timeout: options.timeout ?? 15_000,
      cwd: options.cwd
    }, (error, stdout, stderr) => {
      resolvePromise({
        ok: !error,
        code: typeof error?.code === 'number' ? error.code : 0,
        stdout: trimCommandOutput(stdout),
        stderr: trimCommandOutput(stderr),
        error: error?.message || null
      });
    });
  });
}

// Cheap probe: is the given absolute folder inside a git work tree?
// Used by addWorkspace's auto-worktree default — when the renderer omits
// useWorktree (the new norm), a `true` result means we'll create an
// isolated worktree branch instead of binding the project directly to
// the user's main checkout. A `false` result (not a repo, git not on
// PATH, timeout) cleanly degrades to a plain workspace. Short timeout
// so a misbehaving git on a network mount can't stall project creation.
async function pathIsGitRepo(absolutePath) {
  if (!absolutePath || typeof absolutePath !== 'string') return false;
  if (!existsSync(absolutePath)) return false;
  const probe = await execFileLimited(
    'git',
    ['rev-parse', '--is-inside-work-tree'],
    { cwd: absolutePath, timeout: 4_000 }
  );
  return Boolean(probe.ok && probe.stdout.trim() === 'true');
}

// Shell variant for user-supplied one-liner scripts (cleanup, setup, dev). The
// user's command often includes pipes / chained commands, so we hand it to
// the system shell. Arg-injection is not a concern here: the command is
// authored by the local user in the workspace settings.
function execShellLimited(command, options = {}) {
  return new Promise((resolvePromise) => {
    const child = spawn(command, {
      cwd: options.cwd,
      windowsHide: true,
      shell: true,
      env: { ...process.env, ...options.env }
    });
    let stdout = '';
    let stderr = '';
    const timeout = setTimeout(() => {
      try { child.kill(); } catch {}
    }, options.timeout ?? 60_000);
    child.stdout?.on('data', (chunk) => { stdout += chunk.toString(); });
    child.stderr?.on('data', (chunk) => { stderr += chunk.toString(); });
    child.on('error', (err) => {
      clearTimeout(timeout);
      resolvePromise({ ok: false, code: -1, stdout: trimCommandOutput(stdout), stderr: trimCommandOutput(stderr), error: err.message });
    });
    child.on('exit', (code) => {
      clearTimeout(timeout);
      resolvePromise({
        ok: code === 0,
        code: typeof code === 'number' ? code : -1,
        stdout: trimCommandOutput(stdout),
        stderr: trimCommandOutput(stderr),
        error: null
      });
    });
  });
}

function appendBoundedLog(existing, chunk) {
  const next = `${existing || ''}${chunk || ''}`;
  return next.length <= DEV_SERVER_LOG_LIMIT
    ? next
    : next.slice(next.length - DEV_SERVER_LOG_LIMIT);
}

function detectFirstLocalUrl(logs) {
  const match = String(logs || '').match(/https?:\/\/(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\])(?::\d+)?(?:\/[^\s'"<]*)?/i);
  if (!match) return null;
  return match[0].replace('0.0.0.0', '127.0.0.1');
}

// Turn a free-form title into a branch-safe slug. Reused for worktree branch
// names and kept deterministic so the same title always maps to the same slug.
export function slugifyForBranch(text) {
  return String(text || '')
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
}

// Directories we never want to present in the @-mention typeahead because
// they're either vendor code or regenerated on every build. Exact-match
// against segment names (case-sensitive on Linux, insensitive on Windows —
// normalised to lower here).
const TYPEAHEAD_IGNORE_DIRS = new Set([
  'node_modules', '.git', '.hg', '.svn',
  'dist', 'build', 'out', 'target', 'coverage',
  '.next', '.nuxt', '.turbo', '.cache', '.parcel-cache',
  'renderer-dist', '.venv', 'venv', '__pycache__',
  '.idea', '.vscode'
]);

const TYPEAHEAD_MAX_DEPTH = 8;
const TYPEAHEAD_MAX_ENTRIES = 4_000;
const APPEND_SYSTEM_PROMPT = [
  'When you need the user to choose between a few concrete options or answer a short clarifying questionnaire, use the request_user_input tool instead of asking a long plain-text question.',
  'When you propose implementation work, prefer a clear markdown plan with a "## Plan" heading and concise bullet points.',
  'Prefer incremental, safe tool usage because file edits and shell commands may require user approval in the app.',
].join('\n');

export class PiDriver {
  constructor({ agentDir, catalogPath, projectsRoot, chatsRoot } = {}) {
    this.agentDir = resolve(agentDir ?? getAgentDir());
    this.authStorage = AuthStorage.create(join(this.agentDir, 'auth.json'));
    this.modelRegistry = ModelRegistry.create(this.authStorage, join(this.agentDir, 'models.json'));

    this.projectsRoot = resolve(projectsRoot ?? join(homedir(), '.cowork', 'projects'));
    this.chatsRoot = resolve(chatsRoot ?? join(homedir(), '.cowork', 'chats'));
    // Worktrees go under their own root so the user's project tree stays clean
    // and `removeWorkspace` can prune them without touching the source repo.
    this.worktreesRoot = resolve(join(homedir(), '.cowork', 'worktrees'));
    this.catalogPath = catalogPath ?? join(this.agentDir, 'cowork-catalog.json');
    this.settingsPath = join(this.agentDir, 'cowork-settings.json');
    this.workspaces = new Map();
    this.kanbanIssues = new Map();
    this.kanbanColumns = KANBAN_COLUMNS.map((column) => ({ ...column }));
    this.agentProfiles = DEFAULT_AGENT_PROFILES.map((profile) => ({ ...profile }));
    this.automations = new Map();
    this.automationTimer = null;
    this.automationRunning = new Set();
    this.devServers = new Map();
    this.sessions = new Map();
    this.sessionListeners = new Map();
    this.decks = new Map();
    this.deckMaxBytes = 64 * 1024 * 1024;
    this.deckMaxMediaBytes = 25 * 1024 * 1024;
    this.deckIdleEvictMs = 30 * 60 * 1000;
    this.deckCleanupTimer = null;
    // Document sessions mirror deck sessions: in-memory zip + history per
    // open .docx, evicted once idle for too long when not dirty. Same caps
    // apply because the wire path (binary IO via base64-in-JSON) is shared.
    this.documents = new Map();
    this.docMaxBytes = 64 * 1024 * 1024;
    this.docIdleEvictMs = 30 * 60 * 1000;
    this.docCleanupTimer = null;
    this.catalogLoaded = false;
    this.serverLabel = process.env.COWORK_SERVER_LABEL?.trim() || `${hostname()} workspace`;
    this.settings = { autoTitleEnabled: true, autoSuggestionsEnabled: true };
    this.subagentManager = new SubagentManager();
    // Per-chat browser sessions. Lazily initialized on first use to avoid
    // import-time Playwright resolution in environments where the user
    // hasn't installed the chromium binary yet (the dep IS pinned, but
    // some CI / sandbox setups skip browser downloads). Tools surface a
    // clean error in that case instead of crashing the whole driver.
    this.browserManager = null;
    // Catalog schema version. Bumped to 2 when projects became required-folder
    // entities. See runStartupMigrations() for the wipe behaviour.
    this.schemaVersion = 0;
  }

  async initialize() {
    await mkdir(this.agentDir, { recursive: true });
    await mkdir(this.projectsRoot, { recursive: true });
    await mkdir(this.chatsRoot, { recursive: true });
    await mkdir(this.worktreesRoot, { recursive: true });
    await this.loadCatalog();
    await this.runStartupMigrations();
    await this.loadSettings();
    await refreshRegistry(this.agentDir);
  }

  // Lazily construct the browser manager. We delay construction until
  // first use so an environment without `playwright` installed (or
  // without the chromium binary) doesn't crash the whole driver — the
  // tool surface returns a clean "browser not available" message
  // instead. The manager itself is cheap to build (no Chromium launch
  // until `open` is called).
  async getBrowserManager() {
    if (this.browserManager) return this.browserManager;
    const { BrowserManager } = await import('./lib/browser/browser-manager.js');
    this.browserManager = new BrowserManager({
      agentDir: this.agentDir,
      logger
    });
    return this.browserManager;
  }

  // Synchronous accessor used by the transport — returns null if the
  // manager hasn't been built yet (HTTP probe before any tool/UI use).
  getBrowserManagerSync() {
    return this.browserManager;
  }

  // One-time data migration triggered by `schemaVersion` on the catalog.
  // Schema v2: projects must have a user-selected folder; the legacy
  // "Standalone" workspace and any folderless/sandboxed projects are
  // not valid anymore. The first time we see an old or missing version,
  // wipe all workspaces, sessions, kanban issues, and the sandbox dirs
  // so the user starts from a clean slate, then write the new version.
  async runStartupMigrations() {
    if (this.schemaVersion >= CATALOG_SCHEMA_VERSION) return;
    logger.info(
      { from: this.schemaVersion, to: CATALOG_SCHEMA_VERSION },
      'pi-driver.schema_migration_start'
    );
    await this.resetAllData({ keepCatalogFile: true });
    this.schemaVersion = CATALOG_SCHEMA_VERSION;
    await this.saveCatalog();
    logger.info('pi-driver.schema_migration_complete');
  }

  // ─── settings ─────────────────────────────────────────────────
  async loadSettings() {
    try {
      if (existsSync(this.settingsPath)) {
        const raw = JSON.parse(await readFile(this.settingsPath, 'utf8'));
        this.settings = normalizeSettings({ ...this.settings, ...raw });
      }
    } catch (err) {
      logger.warn({ err, path: this.settingsPath }, 'pi-driver.settings_load_failed');
    }
  }

  async saveSettings() {
    await writeFile(this.settingsPath, JSON.stringify(this.settings, null, 2), 'utf8');
  }

  getSettings() {
    return { ...this.settings };
  }

  async updateSettings(patch) {
    const next = normalizeSettings({ ...this.settings, ...(patch || {}) });
    this.settings = next;
    await this.saveSettings();
    return { ...this.settings };
  }

  // ─── catalog ──────────────────────────────────────────────────
  async loadCatalog() {
    if (this.catalogLoaded) return;
    try {
      if (existsSync(this.catalogPath)) {
        const raw = JSON.parse(await readFile(this.catalogPath, 'utf8'));
        this.schemaVersion = Number.isFinite(Number(raw.schemaVersion)) ? Number(raw.schemaVersion) : 0;
        for (const ws of raw.workspaces || []) {
          this.workspaces.set(ws.id, normalizeWorkspace(ws));
        }
        this.kanbanColumns = normalizeKanbanColumns(raw.kanbanColumns);
        this.kanbanIssues.clear();
        for (const issue of raw.kanbanIssues || []) {
          const normalized = normalizeKanbanIssue(issue);
          if (normalized) this.kanbanIssues.set(normalized.id, normalized);
        }
        this.agentProfiles = normalizeAgentProfiles(raw.agentProfiles);
        this.automations.clear();
        if (Array.isArray(raw.automations)) {
          for (const entry of raw.automations) {
            try {
              const normalized = normalizeAutomation(entry);
              this.automations.set(normalized.id, normalized);
            } catch (err) {
              logger.warn({ err, id: entry?.id }, 'pi-driver.automation_load_skipped');
            }
          }
        }
        for (const ws of this.workspaces.values()) {
          if (!ws.kanbanIssueIds) ws.kanbanIssueIds = [];
        }
      }
    } catch (err) {
      logger.warn({ err, path: this.catalogPath }, 'pi-driver.catalog_load_failed');
    }
    this.catalogLoaded = true;
  }

  async saveCatalog() {
    const payload = {
      schemaVersion: CATALOG_SCHEMA_VERSION,
      workspaces: Array.from(this.workspaces.values()),
      kanbanColumns: this.kanbanColumns,
      kanbanIssues: Array.from(this.kanbanIssues.values()),
      agentProfiles: this.agentProfiles,
      automations: Array.from(this.automations.values())
    };
    await writeFile(this.catalogPath, JSON.stringify(payload, null, 2), 'utf8');
  }

  // ─── workspaces ───────────────────────────────────────────────
  listWorkspaces() {
    return Array.from(this.workspaces.values()).sort((a, b) => a.title.localeCompare(b.title));
  }

  async addWorkspace(pathOrOpts, titleMaybe) {
    // Support both `{ title, path, useWorktree, worktreeBase, projectTypes,
    // featureOverrides }` call style and legacy `(path, title)` positional.
    //
    // useWorktree semantics:
    //   - explicit `true`  → always create a worktree (errors if not a git repo)
    //   - explicit `false` → never create a worktree (plain workspace)
    //   - omitted/undefined → AUTO: detect via `git rev-parse --git-dir`. The
    //     UI no longer asks; worktree-when-possible is the default workflow
    //     so projects can run in parallel without polluting the source tree.
    let title, path, worktreeBase = '';
    let useWorktree;   // undefined = auto-detect below
    let projectTypes, featureOverrides;
    if (typeof pathOrOpts === 'object' && pathOrOpts !== null) {
      title = pathOrOpts.title;
      path  = pathOrOpts.path;
      if (Object.prototype.hasOwnProperty.call(pathOrOpts, 'useWorktree')) {
        useWorktree = Boolean(pathOrOpts.useWorktree);
      }
      worktreeBase = typeof pathOrOpts.worktreeBase === 'string' ? pathOrOpts.worktreeBase.trim() : '';
      projectTypes = pathOrOpts.projectTypes;
      featureOverrides = pathOrOpts.featureOverrides;
    } else {
      path = pathOrOpts;
      title = titleMaybe;
    }
    const normalizedProjectTypes = normalizeProjectTypes(projectTypes);
    const normalizedFeatureOverrides = normalizeFeatureOverrides(featureOverrides);

    // User-supplied folder ⇒ linked project bound to a real directory on disk.
    // The renderer's "Create project" modal always reaches here with a real
    // path because the folder picker is required before submit (schema v2).
    if (typeof path === 'string' && path.trim()) {
      const resolved = resolve(path.trim());
      if (!existsSync(resolved)) throw new Error(`Folder does not exist: ${resolved}`);

      // Auto-worktree default: when the caller didn't pin useWorktree
      // explicitly, treat any git repo as worktree-eligible. The renderer
      // dropped the "Isolate in a git worktree" checkbox in favour of
      // making this the default workflow — projects in repos always run
      // on a fresh `cowork/<slug>` branch in ~/.cowork/worktrees/, leaving
      // the source tree clean. Plain (non-git) folders fall through as
      // direct workspaces, preserving the previous behaviour for them.
      if (useWorktree === undefined) {
        useWorktree = await pathIsGitRepo(resolved);
      }

      // De-dupe only for plain workspaces — the whole point of a worktree is
      // to allow multiple parallel attempts from the same source repo. When
      // we hit a duplicate, also let an explicit projectTypes / overrides
      // payload update the existing record so callers can re-create with
      // a different type without first removing the project.
      if (!useWorktree) {
        for (const ws of this.workspaces.values()) {
          if (ws.path === resolved) {
            let mutated = false;
            if (typeof title === 'string' && title.trim() && ws.title !== title.trim()) {
              ws.title = title.trim();
              mutated = true;
            }
            if (Array.isArray(projectTypes)) {
              ws.projectTypes = normalizedProjectTypes;
              mutated = true;
            }
            if (featureOverrides && typeof featureOverrides === 'object') {
              ws.featureOverrides = normalizedFeatureOverrides;
              mutated = true;
            }
            if (mutated) await this.saveCatalog();
            return ws;
          }
        }
      }

      const id = randomUUID();
      const resolvedTitle = (typeof title === 'string' && title.trim())
        ? title.trim()
        : (resolved.split(/[\\/]/).filter(Boolean).pop() || 'Project');

      let dataDir = resolved;
      let worktree = null;
      if (useWorktree) {
        const outcome = await this.createWorktreeForWorkspace({
          sourceRepo: resolved,
          title: resolvedTitle,
          workspaceId: id,
          base: worktreeBase
        });
        dataDir = outcome.worktreePath;
        worktree = {
          sourceRepo: resolved,
          branch: outcome.branch,
          createdBranch: outcome.createdBranch
        };
      }

      const ws = {
        id,
        path: resolved,
        dataDir,
        title: resolvedTitle,
        linked: true,
        devScript: '',
        setupScript: '',
        cleanupScript: '',
        defaultBranch: '',
        kanbanIssueIds: [],
        notes: '',
        worktree,
        projectTypes: normalizedProjectTypes,
        featureOverrides: normalizedFeatureOverrides,
        createdAt: new Date().toISOString()
      };
      const normalized = normalizeWorkspace(ws);
      this.workspaces.set(id, normalized);
      await this.saveCatalog();
      return normalized;
    }

    // No path ⇒ system-managed workspace (the "Standalone" chats bucket).
    // The renderer never reaches here — it's used by ensureStandaloneWorkspace()
    // on first run and after a data wipe to seed the standalone container.
    const id = randomUUID();
    const dataDir = join(this.projectsRoot, id);
    await mkdir(dataDir, { recursive: true });
    const ws = {
      id,
      path: dataDir,
      dataDir,
      title: (typeof title === 'string' && title.trim()) ? title.trim() : 'Standalone',
      linked: false,
      devScript: '',
      setupScript: '',
      cleanupScript: '',
      defaultBranch: '',
      kanbanIssueIds: [],
      projectTypes: normalizedProjectTypes,
      featureOverrides: normalizedFeatureOverrides,
      createdAt: new Date().toISOString()
    };
    const normalized = normalizeWorkspace(ws);
    this.workspaces.set(id, normalized);
    await this.saveCatalog();
    return normalized;
  }

  async renameWorkspace(id, title) {
    const ws = this.workspaces.get(id);
    if (!ws) return false;
    ws.title = title;
    await this.saveCatalog();
    return true;
  }

  async updateWorkspace(id, patch = {}) {
    const ws = this.workspaces.get(id);
    if (!ws) throw new Error(`Unknown workspace: ${id}`);

    if (typeof patch.title === 'string' && patch.title.trim()) {
      ws.title = patch.title.trim();
    }
    for (const key of ['devScript', 'setupScript', 'cleanupScript', 'defaultBranch']) {
      if (typeof patch[key] === 'string') ws[key] = patch[key].trim();
    }
    // Notes are free-form and may legitimately be empty — don't trim content.
    if (typeof patch.notes === 'string') {
      ws.notes = patch.notes.slice(0, 200_000);
    }
    // projectTypes is wholesale replacement — re-normalised so the same
    // dedupe + filter rules apply to patches as to fresh creates.
    if (Array.isArray(patch.projectTypes)) {
      ws.projectTypes = normalizeProjectTypes(patch.projectTypes);
    }
    // featureOverrides patches *merge* into the existing map. An explicit
    // `null` value deletes that override (sparse map → "unset → use type
    // default" in the renderer's resolver).
    if (patch.featureOverrides && typeof patch.featureOverrides === 'object' && !Array.isArray(patch.featureOverrides)) {
      const current = ws.featureOverrides && typeof ws.featureOverrides === 'object'
        ? { ...ws.featureOverrides }
        : {};
      for (const [key, value] of Object.entries(patch.featureOverrides)) {
        if (!FEATURE_KEYS.has(key)) continue;
        if (value === null) {
          delete current[key];
        } else {
          current[key] = Boolean(value);
        }
      }
      ws.featureOverrides = current;
    }
    await this.saveCatalog();
    return ws;
  }

  // Recursive file listing for the composer @-mention typeahead. Walks the
  // workspace dataDir up to TYPEAHEAD_MAX_DEPTH, skipping vendor/build dirs,
  // and caps the total number of entries returned so the payload stays
  // small. Returns { files: [{ path: 'relative/path.js', name, dir }] }.
  async listWorkspaceTree(id, { limit = TYPEAHEAD_MAX_ENTRIES } = {}) {
    const ws = this.getWorkspace(id);
    const root = resolve(ws.dataDir || ws.path);
    if (!existsSync(root)) return { files: [], truncated: false, root };

    const results = [];
    let truncated = false;

    const walk = async (dir, depth) => {
      if (results.length >= limit) { truncated = true; return; }
      if (depth > TYPEAHEAD_MAX_DEPTH) return;

      let entries;
      try {
        entries = await readdir(dir, { withFileTypes: true });
      } catch {
        return;
      }
      entries.sort((a, b) => a.name.localeCompare(b.name));

      for (const entry of entries) {
        if (results.length >= limit) { truncated = true; return; }
        const name = entry.name;
        if (name.startsWith('.') && TYPEAHEAD_IGNORE_DIRS.has(name)) continue;
        if (entry.isDirectory()) {
          if (TYPEAHEAD_IGNORE_DIRS.has(name)) continue;
          await walk(join(dir, name), depth + 1);
          continue;
        }
        if (!entry.isFile()) continue;
        const full = join(dir, name);
        const rel = full.slice(root.length + 1).split(sep).join('/');
        const slashIdx = rel.lastIndexOf('/');
        results.push({
          path: rel,
          name,
          dir: slashIdx > 0 ? rel.slice(0, slashIdx) : ''
        });
      }
    };

    await walk(root, 0);
    return { files: results, truncated, root };
  }

  async listProjectFiles(id) {
    const ws = this.getWorkspace(id);
    try {
      const names = await readdir(ws.dataDir);
      const entries = await Promise.all(names.map(async name => {
        try {
          const s = await stat(join(ws.dataDir, name));
          return {
            name,
            size: s.size,
            isDir: s.isDirectory(),
            modifiedAt: s.mtime.toISOString()
          };
        } catch { return null; }
      }));
      return entries.filter(Boolean);
    } catch {
      return [];
    }
  }

  // Create a `cowork/<slug>` branch on a fresh worktree of `sourceRepo`. The
  // worktree lives under ~/.cowork/worktrees/<workspaceId>/<branch> so the
  // user's project tree stays clean and `removeWorkspace` can prune it via
  // `git worktree remove --force` without ever touching the source repo.
  //
  // Behaviour:
  //   · `sourceRepo` must be inside a git work tree.
  //   · If the branch already exists, the worktree is checked out *on* that
  //     branch (no new branch created — `createdBranch: false`).
  //   · Otherwise the branch is created from HEAD via `git worktree add -b`.
  //   · Returns `{ worktreePath, branch, createdBranch }`.
  async createWorktreeForWorkspace({ sourceRepo, title, workspaceId, base = '' } = {}) {
    if (!sourceRepo || typeof sourceRepo !== 'string') {
      throw new Error('createWorktreeForWorkspace: sourceRepo is required.');
    }
    if (!workspaceId) {
      throw new Error('createWorktreeForWorkspace: workspaceId is required.');
    }
    const cwd = resolve(sourceRepo);
    if (!existsSync(cwd)) {
      throw new Error(`Source repo path does not exist: ${cwd}`);
    }

    // Confirm the source is actually a git repo before we create paths on disk.
    const topLevel = await execFileLimited('git', ['rev-parse', '--show-toplevel'], { cwd, timeout: 8_000 });
    if (!topLevel.ok) {
      throw new Error(topLevel.stderr || topLevel.error || `Not a git repository: ${cwd}`);
    }

    const slug = slugifyForBranch(title) || workspaceId.slice(0, 8);
    const branch = `cowork/${slug}`;
    const worktreeDir = join(this.worktreesRoot, workspaceId);
    const worktreePath = join(worktreeDir, slug || workspaceId.slice(0, 8));

    if (existsSync(worktreePath)) {
      throw new Error(`Refusing to create worktree: target already exists: ${worktreePath}`);
    }
    await mkdir(worktreeDir, { recursive: true });

    // If the target branch is already present in this repo, attach the worktree
    // to it without `-b`. Otherwise create the branch from `base` (or HEAD).
    const branchExists = await execFileLimited(
      'git',
      ['show-ref', '--verify', '--quiet', `refs/heads/${branch}`],
      { cwd, timeout: 8_000 }
    );
    const baseRef = (base || '').trim();
    const args = branchExists.ok
      ? ['worktree', 'add', worktreePath, branch]
      : baseRef
        ? ['worktree', 'add', '-b', branch, worktreePath, baseRef]
        : ['worktree', 'add', '-b', branch, worktreePath];

    const created = await execFileLimited('git', args, { cwd, timeout: 60_000 });
    if (!created.ok) {
      // Best-effort cleanup of the empty target dir we just made.
      await rm(worktreePath, { recursive: true, force: true }).catch(() => {});
      throw new Error(created.stderr || created.error || 'git worktree add failed.');
    }

    return {
      worktreePath,
      branch,
      createdBranch: !branchExists.ok
    };
  }

  async removeWorkspace(id) {
    const ws = this.workspaces.get(id);
    if (!ws) return false;
    await this.stopDevServer(id).catch(() => {});
    for (const record of this.sessions.values()) {
      if (record.workspaceId === id) {
        await this.closeSession(record.sessionId);
      }
    }

    // Best-effort worktree cleanup. If the user deleted the dir manually we
    // still want the catalog entry gone, so all errors are non-fatal here.
    if (ws.worktree?.sourceRepo && ws.dataDir && ws.dataDir !== ws.path) {
      try {
        await execFileLimited(
          'git', ['worktree', 'remove', '--force', ws.dataDir],
          { cwd: ws.worktree.sourceRepo, timeout: 30_000 }
        );
      } catch (err) {
        logger.warn({ err, workspaceId: id }, 'pi-driver.worktree_remove_failed');
      }
      // Remove the per-workspace parent dir under worktreesRoot (it may also
      // hold a stale worktree if `git worktree remove` couldn't.)
      const parentDir = join(this.worktreesRoot, id);
      if (parentDir.startsWith(this.worktreesRoot + sep) || parentDir === join(this.worktreesRoot, id)) {
        await rm(parentDir, { recursive: true, force: true }).catch((err) => {
          logger.warn({ err, parentDir }, 'pi-driver.worktree_dir_cleanup_failed');
        });
      }
    }

    this.workspaces.delete(id);
    await this.saveCatalog();
    return true;
  }

  getWorkspace(id) {
    const ws = this.workspaces.get(id);
    if (!ws) throw new Error(`Unknown workspace: ${id}`);
    return ws;
  }

  getEnvironmentInfo() {
    return {
      label: this.serverLabel,
      agentDir: this.agentDir
    };
  }

  async writeWorkspaceFile(workspaceId, relativePath, contents) {
    if (typeof relativePath !== 'string' || relativePath.includes('\0')) {
      throw new Error('Invalid relativePath: null bytes not allowed');
    }
    const ws = this.getWorkspace(workspaceId);
    const root = resolve(ws.dataDir || ws.path);
    const targetPath = resolve(root, relativePath);
    const prefix = root.endsWith(sep) ? root : `${root}${sep}`;

    if (targetPath !== root && !targetPath.startsWith(prefix)) {
      throw new Error('Refusing to write outside the workspace root.');
    }

    await mkdir(dirname(targetPath), { recursive: true });
    await writeFile(targetPath, contents, 'utf8');

    return {
      workspaceId,
      relativePath,
      path: targetPath
    };
  }

  // Resolve a workspace-relative path to an absolute path, using the same
  // traversal guard as writeWorkspaceFile. Returns the absolute path on success.
  #resolveWorkspaceRel(workspaceId, relativePath) {
    if (typeof relativePath !== 'string' || relativePath.includes('\0')) {
      throw new Error('Invalid relativePath: null bytes not allowed');
    }
    const ws = this.getWorkspace(workspaceId);
    const root = resolve(ws.dataDir || ws.path);
    const targetPath = resolve(root, relativePath);
    const prefix = root.endsWith(sep) ? root : `${root}${sep}`;
    if (targetPath !== root && !targetPath.startsWith(prefix)) {
      throw new Error('Refusing to access path outside the workspace root.');
    }
    return { ws, root, targetPath };
  }

  async readWorkspaceFileBinary(workspaceId, relativePath) {
    const { targetPath } = this.#resolveWorkspaceRel(workspaceId, relativePath);
    const buf = await readFile(targetPath);
    return { workspaceId, relativePath, path: targetPath, buffer: buf };
  }

  async writeWorkspaceFileBinary(workspaceId, relativePath, buffer) {
    if (!Buffer.isBuffer(buffer)) {
      throw new TypeError('writeWorkspaceFileBinary: buffer required');
    }
    const { targetPath } = this.#resolveWorkspaceRel(workspaceId, relativePath);
    await mkdir(dirname(targetPath), { recursive: true });
    await writeFile(targetPath, buffer);
    return { workspaceId, relativePath, path: targetPath, bytes: buffer.length };
  }

  // ─── deck sessions ────────────────────────────────────────────

  #buildCustomTools(sessionRef) {
    return [
      createRequestUserInputTool({ driver: this, sessionRef }),
      createAgentTool({ driver: this, sessionRef, subagentManager: this.subagentManager }),
      createGetSubagentResultTool({ subagentManager: this.subagentManager }),
      createSteerSubagentTool({ subagentManager: this.subagentManager }),
      ...createPresentationTools({ driver: this, sessionRef }),
      ...createDocumentTools({ driver: this, sessionRef }),
      // Live Office tools — paired sessions route ops over the WebSocket
      // bridge to a connected Word/PowerPoint task pane (see
      // lib/office-bridge/). Always registered: when no Office host is
      // attached, each tool returns a clean "no Office host" error so the
      // agent can fall back to the in-memory presentation_*/document_* path.
      ...createOfficeBridgeTools({ sessionRef }),
      // Browser tool — single `browser_act` entry, paired with the
      // `.claude/skills/browser/SKILL.md` skill that documents the action
      // grammar. Manager is lazy so chats that never touch the browser
      // don't pay the cost of constructing a Playwright manager.
      // `getSettings` resolves the live `settings.browser` block, so the
      // user's chosen engine + mode flow through when the agent opens
      // the browser without specifying them explicitly.
      ...createBrowserTools({
        getManager: () => this.getBrowserManager(),
        getSettings: () => (this.settings && this.settings.browser) || null,
        sessionRef,
        // High-level verbs (`act`, `find`, `check`, `extract_verb`) need
        // an LLM. Resolve at call time from whatever model the active
        // chat is using; this way changing the chat's model in settings
        // is picked up without re-creating the tool. We don't fall back
        // to `pickCheapModel` here — vision-grounded agent work needs a
        // capable model and it's worth using the user's choice.
        getModel: () => {
          const id = sessionRef.current;
          if (!id) return null;
          const record = this.sessions.get(id);
          return (record && record.session && record.session.model) || null;
        },
        complete: completeSimple
      })
    ];
  }

  async #withDeckLock(deckId, fn) {
    const record = this.decks.get(deckId);
    if (!record) throw new Error(`Unknown deck: ${deckId}`);
    const next = (record.queue || Promise.resolve()).then(() => fn(record));
    record.queue = next.catch(() => {});
    record.lastAccessedAt = Date.now();
    return next;
  }

  getActiveDeckForSession(sessionId) {
    for (const [deckId, record] of this.decks) {
      if (record.ownerSessionId === sessionId) return deckId;
    }
    return null;
  }

  async createDeck({ workspaceId, ownerSessionId, title = 'Untitled deck' }) {
    const ws = this.getWorkspace(workspaceId);
    if (ws == null) throw new Error('createDeck: workspace not found');
    const blank = await readFile(BLANK_TEMPLATE_PATH);
    const zip = await ZipFs.loadFromBuffer(blank);

    const deckId = randomUUID();
    const record = this.#bootstrapDeckRecord({ deckId, workspaceId, ownerSessionId, zip });
    if (title) {
      try { deckOps.setTitle(record, title); } catch (e) {
        logger.warn({ err: e }, 'pi-driver.deck_create_title_failed');
      }
    }
    this.decks.set(deckId, record);
    this.#startDeckCleanupTimer();
    return this.#snapshotDeck(record);
  }

  async openDeck({ workspaceId, ownerSessionId, relPath }) {
    if (typeof relPath !== 'string' || relPath.includes('\0')) {
      throw new Error('openDeck: invalid relPath');
    }
    if (!/\.pptx$/i.test(relPath)) {
      throw new Error('openDeck: only .pptx files are supported');
    }
    const { targetPath } = this.#resolveWorkspaceRel(workspaceId, relPath);
    if (!existsSync(targetPath)) throw new Error(`openDeck: file not found: ${relPath}`);
    const stats = await stat(targetPath);
    if (stats.size > this.deckMaxBytes) {
      throw new Error(`openDeck: file too large (${stats.size} bytes > ${this.deckMaxBytes})`);
    }
    const buf = await readFile(targetPath);
    const zip = await ZipFs.loadFromBuffer(buf);

    const validation = validateDeckZip(zip);
    if (validation.errors.length > 0) {
      logger.warn({ errors: validation.errors, relPath }, 'pi-driver.deck_open_validation_warnings');
    }
    const deckId = randomUUID();
    const record = this.#bootstrapDeckRecord({
      deckId, workspaceId, ownerSessionId, zip, relativePath: relPath
    });
    record.dirty = false;
    record.lastSavedAt = stats.mtimeMs;
    record.validation = validation;
    this.decks.set(deckId, record);
    this.#startDeckCleanupTimer();
    return this.#snapshotDeck(record);
  }

  closeDeck(deckId) {
    const record = this.decks.get(deckId);
    if (!record) return false;
    this.decks.delete(deckId);
    return true;
  }

  async listWorkspaceDecks(workspaceId) {
    const ws = this.getWorkspace(workspaceId);
    return ws.presentations
      .slice()
      .sort((a, b) => (b.lastModifiedAt || '').localeCompare(a.lastModifiedAt || ''))
      .map((p) => ({ ...p }));
  }

  async getDeckSnapshot(deckId) {
    const record = this.decks.get(deckId);
    if (!record) throw new Error(`Unknown deck: ${deckId}`);
    return this.#snapshotDeck(record);
  }

  async getDeckOutline(deckId) {
    const record = this.decks.get(deckId);
    if (!record) throw new Error(`Unknown deck: ${deckId}`);
    const slides = [];
    for (const entry of record.slides) {
      const view = this.#buildSlideViewForEntry(record, entry);
      const titleEl = (view.elements || []).find((e) => e.type === 'text');
      const title = titleEl && titleEl.text && titleEl.text.runs.map((r) => r.text).join('').trim();
      slides.push({
        slideId: entry.slideId,
        title: title || '',
        elementIds: (view.elements || []).map((e) => e.id),
        partName: entry.partName
      });
    }
    return { deckId, slides };
  }

  async getDeckSlideView(deckId, slideId) {
    const record = this.decks.get(deckId);
    if (!record) throw new Error(`Unknown deck: ${deckId}`);
    const entry = record.slides.find((s) => String(s.slideId) === String(slideId));
    if (!entry) throw new Error(`Slide ${slideId} not found`);
    return this.#buildSlideViewForEntry(record, entry);
  }

  // Apply a high-level operation under the per-deck lock. After the mutation
  // completes, we emit a `deck:patch` SSE event on the owner session so the
  // editor renderer reflects changes in real time.
  //
  // The op `undo` / `redo` are special: they pop from the relevant history
  // stack and re-apply the captured inverse op. Successful undo/redo emits
  // the same `deck:patch` event so the renderer treats them uniformly.
  //
  // For every other op we push `{ op, inverse, label, ts }` onto
  // record.history.undo and clear the redo stack — standard linear history
  // semantics. The undo stack is bounded to keep memory under control on
  // long sessions.
  async applyDeckOperation(deckId, op) {
    return this.#withDeckLock(deckId, async (record) => {
      const isUndo = op && op.op === 'undo';
      const isRedo = op && op.op === 'redo';

      let result;
      let appliedOp = op;
      let historyEvent = null;

      if (isUndo) {
        const entry = record.history.undo.pop();
        if (!entry) {
          throw new Error('Nothing to undo');
        }
        appliedOp = entry.inverse;
        result = applyDeckOperationInternal(record, appliedOp);
        // The just-applied inverse op produced its own inverse — push that
        // onto the redo stack so Redo restores the post-edit state.
        record.history.redo.push({
          op: appliedOp,
          inverse: result.inverse,
          label: entry.label,
          ts: Date.now()
        });
        historyEvent = { kind: 'undo', label: entry.label };
      } else if (isRedo) {
        const entry = record.history.redo.pop();
        if (!entry) {
          throw new Error('Nothing to redo');
        }
        appliedOp = entry.inverse;
        result = applyDeckOperationInternal(record, appliedOp);
        record.history.undo.push({
          op: appliedOp,
          inverse: result.inverse,
          label: entry.label,
          ts: Date.now()
        });
        historyEvent = { kind: 'redo', label: entry.label };
      } else {
        result = applyDeckOperationInternal(record, op);
        if (result && result.inverse) {
          record.history.undo.push({
            op,
            inverse: result.inverse,
            label: describeOp(op),
            ts: Date.now()
          });
          // Drop the oldest entries when the stack grows past the cap. 200 is
          // big enough to cover a long editing session without bloating the
          // resident set when shape XML snapshots are stored on the stack.
          const cap = 200;
          if (record.history.undo.length > cap) {
            record.history.undo.splice(0, record.history.undo.length - cap);
          }
        }
        record.history.redo = [];
      }

      const owner = this.sessions.get(record.ownerSessionId);
      if (owner) {
        this.#emitSyntheticEvent(owner, {
          type: 'deck:patch',
          deckId,
          op: appliedOp.op,
          history: historyEvent,
          undoDepth: record.history.undo.length,
          redoDepth: record.history.redo.length,
          result,
          deck: this.#snapshotDeck(record)
        });
      }
      return result;
    });
  }

  async addDeckMedia(deckId, { buffer, mime, originalName } = {}) {
    return this.#withDeckLock(deckId, async (record) => {
      if (!Buffer.isBuffer(buffer)) throw new Error('addDeckMedia: buffer required');
      if (buffer.length > this.deckMaxMediaBytes) {
        throw new Error(`addDeckMedia: media too large (${buffer.length} bytes)`);
      }
      const ext = (mime && mime.split('/')[1]) || (originalName || '').split('.').pop() || 'png';
      const safeExt = ext.replace(/[^a-z0-9]/gi, '').toLowerCase() || 'bin';
      const idx = record.mediaCounter++;
      const part = `ppt/media/cowork-${idx}.${safeExt}`;
      record.zip.setBinary(part, buffer);
      deckOps.registerMediaExtension(record, safeExt, mime || guessMimeFromExt(safeExt));
      record.dirty = true;
      return { mediaPart: part, mime: mime || guessMimeFromExt(safeExt), bytes: buffer.length };
    });
  }

  async saveDeck(deckId, { relativePath } = {}) {
    return this.#withDeckLock(deckId, async (record) => {
      const ws = this.getWorkspace(record.workspaceId);
      const target = relativePath || record.relativePath || `presentations/${slugify(deckTitle(record) || 'deck')}.pptx`;
      const out = await record.zip.toBuffer();
      const validation = validateDeckZip(await ZipFs.loadFromBuffer(out));
      if (validation.errors.length > 0) {
        throw new Error(`saveDeck: validation failed: ${validation.errors.slice(0, 3).join('; ')}`);
      }
      await this.writeWorkspaceFileBinary(record.workspaceId, target, out);
      record.relativePath = target;
      record.dirty = false;
      record.lastSavedAt = Date.now();

      // Upsert PresentationRef in workspace catalog
      const id = record.presentationId || randomUUID();
      record.presentationId = id;
      const ref = {
        id,
        relativePath: target,
        title: deckTitle(record) || target,
        sessionId: record.ownerSessionId,
        createdAt: existingCreatedAt(ws, target) || new Date().toISOString(),
        lastModifiedAt: new Date().toISOString(),
        slideCount: record.slides.length
      };
      const idx = ws.presentations.findIndex((p) => p.relativePath === target);
      if (idx >= 0) ws.presentations[idx] = ref;
      else ws.presentations.push(ref);
      this.workspaces.set(ws.id, normalizeWorkspace({ ...ws }));
      await this.saveCatalog();

      // Tell the renderer the workspace changed so it can refresh state.activeSession.workspace
      const owner = this.sessions.get(record.ownerSessionId);
      if (owner) {
        this.#emitSyntheticEvent(owner, {
          type: 'workspace:updated',
          workspaceId: ws.id,
          presentations: this.workspaces.get(ws.id).presentations
        });
        this.#emitSyntheticEvent(owner, {
          type: 'deck:saved',
          deckId,
          relativePath: target
        });
      }
      return { deckId, relativePath: target, bytes: out.length };
    });
  }

  // ─── deck internals ───────────────────────────────────────────

  #bootstrapDeckRecord({ deckId, workspaceId, ownerSessionId, zip, relativePath = null }) {
    const presDom = zip.getXmlDom('ppt/presentation.xml');
    const presRelsDom = zip.getXmlDom('ppt/_rels/presentation.xml.rels');
    const slideOrder = readSlideOrder(presDom);
    const rels = readRels(presRelsDom);
    const relMap = new Map(rels.map((r) => [r.id, r]));
    const slides = slideOrder.map((s) => {
      const rel = relMap.get(s.rId);
      const target = rel && rel.target ? rel.target.replace(/^\.\.\//, '') : null;
      const partName = target ? 'ppt/' + target : `ppt/slides/slide${slides && slides.length + 1}.xml`;
      return {
        slideId: String(s.slideId),
        rId: s.rId,
        partName,
        layoutPart: 'ppt/slideLayouts/slideLayout1.xml',
        notesPart: null,
        viewCache: null
      };
    });
    return {
      deckId,
      workspaceId,
      ownerSessionId,
      relativePath,
      zip,
      slides,
      mediaCounter: 1000,
      history: { undo: [], redo: [] },
      dirty: !relativePath,
      lastSavedAt: relativePath ? Date.now() : null,
      lastAccessedAt: Date.now(),
      queue: Promise.resolve(),
      presentationId: null
    };
  }

  #buildSlideViewForEntry(record, entry) {
    if (entry.viewCache && entry.viewCache.rev === entry.rev) {
      return entry.viewCache.view;
    }
    const slideDom = record.zip.getXmlDom(entry.partName);
    const slideRelsPart = entry.partName.replace('/slides/', '/slides/_rels/') + '.rels';
    const slideRelsDom = record.zip.hasPart(slideRelsPart) ? record.zip.getXmlDom(slideRelsPart) : null;
    const view = buildSlideView(entry.partName, slideDom, slideRelsDom);
    entry.viewCache = { rev: entry.rev || 0, view };
    return view;
  }

  #snapshotDeck(record) {
    const presDom = record.zip.getXmlDom('ppt/presentation.xml');
    const layout = readDeckLayout(presDom);
    const slides = record.slides.map((entry) => ({
      slideId: entry.slideId,
      partName: entry.partName,
      view: this.#buildSlideViewForEntry(record, entry)
    }));
    return {
      deckId: record.deckId,
      workspaceId: record.workspaceId,
      relativePath: record.relativePath,
      title: deckTitle(record) || '',
      layout,
      slides,
      dirty: record.dirty,
      lastSavedAt: record.lastSavedAt,
      undoDepth: (record.history && record.history.undo.length) || 0,
      redoDepth: (record.history && record.history.redo.length) || 0
    };
  }

  #startDeckCleanupTimer() {
    if (this.deckCleanupTimer) return;
    const tick = () => {
      const now = Date.now();
      for (const [id, rec] of this.decks) {
        if (rec.dirty) continue;
        if (now - (rec.lastAccessedAt || 0) > this.deckIdleEvictMs) {
          this.decks.delete(id);
        }
      }
      if (this.decks.size === 0) {
        clearInterval(this.deckCleanupTimer);
        this.deckCleanupTimer = null;
      }
    };
    this.deckCleanupTimer = setInterval(tick, Math.max(60000, this.deckIdleEvictMs / 4));
    if (this.deckCleanupTimer.unref) this.deckCleanupTimer.unref();
  }

  // ─── document sessions ───────────────────────────────────────────────────
  //
  // Mirrors the deck session pipeline. Each open .docx lives as a
  // DocSession in `this.documents`; mutations (manual or AI) serialise
  // through `#withDocLock` and emit `doc:patch` SSE events on the owner
  // session so the renderer reflects ground truth in real time.
  //
  // The data model on the wire is { docId, relativePath, title,
  // paragraphs:[{id,style,alignment,listLevel,runs}], dirty, undoDepth,
  // redoDepth, lastSavedAt }. The renderer never touches the in-memory
  // zip; it works against the projected paragraph view.

  async #withDocLock(docId, fn) {
    const record = this.documents.get(docId);
    if (!record) throw new Error(`Unknown document: ${docId}`);
    const next = (record.queue || Promise.resolve()).then(() => fn(record));
    record.queue = next.catch(() => {});
    record.lastAccessedAt = Date.now();
    return next;
  }

  getActiveDocForSession(sessionId) {
    for (const [docId, record] of this.documents) {
      if (record.ownerSessionId === sessionId) return docId;
    }
    return null;
  }

  async createDoc({ workspaceId, ownerSessionId, title = 'Untitled document' } = {}) {
    const ws = this.getWorkspace(workspaceId);
    if (ws == null) throw new Error('createDoc: workspace not found');
    const blank = await buildBlankDocxBuffer(title);
    const zip = await DocxZipFs.loadFromBuffer(blank);

    const docId = randomUUID();
    const record = this.#bootstrapDocRecord({ docId, workspaceId, ownerSessionId, zip });
    this.documents.set(docId, record);
    this.#startDocCleanupTimer();
    return this.#snapshotDoc(record);
  }

  async openDoc({ workspaceId, ownerSessionId, relPath } = {}) {
    if (typeof relPath !== 'string' || relPath.includes('\0')) {
      throw new Error('openDoc: invalid relPath');
    }
    if (!/\.docx$/i.test(relPath)) {
      throw new Error('openDoc: only .docx files are supported');
    }
    const { targetPath } = this.#resolveWorkspaceRel(workspaceId, relPath);
    if (!existsSync(targetPath)) throw new Error(`openDoc: file not found: ${relPath}`);
    const stats = await stat(targetPath);
    if (stats.size > this.docMaxBytes) {
      throw new Error(`openDoc: file too large (${stats.size} bytes > ${this.docMaxBytes})`);
    }
    const buf = await readFile(targetPath);
    const zip = await DocxZipFs.loadFromBuffer(buf);

    const validation = validateDocxZip(zip);
    if (validation.errors.length > 0) {
      // Errors here are blocking — opening a corrupt docx would lose data on
      // the next save. Bail with a useful message.
      throw new Error(`openDoc: invalid .docx: ${validation.errors.slice(0, 3).join('; ')}`);
    }

    const docId = randomUUID();
    const record = this.#bootstrapDocRecord({
      docId, workspaceId, ownerSessionId, zip, relativePath: relPath
    });
    record.dirty = false;
    record.lastSavedAt = stats.mtimeMs;
    record.validation = validation;
    this.documents.set(docId, record);
    this.#startDocCleanupTimer();
    return this.#snapshotDoc(record);
  }

  closeDoc(docId) {
    const record = this.documents.get(docId);
    if (!record) return false;
    this.documents.delete(docId);
    return true;
  }

  async listWorkspaceDocs(workspaceId) {
    const ws = this.getWorkspace(workspaceId);
    if (!ws) return [];
    const docs = Array.isArray(ws.documents) ? ws.documents : [];
    return docs
      .slice()
      .sort((a, b) => (b.lastModifiedAt || '').localeCompare(a.lastModifiedAt || ''))
      .map((d) => ({ ...d }));
  }

  async getDocSnapshot(docId) {
    const record = this.documents.get(docId);
    if (!record) throw new Error(`Unknown document: ${docId}`);
    return this.#snapshotDoc(record);
  }

  async getDocOutline(docId) {
    const record = this.documents.get(docId);
    if (!record) throw new Error(`Unknown document: ${docId}`);
    const paragraphs = readParagraphs(record.zip);
    return {
      docId,
      title: readDocTitle(record.zip) || '',
      paragraphs: paragraphs.map((p) => ({
        id: p.id,
        style: p.style,
        alignment: p.alignment,
        listLevel: p.listLevel,
        text: paragraphPlainText(p)
      }))
    };
  }

  // Apply a high-level operation under the per-doc lock. Mirrors
  // applyDeckOperation including undo/redo dispatch and SSE emission.
  async applyDocOperation(docId, op) {
    return this.#withDocLock(docId, async (record) => {
      const isUndo = op && op.op === 'undo';
      const isRedo = op && op.op === 'redo';

      let result;
      let appliedOp = op;
      let historyEvent = null;

      if (isUndo) {
        const entry = record.history.undo.pop();
        if (!entry) throw new Error('Nothing to undo');
        appliedOp = entry.inverse;
        result = applyDocOperationDispatch(record, appliedOp);
        record.history.redo.push({
          op: appliedOp,
          inverse: result.inverse,
          label: entry.label,
          ts: Date.now()
        });
        historyEvent = { kind: 'undo', label: entry.label };
      } else if (isRedo) {
        const entry = record.history.redo.pop();
        if (!entry) throw new Error('Nothing to redo');
        appliedOp = entry.inverse;
        result = applyDocOperationDispatch(record, appliedOp);
        record.history.undo.push({
          op: appliedOp,
          inverse: result.inverse,
          label: entry.label,
          ts: Date.now()
        });
        historyEvent = { kind: 'redo', label: entry.label };
      } else {
        result = applyDocOperationDispatch(record, op);
        if (result && result.inverse) {
          record.history.undo.push({
            op,
            inverse: result.inverse,
            label: describeDocOp(op),
            ts: Date.now()
          });
          const cap = 200;
          if (record.history.undo.length > cap) {
            record.history.undo.splice(0, record.history.undo.length - cap);
          }
        }
        record.history.redo = [];
      }

      const owner = this.sessions.get(record.ownerSessionId);
      if (owner) {
        this.#emitSyntheticEvent(owner, {
          type: 'doc:patch',
          docId,
          op: appliedOp.op,
          history: historyEvent,
          undoDepth: record.history.undo.length,
          redoDepth: record.history.redo.length,
          result,
          doc: this.#snapshotDoc(record)
        });
      }
      return result;
    });
  }

  async saveDoc(docId, { relativePath } = {}) {
    return this.#withDocLock(docId, async (record) => {
      const ws = this.getWorkspace(record.workspaceId);
      const target = relativePath
        || record.relativePath
        || `documents/${slugify(readDocTitle(record.zip) || 'document')}.docx`;
      const out = await record.zip.toBuffer();
      const validation = validateDocxZip(await DocxZipFs.loadFromBuffer(out));
      if (validation.errors.length > 0) {
        throw new Error(`saveDoc: validation failed: ${validation.errors.slice(0, 3).join('; ')}`);
      }
      await this.writeWorkspaceFileBinary(record.workspaceId, target, out);
      record.relativePath = target;
      record.dirty = false;
      record.lastSavedAt = Date.now();

      // Upsert DocumentRef in workspace catalog. Same idempotent shape as
      // saveDeck — relativePath is the upsert key, createdAt is preserved
      // across saves to the same path.
      const id = record.documentId || randomUUID();
      record.documentId = id;
      const ref = {
        id,
        relativePath: target,
        title: readDocTitle(record.zip) || target,
        sessionId: record.ownerSessionId,
        createdAt: existingDocumentCreatedAt(ws, target) || new Date().toISOString(),
        lastModifiedAt: new Date().toISOString(),
        paragraphCount: readParagraphs(record.zip).length
      };
      const idx = ws.documents.findIndex((d) => d.relativePath === target);
      if (idx >= 0) ws.documents[idx] = ref;
      else ws.documents.push(ref);
      this.workspaces.set(ws.id, normalizeWorkspace({ ...ws }));
      await this.saveCatalog();

      const owner = this.sessions.get(record.ownerSessionId);
      if (owner) {
        this.#emitSyntheticEvent(owner, {
          type: 'workspace:updated',
          workspaceId: ws.id,
          documents: this.workspaces.get(ws.id).documents
        });
        this.#emitSyntheticEvent(owner, {
          type: 'doc:saved',
          docId,
          relativePath: target
        });
      }
      return { docId, relativePath: target, bytes: out.length };
    });
  }

  #bootstrapDocRecord({ docId, workspaceId, ownerSessionId, zip, relativePath = null }) {
    const paragraphs = readParagraphs(zip);
    return {
      docId,
      workspaceId,
      ownerSessionId,
      relativePath,
      zip,
      paragraphs,
      history: { undo: [], redo: [] },
      dirty: !relativePath,
      lastSavedAt: relativePath ? Date.now() : null,
      lastAccessedAt: Date.now(),
      queue: Promise.resolve(),
      documentId: null
    };
  }

  #snapshotDoc(record) {
    const view = buildDocView(record.zip);
    return {
      docId: record.docId,
      workspaceId: record.workspaceId,
      relativePath: record.relativePath,
      title: readDocTitle(record.zip) || '',
      paragraphs: view.paragraphs,
      dirty: record.dirty,
      lastSavedAt: record.lastSavedAt,
      undoDepth: (record.history && record.history.undo.length) || 0,
      redoDepth: (record.history && record.history.redo.length) || 0
    };
  }

  #startDocCleanupTimer() {
    if (this.docCleanupTimer) return;
    const tick = () => {
      const now = Date.now();
      for (const [id, rec] of this.documents) {
        if (rec.dirty) continue;
        if (now - (rec.lastAccessedAt || 0) > this.docIdleEvictMs) {
          this.documents.delete(id);
        }
      }
      if (this.documents.size === 0) {
        clearInterval(this.docCleanupTimer);
        this.docCleanupTimer = null;
      }
    };
    this.docCleanupTimer = setInterval(tick, Math.max(60000, this.docIdleEvictMs / 4));
    if (this.docCleanupTimer.unref) this.docCleanupTimer.unref();
  }

  // ─── kanban ─────────────────────────────────────────────────────────────
  listKanban({ workspaceId } = {}) {
    const issues = Array.from(this.kanbanIssues.values())
      .filter((issue) => !workspaceId || issue.workspaceId === workspaceId)
      .sort((a, b) => {
        const byStatus = a.status.localeCompare(b.status);
        if (byStatus) return byStatus;
        return a.order - b.order;
      });
    return {
      columns: this.kanbanColumns,
      issues
    };
  }

  async createKanbanIssue(input = {}) {
    const now = new Date().toISOString();
    const issue = normalizeKanbanIssue({
      id: randomUUID(),
      title: input.title,
      description: input.description,
      status: input.status || 'backlog',
      priority: input.priority || 'normal',
      workspaceId: input.workspaceId || null,
      sessionId: input.sessionId || null,
      createdAt: now,
      updatedAt: now,
      order: Date.now()
    });
    if (!issue) throw new Error('Issue title is required.');
    if (!this.kanbanColumns.some((column) => column.id === issue.status)) {
      issue.status = this.kanbanColumns[0]?.id || 'backlog';
    }
    if (issue.workspaceId && !this.workspaces.has(issue.workspaceId)) {
      throw new Error(`Unknown workspace: ${issue.workspaceId}`);
    }
    this.kanbanIssues.set(issue.id, issue);
    if (issue.workspaceId) {
      const ws = this.workspaces.get(issue.workspaceId);
      ws.kanbanIssueIds = Array.from(new Set([...(ws.kanbanIssueIds || []), issue.id]));
    }
    await this.saveCatalog();
    return issue;
  }

  async updateKanbanIssue(id, patch = {}) {
    const issue = this.kanbanIssues.get(id);
    if (!issue) throw new Error(`Unknown issue: ${id}`);
    if (typeof patch.title === 'string' && patch.title.trim()) issue.title = patch.title.trim();
    if (typeof patch.description === 'string') issue.description = patch.description;
    if (typeof patch.priority === 'string') issue.priority = patch.priority;
    if (typeof patch.status === 'string' && this.kanbanColumns.some((column) => column.id === patch.status)) {
      issue.status = patch.status;
      issue.order = Number.isFinite(Number(patch.order)) ? Number(patch.order) : Date.now();
    }
    if ('workspaceId' in patch) {
      const nextWorkspaceId = patch.workspaceId || null;
      if (nextWorkspaceId && !this.workspaces.has(nextWorkspaceId)) {
        throw new Error(`Unknown workspace: ${nextWorkspaceId}`);
      }
      if (issue.workspaceId && this.workspaces.has(issue.workspaceId)) {
        const previous = this.workspaces.get(issue.workspaceId);
        previous.kanbanIssueIds = (previous.kanbanIssueIds || []).filter((issueId) => issueId !== id);
      }
      issue.workspaceId = nextWorkspaceId;
      if (nextWorkspaceId) {
        const next = this.workspaces.get(nextWorkspaceId);
        next.kanbanIssueIds = Array.from(new Set([...(next.kanbanIssueIds || []), id]));
      }
    }
    if ('sessionId' in patch) issue.sessionId = patch.sessionId || null;
    issue.updatedAt = new Date().toISOString();
    await this.saveCatalog();
    return issue;
  }

  async deleteKanbanIssue(id) {
    const issue = this.kanbanIssues.get(id);
    if (!issue) return false;
    this.kanbanIssues.delete(id);
    if (issue.workspaceId && this.workspaces.has(issue.workspaceId)) {
      const ws = this.workspaces.get(issue.workspaceId);
      ws.kanbanIssueIds = (ws.kanbanIssueIds || []).filter((issueId) => issueId !== id);
    }
    await this.saveCatalog();
    return true;
  }

  // ─── agent profiles ─────────────────────────────────────────────────────
  listAgentProfiles() {
    return this.agentProfiles.map((profile) => ({ ...profile }));
  }

  getAgentProfile(profileId) {
    if (!profileId) return null;
    return this.agentProfiles.find((profile) => profile.id === profileId) || null;
  }

  async saveAgentProfile(input = {}) {
    const id = String(input.id || '').trim() || randomUUID();
    const name = String(input.name || '').trim();
    if (!name) throw new Error('Profile name is required.');
    const profile = normalizeAgentProfile({ ...input, id, name });
    if (!profile) throw new Error('Invalid profile.');
    const index = this.agentProfiles.findIndex((item) => item.id === id);
    if (index >= 0) this.agentProfiles[index] = profile;
    else this.agentProfiles.push(profile);
    await this.saveCatalog();
    return profile;
  }

  // Delete a user-defined agent profile. The four built-in profiles (default,
  // planner, reviewer, fast-fix) are protected — attempting to delete one
  // throws so the renderer can surface a clear error instead of silently
  // wiping a profile that will reappear on next catalog load anyway.
  async deleteAgentProfile(profileId) {
    const id = String(profileId || '').trim();
    if (!id) throw new Error('Profile id is required.');
    if (DEFAULT_AGENT_PROFILES.some((profile) => profile.id === id)) {
      throw new Error('Built-in profiles cannot be deleted.');
    }
    const index = this.agentProfiles.findIndex((item) => item.id === id);
    if (index < 0) return false;
    this.agentProfiles.splice(index, 1);
    await this.saveCatalog();
    return true;
  }

  // ─── automations (scheduled prompts) ────────────────────────────────────
  // An automation runs a fixed prompt on a schedule, against a chosen workspace
  // + agent profile. Two schedule kinds: 'interval' (every N minutes, rolling)
  // and 'once' (fire at a specific datetime, then auto-disable). The driver
  // owns a tick loop that wakes up every minute to fire due automations.
  listAutomations() {
    return Array.from(this.automations.values())
      .map(snapshotAutomation)
      .sort((a, b) => {
        if (a.nextRunAt && b.nextRunAt) return new Date(a.nextRunAt) - new Date(b.nextRunAt);
        if (a.nextRunAt) return -1;
        if (b.nextRunAt) return 1;
        return new Date(b.updatedAt || 0) - new Date(a.updatedAt || 0);
      });
  }

  getAutomation(id) {
    if (!id) return null;
    const found = this.automations.get(String(id));
    return found ? snapshotAutomation(found) : null;
  }

  async saveAutomation(input = {}) {
    const incoming = input && typeof input === 'object' ? { ...input } : {};
    const existingId = incoming.id ? String(incoming.id).trim() : '';
    const existing = existingId ? this.automations.get(existingId) : null;
    if (existing) {
      // Preserve runtime fields the renderer doesn't (and shouldn't) send.
      incoming.createdAt = existing.createdAt;
      if (incoming.lastRunAt        === undefined) incoming.lastRunAt        = existing.lastRunAt;
      if (incoming.lastRunStatus    === undefined) incoming.lastRunStatus    = existing.lastRunStatus;
      if (incoming.lastRunSessionId === undefined) incoming.lastRunSessionId = existing.lastRunSessionId;
      if (incoming.lastRunError     === undefined) incoming.lastRunError     = existing.lastRunError;
      if (incoming.history          === undefined) incoming.history          = existing.history;
      if (incoming.runsCount        === undefined) incoming.runsCount        = existing.runsCount;
    }
    const profileId = incoming.agentProfileId ? String(incoming.agentProfileId).trim() : 'default';
    if (!this.getAgentProfile(profileId)) {
      throw new Error(`Unknown agent profile: ${profileId}`);
    }
    if (incoming.workspaceId) {
      const wsId = String(incoming.workspaceId).trim();
      if (wsId && !this.workspaces.has(wsId)) {
        throw new Error(`Unknown workspace: ${wsId}`);
      }
    }
    const normalized = normalizeAutomation({ ...incoming, agentProfileId: profileId });
    this.automations.set(normalized.id, normalized);
    await this.saveCatalog();
    return snapshotAutomation(normalized);
  }

  async deleteAutomation(id) {
    const key = String(id || '').trim();
    if (!key) throw new Error('Automation id is required.');
    if (!this.automations.has(key)) return false;
    this.automations.delete(key);
    await this.saveCatalog();
    return true;
  }

  async setAutomationEnabled(id, enabled) {
    const key = String(id || '').trim();
    const existing = this.automations.get(key);
    if (!existing) throw new Error(`Unknown automation: ${key}`);
    const next = normalizeAutomation({ ...existing, enabled: Boolean(enabled) });
    this.automations.set(next.id, next);
    await this.saveCatalog();
    return snapshotAutomation(next);
  }

  // Manually fire an automation, regardless of its schedule. Schedules
  // unaffected — nextRunAt is recomputed from the new lastRunAt so an
  // interval automation's next firing slides forward by one tick.
  async runAutomationNow(id) {
    const key = String(id || '').trim();
    const existing = this.automations.get(key);
    if (!existing) throw new Error(`Unknown automation: ${key}`);
    return this.#executeAutomation(existing, { reason: 'manual' });
  }

  // Project the next N fires for a saved automation. Used by the renderer's
  // preview block. Returns an empty array if the automation is unknown.
  previewAutomationRuns(id, count = 5) {
    const key = String(id || '').trim();
    const existing = this.automations.get(key);
    if (!existing) return [];
    return previewAutomationNextRuns(existing, count);
  }

  // Same projection but for a not-yet-saved payload. The form sends its
  // current state; we normalize it (which also rejects malformed schedules)
  // and project. Errors are propagated so the renderer can show "fix the
  // schedule before we can preview".
  previewAutomationFromInput(input, count = 5) {
    const normalized = normalizeAutomation({ ...(input || {}) });
    return previewAutomationNextRuns(normalized, count);
  }

  // Tick loop — wakes every minute, picks due automations, fires them. The
  // executor is fire-and-forget per automation so a slow run doesn't hold
  // up the loop; #executeAutomation guards against re-entrancy via the
  // `automationRunning` set.
  startAutomationScheduler({ tickMs = 60_000 } = {}) {
    if (this.automationTimer) return;
    const tick = () => {
      void this.#tickAutomations().catch((err) => {
        logger.warn({ err }, 'pi-driver.automation_tick_failed');
      });
    };
    this.automationTimer = setInterval(tick, tickMs);
    if (typeof this.automationTimer.unref === 'function') this.automationTimer.unref();
    // Run one tick immediately so freshly-due automations don't wait a minute.
    tick();
  }

  stopAutomationScheduler() {
    if (this.automationTimer) {
      clearInterval(this.automationTimer);
      this.automationTimer = null;
    }
  }

  async #tickAutomations() {
    const due = pickDueAutomations(Array.from(this.automations.values()));
    for (const automation of due) {
      if (this.automationRunning.has(automation.id)) continue;
      this.#executeAutomation(automation, { reason: 'schedule' }).catch((err) => {
        logger.warn({ err, id: automation.id }, 'pi-driver.automation_run_failed');
      });
    }
  }

  async #executeAutomation(automation, { reason } = {}) {
    if (!automation) return null;
    if (this.automationRunning.has(automation.id)) return null;
    this.automationRunning.add(automation.id);
    let sessionId = null;
    let error = null;
    try {
      const workspaceId = automation.workspaceId
        || this.#findOrCreateAutomationWorkspace();
      const profile = this.getAgentProfile(automation.agentProfileId) || this.getAgentProfile('default');
      const title = `Automation: ${automation.name}`;
      const snap = await this.createSession({
        workspaceId,
        title,
        model: automation.model || profile?.model || null,
        thinkingLevel: profile?.thinkingLevel || '',
        profileId: profile?.id || 'default'
      });
      sessionId = snap?.sessionId || null;
      if (!sessionId) throw new Error('Could not create automation session.');
      await this.sendUserMessage(sessionId, { text: automation.prompt });
      logger.info({ id: automation.id, sessionId, reason }, 'pi-driver.automation_fired');
    } catch (err) {
      error = err?.message || String(err);
      logger.warn({ err, id: automation.id }, 'pi-driver.automation_execute_failed');
    } finally {
      this.automationRunning.delete(automation.id);
    }
    const updated = applyAutomationResult(automation, {
      status: error ? 'error' : 'ok',
      sessionId,
      error
    });
    this.automations.set(updated.id, updated);
    try { await this.saveCatalog(); }
    catch (err) { logger.warn({ err }, 'pi-driver.automation_save_failed'); }
    return snapshotAutomation(updated);
  }

  // Pick a workspace for automations that don't pin one. Prefers any existing
  // workspace; if none exists, returns null so the caller raises a clear error.
  #findOrCreateAutomationWorkspace() {
    const first = this.listWorkspaces()[0];
    if (!first) {
      throw new Error('No workspace available — create one before scheduling automations or pin a workspace on the automation.');
    }
    return first.id;
  }

  // ─── workspace review / git / preview ───────────────────────────────────
  async getWorkspaceReview(workspaceId) {
    const ws = this.getWorkspace(workspaceId);
    const git = await this.getGitSnapshot(ws);
    return {
      workspace: ws,
      git,
      devServer: this.getDevServer(workspaceId),
      kanban: this.listKanban({ workspaceId }),
      profiles: this.listAgentProfiles()
    };
  }

  async getGitSnapshot(ws) {
    const cwd = ws.dataDir || ws.path;
    if (!cwd || !existsSync(cwd)) {
      return { available: false, error: 'Workspace path does not exist.' };
    }

    const topLevel = await execFileLimited('git', ['rev-parse', '--show-toplevel'], { cwd, timeout: 8_000 });
    if (!topLevel.ok) {
      return { available: false, error: topLevel.stderr || topLevel.error || 'Not a git repository.' };
    }

    const [branch, status, stat, diff, remotes] = await Promise.all([
      execFileLimited('git', ['branch', '--show-current'], { cwd }),
      execFileLimited('git', ['status', '--short'], { cwd }),
      execFileLimited('git', ['diff', '--stat'], { cwd }),
      execFileLimited('git', ['diff', '--no-ext-diff', '--patch', '--'], { cwd, timeout: 20_000 }),
      execFileLimited('git', ['remote', '-v'], { cwd })
    ]);

    return {
      available: true,
      root: topLevel.stdout.trim(),
      branch: branch.stdout.trim() || '(detached)',
      status: status.stdout,
      stat: stat.stdout,
      diff: diff.stdout,
      diffTruncated: diff.stdout.includes('[output truncated'),
      remotes: remotes.stdout,
      errors: [branch, status, stat, diff, remotes].filter((result) => !result.ok).map((result) => result.stderr || result.error)
    };
  }

  async createWorkspacePullRequest(workspaceId, { title, body, autoDescribe = true, draft = false } = {}) {
    const ws = this.getWorkspace(workspaceId);
    const cwd = ws.dataDir || ws.path;

    // Make sure the branch is pushed to origin — `gh pr create` will otherwise
    // produce a less-helpful "no upstream" error.
    const branch = (await execFileLimited('git', ['branch', '--show-current'], { cwd, timeout: 8_000 })).stdout.trim();

    let resolvedTitle = typeof title === 'string' && title.trim() ? title.trim() : '';
    let resolvedBody  = typeof body  === 'string' ? body : '';

    if (autoDescribe && (!resolvedTitle || !resolvedBody)) {
      try {
        const generated = await this.generatePrDescription(workspaceId, { branch });
        if (generated?.title && !resolvedTitle) resolvedTitle = generated.title;
        if (generated?.body  && !resolvedBody)  resolvedBody  = generated.body;
      } catch (err) {
        logger.warn({ err, workspaceId }, 'pi-driver.pr_autodescribe_failed');
      }
    }

    const args = ['pr', 'create'];
    if (draft) args.push('--draft');
    if (resolvedTitle) args.push('--title', resolvedTitle);
    if (resolvedBody)  args.push('--body',  resolvedBody);
    if (!resolvedTitle && !resolvedBody) args.push('--fill');

    const result = await execFileLimited('gh', args, { cwd, timeout: 60_000 });
    if (!result.ok) throw new Error(result.stderr || result.error || 'Failed to create pull request.');
    return {
      output: result.stdout.trim() || result.stderr.trim(),
      title: resolvedTitle,
      body: resolvedBody,
      branch
    };
  }

  // Ask a cheap model to summarise the current workspace diff into a PR
  // title + body. Best-effort — returns null if anything goes sideways so
  // the caller can fall back to `gh pr create --fill`.
  async generatePrDescription(workspaceId, { branch } = {}) {
    const ws = this.getWorkspace(workspaceId);
    const cwd = ws.dataDir || ws.path;
    const snapshot = await this.getGitSnapshot(ws);
    if (!snapshot.available) return null;

    const prompt = [
      `You are writing a GitHub pull-request description.`,
      ``,
      `Branch: ${branch || snapshot.branch}`,
      `File summary (git diff --stat):`,
      snapshot.stat || '(empty)',
      ``,
      `Diff (truncated where long):`,
      '```diff',
      (snapshot.diff || '').slice(0, 20_000),
      '```',
      ``,
      `Write a concise PR description in Markdown with these sections:`,
      `## Summary`,
      `- bullet points, one line each, "why" not "what"`,
      ``,
      `## Changes`,
      `- grouped by file area`,
      ``,
      `## Test plan`,
      `- [ ] bulleted checkbox list of what to verify`,
      ``,
      `First line of the body must be a H2 heading "## Summary" — no preamble.`,
      `Start your response with a single line that begins with "TITLE:" giving the PR title (≤ 72 chars, imperative mood), then a blank line, then the body.`
    ].join('\n');

    try {
      const model = pickCheapModel(this.modelRegistry.getAvailable());
      if (!model) return null;
      const services = await createAgentSessionServices({ model, agentDir: this.agentDir });
      const session = createAgentSessionFromServices(services, { systemPrompt: 'Produce concise technical writing. No apologies, no hedging.' });
      const reply = await session.sendMessage(prompt);
      const text = typeof reply === 'string' ? reply : (reply?.text || '');
      const firstLine = text.split(/\r?\n/, 1)[0] || '';
      const titleMatch = firstLine.match(/^TITLE:\s*(.+)$/i);
      const resolvedTitle = titleMatch ? titleMatch[1].trim() : '';
      const body = titleMatch ? text.slice(firstLine.length).replace(/^\r?\n+/, '') : text;
      return { title: resolvedTitle, body: body.trim() };
    } catch (err) {
      logger.warn({ err, workspaceId }, 'pi-driver.pr_description_generate_failed');
      return null;
    }
  }

  async rebaseWorkspaceBranch(workspaceId, { targetBranch, abort = false } = {}) {
    const ws = this.getWorkspace(workspaceId);
    const cwd = ws.dataDir || ws.path;
    if (abort) {
      const res = await execFileLimited('git', ['rebase', '--abort'], { cwd, timeout: 20_000 });
      if (!res.ok) throw new Error(res.stderr || res.error || 'Rebase abort failed.');
      return { aborted: true };
    }

    const snapshot = await this.getGitSnapshot(ws);
    if (!snapshot.available) throw new Error(snapshot.error || 'Git is unavailable for this workspace.');
    if (snapshot.status.trim()) {
      throw new Error('Refusing to rebase with uncommitted changes. Commit or stash first.');
    }
    const target = String(targetBranch || ws.defaultBranch || 'main').trim();
    if (!target) throw new Error('Target branch is required.');
    if (target === snapshot.branch) throw new Error('Target branch is the current branch.');

    // Try to update the target tip — non-fatal if it fails (offline, no remote).
    await execFileLimited('git', ['fetch', 'origin', target], { cwd, timeout: 30_000 });

    const res = await execFileLimited('git', ['rebase', target], { cwd, timeout: 60_000 });
    if (res.ok) {
      return { rebased: true, target, output: res.stdout.trim() || res.stderr.trim() };
    }

    // Collect the list of conflicted files so the UI can show them.
    const status = await execFileLimited('git', ['diff', '--name-only', '--diff-filter=U'], { cwd, timeout: 8_000 });
    const conflictedFiles = status.stdout.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
    return {
      rebased: false,
      conflict: true,
      target,
      conflictedFiles,
      message: res.stderr || res.error || 'Rebase produced conflicts.'
    };
  }

  async mergeWorkspaceBranch(workspaceId, { targetBranch } = {}) {
    const ws = this.getWorkspace(workspaceId);
    const cwd = ws.dataDir || ws.path;
    const snapshot = await this.getGitSnapshot(ws);
    if (!snapshot.available) throw new Error(snapshot.error || 'Git is unavailable for this workspace.');
    if (snapshot.status.trim()) {
      throw new Error('Refusing to merge while the workspace has uncommitted changes.');
    }
    const currentBranch = snapshot.branch;
    const target = String(targetBranch || ws.defaultBranch || 'main').trim();
    if (!target || target === currentBranch || currentBranch === '(detached)') {
      throw new Error('Choose a target branch that is different from the current branch.');
    }

    const checkout = await execFileLimited('git', ['checkout', target], { cwd, timeout: 30_000 });
    if (!checkout.ok) throw new Error(checkout.stderr || checkout.error || `Failed to checkout ${target}.`);
    const merge = await execFileLimited('git', ['merge', '--no-ff', currentBranch], { cwd, timeout: 60_000 });
    if (!merge.ok) {
      await execFileLimited('git', ['checkout', currentBranch], { cwd, timeout: 30_000 });
      throw new Error(merge.stderr || merge.error || 'Merge failed.');
    }
    return { output: [checkout.stdout, checkout.stderr, merge.stdout, merge.stderr].filter(Boolean).join('\n') };
  }

  // Initialize the workspace folder as a git repo. Idempotent — if the folder
  // is already a repo we return `{ initialized: false }`. Used by the header
  // toolbar's "Init repo" affordance for non-git workspaces.
  async initGitRepo(workspaceId) {
    const ws = this.getWorkspace(workspaceId);
    const cwd = ws.dataDir || ws.path;
    if (!cwd || !existsSync(cwd)) throw new Error('Workspace path does not exist.');

    const topLevel = await execFileLimited('git', ['rev-parse', '--show-toplevel'], { cwd, timeout: 8_000 });
    if (topLevel.ok) {
      // Already inside a work tree (the user's folder may itself be a subdir
      // of a parent repo). Don't init a nested repo — that's almost always a
      // mistake. Return idempotently so the UI just refreshes.
      return { initialized: false, reason: 'already a git repository' };
    }

    const init = await execFileLimited('git', ['init', '-b', 'main'], { cwd, timeout: 15_000 });
    // `-b main` requires git ≥ 2.28; fall back to plain `git init` if needed.
    if (!init.ok && /unknown switch.*-b/i.test(init.stderr || '')) {
      const fallback = await execFileLimited('git', ['init'], { cwd, timeout: 15_000 });
      if (!fallback.ok) throw new Error(fallback.stderr || fallback.error || 'git init failed.');
      return { initialized: true, branch: null };
    }
    if (!init.ok) throw new Error(init.stderr || init.error || 'git init failed.');

    return { initialized: true, branch: 'main' };
  }

  // List local branches plus origin remotes. Returns:
  //   { available, branches: [{ name, current, isRemote, remoteName? }], current }
  // `available: false` is the standard "not a git repo" response so the UI can
  // hide branch-related controls without needing to special-case errors.
  async listGitBranches(workspaceId) {
    const ws = this.getWorkspace(workspaceId);
    const cwd = ws.dataDir || ws.path;
    if (!cwd || !existsSync(cwd)) {
      return { available: false, error: 'Workspace path does not exist.', branches: [], current: null };
    }

    const topLevel = await execFileLimited('git', ['rev-parse', '--show-toplevel'], { cwd, timeout: 8_000 });
    if (!topLevel.ok) {
      return { available: false, error: topLevel.stderr || topLevel.error || 'Not a git repository.', branches: [], current: null };
    }

    const local = await execFileLimited(
      'git', ['for-each-ref', '--format=%(HEAD)|%(refname:short)|%(committerdate:unix)', 'refs/heads'],
      { cwd, timeout: 8_000 }
    );
    if (!local.ok) {
      throw new Error(local.stderr || local.error || 'git for-each-ref failed.');
    }

    const remote = await execFileLimited(
      'git', ['for-each-ref', '--format=%(refname:short)', 'refs/remotes/origin'],
      { cwd, timeout: 8_000 }
    );
    const status = await execFileLimited('git', ['status', '--short'], { cwd, timeout: 8_000 });

    const localBranches = local.stdout.split('\n')
      .map((line) => line.trim())
      .filter(Boolean)
      .map((line) => {
        const [head, name, ts] = line.split('|');
        return {
          name,
          current: head?.trim() === '*',
          isRemote: false,
          lastCommitAt: Number(ts) || 0
        };
      })
      .sort((a, b) => b.lastCommitAt - a.lastCommitAt);

    const localNames = new Set(localBranches.map((b) => b.name));
    const remoteBranches = (remote.ok ? remote.stdout.split('\n') : [])
      .map((line) => line.trim())
      .filter((line) => line && line !== 'origin/HEAD' && line.startsWith('origin/'))
      .map((name) => ({ name, current: false, isRemote: true, remoteName: 'origin' }))
      // Hide `origin/foo` when a local `foo` already exists — the local branch
      // is the canonical handle and `git checkout foo` already DTRT.
      .filter((branch) => {
        const local = branch.name.replace(/^origin\//, '');
        return !localNames.has(local);
      });

    const currentBranch = localBranches.find((b) => b.current)?.name || null;
    return {
      available: true,
      branches: [...localBranches, ...remoteBranches],
      current: currentBranch,
      status: status.ok ? status.stdout : '',
      dirty: status.ok && status.stdout.trim().length > 0
    };
  }

  async checkoutGitBranch(workspaceId, { branch, create = false, base = '' } = {}) {
    if (!branch || typeof branch !== 'string') throw new Error('branch is required.');
    const ws = this.getWorkspace(workspaceId);
    const cwd = ws.dataDir || ws.path;
    const snapshot = await this.getGitSnapshot(ws);
    if (!snapshot.available) throw new Error(snapshot.error || 'Git is unavailable for this workspace.');
    if (snapshot.status.trim()) {
      throw new Error('Refusing to switch branches with uncommitted changes. Commit, stash, or discard first.');
    }

    // `git checkout origin/foo` is intentionally rewritten to `git checkout -b foo origin/foo`
    // so the user ends up on a tracking local branch instead of a detached HEAD.
    const remoteMatch = !create && branch.startsWith('origin/') && branch.length > 'origin/'.length
      ? branch.slice('origin/'.length)
      : null;

    const args = create
      ? base
        ? ['checkout', '-b', branch, base]
        : ['checkout', '-b', branch]
      : remoteMatch
        ? ['checkout', '-b', remoteMatch, branch]
        : ['checkout', branch];

    const result = await execFileLimited('git', args, { cwd, timeout: 30_000 });
    if (!result.ok) {
      throw new Error(result.stderr || result.error || 'git checkout failed.');
    }
    return {
      branch: remoteMatch || branch,
      created: Boolean(create) || Boolean(remoteMatch),
      output: result.stdout.trim() || result.stderr.trim()
    };
  }

  // Create a new branch without switching to it (mirrors `git branch <name>`).
  // Useful from the "Create branch…" modal when the user wants the branch to
  // exist but plans to switch to it later. Pass `checkout: true` to also switch.
  async createGitBranch(workspaceId, { name, base = '', checkout = false } = {}) {
    if (!name || typeof name !== 'string') throw new Error('Branch name is required.');
    const trimmed = name.trim();
    if (!/^[A-Za-z0-9._/\-]+$/.test(trimmed)) {
      throw new Error('Branch names may only contain letters, digits, dots, underscores, slashes, and hyphens.');
    }
    if (checkout) {
      return this.checkoutGitBranch(workspaceId, { branch: trimmed, create: true, base });
    }
    const ws = this.getWorkspace(workspaceId);
    const cwd = ws.dataDir || ws.path;
    const args = base ? ['branch', trimmed, base] : ['branch', trimmed];
    const result = await execFileLimited('git', args, { cwd, timeout: 15_000 });
    if (!result.ok) throw new Error(result.stderr || result.error || 'git branch failed.');
    return { branch: trimmed, created: true, checkedOut: false };
  }

  // Stage and commit. `addAll: true` means `git add -A` first; otherwise we
  // only commit what's already staged. The renderer's commit modal lets the
  // user pick which mode they want.
  async commitWorkspace(workspaceId, { message, addAll = true } = {}) {
    const subject = String(message || '').trim();
    if (!subject) throw new Error('Commit message is required.');
    const ws = this.getWorkspace(workspaceId);
    const cwd = ws.dataDir || ws.path;
    const snapshot = await this.getGitSnapshot(ws);
    if (!snapshot.available) throw new Error(snapshot.error || 'Git is unavailable for this workspace.');

    if (addAll) {
      const add = await execFileLimited('git', ['add', '-A'], { cwd, timeout: 30_000 });
      if (!add.ok) throw new Error(add.stderr || add.error || 'git add failed.');
    }

    // Refuse early if there is nothing staged — `git commit` would otherwise
    // fail with a non-actionable "nothing to commit" message.
    const staged = await execFileLimited('git', ['diff', '--cached', '--name-only'], { cwd, timeout: 8_000 });
    if (staged.ok && !staged.stdout.trim()) {
      throw new Error(addAll
        ? 'Nothing to commit — the working tree is clean.'
        : 'Nothing staged. Stage some changes or pick "Stage all changes" before committing.');
    }

    const commit = await execFileLimited('git', ['commit', '-m', subject], { cwd, timeout: 30_000 });
    if (!commit.ok) throw new Error(commit.stderr || commit.error || 'git commit failed.');

    const sha = await execFileLimited('git', ['rev-parse', 'HEAD'], { cwd, timeout: 8_000 });
    return {
      committed: true,
      sha: sha.ok ? sha.stdout.trim() : null,
      message: subject,
      output: commit.stdout.trim() || commit.stderr.trim()
    };
  }

  // Push the current branch to origin. If `setUpstream: true` (or the branch
  // has no upstream yet), passes `-u`. `force: true` switches to `--force-with-lease`.
  async pushWorkspace(workspaceId, { setUpstream = false, force = false } = {}) {
    const ws = this.getWorkspace(workspaceId);
    const cwd = ws.dataDir || ws.path;
    const snapshot = await this.getGitSnapshot(ws);
    if (!snapshot.available) throw new Error(snapshot.error || 'Git is unavailable for this workspace.');
    if (snapshot.branch === '(detached)') throw new Error('Cannot push from a detached HEAD.');

    // Detect upstream so the caller knows whether `-u` is needed.
    const upstream = await execFileLimited(
      'git', ['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}'],
      { cwd, timeout: 8_000 }
    );
    const hasUpstream = upstream.ok && upstream.stdout.trim().length > 0;
    const needsUpstream = !hasUpstream;

    const args = ['push'];
    if (force) args.push('--force-with-lease');
    if (setUpstream || needsUpstream) args.push('-u', 'origin', snapshot.branch);

    const result = await execFileLimited('git', args, { cwd, timeout: 60_000 });
    if (!result.ok) {
      // Surface the "no upstream" case as a structured error so the UI can
      // offer a "set upstream" affordance instead of just toasting the message.
      const stderr = result.stderr || '';
      if (/no upstream branch|set-upstream/i.test(stderr)) {
        const error = new Error('No upstream is set for this branch. Use Push with "set upstream".');
        error.code = 'NO_UPSTREAM';
        throw error;
      }
      throw new Error(stderr || result.error || 'git push failed.');
    }
    return {
      pushed: true,
      branch: snapshot.branch,
      setUpstream: setUpstream || needsUpstream,
      output: result.stdout.trim() || result.stderr.trim()
    };
  }

  getDevServer(workspaceId) {
    const record = this.devServers.get(workspaceId);
    if (!record) return { running: false, logs: '', url: null };
    return {
      running: Boolean(record.process && !record.process.killed && record.exitCode == null),
      pid: record.process?.pid || null,
      command: record.command,
      logs: record.logs,
      url: record.url || detectFirstLocalUrl(record.logs),
      startedAt: record.startedAt,
      exitCode: record.exitCode,
      error: record.error || null
    };
  }

  async startDevServer(workspaceId, { command } = {}) {
    const ws = this.getWorkspace(workspaceId);
    const existing = this.devServers.get(workspaceId);
    if (existing?.process && existing.exitCode == null) {
      return this.getDevServer(workspaceId);
    }

    const script = String(command || ws.devScript || '').trim();
    if (!script) throw new Error('Set a dev server command before starting preview.');
    ws.devScript = script;
    await this.saveCatalog();

    const cwd = ws.dataDir || ws.path;
    const child = spawn(script, {
      cwd,
      shell: true,
      windowsHide: true,
      env: { ...process.env, FORCE_COLOR: '1' }
    });

    const record = {
      process: child,
      command: script,
      logs: `$ ${script}\n`,
      startedAt: new Date().toISOString(),
      exitCode: null,
      error: null,
      url: null
    };
    this.devServers.set(workspaceId, record);

    const append = (chunk) => {
      record.logs = appendBoundedLog(record.logs, chunk.toString());
      record.url = record.url || detectFirstLocalUrl(record.logs);
    };
    child.stdout.on('data', append);
    child.stderr.on('data', append);
    child.on('error', (err) => {
      record.error = err.message;
      record.logs = appendBoundedLog(record.logs, `\n[error] ${err.message}\n`);
    });
    child.on('exit', (code) => {
      record.exitCode = code;
      record.logs = appendBoundedLog(record.logs, `\n[process exited with code ${code ?? 'unknown'}]\n`);
    });

    return this.getDevServer(workspaceId);
  }

  async stopDevServer(workspaceId) {
    const record = this.devServers.get(workspaceId);
    if (!record?.process || record.exitCode != null) return this.getDevServer(workspaceId);
    record.process.kill();
    record.exitCode = record.exitCode ?? -1;
    record.logs = appendBoundedLog(record.logs, '\n[process stop requested]\n');
    return this.getDevServer(workspaceId);
  }

  // ─── models ───────────────────────────────────────────────────
  listModels() {
    this.modelRegistry.refresh();
    const all = this.modelRegistry.getAll();
    const available = new Set(this.modelRegistry.getAvailable().map(m => `${m.provider}/${m.id}`));
    return all.map(m => ({
      id: m.id,
      provider: m.provider,
      label: m.name,
      api: m.api,
      reasoning: !!m.reasoning,
      inputs: m.input,
      contextWindow: m.contextWindow,
      maxTokens: m.maxTokens,
      available: available.has(`${m.provider}/${m.id}`)
    }));
  }

  listProvidersWithAuth() {
    const models = this.modelRegistry.getAll();
    const byProvider = new Map();
    for (const m of models) {
      const has = byProvider.get(m.provider) || { provider: m.provider, models: 0, authed: false };
      has.models += 1;
      has.authed = has.authed || this.modelRegistry.hasConfiguredAuth(m);
      byProvider.set(m.provider, has);
    }
    return Array.from(byProvider.values()).sort((a, b) => a.provider.localeCompare(b.provider));
  }

  resolveModel(providerName, modelId) {
    const m = this.modelRegistry.find(providerName, modelId);
    if (!m) throw new Error(`Unknown model ${providerName}/${modelId}`);
    return m;
  }

  // ─── sessions ─────────────────────────────────────────────────
  async createSession({ workspaceId, title, model, thinkingLevel, profileId }) {
    const profile = this.getAgentProfile(profileId);
    const profileModel = profile?.model?.provider && profile?.model?.id ? profile.model : null;
    return this.#instantiateSession({
      workspaceId,
      title: title || 'New chat',
      model: profileModel || model,
      thinkingLevel: profile?.thinkingLevel || thinkingLevel,
      extraSystemPrompt: profile?.systemPrompt || undefined
    });
  }

  async #instantiateSession({ workspaceId, title, model, thinkingLevel, sessionManager, autoTitleDone = false, extraSystemPrompt, parentSessionId, subagentId, depth }) {
    const ws = this.getWorkspace(workspaceId);
    const cwd = ws.dataDir || ws.path;
    const picked = model && model.provider ? this.#resolveModelSafe(`${model.provider}/${model.id}`) : (model ?? undefined);

    const manager = sessionManager || SessionManager.create(cwd);
    const sessionRef = { current: null };

    const appendPrompts = extraSystemPrompt
      ? [extraSystemPrompt, APPEND_SYSTEM_PROMPT]
      : [APPEND_SYSTEM_PROMPT];

    const services = await createAgentSessionServices({
      cwd,
      agentDir: this.agentDir,
      authStorage: this.authStorage,
      modelRegistry: this.modelRegistry,
      resourceLoaderOptions: {
        extensionFactories: [
          createApprovalExtension({
            driver: this,
            sessionRef
          })
        ],
        appendSystemPrompt: appendPrompts
      }
    });

    const { session } = await createAgentSessionFromServices({
      services,
      sessionManager: manager,
      ...(picked ? { model: picked } : {}),
      ...(thinkingLevel ? { thinkingLevel } : {}),
      customTools: this.#buildCustomTools(sessionRef)
    });
    sessionRef.current = session.sessionId;

    const record = {
      sessionId: session.sessionId,
      workspaceId: ws.id,
      workspacePath: cwd,
      title: title || 'New chat',
      session,
      unsubscribe: null,
      status: 'idle',
      updatedAt: new Date().toISOString(),
      history: [],
      pendingApprovals: new Map(),
      pendingUserInputs: new Map(),
      suggestions: [],
      _autoTitleDone: autoTitleDone,
      _autoTitleInFlight: false,
      _suggestionsInFlight: false,
      _lastSuggestedAfterAssistantAt: null,
      _isSubagent: !!parentSessionId,
      _subagentDepth: depth ?? 0,
      parentSessionId: parentSessionId ?? null,
      subagentId: subagentId ?? null
    };

    record.unsubscribe = session.subscribe(event => this.#handleSessionEvent(record, event));

    if (record.title) session.setSessionName(record.title);
    manager.appendSessionInfo?.(record.title);

    this.sessions.set(record.sessionId, record);
    return this.#snapshot(record);
  }

  async forkSession({ sourceSessionId, messageIndex, title }) {
    const source = this.getSessionRecord(sourceSessionId);
    const manager = source.session.sessionManager;
    if (!manager?.isPersisted?.()) {
      throw new Error('This session is not persisted on disk, so it cannot be forked.');
    }

    const branch = manager.getBranch();
    const messageEntries = branch.filter((entry) => entry?.type === 'message');
    if (!messageEntries.length) {
      throw new Error('This session has no messages to fork from.');
    }

    const targetIndex = Number.isInteger(messageIndex) && messageIndex >= 0
      ? Math.min(messageIndex, messageEntries.length - 1)
      : messageEntries.length - 1;
    const targetEntry = messageEntries[targetIndex];
    if (!targetEntry?.id) {
      throw new Error('Could not resolve a valid entry id to fork from.');
    }

    const newSessionFile = manager.createBranchedSession(targetEntry.id);
    if (!newSessionFile) {
      throw new Error('Fork failed: the source session could not be written out.');
    }

    const forkedManager = SessionManager.open(newSessionFile, undefined, source.workspacePath);
    const forkTitle = (title && String(title).trim()) || `Fork of ${source.title || 'chat'}`;

    let currentModel;
    try {
      const m = source.session.model;
      if (m) currentModel = { provider: m.provider, id: m.id };
    } catch {
      currentModel = undefined;
    }

    const snapshot = await this.#instantiateSession({
      workspaceId: source.workspaceId,
      title: forkTitle,
      model: currentModel,
      thinkingLevel: source.session.thinkingLevel,
      sessionManager: forkedManager,
      autoTitleDone: true
    });

    return snapshot;
  }

  getSessionMessageEntries(sessionId) {
    const record = this.getSessionRecord(sessionId);
    const branch = record.session.sessionManager?.getBranch?.() || [];
    return branch
      .filter((entry) => entry?.type === 'message')
      .map((entry, index) => ({
        entryId: entry.id,
        index,
        role: entry.message?.role || 'unknown'
      }));
  }

  async generateSessionTitle(sessionId, { force = false } = {}) {
    const record = this.getSessionRecord(sessionId);
    if (!force && !shouldAutoTitle(record)) {
      return { title: record.title, changed: false };
    }

    const messages = record.session.messages;
    if (!hasEnoughTranscript(messages)) {
      throw new Error('Not enough conversation yet to generate a title.');
    }

    record._autoTitleInFlight = true;
    try {
      const model = pickCheapModel(this.modelRegistry, { fallbackModel: record.session.model });
      if (!model) throw new Error('No model is available to generate a title.');

      const title = await generateTitle({ model, messages });
      record.title = title;
      record.updatedAt = new Date().toISOString();
      record._autoTitleDone = true;
      record.session.setSessionName?.(title);

      this.#emitSyntheticEvent(record, { type: 'session_renamed', title });
      return { title, changed: true };
    } finally {
      record._autoTitleInFlight = false;
    }
  }

  async generateSessionSuggestions(sessionId) {
    const record = this.getSessionRecord(sessionId);
    if (record._suggestionsInFlight) {
      return { suggestions: record.suggestions || [], reused: true };
    }

    const messages = record.session.messages;
    record._suggestionsInFlight = true;
    try {
      const model = pickCheapModel(this.modelRegistry, { fallbackModel: record.session.model });
      if (!model) return { suggestions: [], reused: false };

      const suggestions = await generateSuggestions({ model, messages });
      record.suggestions = suggestions;
      record.updatedAt = new Date().toISOString();
      this.#emitSyntheticEvent(record, { type: 'suggestions_updated', suggestions });
      return { suggestions, reused: false };
    } finally {
      record._suggestionsInFlight = false;
    }
  }

  clearSessionSuggestions(sessionId) {
    const record = this.getSessionRecord(sessionId);
    if (!record.suggestions?.length) return;
    record.suggestions = [];
    this.#emitSyntheticEvent(record, { type: 'suggestions_updated', suggestions: [] });
  }

  getSessionRecord(sessionId) {
    const r = this.sessions.get(sessionId);
    if (!r) throw new Error(`Unknown session: ${sessionId}`);
    return r;
  }

  getSession(sessionId) {
    return this.#snapshot(this.getSessionRecord(sessionId));
  }

  listSessions(workspaceId) {
    return Array.from(this.sessions.values())
      .filter(r => !r._isSubagent && (!workspaceId || r.workspaceId === workspaceId))
      .map(r => this.#snapshot(r));
  }

  renameSession(sessionId, title) {
    const record = this.getSessionRecord(sessionId);
    record.title = title;
    record.updatedAt = new Date().toISOString();
    record.session.setSessionName?.(title);
    return true;
  }

  async sendUserMessage(sessionId, { text, images, deliverAs }) {
    const record = this.getSessionRecord(sessionId);
    const session = record.session;
    const isStreaming = session.isStreaming;

    // A new user prompt invalidates the stale follow-up chips — clear them
    // immediately so the UI doesn't show answers for a turn that's being superseded.
    if (record.suggestions?.length) {
      record.suggestions = [];
      this.#emitSyntheticEvent(record, { type: 'suggestions_updated', suggestions: [] });
    }

    const content = (images && images.length)
      ? [{ type: 'text', text }, ...images]
      : text;

    await session.sendUserMessage(content, deliverAs && isStreaming ? { deliverAs } : undefined);
    record.updatedAt = new Date().toISOString();
  }

  async abort(sessionId) {
    await this.getSessionRecord(sessionId).session.abort();
  }

  async compact(sessionId, customInstructions) {
    return this.getSessionRecord(sessionId).session.compact(customInstructions);
  }

  async setModel(sessionId, { provider, id }) {
    const record = this.getSessionRecord(sessionId);
    const model = this.resolveModel(provider, id);
    await record.session.setModel(model);
  }

  setThinkingLevel(sessionId, level) {
    this.getSessionRecord(sessionId).session.setThinkingLevel(level);
  }

  getQueue(sessionId) {
    const s = this.getSessionRecord(sessionId).session;
    return { steering: s.getSteeringMessages(), followUp: s.getFollowUpMessages() };
  }

  clearQueue(sessionId) {
    return this.getSessionRecord(sessionId).session.clearQueue();
  }

  getCommands(sessionId) {
    const s = this.getSessionRecord(sessionId).session;
    return {
      tools: (s.getAllTools() || []).map(t => ({ name: t.name, description: t.description })),
      activeTools: s.getActiveToolNames?.() || []
    };
  }

  getTranscript(sessionId) {
    const r = this.getSessionRecord(sessionId);
    return { sessionId, messages: r.session.messages, stats: r.session.getSessionStats?.() };
  }

  async requestToolApproval(sessionId, input) {
    const record = this.getSessionRecord(sessionId);
    const requestId = randomUUID();
    const request = {
      id: requestId,
      toolName: input.toolName,
      summary: input.summary,
      preview: input.preview,
      input: input.input,
      risk: input.risk || 'medium',
      createdAt: new Date().toISOString(),
      resolve: null
    };

    const decision = await new Promise((resolve) => {
      request.resolve = resolve;
      record.pendingApprovals.set(requestId, request);
      this.#emitSyntheticEvent(record, {
        type: 'approval_requested',
        approval: this.#serializeApprovalRequest(request)
      });
    });

    record.pendingApprovals.delete(requestId);
    this.#emitSyntheticEvent(record, {
      type: 'approval_resolved',
      approvalId: requestId,
      decision
    });

    return decision;
  }

  async respondToApproval(sessionId, approvalId, decision) {
    const record = this.getSessionRecord(sessionId);
    const approval = record.pendingApprovals.get(approvalId);
    if (!approval) {
      throw new Error(`Unknown approval request: ${approvalId}`);
    }

    approval.resolve?.(decision === 'accept' ? 'accept' : 'decline');
    return { success: true };
  }

  async requestUserInput(sessionId, { questions, signal, timeoutMs = 0 }) {
    const record = this.getSessionRecord(sessionId);
    const requestId = randomUUID();

    return await new Promise((resolve) => {
      let autoTimer = null;

      const request = {
        id: requestId,
        questions,
        nonBlocking: timeoutMs > 0,
        timeoutMs,
        createdAt: new Date().toISOString(),
        resolve: (answers) => {
          cleanup();
          resolve(answers);
        }
      };

      const cleanup = () => {
        if (autoTimer) { clearTimeout(autoTimer); autoTimer = null; }
        record.pendingUserInputs.delete(requestId);
        signal?.removeEventListener?.('abort', onAbort);
      };

      const onAbort = () => {
        this.#emitSyntheticEvent(record, { type: 'user_input_resolved', requestId, answers: {} });
        request.resolve({});
      };

      if (signal?.aborted) { resolve({}); return; }

      signal?.addEventListener?.('abort', onAbort, { once: true });
      record.pendingUserInputs.set(requestId, request);
      this.#emitSyntheticEvent(record, {
        type: 'user_input_requested',
        request: this.#serializeUserInputRequest(request)
      });

      if (timeoutMs > 0) {
        autoTimer = setTimeout(() => {
          const defaultAnswers = {};
          for (const q of questions) {
            if (q.proceedWith) defaultAnswers[q.id] = q.proceedWith;
          }
          this.#emitSyntheticEvent(record, { type: 'user_input_resolved', requestId, answers: defaultAnswers });
          request.resolve(defaultAnswers);
        }, timeoutMs);
      }
    });
  }

  async respondToUserInput(sessionId, requestId, answers) {
    const record = this.getSessionRecord(sessionId);
    const request = record.pendingUserInputs.get(requestId);
    if (!request) {
      throw new Error(`Unknown user-input request: ${requestId}`);
    }

    this.#emitSyntheticEvent(record, {
      type: 'user_input_resolved',
      requestId,
      answers
    });
    request.resolve(answers ?? {});
    return { success: true };
  }

  searchSessions(query, workspaceId) {
    const normalizedQuery = String(query ?? '').trim().toLowerCase();
    if (!normalizedQuery) {
      return [];
    }

    return Array.from(this.sessions.values())
      .filter((record) => !workspaceId || record.workspaceId === workspaceId)
      .map((record) => {
        const workspace = this.workspaces.get(record.workspaceId);
        const transcriptText = this.#sessionMessagesToText(record.session.messages);
        const haystacks = [record.title, workspace?.title, transcriptText]
          .filter(Boolean)
          .map((value) => String(value).toLowerCase());
        const matched = haystacks.some((value) => value.includes(normalizedQuery));
        if (!matched) {
          return null;
        }

        const snippetSource =
          transcriptText
            .split(/\s+/)
            .find((part) => part.toLowerCase().includes(normalizedQuery))
          ?? transcriptText.slice(0, 240);

        return {
          sessionId: record.sessionId,
          workspaceId: record.workspaceId,
          title: record.title,
          workspaceTitle: workspace?.title ?? '',
          updatedAt: record.updatedAt,
          snippet: snippetSource.slice(0, 240)
        };
      })
      .filter(Boolean)
      .slice(0, 50);
  }

  async closeSession(sessionId) {
    const r = this.sessions.get(sessionId);
    if (!r) return;
    for (const approval of r.pendingApprovals.values()) {
      approval.resolve?.('decline');
    }
    for (const request of r.pendingUserInputs.values()) {
      request.resolve?.({});
    }
    try { await r.session.abort(); } catch (err) { logger.warn({ err, sessionId }, 'session.abort_failed'); }
    try { r.unsubscribe?.(); } catch (err) { logger.warn({ err, sessionId }, 'session.unsubscribe_failed'); }
    try { r.session.dispose(); } catch (err) { logger.warn({ err, sessionId }, 'session.dispose_failed'); }
    // Tear down the per-chat browser too. A chat that ends should not
    // leave an orphaned Chromium window taking up memory + a profile dir
    // that nothing references. The browser manager is lazy so the call
    // is a no-op if no browser was ever opened in this chat.
    try {
      const bm = this.getBrowserManagerSync();
      if (bm) {
        await bm.close(sessionId);
        await bm.clearProfile(sessionId).catch(() => {});
      }
    } catch (err) {
      logger.warn({ err, sessionId }, 'session.browser_close_failed');
    }
    this.sessions.delete(sessionId);
    this.sessionListeners.delete(sessionId);
    logger.info({ sessionId }, 'session.closed');
  }

  // Wipe every catalog-tracked workspace, session, kanban issue, and the
  // sandbox dirs that legacy folderless projects allocated under
  // `projectsRoot` / `chatsRoot`. By default the catalog file is also
  // deleted; pass `keepCatalogFile: true` from a startup migration that
  // intends to write a fresh catalog right after.
  async resetAllData({ keepCatalogFile = false } = {}) {
    for (const workspaceId of [...this.devServers.keys()]) {
      await this.stopDevServer(workspaceId).catch(() => {});
    }
    this.devServers.clear();
    for (const sessionId of [...this.sessions.keys()]) {
      await this.closeSession(sessionId).catch(() => {});
    }
    this.sessions.clear();
    this.sessionListeners.clear();
    this.workspaces.clear();
    this.kanbanIssues.clear();
    this.agentProfiles = DEFAULT_AGENT_PROFILES.map((profile) => ({ ...profile }));

    // Best-effort scrub of the legacy sandbox dirs. Only operate on paths we
    // own (`projectsRoot`, `chatsRoot`); never touch a user's real folder.
    for (const root of [this.projectsRoot, this.chatsRoot]) {
      try {
        if (!existsSync(root)) continue;
        for (const entry of await readdir(root)) {
          await rm(join(root, entry), { recursive: true, force: true }).catch((err) => {
            logger.warn({ err, path: join(root, entry) }, 'pi-driver.reset_subdir_failed');
          });
        }
      } catch (err) {
        logger.warn({ err, root }, 'pi-driver.reset_root_scan_failed');
      }
    }

    if (keepCatalogFile) {
      this.catalogLoaded = true;
    } else {
      this.catalogLoaded = false;
      try { await unlink(this.catalogPath); } catch { /* already gone */ }
    }
    logger.info('pi-driver.reset_all_data');
  }

  // ─── event fan-out ────────────────────────────────────────────
  subscribe(sessionId, listener, { replayHistory = true } = {}) {
    const record = this.getSessionRecord(sessionId);
    let set = this.sessionListeners.get(sessionId);
    if (!set) { set = new Set(); this.sessionListeners.set(sessionId, set); }
    if (set.size >= MAX_SSE_SUBSCRIBERS) {
      throw new Error(`Too many SSE subscribers for session ${sessionId} (limit: ${MAX_SSE_SUBSCRIBERS})`);
    }
    set.add(listener);
    // Replay history to late joiner
    if (replayHistory) {
      for (const ev of record.history) listener(ev);
    }
    return () => { set.delete(listener); };
  }

  #serializeApprovalRequest(request) {
    return {
      id: request.id,
      toolName: request.toolName,
      summary: request.summary,
      preview: request.preview,
      input: request.input,
      risk: request.risk,
      createdAt: request.createdAt
    };
  }

  #serializeUserInputRequest(request) {
    return {
      id: request.id,
      questions: request.questions,
      nonBlocking: request.nonBlocking ?? false,
      timeoutMs: request.timeoutMs ?? 0,
      createdAt: request.createdAt
    };
  }

  #emitSyntheticEvent(record, event) {
    const wrapped = {
      sessionId: record.sessionId,
      timestamp: new Date().toISOString(),
      event
    };

    record.history.push(wrapped);
    if (record.history.length > MAX_HISTORY_EVENTS_PER_SESSION) {
      record.history.splice(0, record.history.length - MAX_HISTORY_EVENTS_PER_SESSION);
    }

    const listeners = this.sessionListeners.get(record.sessionId);
    if (!listeners) return;
    for (const listener of listeners) {
      try {
        listener(wrapped);
      } catch (err) {
        logger.error({ err, sessionId: record.sessionId }, 'pi-driver.synthetic_listener_error');
      }
    }
  }

  #sessionMessagesToText(messages) {
    return (messages || [])
      .map((message) => {
        if (typeof message?.content === 'string') {
          return message.content;
        }
        return (message?.content || [])
          .map((block) => {
            if (typeof block?.text === 'string') return block.text;
            if (typeof block?.thinking === 'string') return block.thinking;
            if (block?.type === 'toolCall') return block.name || '';
            return '';
          })
          .join(' ');
      })
      .join(' ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  #handleSessionEvent(record, event) {
    const normalized = { ...event };
    // Track status transitions
    if (event.type === 'agent_start') record.status = 'running';
    if (event.type === 'agent_end') record.status = 'idle';
    if (event.type === 'compaction_start') record.status = 'compacting';
    if (event.type === 'compaction_end') record.status = 'idle';
    record.updatedAt = new Date().toISOString();

    const wrapped = { sessionId: record.sessionId, timestamp: record.updatedAt, event: normalized };

    // Buffer minimal history so new clients can catch up
    record.history.push(wrapped);
    if (record.history.length > MAX_HISTORY_EVENTS_PER_SESSION) {
      record.history.splice(0, record.history.length - MAX_HISTORY_EVENTS_PER_SESSION);
    }

    const listeners = this.sessionListeners.get(record.sessionId);
    if (listeners) {
      for (const l of listeners) {
        try { l(wrapped); } catch (err) { logger.error({ err, sessionId: record.sessionId }, 'pi-driver.listener_error'); }
      }
    }

    // Post-turn side-effects: auto-title and refresh suggestions after the full assistant reply.
    if (event.type === 'agent_end') {
      queueMicrotask(() => void this.#afterAssistantTurn(record));
    }

    // Fan subagent session events to the parent session's SSE stream.
    if (record.parentSessionId && record.subagentId) {
      const parentListeners = this.sessionListeners.get(record.parentSessionId);
      if (parentListeners?.size) {
        const parentWrapped = {
          sessionId: record.parentSessionId,
          timestamp: record.updatedAt,
          event: {
            type: 'subagent_session_event',
            subagentId: record.subagentId,
            subagentSessionId: record.sessionId,
            innerEvent: normalized
          }
        };
        for (const l of parentListeners) {
          try { l(parentWrapped); } catch (err) { logger.warn({ err, sessionId: record.parentSessionId }, 'sse.parent_listener_throw'); }
        }
      }
    }
  }

  async #afterAssistantTurn(record) {
    if (!this.sessions.has(record.sessionId)) return;
    const messages = record.session.messages;

    if (this.settings.autoTitleEnabled && shouldAutoTitle(record) && hasEnoughTranscript(messages)) {
      try {
        await this.generateSessionTitle(record.sessionId);
      } catch (err) {
        logger.warn({ err, sessionId: record.sessionId }, 'pi-driver.auto_title_failed');
      }
    }

    if (!this.sessions.has(record.sessionId)) return;
    if (this.settings.autoSuggestionsEnabled) {
      try {
        await this.generateSessionSuggestions(record.sessionId);
      } catch (err) {
        logger.warn({ err, sessionId: record.sessionId }, 'pi-driver.suggestions_failed');
      }
    }

    // Post-turn cleanup script (lint/format). Runs fire-and-forget so it
    // never blocks the user's next message. Output is emitted as a synthetic
    // event on the session's stream so the UI can show it.
    if (!this.sessions.has(record.sessionId)) return;
    if (record.workspaceId) {
      try {
        await this.runWorkspaceCleanupScript(record.workspaceId, record.sessionId);
      } catch (err) {
        logger.warn({ err, sessionId: record.sessionId }, 'pi-driver.cleanup_script_failed');
      }
    }
  }

  async runWorkspaceCleanupScript(workspaceId, sessionId) {
    const ws = this.workspaces.get(workspaceId);
    if (!ws || !ws.cleanupScript || !ws.cleanupScript.trim()) return null;

    const cwd = ws.dataDir || ws.path;
    if (!cwd || !existsSync(cwd)) return null;

    const emitEvent = (event) => {
      const record = sessionId ? this.sessions.get(sessionId) : null;
      if (!record) return;
      this.#handleSessionEvent(record, event);
    };

    emitEvent({ type: 'cleanup_script_start', script: ws.cleanupScript });
    const result = await execShellLimited(ws.cleanupScript, { cwd, timeout: 60_000 })
      .catch((err) => ({ ok: false, error: err?.message || String(err), stdout: '', stderr: '' }));

    emitEvent({
      type: 'cleanup_script_end',
      ok: Boolean(result.ok),
      stdout: result.stdout,
      stderr: result.stderr,
      error: result.error || null
    });
    return result;
  }

  // ─── subagent API ─────────────────────────────────────────────────────────

  listAgentTypes() {
    return listAgents();
  }

  listSubagents(parentSessionId) {
    return this.subagentManager.list(parentSessionId).map(r => ({
      subagentId: r.subagentId,
      parentSessionId: r.parentSessionId,
      type: r.type,
      description: r.description,
      status: r.status,
      isBackground: r.isBackground,
      startedAt: r.startedAt,
      endedAt: r.endedAt,
      turnCount: r.turnCount,
      toolCount: r.toolCount,
      error: r.error
    }));
  }

  getSubagentResult(subagentId) {
    return this.subagentManager.getResult(subagentId);
  }

  async steerSubagent(subagentId, message) {
    return this.subagentManager.steer(subagentId, message);
  }

  abortSubagent(subagentId) {
    return this.subagentManager.abort(subagentId);
  }

  // Public emit — used by subagent-tools to fan events to a parent session.
  emitToSession(sessionId, event) {
    const record = this.sessions.get(sessionId);
    if (!record) return;
    this.#emitSyntheticEvent(record, event);
  }

  async createSubagentSession({ parentSessionId, subagentId, type, prompt, depth }) {
    const parent = this.getSessionRecord(parentSessionId);
    const agentConfig = getAgentConfig(type);

    const resolvedModel = agentConfig.model
      ? this.#resolveModelSafe(agentConfig.model)
      : undefined;

    const snap = await this.#instantiateSession({
      workspaceId: parent.workspaceId,
      title: `[${agentConfig.displayName ?? type}] ${prompt.slice(0, 60)}`,
      model: resolvedModel,
      thinkingLevel: agentConfig.thinking ?? undefined,
      extraSystemPrompt: agentConfig.systemPrompt || undefined,
      parentSessionId,
      subagentId,
      depth,
      autoTitleDone: true
    });

    return snap.sessionId;
  }

  async closeSubagentSession(sessionId) {
    await this.closeSession(sessionId);
  }

  #resolveModelSafe(modelString) {
    if (!modelString) return undefined;
    const slash = modelString.indexOf('/');
    if (slash < 0) return undefined;
    try {
      return this.resolveModel(modelString.slice(0, slash), modelString.slice(slash + 1));
    } catch {
      return undefined;
    }
  }

  #snapshot(record) {
    const s = record.session;
    let model;
    try {
      const m = s.model;
      if (m) model = { provider: m.provider, id: m.id, label: m.name };
    } catch {}
    return {
      sessionId: record.sessionId,
      workspaceId: record.workspaceId,
      workspacePath: record.workspacePath,
      title: record.title,
      status: record.status,
      updatedAt: record.updatedAt,
      model,
      thinkingLevel: s.thinkingLevel,
      availableThinkingLevels: typeof s.getAvailableThinkingLevels === 'function' ? s.getAvailableThinkingLevels() : [],
      supportsThinking: s.supportsThinking?.() ?? false,
      isStreaming: s.isStreaming,
      queue: { steering: s.getSteeringMessages(), followUp: s.getFollowUpMessages() },
      pendingApprovals: Array.from(record.pendingApprovals.values()).map((approval) =>
        this.#serializeApprovalRequest(approval),
      ),
      pendingUserInputs: Array.from(record.pendingUserInputs.values()).map((request) =>
        this.#serializeUserInputRequest(request),
      ),
      suggestions: record.suggestions || []
    };
  }
}
