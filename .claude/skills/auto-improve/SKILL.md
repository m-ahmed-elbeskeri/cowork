---
name: auto-improve
description: 'Autonomous experimentation and optimization workflow for measurable tasks. Use when you want the agent to gather inputs through a short one-question-at-a-time conversation, discuss tradeoffs, recommend repo-grounded objectives and metrics, then create a protected .lab workspace, run iterative experiments, branch deliberately, log every result, and maintain a live dashboard that shows what changed in each iteration.'
argument-hint: 'Optional upfront inputs: objective; primary metric; optional secondary metrics; scope; constraints; run command; budget per experiment; stop condition'
user-invocable: true
---

# auto-improve

Use this skill for open-ended optimization work where the agent should operate as a disciplined improver instead of a one-shot implementer.

## What This Produces

- A conversational intake that captures the research configuration one input at a time
- Repo-grounded recommendations, examples, and default options for each intake field
- A protected `.lab/` workspace for local experiment state
- Baseline, results, logs, branch registry, parking lot, and final summary files
- A live `.lab/dashboard.md` for working notes and a self-contained `.lab/dashboard.html` for human review
- Dashboards that show the current recommendation, branch health, recent decisions, telemetry-style trend views, and exactly what changed in each iteration
- An autonomous improvement loop that keeps or discards work based on measured outcomes

## When to Use

- Prompt or instruction optimization
- Performance tuning and benchmark-driven refactoring
- Search over alternative implementations
- Any task where success can be measured quantitatively or judged against a rubric

## Operating Rules

1. Treat `.lab/` as sacred local state. Protect it from cleanup and reset operations.
2. Work autonomously unless a required next step goes outside agreed scope or all viable strategies are exhausted.
3. For repo-file experiments, commit before running, log before resetting, and keep only decisions worth preserving.
4. Use narrow subagents when available so planning, qualitative evaluation, codebase exploration, and dashboard writing do not bloat the main context.
5. Update both dashboards after baseline and after every iteration, including a plain-language summary of the changes made.
6. Run discovery as a conversational intake: ask one missing question at a time, treat supplied arguments as prefilled when possible, and avoid dumping the full questionnaire in a single turn.
7. Before asking an intake question, use the repository context to offer a recommendation, concrete examples, or a sensible default when the user seems unsure.
8. Enforce the guardrails in the reference protocol rather than improvising around them.

## Recommended Agent Topology

If the workspace exposes the custom agents in `.github/agents/`, use them deliberately:

- `research-orchestrator`: lead agent for end-to-end optimization runs
- `research-planner`: read-only synthesis for resume checks, next hypotheses, plateau reviews, and branch-choice decisions
- `research-evaluator`: isolated qualitative scoring agent; invoke at least 3 times for median-based evaluation
- `research-dashboard`: dashboard maintenance agent that keeps `.lab/dashboard.md` and `.lab/dashboard.html` aligned
- `Explore`: read-only codebase exploration for wide searches or architecture scanning

Keep the main thread focused on current objective, best result, latest result, branch state, and next action. Push broad exploration and presentation rewriting into subagents.

## Repo-Grounded Intake Guidance

Before or during discovery, do a lightweight repo scan so the intake can be helpful instead of generic.

1. Read only the highest-signal sources first: root README, architecture docs, project READMEs, `package.json`, `project.json`, `pyproject.toml`, and the most relevant app or library folder for the user's area.
2. Infer the system shape, key workflows, likely bottlenecks, available measurement surfaces, and the commands that already exist for testing or validation.
3. Turn that context into brief recommendations during intake. Do not dump a long option list. Prefer 2-4 plausible choices with a short reason each.
4. If the repo strongly suggests an answer, say so. If the repo does not provide enough evidence, say that and present the recommendation as a hypothesis rather than a fact.
5. Keep the intake moving. The goal is to help the user choose a good configuration, not to front-load a full architecture review.

## Discovery Intake

Before setup, build the experiment configuration through a short conversational intake.

1. Treat slash-command arguments and any concrete details already present in the prompt as prefilled answers. If slash arguments are present, interpret them in the `argument-hint` order unless the user labels them differently.
2. Ask at most one substantive intake question per message. If a field is ambiguous, ask a brief follow-up for that field before moving on.
3. Collect the configuration in this order:
   - objective
   - primary metric
   - optional secondary metrics
   - scope
   - constraints
   - run command
   - per-experiment wall-clock budget
   - termination condition
