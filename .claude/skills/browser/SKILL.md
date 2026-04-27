---
name: browser
description: Drive a real Chromium browser scoped to this chat — navigate sites, log into the user's accounts (cookies are reused from their installed Chrome/Edge), fill forms, extract content, take screenshots, and act on the user's behalf. Use whenever a task requires interacting with a website (e.g. "find oil suppliers and message them", "check my LinkedIn", "search this product on three sites and compare", "log into my dashboard and grab the latest report"). The user sees every action live in the right-side dock — you can also drive the browser without them watching.
---

# Browser

A real Chromium browser is available via the single tool `browser_act`. The browser:

- Is **scoped to this chat** — each chat gets its own browser, with its own cookies and tabs.
- **Reuses the user's Chrome/Edge cookies and logins by default** — when you open with `mode: "user"` (the default), the user's profile is mirrored into a working copy on first launch, so you inherit their LinkedIn / Gmail / Google / GitHub / etc. logins.
- **Streams live to the user** — they see every action in the right-side dock and can take over with mouse/keyboard at any time.
- **Survives across actions** — opening once, the browser stays open; subsequent `browser_act` calls reuse the same window.

## When to use

Use `browser_act` whenever the task involves a website. Examples:

- "Find five oil suppliers in the UK and draft an email to each" → search Google, open results, extract contact info, draft.
- "Log into my LinkedIn and message my last five connections" → navigate, the user is already signed in (cookies inherited), compose messages.
- "Check the price of X on Amazon, eBay, and Walmart" → multi-tab navigate + extract.
- "Submit this form on government.uk on my behalf" → navigate, click, type, click submit.
- "Take a screenshot of the dashboard" → navigate, screenshot.

Do NOT use `browser_act` for:

- Reading static documentation that is already provided in context.
- Tasks where the URL is known and the data is available via a JSON API the user has provided — fetch that directly instead.
- Anything that doesn't require a real browser (e.g. local file edits).

## ⚠ Hard rules — read these first

These are the four rules that prevent the most common waste:

1. **Always fetch `tree` before driving an unfamiliar page.** The tree gives every interactive element a stable integer id. Driving by id is reliable; guessing CSS selectors is not.
2. **Never use `click { selector }` or `type { selector }` before you've called `tree` at least once.** Selector-based primitives are only reliable on sites you've already mapped (e.g. you wrote the page yourself). On any third-party site, fetch `tree` and use `click_id` / `type_id`.
3. **When you have multiple actions in a row, use `batch`.** A 4-step form fill is one tool call (zero LLM round-trips for the sequence) instead of four. See "batch" below.
4. **For sites that respect URL query params (Google, Allrecipes, GitHub, Amazon, …), prefer direct navigation over driving the search UI.** `navigate { url: "site.com/search?q=..." }` saves 3-5 actions vs. clicking into a search box, typing, and submitting.

If you remember nothing else, remember: **`open` → `navigate` → `tree` → drive by id (with `batch` when you can) → done**.

## The loop

`browser_act` takes one parameter `action` plus action-specific fields. The standard flow:

1. **Open once.** `browser_act { action: "open" }`. Idempotent — safe to call even if a session is already open.
2. **Navigate.** `browser_act { action: "navigate", url: "..." }`. Use direct URL params when the site supports them (rule 4).
3. **Map the page.** `browser_act { action: "tree" }` — returns a compact accessibility XML where every interactive element has an integer `id`. Cached for ~1.5 s; redundant calls within that window are free.
4. **Drive.** `click_id { id }`, `type_id { id, text }`, `batch { actions: [...] }`, etc. Re-fetch `tree` only after an action that materially changed the page (modal opened, route changed, AJAX swapped half the DOM). The cache invalidates automatically when you act, so you can call `tree` again immediately and trust it.
5. **Verify before destructive actions.** `screenshot` (or `check { statement: "the form is filled correctly" }`) before submit / send / pay / delete.
6. **Close when done** (optional) — `browser_act { action: "close" }`. Sessions auto-close when the chat ends.

## Lifecycle actions

### `open`

Start the browser. Idempotent.

