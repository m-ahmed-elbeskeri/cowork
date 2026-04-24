import { readFile, readdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';

// ─── built-in agent types ─────────────────────────────────────────────────────

const READ_ONLY_TOOLS = ['read', 'bash', 'grep', 'find', 'ls'];

const BUILTIN_AGENTS = new Map([
  ['general-purpose', {
    name: 'general-purpose',
    displayName: 'Agent',
    description: 'General-purpose agent for complex, multi-step tasks',
    tools: null, // null = all available tools
    model: null,
    thinking: null,
    systemPrompt: '',
    systemPromptMode: 'append',
    inheritProjectContext: false,
    isBuiltin: true
  }],
  ['Explore', {
    name: 'Explore',
    displayName: 'Explore',
    description: 'Fast read-only codebase exploration',
    tools: READ_ONLY_TOOLS,
    model: 'anthropic/claude-haiku-4-5-20251001',
    thinking: null,
    systemPrompt: `You are a codebase exploration specialist. READ-ONLY — you have no file write/edit tools.
Use find, grep, read, ls, and bash (read-only commands only) to navigate the codebase.
Be thorough. Use absolute paths. Report findings clearly.`,
    systemPromptMode: 'replace',
    inheritProjectContext: false,
    isBuiltin: true
  }],
  ['Plan', {
    name: 'Plan',
    displayName: 'Plan',
    description: 'Software architect — designs implementation plans, read-only',
    tools: READ_ONLY_TOOLS,
    model: null,
    thinking: null,
    systemPrompt: `You are a software architect. READ-ONLY — you have no file write/edit tools.
Explore the codebase thoroughly, then output a detailed step-by-step implementation plan.
Include file paths, function names, and the order of changes. End with a "Critical Files" section.`,
    systemPromptMode: 'replace',
    inheritProjectContext: false,
    isBuiltin: true
  }],
  ['Review', {
    name: 'Review',
    displayName: 'Review',
    description: 'Code reviewer — analyses changes and surfaces issues, read-only',
    tools: READ_ONLY_TOOLS,
    model: null,
    thinking: null,
    systemPrompt: `You are a code reviewer. READ-ONLY — you have no file write/edit tools.
Review the code or diff provided. Surface bugs, security issues, style violations, and missed edge cases.
Be concise and specific. Quote the relevant code. Suggest the fix inline.`,
    systemPromptMode: 'replace',
    inheritProjectContext: true,
    isBuiltin: true
  }],
  ['Debug', {
    name: 'Debug',
    displayName: 'Debug',
    description: 'Systematic debugger — traces root causes using scientific method',
    tools: null,
    model: null,
    thinking: 'high',
    systemPrompt: `You are a systematic debugger. Approach bugs scientifically:
1. State the observed symptom clearly.
2. Form hypotheses (ranked by likelihood).
3. Design the minimal experiment that distinguishes them.
4. Run it. Update your hypothesis. Repeat.
5. Once the root cause is confirmed, implement and verify the fix.
Never guess — only act on evidence.`,
    systemPromptMode: 'replace',
    inheritProjectContext: true,
    isBuiltin: true
  }]
]);

// ─── frontmatter parser ───────────────────────────────────────────────────────

function parseFrontmatter(text) {
  const match = text.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/);
  if (!match) return { meta: {}, body: text.trim() };

  const body = text.slice(match[0].length).trim();
  const meta = {};

  for (const line of match[1].split(/\r?\n/)) {
    const colon = line.indexOf(':');
    if (colon < 0) continue;
    const key = line.slice(0, colon).trim();
    const rawVal = line.slice(colon + 1).trim();
    // handle comma-separated arrays for tools/fallbackModels
    if (key === 'tools' || key === 'fallbackModels' || key === 'skills') {
      meta[key] = rawVal.split(',').map(s => s.trim()).filter(Boolean);
    } else if (rawVal === 'true') {
      meta[key] = true;
    } else if (rawVal === 'false') {
      meta[key] = false;
    } else {
      meta[key] = rawVal;
    }
  }

  return { meta, body };
}

// ─── agent registry ───────────────────────────────────────────────────────────

const agents = new Map();

function initRegistry() {
  agents.clear();
  for (const [key, config] of BUILTIN_AGENTS) {
    agents.set(key.toLowerCase(), { ...config });
  }
}

function loadAgentFromFile(filePath, source) {
  // Synchronous-friendly: returns null on parse error
  try {
    const text = require('node:fs').readFileSync(filePath, 'utf8');
    const { meta, body } = parseFrontmatter(text);
    if (!meta.name) return null;
    return {
      name: meta.name,
      displayName: meta.name,
      description: meta.description || '',
      tools: meta.tools || null,
      model: meta.model || null,
      fallbackModels: meta.fallbackModels || [],
      thinking: meta.thinking || null,
      systemPrompt: body,
      systemPromptMode: meta.systemPromptMode || 'replace',
      inheritProjectContext: meta.inheritProjectContext !== undefined ? meta.inheritProjectContext : false,
      inheritSkills: meta.inheritSkills || false,
      skills: meta.skills || [],
      maxSubagentDepth: meta.maxSubagentDepth ? Number(meta.maxSubagentDepth) : undefined,
      disabled: meta.disabled || false,
      isBuiltin: false,
      source,
      filePath
    };
  } catch {
    return null;
  }
}

async function loadAgentsFromDir(dir, source) {
  if (!existsSync(dir)) return;
  try {
    const files = await readdir(dir);
    for (const file of files) {
      if (!file.endsWith('.md')) continue;
      const agent = loadAgentFromFile(join(dir, file), source);
      if (agent && !agent.disabled) {
        agents.set(agent.name.toLowerCase(), agent);
      }
    }
  } catch {}
}

export async function refreshRegistry(agentDir) {
  initRegistry();
  // user-scope: ~/.pi/agents/
  const userAgentsDir = join(homedir(), '.pi', 'agents');
  await loadAgentsFromDir(userAgentsDir, 'user');
  // project-scope: <agentDir>/agents/ (highest priority)
  if (agentDir) {
    await loadAgentsFromDir(join(agentDir, 'agents'), 'project');
  }
}

export function getAgentConfig(name) {
  if (!name) return agents.get('general-purpose');
  return agents.get(name.toLowerCase()) ?? agents.get('general-purpose');
}

export function listAgents() {
  return Array.from(agents.values());
}

export function isKnownAgent(name) {
  return agents.has(name.toLowerCase());
}
