import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { TerminalManager } from '../lib/terminal/terminal-manager.js';

// A FakePtyProcess so the manager tests don't need a real PTY (which would
// fail in CI without the native binary, and would also be too slow). We get a
// deterministic surface to drive write/output/exit through.
function makeFakeSpawn() {
  const spawned = [];

  function spawn(input) {
    let exitListener = null;
    let dataListener = null;
    let killed = false;
    const proc = {
      pid: 4242,
      writeLog: [],
      resizeLog: [],
      adapter: 'fake',
      write(data) { proc.writeLog.push(data); },
      resize(cols, rows) { proc.resizeLog.push([cols, rows]); },
      kill(signal = 'SIGTERM') {
        if (killed) return;
        killed = true;
        // Simulate the OS dispatching exit on the next tick.
        setImmediate(() => exitListener?.({ exitCode: 0, signal }));
      },
      onData(cb) { dataListener = cb; return () => { dataListener = null; }; },
      onExit(cb) { exitListener = cb; return () => { exitListener = null; }; },
      // Test helpers (not part of PtyProcess contract).
      emitData(chunk) { dataListener?.(chunk); },
      emitExit(info = { exitCode: 0, signal: null }) { exitListener?.(info); }
    };
    const handle = { adapter: 'fake', process: proc, input };
    spawned.push(handle);
    return handle;
  }

  spawn.spawned = spawned;
  spawn.last = () => spawned[spawned.length - 1];
  return spawn;
}

async function withWorkspace(t) {
  const dir = await mkdtemp(path.join(tmpdir(), 'cowork-term-'));
  t.after(async () => {
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  });
  return dir;
}

test('open() spawns a session in the workspace cwd and emits "started"', async (t) => {
  const cwd = await withWorkspace(t);
  const spawn = makeFakeSpawn();
  const manager = new TerminalManager({
    spawnFn: spawn,
    resolveCwd: () => cwd
  });
  t.after(() => manager.shutdownSync());

  const events = [];
  manager.on('event', (e) => events.push(e.type));

  const snap = manager.open({ workspaceId: 'ws1' });
  assert.equal(snap.workspaceId, 'ws1');
  assert.equal(snap.terminalId, 'default');
  assert.equal(snap.cwd, cwd);
  assert.equal(snap.status, 'running');
  assert.equal(snap.pid, 4242);
  assert.equal(spawn.spawned.length, 1);
  assert.equal(spawn.last().input.cwd, cwd);
  assert.deepEqual(events, ['started']);
});

test('open() reuses the existing session when called twice with the same args', async (t) => {
  const cwd = await withWorkspace(t);
  const spawn = makeFakeSpawn();
  const manager = new TerminalManager({ spawnFn: spawn, resolveCwd: () => cwd });
  t.after(() => manager.shutdownSync());

  manager.open({ workspaceId: 'ws1' });
  manager.open({ workspaceId: 'ws1' });
  assert.equal(spawn.spawned.length, 1, 'spawn should only have happened once');
});

test('open() resizes the existing session if cols/rows change without respawn', async (t) => {
  const cwd = await withWorkspace(t);
  const spawn = makeFakeSpawn();
  const manager = new TerminalManager({ spawnFn: spawn, resolveCwd: () => cwd });
  t.after(() => manager.shutdownSync());

  manager.open({ workspaceId: 'ws1', cols: 80, rows: 24 });
  manager.open({ workspaceId: 'ws1', cols: 120, rows: 40 });
  assert.equal(spawn.spawned.length, 1);
  assert.deepEqual(spawn.last().process.resizeLog, [[120, 40]]);
});

test('write() forwards UTF-8 data to the underlying process', async (t) => {
  const cwd = await withWorkspace(t);
  const spawn = makeFakeSpawn();
  const manager = new TerminalManager({ spawnFn: spawn, resolveCwd: () => cwd });
  t.after(() => manager.shutdownSync());

  manager.open({ workspaceId: 'ws1' });
  manager.write({ workspaceId: 'ws1', data: 'echo hi\n' });
  assert.deepEqual(spawn.last().process.writeLog, ['echo hi\n']);
});

test('write() rejects payloads over 64 KiB', async (t) => {
  const cwd = await withWorkspace(t);
  const spawn = makeFakeSpawn();
  const manager = new TerminalManager({ spawnFn: spawn, resolveCwd: () => cwd });
  t.after(() => manager.shutdownSync());

  manager.open({ workspaceId: 'ws1' });
  const huge = 'a'.repeat(70_000);
  assert.throws(() => manager.write({ workspaceId: 'ws1', data: huge }), /too large/);
});

test('output is sanitized + buffered into history with the limit applied', async (t) => {
  const cwd = await withWorkspace(t);
  const spawn = makeFakeSpawn();
  const manager = new TerminalManager({ spawnFn: spawn, resolveCwd: () => cwd, historyLineLimit: 3 });
  t.after(() => manager.shutdownSync());

  manager.open({ workspaceId: 'ws1' });
  const proc = spawn.last().process;
  // Mix of plain text and a stripped device-status query.
  proc.emitData('one\n');
  proc.emitData('two\n');
  proc.emitData('three\n');
  proc.emitData('four\n');
  proc.emitData('\x1b[6n'); // should be stripped
  const history = manager.history('ws1', 'default');
  assert.equal(history, 'two\nthree\nfour\n', 'should keep last 3 lines after sanitize');
});