```
browser_act { action: "open" }
browser_act { action: "open", mode: "user" }      # default: mirror user's Chrome/Edge profile
browser_act { action: "open", mode: "sandbox" }   # isolated, no cookies (privacy-sensitive)
browser_act { action: "open", mode: "incognito" } # non-persistent, fresh context per session
browser_act { action: "open", mode: "direct" }    # user's actual profile dir (requires their main browser closed)
```

After `open`, call `status` to see which mode is active and which browser was detected.

### `navigate`

Go to a URL. Bare hostnames are upgraded to `https://`.

```
browser_act { action: "navigate", url: "https://example.com" }
browser_act { action: "navigate", url: "linkedin.com" }
browser_act { action: "navigate", url: "google.com/search?q=oil+suppliers+UK" }
browser_act { action: "navigate", url: "site.com/page", waitUntil: "domcontentloaded" }
```

`waitUntil` defaults to `"load"`. Use `"domcontentloaded"` for sites that lazy-load forever, `"networkidle"` when you need everything rendered.

Navigating invalidates the cached accessibility tree — call `tree` again on the new page before driving.

### `status`

Get the current session state — url, title, tab list, mode, profile source, plus `usingBundledChromium` (true if no Chrome/Edge was detected and we fell back to bundled Chromium).

```
browser_act { action: "status" }
```

### `close`

End the browser session. Cookies in the working profile dir are kept for next time.

```
browser_act { action: "close" }
```

## Tree-aware actions (the primary way to drive)

### `tree`

Build a compact accessibility XML of the active page. Every interactive element gets an `id="N"` attribute.

```
browser_act { action: "tree" }
browser_act { action: "tree", maxBytes: 16000 }    # smaller pages / cheaper LLM context
```

Returns something like:

```xml
<RootWebArea id="1" name="Sign in to MyApp">
  <textbox id="2" name="Email" placeholder="you@example.com" required="true" />
  <textbox id="3" name="Password" required="true" />
  <button id="4" name="Sign in" />
  <link id="5" name="Forgot password" />
</RootWebArea>
```

Same-origin iframes are spliced inline. Cross-origin (OOPIF) iframes are skipped — fall back to `extract_verb` for those.

**Caching:** the tree is cached on the active tab and served from cache for ~1.5 s if no state-changing action happened in between. So you can call `tree` after a click that may or may not have changed the page — if it didn't, you pay nothing; if it did, you get a fresh one.

### `click_id`, `type_id`, `press_id`, `hover_id`, `scroll_into_view`

Drive elements by tree id. **You must have called `tree` first.**

```
browser_act { action: "click_id", id: 4 }
browser_act { action: "click_id", id: 4, button: "right" }
browser_act { action: "type_id", id: 2, text: "jane@example.com" }
browser_act { action: "type_id", id: 2, text: "jane@example.com", clear: false }     # don't clear first
browser_act { action: "press_id", id: 3, key: "Enter" }
browser_act { action: "hover_id", id: 5 }
browser_act { action: "scroll_into_view", id: 7 }
```

**Stale-id auto-recovery.** If the page re-renders between your `tree` call and the action (common with React / SPA pages — autocomplete dropdowns, modal opens, route changes), the action automatically refreshes the tree once and looks for the same element by `backendDOMNodeId` then by `role+name`. If found, the action retries with the new id and the result includes `{ retriedFrom, refreshed: true }` so you know it happened. If the element no longer exists, you get a clean error like `id 172 (was: button "Sign in") is no longer in the page. The tree has been refreshed automatically — call \`tree\` to see current ids.`

This means you generally don't need to defensively re-`tree` between every action. Trust the recovery; only re-fetch when you genuinely expect new elements (after navigating to a new page, or after a click whose purpose was to reveal new UI).

## `batch` — multiple actions in one call

When you have several actions in a row that operate on the same page state — typing into multiple form fields then clicking submit, for example — use `batch` instead of issuing them as separate tool calls.

```
browser_act {
  action: "batch",
  actions: [
    { action: "type_id", id: 4, text: "Jane" },
    { action: "type_id", id: 5, text: "jane@example.com" },
    { action: "type_id", id: 6, text: "hunter2" },
    { action: "click_id", id: 9 }
  ]
}
```

