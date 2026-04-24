import { randomUUID } from 'node:crypto';

const MAX_CONCURRENT_BACKGROUND = 4;
const MAX_QUEUE_LENGTH = 50;
const MAX_DEPTH = parseInt(process.env.COWORK_MAX_SUBAGENT_DEPTH ?? '3', 10);

// ─── SubagentManager ──────────────────────────────────────────────────────────
// Tracks all child agents spawned from parent sessions.
// Foreground agents block the tool call and return the result inline.
// Background agents return an ID immediately and notify via the parent SSE stream.

export class SubagentManager {
  constructor() {
    this.agents = new Map();   // subagentId → record
    this.queue = [];           // background agents waiting to start
    this.pausedIds = new Set();
    this.runningBackground = 0;
    this.maxConcurrent = MAX_CONCURRENT_BACKGROUND;
  }

  // ─── public API ────────────────────────────────────────────────────────────

  getRecord(subagentId) {
    return this.agents.get(subagentId) ?? null;
  }

  list(parentSessionId) {
    const all = Array.from(this.agents.values());
    return parentSessionId
      ? all.filter(r => r.parentSessionId === parentSessionId)
      : all;
  }

  // Called by the Agent tool executor in session-enhancers.
  // Returns { subagentId, foreground: false } for background agents immediately.
  // For foreground agents, awaits completion and returns { subagentId, result }.
  async spawn({ parentSessionId, parentSubagentId, depth, type, prompt, description, runInBackground, onEvent, runner }) {
    if (depth >= MAX_DEPTH) {
      throw new Error(`Subagent depth limit (${MAX_DEPTH}) reached.`);
    }

    const subagentId = randomUUID();
    const record = {
      subagentId,
      parentSessionId,
      parentSubagentId: parentSubagentId ?? null,
      depth,
      type,
      description: description || prompt.slice(0, 80),
      prompt,
      status: 'queued',
      isBackground: !!runInBackground,
      startedAt: null,
      endedAt: null,
      turnCount: 0,
      toolCount: 0,
      outputPreview: '',
      result: null,
      error: null,
      _runner: runner,
      _onEvent: onEvent
    };

    this.agents.set(subagentId, record);
    onEvent({ type: 'subagent_queued', subagentId, parentSubagentId: record.parentSubagentId, description: record.description, subagentType: type, isBackground: record.isBackground });

    if (runInBackground) {
      this._enqueue(subagentId);
      return { subagentId, foreground: false };
    }

    // Foreground: run inline and await
    await this._run(subagentId);
    return { subagentId, foreground: true, result: record.result, error: record.error };
  }

  async steer(subagentId, message) {
    const record = this.agents.get(subagentId);
    if (!record) throw new Error(`Unknown subagent: ${subagentId}`);
    if (record.status !== 'running') throw new Error(`Subagent ${subagentId} is not running (status: ${record.status})`);
    if (!record._steer) throw new Error('This subagent does not support mid-run steering.');
    await record._steer(message);
  }

  abort(subagentId) {
    const record = this.agents.get(subagentId);
    if (!record) return false;
    if (record._abort) record._abort();
    if (record.status === 'queued') {
      record.status = 'stopped';
      record.endedAt = new Date().toISOString();
      this.queue = this.queue.filter(id => id !== subagentId);
      record._onEvent?.({ type: 'subagent_stopped', subagentId });
    }
    return true;
  }

  getResult(subagentId) {
    const record = this.agents.get(subagentId);
    if (!record) throw new Error(`Unknown subagent: ${subagentId}`);
    return {
      subagentId,
      status: record.status,
      result: record.result,
      error: record.error,
      turnCount: record.turnCount,
      toolCount: record.toolCount,
      startedAt: record.startedAt,
      endedAt: record.endedAt
    };
  }

  // ─── internal ──────────────────────────────────────────────────────────────

  _enqueue(subagentId) {
    if (this.runningBackground < this.maxConcurrent) {
      this._run(subagentId);
    } else {
      if (this.queue.length >= MAX_QUEUE_LENGTH) {
        throw new Error(`Subagent queue full (limit: ${MAX_QUEUE_LENGTH}) — too many pending background agents`);
      }
      this.queue.push(subagentId);
    }
  }

  pause(subagentId) {
    const record = this.agents.get(subagentId);
    if (!record || record.status !== 'queued') return false;
    this.pausedIds.add(subagentId);
    record._onEvent?.({ type: 'subagent_paused', subagentId });
    return true;
  }

  resume(subagentId) {
    const record = this.agents.get(subagentId);
    if (!record) return false;
    this.pausedIds.delete(subagentId);
    if (this.queue.includes(subagentId)) {
      this._drainQueue();
      record._onEvent?.({ type: 'subagent_resumed', subagentId });
    }
    return true;
  }

  prioritize(subagentId) {
    const idx = this.queue.indexOf(subagentId);
    if (idx <= 0) return false;
    this.queue.splice(idx, 1);
    this.queue.unshift(subagentId);
    return true;
  }

  _drainQueue() {
    while (this.queue.length > 0 && this.runningBackground < this.maxConcurrent) {
      const nextIdx = this.queue.findIndex(id => !this.pausedIds.has(id));
      if (nextIdx < 0) break;
      const next = this.queue.splice(nextIdx, 1)[0];
      this._run(next);
    }
  }

  async _run(subagentId) {
    const record = this.agents.get(subagentId);
    if (!record || record.status === 'stopped') return;

    if (record.isBackground) this.runningBackground++;

    record.status = 'running';
    record.startedAt = new Date().toISOString();
    record._onEvent?.({ type: 'subagent_started', subagentId, description: record.description, subagentType: record.type });

    try {
      const result = await record._runner(subagentId, record, {
        onTurn: (n) => {
          record.turnCount = n;
          record._onEvent?.({ type: 'subagent_turn', subagentId, turnCount: n });
        },
        onTool: (toolName, args) => {
          record.toolCount++;
          record._onEvent?.({ type: 'subagent_tool', subagentId, toolName, args });
        },
        onText: (delta) => {
          if (record.outputPreview.length < 500) {
            record.outputPreview = (record.outputPreview + delta).slice(0, 500);
          }
          record._onEvent?.({ type: 'subagent_text', subagentId, delta, preview: record.outputPreview });
        },
        registerAbort: (fn) => { record._abort = fn; },
        registerSteer: (fn) => { record._steer = fn; }
      });

      record.status = 'completed';
      record.result = result;
      record.endedAt = new Date().toISOString();
      record._onEvent?.({ type: 'subagent_completed', subagentId, result, turnCount: record.turnCount, toolCount: record.toolCount });
    } catch (err) {
      record.status = 'failed';
      record.error = err.message;
      record.endedAt = new Date().toISOString();
      record._onEvent?.({ type: 'subagent_failed', subagentId, error: err.message });
    } finally {
      if (record.isBackground) {
        this.runningBackground = Math.max(0, this.runningBackground - 1);
        this._drainQueue();
      }
    }
  }
}
