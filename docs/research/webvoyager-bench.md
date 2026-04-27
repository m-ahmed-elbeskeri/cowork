# WebVoyager benchmark

Benchmark our browser agent against the [WebVoyager](https://github.com/MinorJerry/WebVoyager) suite — 642 real-world browsing tasks across 15 popular sites (Allrecipes, Amazon, Apple, ArXiv, BBC News, Booking, Cambridge Dictionary, Coursera, ESPN, GitHub, Google Flights, Google Map, Google Search, Huggingface, Wolfram Alpha). Same suite Magnitude scored 94% on and Browserable scored 90.4% on, so our numbers are directly comparable.

The runner lives at `server/scripts/webvoyager-bench.mjs` and is exposed as `npm --prefix server run bench:webvoyager`.

## What it actually runs

Two modes. **Pick `harness` if you want a number you can publish.**

### `--mode harness` (default)

Spins up a real `pi-coding-agent` session per task — the same code path the user invokes from chat. The session:

- has the **browser skill** auto-loaded from `.claude/skills/browser/SKILL.md` (skill discovery happens automatically once `cwd` is set to the project root);
- has the **`browser_act` tool** wired in with `getModel` + `completeSimple` so high‑level verbs (`act`, `find`, `check`, `extract_verb`) work;
- gets the WebVoyager task as a user message ("Use the browser skill to complete this task on `<site>`...");
- runs to `agent_end`, capped by `--max-turns` and `--timeout-min`.

Every screenshot the agent takes via `browser_act` is captured by tapping `BrowserManager.screenshot`. The full assistant transcript is saved to `transcript.json`. The last assistant text becomes the "result response" the WebVoyager judge evaluates.

### `--mode verb`

Calls `actVerb` directly with the task question as the goal. Skips the chat session, the skill layer, and any of the agent's auto-instructions. Useful as an A/B baseline — comparing harness vs verb numbers tells you how much the skill + agent loop are contributing vs the verb alone.

## Quick start

```bash
# Smoke (3 tasks across 3 sites)
ANTHROPIC_API_KEY=sk-ant-... \
  npm --prefix server run bench:webvoyager -- --limit 3

# One specific task
npm --prefix server run bench:webvoyager -- --task-id Booking--12

# All Allrecipes tasks (20)
npm --prefix server run bench:webvoyager -- --site Allrecipes

# Re-evaluate completed runs without re-running them
npm --prefix server run bench:webvoyager -- --eval-only \
  --output .webvoyager/runs/2026-04-27T...
```

## Output layout

```
.webvoyager/runs/<timestamp>/
  summary.json             aggregate stats (total, evaluated, success rate, per-site)
  summary.md               human-readable
  Allrecipes--0/
    run.json               { task, durationMs, completed, finalAnswer, … }
    transcript.json        full assistant message history (harness mode)
    trace.json             actVerb trace (verb mode)
    screenshots/
      step-01.jpg
      step-02.jpg
      …
    eval.json              { result: SUCCESS | NOT SUCCESS, reasoning }
  Amazon--0/
    …
```

`.webvoyager/` is gitignored — outputs are easy to regenerate but bulky to keep.

## Auto-evaluation

The judge prompt (`EVALUATION_PROMPT` in the runner) is **verbatim** from the WebVoyager paper / repo. The judge is shown:

- the original task instruction
- a curated set of screenshots — first + last 5 — drawn from the task's actual run;
- the agent's final text response.

It returns `{reasoning, result: "SUCCESS" | "NOT SUCCESS"}`. By default the same model is used as judge and as agent (`--judge-provider`, `--judge-model` to override). If you want a stricter judge, point judge at GPT‑4o or Claude Sonnet while running the agent on a cheaper model — or vice versa.

## Cost notes

A representative breakdown using Claude Sonnet 4.5 in harness mode (vision-heavy):

| Run size | Wall time | Approx cost |
|---|---|---|
| 3 tasks (smoke) | 5–10 min | <$1 |
| One full site (~20 tasks) | 30–90 min | $5–25 |
| All 590 patched tasks | 8–15 hours | $300–600 |

Verb mode is roughly half the cost — fewer LLM round-trips per task, but lower success ceiling because the agent doesn't get the full skill context.

## Comparing to published numbers

To compare apples-to-apples with Magnitude (94 %), Browserable (90.4 %), or the WebVoyager paper baselines:

- Use the **patched** tasks file (the default — magnitude's patches remove ~52 broken tasks where the answer is no longer obtainable from the live site).
- Run **all sites** (round-robin sampling skews toward small per-site samples — that's fine for smoke but biased for headline numbers).
- Use the **same judge model** the comparison uses; magnitude judges with Claude Sonnet 4.

## Skill testing tip

After any change to `.claude/skills/browser/SKILL.md`, run a 3-task smoke (`--limit 3`) and eyeball the screenshots + transcripts. The skill copy directly affects how the agent decomposes tasks — bad copy degrades scores even with the same `browser_act` implementation underneath.