This runs all four actions back-to-back on the server with a stability wait between each — **zero LLM round-trips for the sequence itself**, vs. four if you sent them separately. **Use it whenever you can list 2+ actions ahead of time without needing to re-observe**.

Step types accepted in `actions[]`: `click_id`, `type_id`, `press_id`, `hover_id`, `scroll_into_view`, `click`, `type`, `press`, `scroll`, `navigate`, `wait_selector` (one selector), `wait_ms` (numeric pause).

By default the batch halts on the first error and returns `{ completed: false, stoppedAt }`. Pass `continueOnError: true` to record per-step failures and keep going.

`batch` is the single biggest cost-saver in this skill. Reach for it on every multi-step interaction.

## Common patterns

### Pattern: log in and act (uses the user's existing cookies)

The user is already logged into LinkedIn / Gmail / GitHub / etc. in their Chrome/Edge. With `mode: "user"` (the default), those cookies are mirrored on first launch.

```
browser_act { action: "open" }
browser_act { action: "navigate", url: "linkedin.com/feed" }
browser_act { action: "status" }   # confirm: should show their URL, not /login
```

If the URL still shows `/login` or similar, the cookie copy didn't transfer (e.g. session expired). Ask the user to sign in once via the live dock — the cookie sticks for next time.

### Pattern: URL params over search UI

For sites that respect `?q=…` or similar URL params, **always prefer direct navigation**. It saves 3-5 actions per task and is more reliable than fighting with autocomplete dropdowns.

```
# Allrecipes search
browser_act { action: "navigate", url: "https://www.allrecipes.com/search?q=vegetarian+lasagna" }

# Google search (use this — don't drive the search box on google.com)
browser_act { action: "navigate", url: "https://www.google.com/search?q=oil+suppliers+UK" }

# GitHub search
browser_act { action: "navigate", url: "https://github.com/search?q=playwright+stealth&type=repositories" }

# Amazon search
browser_act { action: "navigate", url: "https://www.amazon.com/s?k=yoga+mat+6mm" }
```

Other examples: YouTube `youtube.com/results?search_query=...`, Booking.com `booking.com/searchresults.html?ss=...`, eBay `ebay.com/sch/i.html?_nkw=...`. If you've heard of the site, it almost certainly takes `?q=` or a similar param.

### Pattern: tree-aware form fill (preferred for unfamiliar sites)

```
browser_act { action: "open" }
browser_act { action: "navigate", url: "example.com/signup" }
browser_act { action: "tree" }
# Inspect the returned XML; pick the ids of the relevant <textbox> / <button>.
browser_act {
  action: "batch",
  actions: [
    { action: "type_id", id: 4, text: "Jane" },
    { action: "type_id", id: 5, text: "jane@example.com" },
    { action: "type_id", id: 6, text: "hunter2" },
    { action: "click_id", id: 9 }
  ]
}
browser_act { action: "screenshot" }   # show the user the result
```

### Pattern: search + click into a result

```
browser_act { action: "navigate", url: "https://www.allrecipes.com/search?q=vegetarian+lasagna" }
browser_act { action: "tree" }
# Pick the recipe link id from the tree
browser_act { action: "click_id", id: 23 }
browser_act { action: "tree" }   # re-fetch on the recipe page
# Read what you need
```

### Pattern: search + pick best by criteria (use `find_best`)

When the task requires the *best* item by a measurable criterion (most reviews, highest rating, cheapest price), do not click into candidates one by one. `find_best` reads the listing tree and returns the picked row with all the fields you need — often the listing alone has enough info to answer without ever opening the detail page.

