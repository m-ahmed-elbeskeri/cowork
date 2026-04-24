import { Type } from '@mariozechner/pi-ai';
import { defineTool } from '@mariozechner/pi-coding-agent';

// ─── helpers ──────────────────────────────────────────────────────────────────

function extractFinalOutput(messages) {
  if (!messages?.length) return '';
  for (let i = messages.length - 1; i >= 0; i--) {
    const msg = messages[i];
    if (msg?.role !== 'assistant') continue;
    const parts = Array.isArray(msg.content) ? msg.content : [];
    const text = parts
      .filter(p => typeof p?.text === 'string' && p.type !== 'thinking')
      .map(p => p.text)
      .join('');
    if (text.trim()) return text.trim();
  }
  return '';
}

// ─── Agent tool ───────────────────────────────────────────────────────────────

export function createAgentTool({ driver, sessionRef, subagentManager }) {
  return defineTool({
    name: 'Agent',
    label: 'Spawn Subagent',
    description: [
      'Spawn a specialized subagent to handle a self-contained task.',
      'Available subagent_type values: "general-purpose", "Explore" (read-only codebase search), "Plan" (architecture planning), "Review" (code review), "Debug" (root-cause analysis), or any custom agent name.',
      'Set run_in_background: true to start the agent and continue — retrieve results later with get_subagent_result.',
      'Foreground agents (default) block until done and return the result inline.',
    ].join(' '),
    parameters: Type.Object({
      subagent_type: Type.String({ description: 'Agent type name (e.g. "Explore", "Plan", "Debug").' }),
      prompt: Type.String({ description: 'Full task description for the subagent.' }),
      description: Type.Optional(Type.String({ description: 'Short label shown in the UI (3-8 words).' })),
      run_in_background: Type.Optional(Type.Boolean({ description: 'If true, return immediately with an ID.' }))
    }),

    async execute(_toolCallId, params, signal) {
      const parentSessionId = sessionRef.current;
      if (!parentSessionId) {
        return { content: [{ type: 'text', text: 'Agent tool unavailable: no active session.' }] };
      }

      const parentRecord = driver.getSessionRecord(parentSessionId);
      const depth = (parentRecord._subagentDepth ?? 0) + 1;
      const parentSubagentId = parentRecord.subagentId ?? null;

      // onEvent fans subagent lifecycle events back to the parent SSE stream
      const onEvent = (event) => {
        driver.emitToSession(parentSessionId, event);
      };

      let spawnResult;
      try {
        spawnResult = await subagentManager.spawn({
          parentSessionId,
          parentSubagentId,
          depth,
          type: params.subagent_type,
          prompt: params.prompt,
          description: params.description,
          runInBackground: params.run_in_background,
          onEvent,
          runner: async (subagentId, record, callbacks) => {
            // Create the child session via driver
            const childSessionId = await driver.createSubagentSession({
              parentSessionId,
              subagentId,
              type: params.subagent_type,
              prompt: params.prompt,
              depth,
              onEvent,
              callbacks
            });

            // Register abort/steer hooks
            callbacks.registerAbort(() => driver.abort(childSessionId).catch(() => {}));
            callbacks.registerSteer((msg) => driver.sendUserMessage(childSessionId, { text: msg, deliverAs: 'steering' }));

            // Send initial prompt
            await driver.sendUserMessage(childSessionId, { text: params.prompt });

            // Wait for agent to finish
            const output = await new Promise((resolve, reject) => {
              const cleanup = driver.subscribe(childSessionId, (wrapped) => {
                const ev = wrapped.event;
                if (ev.type === 'agent_end') {
                  cleanup();
                  const childRecord = driver.getSessionRecord(childSessionId);
                  resolve(extractFinalOutput(childRecord.session.messages));
                }
                if (ev.type === 'agent_error') {
                  cleanup();
                  reject(new Error(ev.error || 'Subagent error'));
                }
              }, { replayHistory: false });

              signal?.addEventListener('abort', () => {
                cleanup();
                driver.abort(childSessionId).catch(() => {});
                reject(new Error('Subagent aborted'));
              }, { once: true });
            });

            await driver.closeSubagentSession(childSessionId);
            return output;
          }
        });
      } catch (err) {
        return { content: [{ type: 'text', text: `Subagent failed: ${err.message}` }] };
      }

      if (!spawnResult.foreground) {
        return {
          content: [{
            type: 'text',
            text: `Subagent started in background. ID: ${spawnResult.subagentId}\nUse get_subagent_result("${spawnResult.subagentId}") to retrieve the result when ready.`
          }],
          details: { subagentId: spawnResult.subagentId, background: true }
        };
      }

      if (spawnResult.error) {
        return { content: [{ type: 'text', text: `Subagent failed: ${spawnResult.error}` }] };
      }

      return {
        content: [{ type: 'text', text: spawnResult.result || '(subagent produced no output)' }],
        details: { subagentId: spawnResult.subagentId, background: false }
      };
    }
  });
}

// ─── get_subagent_result tool ─────────────────────────────────────────────────

export function createGetSubagentResultTool({ subagentManager }) {
  return defineTool({
    name: 'get_subagent_result',
    label: 'Get Subagent Result',
    description: 'Poll or await the result of a background subagent by ID. Returns immediately if already complete.',
    parameters: Type.Object({
      subagent_id: Type.String({ description: 'The subagent ID returned by Agent when run_in_background was true.' })
    }),

    async execute(_toolCallId, params) {
      let result;
      try {
        result = subagentManager.getResult(params.subagent_id);
      } catch (err) {
        return { content: [{ type: 'text', text: err.message }] };
      }

      if (result.status === 'queued' || result.status === 'running') {
        return {
          content: [{
            type: 'text',
            text: `Subagent ${params.subagent_id} is still ${result.status}. Try again later.`
          }],
          details: result
        };
      }

      if (result.status === 'failed') {
        return { content: [{ type: 'text', text: `Subagent failed: ${result.error}` }], details: result };
      }

      return {
        content: [{ type: 'text', text: result.result || '(no output)' }],
        details: result
      };
    }
  });
}

// ─── steer_subagent tool ──────────────────────────────────────────────────────

export function createSteerSubagentTool({ subagentManager }) {
  return defineTool({
    name: 'steer_subagent',
    label: 'Steer Subagent',
    description: 'Inject a steering message into a currently running subagent to redirect its work.',
    parameters: Type.Object({
      subagent_id: Type.String({ description: 'The subagent ID to steer.' }),
      message: Type.String({ description: 'Instruction to inject into the running agent.' })
    }),

    async execute(_toolCallId, params) {
      try {
        await subagentManager.steer(params.subagent_id, params.message);
        return { content: [{ type: 'text', text: `Steering message sent to subagent ${params.subagent_id}.` }] };
      } catch (err) {
        return { content: [{ type: 'text', text: err.message }] };
      }
    }
  });
}