test('exit transitions session to exited and fires the lifecycle event', async (t) => {
  const cwd = await withWorkspace(t);
  const spawn = makeFakeSpawn();
  const manager = new TerminalManager({ spawnFn: spawn, resolveCwd: () => cwd });
  t.after(() => manager.shutdownSync());
  const events = [];
  manager.on('event', (e) => events.push(e));

  manager.open({ workspaceId: 'ws1' });
  spawn.last().process.emitExit({ exitCode: 0, signal: null });
  const snap = manager.describe('ws1', 'default');
  assert.equal(snap.status, 'exited');
  assert.equal(snap.exitCode, 0);
  const exitEvent = events.find((e) => e.type === 'exited');
  assert.ok(exitEvent, 'exited event should be published');
});

test('write() to a non-running session throws', async (t) => {
  const cwd = await withWorkspace(t);
  const spawn = makeFakeSpawn();
  const manager = new TerminalManager({ spawnFn: spawn, resolveCwd: () => cwd });
  t.after(() => manager.shutdownSync());

  manager.open({ workspaceId: 'ws1' });
  spawn.last().process.emitExit({ exitCode: 0, signal: null });
  assert.throws(() => manager.write({ workspaceId: 'ws1', data: 'x' }), /is not running/);
});

test('clear() empties history and emits a "cleared" event', async (t) => {
  const cwd = await withWorkspace(t);
  const spawn = makeFakeSpawn();
  const manager = new TerminalManager({ spawnFn: spawn, resolveCwd: () => cwd });
  t.after(() => manager.shutdownSync());

  manager.open({ workspaceId: 'ws1' });
  spawn.last().process.emitData('hello\n');
  assert.equal(manager.history('ws1', 'default'), 'hello\n');

  const events = [];
  manager.on('event', (e) => events.push(e));
  manager.clear({ workspaceId: 'ws1' });
  assert.equal(manager.history('ws1', 'default'), '');
  assert.ok(events.find((e) => e.type === 'cleared'));
});

test('close() removes the session from the registry and tears down the process', async (t) => {
  const cwd = await withWorkspace(t);
  const spawn = makeFakeSpawn();
  const manager = new TerminalManager({ spawnFn: spawn, resolveCwd: () => cwd });
  t.after(() => manager.shutdownSync());

  manager.open({ workspaceId: 'ws1' });
  await manager.close({ workspaceId: 'ws1' });
  assert.equal(manager.describe('ws1', 'default'), null);
});

test('list() filters by workspace id', async (t) => {
  const cwd = await withWorkspace(t);
  const spawn = makeFakeSpawn();
  const manager = new TerminalManager({ spawnFn: spawn, resolveCwd: () => cwd });
  t.after(() => manager.shutdownSync());

  manager.open({ workspaceId: 'ws1', terminalId: 'a' });
  manager.open({ workspaceId: 'ws1', terminalId: 'b' });
  manager.open({ workspaceId: 'ws2', terminalId: 'a' });
  assert.equal(manager.list({ workspaceId: 'ws1' }).length, 2);
  assert.equal(manager.list({ workspaceId: 'ws2' }).length, 1);
  assert.equal(manager.list().length, 3);
});

test('open() rejects an unknown workspace cwd', async (t) => {
  const spawn = makeFakeSpawn();
  const manager = new TerminalManager({ spawnFn: spawn, resolveCwd: () => null });
  t.after(() => manager.shutdownSync());

  assert.throws(() => manager.open({ workspaceId: 'ws1' }), /Cannot determine working directory/);
});

test('open() rejects when the resolved cwd does not exist', async (t) => {
  const spawn = makeFakeSpawn();
  const manager = new TerminalManager({ spawnFn: spawn, resolveCwd: () => '/no/such/path/exists/here' });
  t.after(() => manager.shutdownSync());

  assert.throws(() => manager.open({ workspaceId: 'ws1' }), /does not exist/);
});

test('id validation rejects shell-meta workspace and terminal ids', async (t) => {
  const cwd = await withWorkspace(t);
  const spawn = makeFakeSpawn();
  const manager = new TerminalManager({ spawnFn: spawn, resolveCwd: () => cwd });
  t.after(() => manager.shutdownSync());

  assert.throws(() => manager.open({ workspaceId: 'ws/../escape' }), /Invalid workspaceId/);
  assert.throws(() => manager.open({ workspaceId: 'ws1', terminalId: 'has space' }), /Invalid terminalId/);
  assert.throws(() => manager.open({ workspaceId: 'ws1', terminalId: ';rm -rf /' }), /Invalid terminalId/);
});

test('env: blocked keys are stripped, caller env is merged, TERM defaulted', async (t) => {
  const cwd = await withWorkspace(t);
  const spawn = makeFakeSpawn();
  const manager = new TerminalManager({ spawnFn: spawn, resolveCwd: () => cwd });
  t.after(() => manager.shutdownSync());

  process.env.PORT = '12345';
  process.env.VITE_X = 'leak';
  manager.open({
    workspaceId: 'ws1',
    env: { CUSTOM_KEY: 'value', BAD_INJECT: 'x;y', '$bad': 'no' }
  });
  const env = spawn.last().input.env;
  assert.equal(env.PORT, undefined, 'PORT should be blocked');
  assert.equal(env.VITE_X, undefined, 'VITE_ env should be blocked');
  assert.equal(env.CUSTOM_KEY, 'value');
  assert.equal(env.BAD_INJECT, 'x;y');
  assert.equal(env.$bad, undefined, 'malformed key names rejected');
  assert.ok(env.TERM, 'TERM defaulted');
  delete process.env.PORT;
  delete process.env.VITE_X;
});