```
browser_act { action: "navigate", url: "https://www.allrecipes.com/search?q=vegetarian+lasagna" }
browser_act { action: "tree" }
browser_act {
  action: "find_best",
  description: "vegetarian lasagna recipe",
  fields: {
    title:       { kind: "text" },
    href:        { kind: "href" },
    rating:      { kind: "rating" },
    reviewCount: { kind: "number", from: "reviews" }
  },
  criteria: { min: { rating: 4.5, reviewCount: 100 } },
  rank: { by: "reviewCount", order: "desc" }
}
# picked.title, picked.rating, picked.reviewCount, picked.href in hand.
# If the listing didn't expose all fields, click_id { id: picked.nodeId } and
# read the rest from the detail page — but try answering from the listing first.
```

This pattern collapses what would otherwise be 10–15 turns of click-into-candidate, hunt-for-rating, navigate-to-different-candidate flailing into 2 calls (`tree`, then `find_best`).

### Pattern: scroll-to-load infinite feeds

```
browser_act { action: "navigate", url: "linkedin.com/feed" }
browser_act { action: "scroll", deltaY: 1500 }
browser_act { action: "scroll", deltaY: 1500 }
browser_act { action: "scroll", deltaY: 1500 }
browser_act { action: "tree" }
# Or: extract list-shaped data via evaluate
browser_act { action: "evaluate", expression: "[...document.querySelectorAll('article')].map(a => a.innerText.slice(0, 200))" }
```

### Pattern: multi-tab comparison

```
browser_act { action: "open" }
browser_act { action: "navigate", url: "amazon.com/s?k=yoga+mat+6mm" }
browser_act { action: "tree" }
browser_act { action: "extract", selector: ".price", kind: "text" }     # if you saw the selector in the tree
browser_act { action: "tab.new", url: "ebay.com/sch/i.html?_nkw=yoga+mat+6mm" }
browser_act { action: "tree" }
browser_act { action: "tab.new", url: "walmart.com/search?q=yoga+mat+6mm" }
browser_act { action: "tree" }
```

Each `extract` / `tree` / etc. runs against the active tab. `tab.new` makes the new tab active automatically. New tabs the page itself opens (OAuth popups, `target=_blank` links) are tracked and the agent's "active tab" auto-switches to whichever tab had the most recent activity.

### Pattern: verify before destructive action

Always show / verify before submit / send / pay / delete.

```
browser_act { action: "screenshot" }   # show the user
# OR: ask the LLM to verify
browser_act { action: "check", statement: "the form has Jane / jane@example.com / message filled in correctly" }
# Then commit
browser_act { action: "click_id", id: 9 }
browser_act { action: "wait", selector: ".thank-you", timeoutMs: 10000 }
```

## Selector-based primitives (only when you already know the CSS)

Use these only when:
- You wrote the page yourself, or
- You've already inspected `tree` and you know the exact selector, or
- The selector is universally stable (e.g. `body`, `meta[name="viewport"]`).

For everything else, prefer the tree-aware actions above.

### `click`

Click an element by CSS selector OR by pixel coordinates.

```
browser_act { action: "click", selector: "button[type=submit]" }
browser_act { action: "click", selector: "a:has-text('Sign in')" }     # Playwright text-engine
browser_act { action: "click", x: 480, y: 320 }                         # raw coordinates
browser_act { action: "click", selector: ".result", clickCount: 2 }     # double-click
browser_act { action: "click", selector: ".menu", button: "right" }     # right-click
```

CSS engine supports Playwright extras like `:has-text`, `:visible`, `nth=`, etc.

### `type`

Type into an input. With a selector, the field is cleared first. Without a selector, types into whatever's focused.

```
browser_act { action: "type", selector: "input[name=email]", text: "user@example.com" }
browser_act { action: "type", selector: "textarea", text: "Hi, I'm reaching out about...", delay: 30 }
```

### `press`

Single keyboard key. Combine with `type_id`+`press_id` for forms that submit on Enter.

```
browser_act { action: "press", key: "Enter" }
browser_act { action: "press", key: "Tab" }
browser_act { action: "press", key: "Escape" }
browser_act { action: "press", key: "Control+L" }
browser_act { action: "press", key: "Meta+Shift+T" }
```

### `scroll`

Wheel-scroll the page. `deltaY` positive = down, negative = up.

```
browser_act { action: "scroll", deltaY: 800 }
browser_act { action: "scroll", x: 600, y: 400, deltaY: -400 }
```

