// PTY adapter — thin wrapper over @homebridge/node-pty-prebuilt-multiarch with a
// child_process fallback so the rest of the app can keep working when the native
// binary fails to load (rare, but happens on exotic CPU/OS combos that the
// prebuilt package doesn't ship for).
//
// The fallback is intentionally lossy:
//   · no real PTY → no readline / no curses / no clear-screen sequences
//   · stdin is line-buffered by the child shell, not character-buffered
// It exists so the renderer can still render *something* and so tests don't
// need the native module to import this file.
//
// Both adapters expose the same surface used by terminal-manager.js:
//   { pid, write(data), resize(cols, rows), kill(signal?), onData(cb)→off, onExit(cb)→off }

import { spawn as spawnChild } from 'node:child_process';
import { EventEmitter } from 'node:events';

let nodePty = null;
let nodePtyImportError = null;

try {
  // Lazy-loaded so the module surface stays importable even when the binary
  // is missing (test environments, CI without rebuild, etc.).
  nodePty = await import('@homebridge/node-pty-prebuilt-multiarch');
} catch (err) {
  nodePtyImportError = err;
}

const ADAPTERS = Object.freeze({ nodePty: 'node-pty', child: 'child_process' });

// In CI/tests we want the predictable child_process fallback even on machines
// that have node-pty available, so set COWORK_TERMINAL_ADAPTER=child to force.
function preferredAdapter() {
  const override = String(process.env.COWORK_TERMINAL_ADAPTER || '').trim().toLowerCase();
  if (override === 'child' || override === 'child_process') return ADAPTERS.child;
  if (nodePty?.spawn) return ADAPTERS.nodePty;
  return ADAPTERS.child;
}

export function activeAdapter() {
  return preferredAdapter();
}

export function adapterAvailable(name) {
  if (name === ADAPTERS.nodePty) return Boolean(nodePty?.spawn);
  return name === ADAPTERS.child;
}

export function adapterLoadError() {
  return nodePtyImportError;
}

export const TERMINAL_ADAPTERS = ADAPTERS;

// The platform default shells. Keep the candidate ordering compatible with
// how t3code resolves shells: requested → preferred → reasonable fallback.
function defaultShellCandidates(env = process.env) {
  if (process.platform === 'win32') {
    const sysRoot = env.SystemRoot || env.windir || 'C:\\Windows';
    return [
      'pwsh.exe',
      `${sysRoot}\\System32\\WindowsPowerShell\\v1.0\\powershell.exe`,
      'powershell.exe',
      env.ComSpec,
      `${sysRoot}\\System32\\cmd.exe`,
      'cmd.exe'
    ].filter(Boolean);
  }
  return [
    env.SHELL,
    '/bin/zsh',
    '/bin/bash',
    '/bin/sh',
    'zsh',
    'bash',
    'sh'
  ].filter(Boolean);
}

export function resolveShellCandidates({ requested, env = process.env } = {}) {
  const seen = new Set();
  const out = [];
  const all = [requested, ...defaultShellCandidates(env)];
  for (const candidate of all) {
    if (!candidate) continue;
    const trimmed = String(candidate).trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
  }
  return out;
}

function shellArgsFor(shell) {
  const lower = String(shell || '').toLowerCase();
  if (lower.endsWith('pwsh.exe') || lower.endsWith('powershell.exe')) return ['-NoLogo'];
  return [];
}

class NodePtyProcess {
  constructor(proc) {
    this._proc = proc;
  }
  get pid() { return this._proc.pid; }
  write(data) { this._proc.write(data); }
  resize(cols, rows) {
    if (!Number.isFinite(cols) || !Number.isFinite(rows)) return;
    if (cols <= 0 || rows <= 0) return;
    this._proc.resize(Math.floor(cols), Math.floor(rows));
  }
  kill(signal) {
    try { this._proc.kill(signal); } catch { /* already exited */ }
  }
  onData(cb) {
    const sub = this._proc.onData(cb);
    return () => { try { sub.dispose(); } catch { /* noop */ } };
  }
  onExit(cb) {
    const sub = this._proc.onExit(({ exitCode, signal }) => {
      cb({ exitCode: Number.isInteger(exitCode) ? exitCode : null, signal: signal ?? null });
    });
    return () => { try { sub.dispose(); } catch { /* noop */ } };
  }
}

// Fallback. Spawns the shell as a normal child process. Useful when the native
// PTY can't load — input is line-buffered, output is whatever the shell writes
// without a real TTY. Resize is a no-op.
class ChildProcessProcess {
  constructor({ shell, args, cwd, env }) {
    this._emitter = new EventEmitter();
    this._proc = spawnChild(shell, args, {
      cwd,
      env,
      shell: false,
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe']
    });
    const handleChunk = (chunk) => {
      this._emitter.emit('data', chunk.toString('utf8'));
    };
    this._proc.stdout.on('data', handleChunk);
    this._proc.stderr.on('data', handleChunk);
    this._proc.on('exit', (code, signal) => {
      this._emitter.emit('exit', {
        exitCode: typeof code === 'number' ? code : null,
        signal: signal === null ? null : signal
      });
    });
    this._proc.on('error', (err) => {
      this._emitter.emit('data', `[adapter error] ${err.message}\r\n`);
      this._emitter.emit('exit', { exitCode: -1, signal: null });
    });
  }
  get pid() { return this._proc.pid ?? -1; }
  write(data) {
    if (!this._proc.stdin?.writable) return;
    this._proc.stdin.write(data);
  }
  resize(_cols, _rows) {
    // child_process can't do real resize. No-op so callers don't have to branch.
  }
  kill(signal) {
    try { this._proc.kill(signal); } catch { /* already exited */ }
  }
  onData(cb) {
    this._emitter.on('data', cb);
    return () => this._emitter.off('data', cb);
  }
  onExit(cb) {
    this._emitter.on('exit', cb);
    return () => this._emitter.off('exit', cb);
  }
}

export function spawnPty({ shell, args, cwd, cols, rows, env }) {
  const adapter = preferredAdapter();
  const finalArgs = Array.isArray(args) && args.length ? args : shellArgsFor(shell);
  if (adapter === ADAPTERS.nodePty) {
    const proc = nodePty.spawn(shell, finalArgs, {
      name: process.platform === 'win32' ? 'xterm-color' : 'xterm-256color',
      cols: Math.max(1, Math.floor(cols || 80)),
      rows: Math.max(1, Math.floor(rows || 24)),
      cwd,
      env
    });
    return { adapter, process: new NodePtyProcess(proc) };
  }
  return {
    adapter,
    process: new ChildProcessProcess({ shell, args: finalArgs, cwd, env })
  };
}

export const __testHooks = {
  ChildProcessProcess
};