4. For each field, do four things when helpful: explain why it matters, recommend a repo-grounded default or leading option, give 2-3 concrete examples, then ask the user to choose or refine.
5. Keep the questions conversational rather than form-like. Prefer natural prompts such as "What outcome are we optimizing for?" or "Based on this repo, I see three strong objective candidates; which one should we optimize first?"
6. Do not re-ask fields that are already specific enough. Acknowledge what is known, sharpen it if needed, and move directly to the next missing field.
7. When the user is unsure, make a recommendation instead of bouncing the decision back. State the tradeoff briefly.
8. After all fields are captured, restate them as a compact configuration summary and ask for explicit confirmation before creating `.lab/` or running experiments.
9. If the primary metric is qualitative, turn the user's answer into a scoring rubric during the confirmation summary and note that multi-evaluator scoring will be used per [Auto-Improve Protocol](./references/auto-improve-protocol.md).

### Field-by-Field Coaching

- `objective`: Suggest outcomes tied to the repo's actual workflows. In this workspace, strong examples include improving coverage-gap extraction accuracy, reducing quote-comparison latency, lowering OCR processing time or token cost, improving evidence quality in analysis outputs, or reducing UI workflow friction for document review.
- `primary metric`: Recommend one decisive measure. Examples for this repo include benchmark pass rate on extraction or comparison tasks, p95 API latency for document-analysis endpoints, end-to-end wall-clock time for a representative analysis flow, cost or token usage per document, or a qualitative rubric score for evidence quality and correctness.
- `optional secondary metrics`: Suggest guardrails rather than extra goals. Examples include error rate, token spend, OCR chunk count, memory use, human-review edits required, or UI test pass rate.
- `scope`: Recommend a narrow slice that maps to the codebase, such as `apps/api/src/controller/document_controller.py`, quote comparison services, coverage gap extraction logic, OCR integration, or a single UI route instead of the full app.
- `constraints`: Propose constraints that fit the repo and team context, such as no API contract changes, no auth changes, keep Mongo schema stable, preserve evidence format, avoid external-service dependency changes, or limit edits to one subsystem.
- `run command`: Prefer commands already present in the repo when possible. In this workspace, useful examples include `npx nx run api:test`, `uv run pytest`, `npx nx run ui:test`, `npm run test`, `npx nx run api:lint:check`, or a focused benchmark command added for the experiment.
- `per-experiment wall-clock budget`: Recommend a budget based on the command cost. Use shorter budgets for unit tests or lint checks, and longer budgets for OCR, LLM, or end-to-end document workflows.
- `termination condition`: Recommend a concrete stopping rule such as three non-improving experiments in a row, target metric reached, budget exhausted, or no meaningful gain after a plateau review.

### Intake Response Pattern

When asking each discovery question, use this structure when it adds value:

1. One sentence on what the repo suggests.
2. One short recommendation with a reason.
3. Up to three concrete examples.
4. One direct question asking the user to choose, refine, or override.

## Procedure

1. Check for an existing `.lab/`.
   - If present, read `.lab/config.md`, `.lab/results.tsv`, `.lab/branches.md`, `.lab/dashboard.md`, and the tail of `.lab/log.md`.
   - Summarize the objective, metrics, branch state, current best, baseline, last experiment, and dashboard highlights.
   - Ask whether to resume or start fresh.

2. Run discovery.
   - Do a lightweight repo scan if you do not yet have enough context to recommend objectives, metrics, scope, or commands.
   - Follow the Discovery Intake rules above. Start with the next missing field rather than a full checklist.
   - Capture objective, primary metric, optional secondary metrics, scope, constraints, run command, per-experiment wall-clock budget, and termination condition.
   - If the primary metric is qualitative, follow [Auto-Improve Protocol](./references/auto-improve-protocol.md) for rubric design and multi-evaluator scoring with isolated evaluator subagents.
   - Restate the configuration and get explicit confirmation before setup.

3. Set up the lab.
   - Create `auto-improve/<slug>` from the current HEAD.
   - Create `.lab/` and initialize `config.md`, `results.tsv`, `log.md`, `branches.md`, `parking-lot.md`, `dashboard.md`, `dashboard.html`, `summary.md`, and `.lab/workspace/`.
   - Add `.lab/` and `run.log` to `.gitignore`.
   - Seed `.lab/dashboard.md` from [dashboard template](./assets/dashboard-template.md).
   - Seed `.lab/dashboard.html` from [HTML dashboard template](./assets/dashboard-template.html).
   - Record baseline experiment `#0` with no code changes.