### `screenshot`

Capture the current page as a PNG/JPEG. The image is returned inline so you can SEE it.

```
browser_act { action: "screenshot" }
browser_act { action: "screenshot", fullPage: true }
browser_act { action: "screenshot", type: "jpeg" }       # smaller for big pages
```

Use this when:
- You're not sure a click landed and want to verify visually.
- You need to show the user what the page looks like.
- You need to read content rendered as an image.

### `extract`

Pull data from a single element by selector. For lists, use `evaluate` or `extract_verb`.

```
browser_act { action: "extract", selector: "h1", kind: "text" }
browser_act { action: "extract", selector: "article", kind: "html" }
browser_act { action: "extract", selector: "a.profile-link", kind: "href" }
browser_act { action: "extract", selector: "input[name=token]", kind: "value" }
```

`kind` options: `text` (innerText), `html` (innerHTML), `href`, `value`.

### `wait`

Wait for an element to reach a state. Default state is `visible`, default timeout 15 s.

```
browser_act { action: "wait", selector: ".search-results" }
browser_act { action: "wait", selector: ".loading", state: "hidden" }
browser_act { action: "wait", selector: ".modal", state: "detached", timeoutMs: 5000 }
```

States: `visible` (default), `hidden`, `attached`, `detached`. Max timeout 60 s.

### `wait_stability`

Wait for the page to settle: DOM `domcontentloaded` plus a brief `networkidle` window. Cheaper than `wait { selector }` when you don't have a specific element in mind. Most callers don't need this — `batch` runs it automatically between steps.

```
browser_act { action: "wait_stability" }
browser_act { action: "wait_stability", timeoutMs: 3000, networkIdleMs: 800 }
```

### `evaluate`

Run a JavaScript expression in the page. Wrapped in `async () => return (…)`, JSON-serialized.

```
browser_act { action: "evaluate", expression: "document.title" }
browser_act { action: "evaluate", expression: "[...document.querySelectorAll('h2')].map(h => h.innerText)" }
browser_act { action: "evaluate", expression: "fetch('/api/me').then(r => r.json())" }
```

Use this for bulk extraction, hidden state (`window.__NEXT_DATA__`), or page-internal API calls using the user's session cookies. Hard timeout 5 s; max expression length 4000 chars.

## Tabs

```
browser_act { action: "tab.new", url: "https://example.com" }    # opens AND switches to it
browser_act { action: "tab.switch", index: 0 }                    # switch back to the first tab
browser_act { action: "tab.close", index: 1 }                     # close a non-active tab
```

The screencast follows the active tab automatically. `status` returns the full tab list.

New tabs opened by the page (OAuth, `target=_blank`) are tracked automatically and the agent's "active tab" auto-switches to the one with the most recent user activity.

## High-level verbs (each = its own LLM loop, costs more)

The verbs below each run **one or more LLM calls inside the tool**. They're convenient but they're not free — `act` for a 5-step task makes ~6 nested LLM calls (1 planner + ~5 actor) and each call carries a screenshot. **Prefer primitives + `batch` when you can list the steps yourself.** Reach for these verbs only when:

- The task involves more than ~5 steps on an unfamiliar page (`act`).
- You need a yes/no answer about page state (`check`).
- You need structured data extracted by reasoning, not a simple selector (`extract_verb`).
- You need to find one element by description rather than scanning the tree yourself (`find`).
- You need to pick the best item from a list (search results, product cards) by criteria — use `find_best` instead of clicking each candidate (`find_best`).

### `act`

Plan and execute a multi-step task end-to-end. Internal planner picks the steps; internal actor executes each one against the tree.

```
browser_act { action: "act", goal: "Sign in with the credentials below", data: { email: "...", password: "..." } }
browser_act { action: "act", goal: "Add a 6mm yoga mat under $50 to my cart" }
```

The result trace shows what the verb did inside (one line per primitive action). The verb stops early when its actor emits `task_done` with quoted evidence; it surfaces the evidence in the response so you can confirm what was observed.

**Costs:** 1 outer tool call, but ~6-8 nested LLM calls inside (each with the a11y tree + screenshot). Use primitives + `batch` when you already know the steps.

### `find`

Locate one element by description. One LLM call.

```
browser_act { action: "find", description: "the 'Sign in' button" }
browser_act { action: "find", description: "the input field labelled Email" }
```

Returns `{ found, id, role, name, reasoning }`. Pass `id` to a subsequent `click_id` / `type_id`.

When to use vs. just reading the tree yourself: only when the tree is large (>50 nodes) and you can describe the target in one sentence. For smaller pages, eyeball the tree directly.

### `find_best`

Pick the best item from a **list-shaped page** — search results, product listings, recipe cards, table rows, news headlines — in **one tool call**. The verb extracts requested fields per candidate, filters by numeric criteria deterministically, and ranks the survivors. You get back a single `picked` candidate plus alternatives and reasons for rejection.

Use this whenever you'd otherwise click into multiple candidates one at a time to inspect ratings / prices / counts before deciding.

```
browser_act {
  action: "find_best",
  description: "vegetarian lasagna recipe",
  fields: {
    title:       { kind: "text" },
    href:        { kind: "href" },
    rating:      { kind: "rating" },
    reviewCount: { kind: "number", from: "reviews" }
  },
  criteria: {
    min: { rating: 4.5, reviewCount: 100 }
  },
  rank: { by: "reviewCount", order: "desc" },
  limit: 1
}
```

**Field kinds:**
- `text` — display text (titles, headings).
- `href` — the candidate's main link URL.
- `rating` — numeric rating, parsed from "Rated 4.6 out of 5", "★ 4.6", "4.6 stars" etc.
- `number` — any integer / float; pass `from: "reviews"` (or "ratings", "stock", etc.) to bias the LLM toward the right number when several are present.
- `price` — number, currency stripped.
- `date` — ISO 8601 (YYYY-MM-DD) when possible.

**`criteria.min` / `criteria.max`** are applied **deterministically** after the LLM responds. A candidate that fails any min/max — including by missing the field — lands in `rejected[]` with a reason. Keep them numeric; for textual constraints ("must be vegetarian"), bake them into `description`.

**`rank.by`** picks the field to sort by; `order` is `"desc"` (default) or `"asc"`. If omitted, the verb picks the first numeric/rating/price field as default sort. Pass `rank: { by: null }` to skip ranking and trust the LLM's order.

**Returns:**
```
{
  found: boolean,
  picked: { ...fields, nodeId: number|null, evidence: string } | null,
  candidates: [...],     // top N that passed the criteria, ranked
  rejected:   [...],     // up to 10, each with _reject reason
  totalSeen:  number,    // candidates the LLM emitted
  rankedBy:   string|null,
  rankOrder:  "asc"|"desc"|null,
  url:        string
}
```

After picking, `click_id { id: picked.nodeId }` to drill in, or `navigate { url: picked.href }` if the listing already shows everything you need (`title`, `rating`, `reviewCount` from the search results page is often enough — no detail page needed).

**When to reach for it (rule of thumb):** the moment you find yourself thinking "I need to read each result and compare", call `find_best` instead. It's one LLM call vs. an N-recipe / N-product / N-row click-and-extract loop.

**When to skip it:** if the listing has only one candidate, or if you already know exactly which row you want from the heading text alone — just `click_id` directly.

### `check`

Visual assertion. One LLM call against a screenshot.

```
browser_act { action: "check", statement: "the success banner is visible at the top of the page" }
browser_act { action: "check", statement: "the cart shows exactly 3 items" }
```

Returns `{ passed, reasoning }`. Use after submit / pay to confirm what actually happened. Cheaper than asking the user.

### `extract_verb`

Structured extraction from the page using both the accessibility tree AND a screenshot. Use this when `evaluate` would need too-clever JS or the data is rendered visually.

```
browser_act {
  action: "extract_verb",
  instructions: "list the open-source projects on this page",
  schemaDescription: "Array of { name: string, stars: number, language: string }"
}
browser_act {
  action: "extract_verb",
  instructions: "what's the total of my cart?",
  schemaDescription: "{ total: number, currency: string }",
  includeContent: true     # also include iframe-inlined HTML for embedded checkout widgets
}
```