4. Run the autonomous loop.
   - Follow THINK -> TEST -> REFLECT.
   - Before each real experiment, write a THINK entry with convergence signals, untested assumptions, invalidation risk, and the next hypothesis.
   - Use a planning subagent when branch selection, plateau diagnosis, or next-step selection is unclear.
   - For repo-file experiments, commit before running.
   - Run all measurement commands, then log to `results.tsv`, `log.md`, and `dashboard.md` before any reset.
   - Decide `keep`, `keep*`, `discard`, `interesting`, `crash`, or `thought` using the protocol thresholds.
   - Enforce discard streak, plateau, timeout, and re-validation guardrails from the reference.

5. Keep the dashboard current.
   - Treat `.lab/dashboard.md` as the editable research notebook view and `.lab/dashboard.html` as the presentation view for humans.
   - Prefer delegating dashboard rewriting to a dedicated dashboard subagent when available.
   - Keep the top of both dashboards human-readable: objective, current recommendation, best result, latest result, active branch, and stop condition.
   - Update the scorecard and branch table when branches are created, closed, promoted, or stalled.
   - Maintain a short recent-decisions section so a person can see what just happened without reading the full log.
   - Append or revise the iteration history so each experiment records: hypothesis, exact change summary, metric, delta vs parent or best, status, why it mattered, and next action.
   - Populate the telemetry sections in `.lab/dashboard.html`, including metric trend, outcome mix, runtime trend, budget burn, recent experiment feed, and iteration timeline.
   - When telemetry data is incomplete, prefer honest `n/a`, sparse charts, or neutral placeholders over invented precision.
   - Rewrite `.lab/dashboard.html` after each experiment so it stays directly viewable in a browser with no build step or external assets.

6. Wrap up.
   - Re-validate the global best result.
   - Write `.lab/summary.md` with totals, branch history, top changes, failed approaches, and remaining ideas.
   - Leave the repo checked out to the best experiment branch and report the outcome concisely.

## Dashboard Contract

The dashboards are not optional. They must stay readable at a glance and answer these questions:

1. What is the task and how is success measured?
2. What is currently the best result versus baseline?
3. Which branches or strategies are active, stalled, or exhausted?
4. What changed in each iteration, and what happened because of that change?
5. Is the metric trend actually improving, plateauing, or drifting?
6. Is the loop efficient, or are runtime and crashes eating the budget?

Design requirements:

- Lead with an executive summary, not a raw experiment table.
- Prefer narrow tables and short prose over wide, dense grids.
- Keep the most recent decisions visible near the top.
- Make the HTML dashboard feel like telemetry, not a memo. The trend, outcome mix, and runtime sections should carry real signal.
- Preserve a full per-iteration history, but format it as compact experiment sections that a person can skim.
- Make `.lab/dashboard.html` self-contained, directly openable from disk, and visually scannable by a non-author.
- Keep the markdown and HTML dashboards in sync. Never update one and leave the other stale.

Telemetry placeholder rules:

- Treat `{{BRANCH_ROWS}}`, `{{RECENT_DECISION_ITEMS}}`, `{{RECENT_EXPERIMENT_ROWS}}`, `{{BEST_CANDIDATE_ROWS}}`, and `{{ITERATION_HISTORY_BLOCKS}}` as fully rendered HTML fragments, not markdown pasted into HTML.
- Treat `{{KEEP_SHARE}}`, `{{DISCARD_SHARE}}`, `{{CRASH_SHARE}}`, `{{INTERESTING_SHARE}}`, and `{{THOUGHT_SHARE}}` as human-readable percentages. Treat the matching `*_BAR_WIDTH` placeholders as numeric values from `0` to `100` for the SVG bar widths.
- Treat `{{METRIC_TREND_POINTS}}`, `{{METRIC_TREND_AREA_POINTS}}`, `{{BEST_TREND_POINTS}}`, and `{{DURATION_TREND_POINTS}}` as SVG point lists ordered from oldest to newest.
- Keep `{{BASELINE_POINT_X}}`, `{{BASELINE_POINT_Y}}`, `{{BEST_POINT_X}}`, `{{BEST_POINT_Y}}`, `{{LATEST_POINT_X}}`, and `{{LATEST_POINT_Y}}` aligned with the actual plotted trend.
- Use recent real experiments for telemetry whenever possible. Do not fabricate a fake improvement curve just to make the chart look active.

Use the templates in [dashboard template](./assets/dashboard-template.md) and [HTML dashboard template](./assets/dashboard-template.html).

## References

- [Auto-Improve Protocol](./references/auto-improve-protocol.md)