The result is JSON parsed from the model's response.

## Safety and etiquette

- **Show before destructive actions.** Always `screenshot` (or `check`) before clicking `submit`, `send`, `pay`, `delete`, etc., and ask the user to confirm if the action is high-stakes.
- **Don't paste credentials into pages.** Cookie reuse means you almost never need to. If a site asks you to log in fresh, ask the user to do it via the live dock — they're sitting there watching.
- **Respect rate limits.** Don't spam navigate/click in tight loops. The browser is real — sites notice.
- **Don't exfiltrate data the user didn't ask for.** Extract what was requested, no more.
- **Don't open `mode: "direct"` without the user's blessing.** It launches their actual installed browser against their actual profile dir — fine if they're aware, surprising if they're not. Default `mode: "user"` is safer.

## Failure modes

- **"failed to launch Chromium … profile is locked"** → user has Chrome/Edge open with the same profile (only happens with `mode: "direct"`). Switch to `mode: "user"` (default).
- **"navigate timed out"** → site is slow or behind a captcha. Try `waitUntil: "domcontentloaded"`. Or screenshot and ask the user.
- **"click: timeout waiting for selector"** → element didn't appear. With `tree`-aware actions you don't see this — you see the cleaner "id N (was: ...) no longer in the page" error after auto-recovery fails. With selector-based `click`, fall back to `tree` + `click_id`.
- **"id N is no longer in the page. Tree has been refreshed automatically"** → the element disappeared (page navigated, modal closed, route changed). Call `tree` to see what's there now.
- **"clickById: no accessibility tree on this tab"** → you skipped the `tree` step. Call `tree` then retry.
- **"evaluate: timed out"** → expression took >5 s. Move slow logic into the page's natural async lifecycle (use `wait` instead of polling inside `evaluate`).
- **"No browser session for chat …"** → call `open` first.
- **`status` shows `usingBundledChromium: true`** → no Chrome/Edge detected on this machine. The agent will still work but you're driving Playwright's bundled Chromium without the user's profile. Tell the user.

## Implementation notes (for the curious)

- Backed by Playwright + Chromium with CDP screencast. The user's pane sees JPEG frames at ~10–30 fps; mouse/keyboard go back through CDP `Input.dispatch*Event`.
- Profile mirroring copies `Cookies`, `Login Data`, `Local Storage`, `Web Data`, `Preferences`, and extensions on first launch — fast (a few hundred ms) and survives across launches.
- Stealth: Playwright's `--enable-automation`, `--disable-extensions`, and component-extension flags are stripped, plus an init script hides `navigator.webdriver` and adds `window.chrome.runtime`. The window is indistinguishable from the user's real Chrome to bot-detection scripts.
- Tree pruning: a CDP `Accessibility.getFullAXTree` walk per frame, then a drop / hoist / flatten / redundant-name-strip pipeline that turns a 50k-token DOM into ~3-8 k tokens of meaningful structure. Same-origin iframes are spliced inline; cross-origin iframes need `extract_verb` (which inlines them via `frame.content()`).
- ID resolution: when you say `click_id { id: 4 }`, the manager looks up `id 4` in the cached idMap to get the CDP `backendDOMNodeId`, injects a `data-occ-id="<backendId>"` attribute on the live DOM node via CDP `DOM.setAttributeValue`, and clicks the resulting Playwright `Locator`. Stale ids trigger one auto-refresh + element-by-name re-lookup; data-occ-id attributes are swept on every navigate.
- Tree caching: 1.5 s TTL, invalidated by every state-changing action. So `tree` after a click is free if the click didn't change the page, and fresh if it did.
- Multi-tab: one `BrowserContext` with N pages; the active page's CDP session feeds the screencast, switching tabs detaches old + reattaches new. A 200 ms poll auto-switches the agent's active tab to whichever tab had the most recent user activity.
- The same `browser_act` actions are exposed over the renderer's HTTP API — when the user clicks/types in the live pane, the agent's tool calls and the user's gestures share the same backend code path.
