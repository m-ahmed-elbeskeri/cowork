// Tests for the high-level browser verbs (`act`, `find`, `check`,
// `extract_verb`). The manager and the `complete` LLM function are
// faked so we don't need Chromium or an LLM provider — we're testing
// the *plumbing*: do the verbs call the right manager methods, parse
// the LLM output correctly, and surface clean results to the caller.

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  actVerb,
  findVerb,
  findBestVerb,
  checkVerb,
  extractVerb,
  renderActorAction,
  __findBestInternals
} from '../lib/browser/agent-verbs.js';

// Minimal manager fake: every method returns a probe object so tests
// can assert what the verb dispatched.
function fakeManager(overrides = {}) {
  const calls = [];
  const stub = (name) => async (...args) => {
    calls.push({ name, args });
    return overrides[name] ? overrides[name](...args) : { ok: true, name };
  };
  const m = {
    accessibilityTree: overrides.accessibilityTree || stub('accessibilityTree'),
    screenshot: overrides.screenshot || stub('screenshot'),
    clickById: stub('clickById'),
    typeById: stub('typeById'),
    pressById: stub('pressById'),
    hoverById: stub('hoverById'),
    scrollIntoView: stub('scrollIntoView'),
    navigate: stub('navigate'),
    waitForStability: stub('waitForStability'),
    getPageContent: overrides.getPageContent || stub('getPageContent')
  };
  return { m, calls };
}

const fakeModel = { provider: 'fake', id: 'test-model' };

// Build a fake `complete` that returns a queue of pre-canned responses.
// Each call shifts the next response; if the queue is empty it returns
// an empty assistant message.
function fakeComplete(responses) {
  const queue = [...responses];
  const calls = [];
  const fn = async (model, ctx, opts) => {
    calls.push({ model, ctx, opts });
    const next = queue.shift();
    return assistantTextMessage(next || '');
  };
  return { fn, calls, queue };
}

function assistantTextMessage(text) {
  return { content: [{ type: 'text', text: String(text) }] };
}

// ─── find ───────────────────────────────────────────────────────────────────

test('findVerb returns the parsed id from the model', async () => {
  const { m } = fakeManager({
    accessibilityTree: async () => ({ url: 'https://x.test', xml: '<RootWebArea id="1"/>' })
  });
  const { fn } = fakeComplete([JSON.stringify({ id: 7, role: 'button', name: 'Sign in', reasoning: 'matched' })]);

  const out = await findVerb(m, 'chat-1', {
    description: 'the sign-in button',
    model: fakeModel,
    complete: fn
  });
  assert.equal(out.found, true);
  assert.equal(out.id, 7);
  assert.equal(out.role, 'button');
  assert.equal(out.name, 'Sign in');
});

test('findVerb returns found=false when the model returns id null', async () => {
  const { m } = fakeManager({
    accessibilityTree: async () => ({ url: '', xml: '' })
  });
  const { fn } = fakeComplete([JSON.stringify({ id: null, reasoning: 'nothing matches' })]);

  const out = await findVerb(m, 'chat-1', {
    description: 'an alien spaceship',
    model: fakeModel,
    complete: fn
  });
  assert.equal(out.found, false);
  assert.equal(out.id, null);
});

test('findVerb tolerates JSON wrapped in a code fence', async () => {
  const { m } = fakeManager({
    accessibilityTree: async () => ({ url: '', xml: '' })
  });
  const fenced = '```json\n{"id":42,"role":"link","name":"More","reasoning":"x"}\n```';
  const { fn } = fakeComplete([fenced]);

  const out = await findVerb(m, 'chat-1', {
    description: 'the more link',
    model: fakeModel,
    complete: fn
  });
  assert.equal(out.id, 42);
});

// ─── check ──────────────────────────────────────────────────────────────────

test('checkVerb returns passed/reasoning from the model', async () => {
  const { m } = fakeManager({
    screenshot: async () => ({ url: 'https://x.test', mime: 'image/jpeg', base64: 'AAA' })
  });
  const { fn } = fakeComplete([JSON.stringify({ passed: true, reasoning: 'banner visible' })]);

  const out = await checkVerb(m, 'chat-1', {
    statement: 'the success banner is visible',
    model: fakeModel,
    complete: fn
  });
  assert.equal(out.passed, true);
  assert.equal(out.reasoning, 'banner visible');
  assert.equal(out.url, 'https://x.test');
});

test('checkVerb defaults to passed=false on malformed model output', async () => {
  const { m } = fakeManager({
    screenshot: async () => ({ url: '', mime: 'image/jpeg', base64: 'AAA' })
  });
  const { fn } = fakeComplete(['this is not json at all']);

  const out = await checkVerb(m, 'chat-1', {
    statement: 'something',
    model: fakeModel,
    complete: fn
  });
  assert.equal(out.passed, false);
});

// ─── extract ────────────────────────────────────────────────────────────────

test('extractVerb returns the parsed JSON value', async () => {
  const { m } = fakeManager({
    accessibilityTree: async () => ({ url: '', xml: '' }),
    screenshot: async () => ({ mime: 'image/jpeg', base64: '' })
  });
  const out_payload = { items: [{ name: 'A' }, { name: 'B' }] };
  const { fn } = fakeComplete([JSON.stringify(out_payload)]);

  const out = await extractVerb(m, 'chat-1', {
    instructions: 'list items',
    schemaDescription: 'array of {name}',
    model: fakeModel,
    complete: fn
  });
  assert.equal(out.ok, true);
  assert.deepEqual(out.value, out_payload);
});

test('extractVerb reports failure when the model returns no JSON', async () => {
  const { m } = fakeManager({
    accessibilityTree: async () => ({ url: '', xml: '' }),
    screenshot: async () => ({ mime: 'image/jpeg', base64: '' })
  });
  const { fn } = fakeComplete(['this response has no json anywhere']);

  const out = await extractVerb(m, 'chat-1', {
    instructions: 'list items',
    schemaDescription: 'array of {name}',
    model: fakeModel,
    complete: fn
  });
  assert.equal(out.ok, false);
  assert.match(out.reason || '', /JSON/);
});

// ─── act ────────────────────────────────────────────────────────────────────

test('actVerb runs the planner then per-step actor and dispatches actions', async () => {
  const { m, calls } = fakeManager({
    accessibilityTree: async () => ({ url: 'https://x.test', xml: '<RootWebArea id="1"/>' }),
    screenshot: async () => ({ mime: 'image/jpeg', base64: 'AAA' })
  });

  // Planner: 1 step. Actor: 2 actions then task_done.
  const { fn } = fakeComplete([
    JSON.stringify({ explanation: 'click then type', steps: ['click sign in then type email'] }),
    JSON.stringify({
      reasoning: 'r',
      actions: [
        { action: 'click_id', id: 5 },
        { action: 'type_id', id: 6, text: 'jane@example.com' },
        { action: 'task_done', evidence: 'observed signed-in toast' }
      ]
    })
  ]);

  const out = await actVerb(m, 'chat-1', {
    goal: 'sign in as jane',
    model: fakeModel,
    complete: fn
  });
  assert.equal(out.ok, true);
  assert.equal(out.completed, true);
  assert.equal(out.evidence, 'observed signed-in toast');
  // The manager should have received both id-resolved actions.
  const clickCall = calls.find((c) => c.name === 'clickById');
  const typeCall = calls.find((c) => c.name === 'typeById');
  assert.ok(clickCall, 'expected clickById call');
  assert.ok(typeCall, 'expected typeById call');
  assert.equal(clickCall.args[1].id, 5);
  assert.equal(typeCall.args[1].id, 6);
});

test('actVerb stops with task_fail when the actor emits it', async () => {
  const { m } = fakeManager({
    accessibilityTree: async () => ({ url: '', xml: '' }),
    screenshot: async () => ({ mime: 'image/jpeg', base64: '' })
  });
  const { fn } = fakeComplete([
    JSON.stringify({ explanation: 'try', steps: ['attempt'] }),
    JSON.stringify({ reasoning: 'r', actions: [{ action: 'task_fail', reason: 'captcha blocked' }] })
  ]);

  const out = await actVerb(m, 'chat-1', {
    goal: 'goal',
    model: fakeModel,
    complete: fn
  });
  assert.equal(out.ok, false);
  assert.equal(out.completed, false);
  assert.match(out.reason || '', /captcha/);
});

test('actVerb returns trivially ok when planner emits an empty step list', async () => {
  const { m } = fakeManager({
    accessibilityTree: async () => ({ url: '', xml: '' }),
    screenshot: async () => ({ mime: 'image/jpeg', base64: '' })
  });
  const { fn } = fakeComplete([JSON.stringify({ explanation: 'already done', steps: [] })]);

  const out = await actVerb(m, 'chat-1', {
    goal: 'do nothing',
    model: fakeModel,
    complete: fn
  });
  assert.equal(out.ok, true);
  assert.equal(out.completed, true);
});

test('actVerb requires goal, model, complete', async () => {
  const { m } = fakeManager();
  await assert.rejects(actVerb(m, 'c', { model: fakeModel, complete: () => {} }), /goal/);
  await assert.rejects(actVerb(m, 'c', { goal: 'x', complete: () => {} }), /model/);
  await assert.rejects(actVerb(m, 'c', { goal: 'x', model: fakeModel }), /complete/);
});

// ─── render ─────────────────────────────────────────────────────────────────

test('renderActorAction produces stable one-liners', () => {
  assert.equal(renderActorAction({ action: 'click_id', id: 7 }), '⊙ click #7');
  assert.equal(renderActorAction({ action: 'type_id', id: 9, text: 'hi' }), '⌨︎ type "hi" into #9');
  assert.equal(renderActorAction({ action: 'task_done', evidence: 'banner' }), '✓✓ task done — banner');
  assert.equal(renderActorAction({ action: 'unknown_thing' }), '? unknown_thing');
});

// ─── find_best ──────────────────────────────────────────────────────────────

const ALLRECIPES_LISTING_XML = `
<RootWebArea id="1" name="vegetarian lasagna search results">
  <main id="2">
    <article id="10">
      <link id="11" name="Air Fryer Sesame Chicken Thighs" url="/recipe/air-fryer-sesame-chicken-thighs/" />
      <text id="12">Rated 4.0 out of 5</text>
      <text id="13">23 Ratings</text>
    </article>
    <article id="20">
      <link id="21" name="Vegetarian Four Cheese Lasagna" url="/recipe/21090/vegetarian-four-cheese-lasagna/" />
      <text id="22">Rated 4.5 out of 5</text>
      <text id="23">170 Ratings</text>
    </article>
    <article id="30">
      <link id="31" name="Simple Spinach Lasagna" url="/recipe/23988/simple-spinach-lasagna/" />
      <text id="32">Rated 4.6 out of 5</text>
      <text id="33">563 Ratings</text>
    </article>
    <article id="40">
      <link id="41" name="Artichoke Spinach Lasagna" url="/recipe/20082/artichoke-spinach-lasagna/" />
      <text id="42">Rated 4.6 out of 5</text>
      <text id="43">1,286 Ratings</text>
    </article>
  </main>
</RootWebArea>`;

test('findBestVerb picks the highest-ranked candidate that clears criteria', async () => {
  const { m } = fakeManager({
    accessibilityTree: async () => ({
      url: 'https://www.allrecipes.com/search?q=vegetarian+lasagna',
      title: 'vegetarian lasagna recipes',
      xml: ALLRECIPES_LISTING_XML
    })
  });
  // Simulate the LLM returning all four candidates with the requested
  // fields parsed from the tree.
  const llmResponse = {
    candidates: [
      { title: 'Air Fryer Sesame Chicken Thighs', href: '/recipe/air-fryer-sesame-chicken-thighs/', rating: 4.0, reviewCount: 23, nodeId: 11, evidence: '4.0 / 23 Ratings' },
      { title: 'Vegetarian Four Cheese Lasagna', href: '/recipe/21090/vegetarian-four-cheese-lasagna/', rating: 4.5, reviewCount: 170, nodeId: 21, evidence: '4.5 / 170 Ratings' },
      { title: 'Simple Spinach Lasagna', href: '/recipe/23988/simple-spinach-lasagna/', rating: 4.6, reviewCount: 563, nodeId: 31, evidence: '4.6 / 563 Ratings' },
      { title: 'Artichoke Spinach Lasagna', href: '/recipe/20082/artichoke-spinach-lasagna/', rating: 4.6, reviewCount: 1286, nodeId: 41, evidence: '4.6 / 1,286 Ratings' }
    ]
  };
  const { fn } = fakeComplete([JSON.stringify(llmResponse)]);

  const out = await findBestVerb(m, 'chat-1', {
    description: 'vegetarian lasagna recipe',
    fields: {
      title: { kind: 'text' },
      href: { kind: 'href' },
      rating: { kind: 'rating' },
      reviewCount: { kind: 'number', from: 'reviews' }
    },
    criteria: { min: { rating: 4.5, reviewCount: 100 } },
    rank: { by: 'reviewCount', order: 'desc' },
    model: fakeModel,
    complete: fn
  });

  assert.equal(out.found, true);
  assert.equal(out.picked.title, 'Artichoke Spinach Lasagna');
  assert.equal(out.picked.reviewCount, 1286);
  assert.equal(out.picked.rating, 4.6);
  assert.equal(out.picked.nodeId, 41);
  // Air Fryer Sesame Chicken (rating 4.0, reviewCount 23) should be rejected:
  // both rating < 4.5 and reviewCount < 100. The verb reports ONE reason
  // per rejection — the first criterion checked (rating) wins.
  const airFryerReject = out.rejected.find((r) => r.title === 'Air Fryer Sesame Chicken Thighs');
  assert.ok(airFryerReject, 'expected the chicken recipe in rejected[]');
  assert.match(airFryerReject._reject, /rating/);
  // Three candidates pass; ranking is by reviewCount desc.
  assert.equal(out.candidates[0].title, 'Artichoke Spinach Lasagna');
  assert.equal(out.candidates[1].title, 'Simple Spinach Lasagna');
  assert.equal(out.candidates[2].title, 'Vegetarian Four Cheese Lasagna');
  assert.equal(out.rankedBy, 'reviewCount');
  assert.equal(out.rankOrder, 'desc');
});

test('findBestVerb honours rank.order=asc', async () => {
  const { m } = fakeManager({
    accessibilityTree: async () => ({ url: 'x', title: 't', xml: '' })
  });
  const llmResponse = {
    candidates: [
      { title: 'A', price: 9.99, nodeId: 1 },
      { title: 'B', price: 4.99, nodeId: 2 },
      { title: 'C', price: 14.99, nodeId: 3 }
    ]
  };
  const { fn } = fakeComplete([JSON.stringify(llmResponse)]);

  const out = await findBestVerb(m, 'chat-1', {
    description: 'cheapest yoga mat',
    fields: { title: { kind: 'text' }, price: { kind: 'price' } },
    rank: { by: 'price', order: 'asc' },
    model: fakeModel,
    complete: fn
  });

  assert.equal(out.found, true);
  assert.equal(out.picked.title, 'B');     // cheapest
  assert.equal(out.candidates[0].price, 4.99);
  assert.equal(out.candidates[1].price, 9.99);
  assert.equal(out.candidates[2].price, 14.99);
});

test('findBestVerb defaults rank.by to the first numeric/rating/price field', async () => {
  const { m } = fakeManager({
    accessibilityTree: async () => ({ url: 'x', title: 't', xml: '' })
  });
  const llmResponse = {
    candidates: [
      { title: 'A', stars: 4.1, nodeId: 1 },
      { title: 'B', stars: 4.9, nodeId: 2 },
      { title: 'C', stars: 4.5, nodeId: 3 }
    ]
  };
  const { fn } = fakeComplete([JSON.stringify(llmResponse)]);

  const out = await findBestVerb(m, 'chat-1', {
    description: 'best item',
    fields: { title: { kind: 'text' }, stars: { kind: 'rating' } },
    model: fakeModel,
    complete: fn
  });

  // No explicit rank: default picks `stars` because it's the first
  // numeric kind. Default order is desc → highest stars wins.
  assert.equal(out.rankedBy, 'stars');
  assert.equal(out.rankOrder, 'desc');
  assert.equal(out.picked.title, 'B');
});

test('findBestVerb rejects candidates that are missing a criterion field', async () => {
  const { m } = fakeManager({
    accessibilityTree: async () => ({ url: 'x', title: 't', xml: '' })
  });
  const llmResponse = {
    candidates: [
      // Candidate A is missing reviewCount entirely — must be rejected.
      { title: 'A', rating: 4.9, reviewCount: null, nodeId: 1 },
      // Candidate B passes both.
      { title: 'B', rating: 4.6, reviewCount: 250, nodeId: 2 }
    ]
  };
  const { fn } = fakeComplete([JSON.stringify(llmResponse)]);

  const out = await findBestVerb(m, 'chat-1', {
    description: 'thing',
    fields: { title: { kind: 'text' }, rating: { kind: 'rating' }, reviewCount: { kind: 'number' } },
    criteria: { min: { rating: 4.5, reviewCount: 100 } },
    rank: { by: 'reviewCount' },
    model: fakeModel,
    complete: fn
  });

  assert.equal(out.found, true);
  assert.equal(out.picked.title, 'B');
  const a = out.rejected.find((r) => r.title === 'A');
  assert.ok(a, 'A should be in rejected');
  assert.match(a._reject, /reviewCount missing/);
});

test('findBestVerb returns found=false with reasons when nothing passes', async () => {
  const { m } = fakeManager({
    accessibilityTree: async () => ({ url: 'x', title: 't', xml: '' })
  });
  const llmResponse = {
    candidates: [
      { title: 'A', rating: 4.0, reviewCount: 5, nodeId: 1 },
      { title: 'B', rating: 3.5, reviewCount: 9, nodeId: 2 }
    ]
  };
  const { fn } = fakeComplete([JSON.stringify(llmResponse)]);

  const out = await findBestVerb(m, 'chat-1', {
    description: 'thing',
    fields: { title: { kind: 'text' }, rating: { kind: 'rating' }, reviewCount: { kind: 'number' } },
    criteria: { min: { rating: 4.5, reviewCount: 100 } },
    model: fakeModel,
    complete: fn
  });

  assert.equal(out.found, false);
  assert.equal(out.picked, null);
  assert.equal(out.totalSeen, 2);
  assert.equal(out.rejected.length, 2);
  // Each rejection carries a human-readable reason.
  for (const r of out.rejected) {
    assert.ok(r._reject && r._reject.length > 0, 'every rejected candidate has a reason');
  }
});

test('findBestVerb tolerates JSON wrapped in a ```json fence', async () => {
  const { m } = fakeManager({
    accessibilityTree: async () => ({ url: 'x', title: 't', xml: '' })
  });
  const fenced = '```json\n' + JSON.stringify({
    candidates: [{ title: 'X', rating: 4.7, nodeId: 9 }]
  }) + '\n```';
  const { fn } = fakeComplete([fenced]);

  const out = await findBestVerb(m, 'chat-1', {
    description: 'something',
    fields: { title: { kind: 'text' }, rating: { kind: 'rating' } },
    model: fakeModel,
    complete: fn
  });

  assert.equal(out.found, true);
  assert.equal(out.picked.title, 'X');
  assert.equal(out.picked.rating, 4.7);
});

test('findBestVerb tolerates a top-level array response', async () => {
  const { m } = fakeManager({
    accessibilityTree: async () => ({ url: 'x', title: 't', xml: '' })
  });
  const arrayResponse = JSON.stringify([
    { title: 'X', rating: 4.7, nodeId: 9 }
  ]);
  const { fn } = fakeComplete([arrayResponse]);

  const out = await findBestVerb(m, 'chat-1', {
    description: 'something',
    fields: { title: { kind: 'text' }, rating: { kind: 'rating' } },
    model: fakeModel,
    complete: fn
  });

  assert.equal(out.found, true);
  assert.equal(out.picked.title, 'X');
});

test('findBestVerb returns found=false with raw on unparseable LLM output', async () => {
  const { m } = fakeManager({
    accessibilityTree: async () => ({ url: 'x', title: 't', xml: '' })
  });
  const { fn } = fakeComplete(['this is not json at all, just prose']);

  const out = await findBestVerb(m, 'chat-1', {
    description: 'anything',
    fields: { title: { kind: 'text' } },
    model: fakeModel,
    complete: fn
  });

  assert.equal(out.found, false);
  assert.equal(out.totalSeen, 0);
  assert.ok(out.raw && out.raw.includes('this is not json'));
});

test('findBestVerb requires description, fields, model, complete', async () => {
  const { m } = fakeManager({ accessibilityTree: async () => ({ url: '', xml: '' }) });
  const noop = () => {};
  await assert.rejects(
    findBestVerb(m, 'c', { fields: { x: { kind: 'text' } }, model: fakeModel, complete: noop }),
    /description/
  );
  await assert.rejects(
    findBestVerb(m, 'c', { description: 'x', model: fakeModel, complete: noop }),
    /fields/
  );
  await assert.rejects(
    findBestVerb(m, 'c', { description: 'x', fields: {}, model: fakeModel, complete: noop }),
    /fields/
  );
  await assert.rejects(
    findBestVerb(m, 'c', { description: 'x', fields: { y: { kind: 'text' } }, complete: noop }),
    /model/
  );
  await assert.rejects(
    findBestVerb(m, 'c', { description: 'x', fields: { y: { kind: 'text' } }, model: fakeModel }),
    /complete/
  );
});

test('findBestVerb rejects unsupported field kinds and reserved field names', async () => {
  const { m } = fakeManager({ accessibilityTree: async () => ({ url: '', xml: '' }) });
  const { fn } = fakeComplete(['{}']);

  await assert.rejects(
    findBestVerb(m, 'c', {
      description: 'x',
      fields: { weird: { kind: 'banana' } },
      model: fakeModel,
      complete: fn
    }),
    /unsupported kind/
  );
  await assert.rejects(
    findBestVerb(m, 'c', {
      description: 'x',
      fields: { nodeId: { kind: 'text' } },     // reserved
      model: fakeModel,
      complete: fn
    }),
    /reserved/
  );
});

// ── deterministic helper unit tests ──────────────────────────────────────

test('parseNumberFromValue handles raw numbers, currencies, commas, and rating phrasings', () => {
  const { parseNumberFromValue } = __findBestInternals;
  assert.equal(parseNumberFromValue(4.6), 4.6);
  assert.equal(parseNumberFromValue('4.6'), 4.6);
  assert.equal(parseNumberFromValue('1,286'), 1286);
  assert.equal(parseNumberFromValue('$47.30'), 47.30);
  assert.equal(parseNumberFromValue('GBP £40.64'), 40.64);
  assert.equal(parseNumberFromValue('Rated 4.6 out of 5'), 4.6);
  assert.equal(parseNumberFromValue('★ 4.5 stars'), 4.5);
  assert.equal(parseNumberFromValue('(170)'), 170);
  assert.ok(Number.isNaN(parseNumberFromValue('no number here')));
  assert.ok(Number.isNaN(parseNumberFromValue(null)));
  assert.ok(Number.isNaN(parseNumberFromValue(undefined)));
});

test('checkCriteria reports a reason for each kind of violation', () => {
  const { checkCriteria } = __findBestInternals;
  const cand = { rating: 4.6, reviewCount: 1286, price: 9.99 };
  assert.equal(checkCriteria(cand, { min: { rating: 4.5 }, max: {} }), null);
  // missing field
  assert.match(
    checkCriteria({ rating: 4.6 }, { min: { reviewCount: 100 }, max: {} }),
    /reviewCount missing/
  );
  // below min
  assert.match(
    checkCriteria(cand, { min: { rating: 4.7 }, max: {} }),
    /rating=4.6 < min 4.7/
  );
  // above max
  assert.match(
    checkCriteria(cand, { min: {}, max: { price: 5 } }),
    /price=9.99 > max 5/
  );
});

test('compareByField sorts missing values to the end regardless of order', () => {
  const { compareByField } = __findBestInternals;
  const present = { x: 5 };
  const missing = { x: null };
  assert.ok(compareByField(present, missing, 'x', 'desc') < 0);
  assert.ok(compareByField(missing, present, 'x', 'desc') > 0);
  assert.ok(compareByField(present, missing, 'x', 'asc') < 0);
  assert.ok(compareByField(missing, present, 'x', 'asc') > 0);
});

test('normalizeCandidate drops empty objects, coerces numeric strings, preserves nodeId', () => {
  const { normalizeCandidate, validateFieldSpecs } = __findBestInternals;
  const specs = validateFieldSpecs({
    title: { kind: 'text' },
    rating: { kind: 'rating' },
    reviewCount: { kind: 'number' }
  });
  // Empty object → null.
  assert.equal(normalizeCandidate({}, specs), null);
  // Strings get coerced to numbers for numeric kinds.
  const norm = normalizeCandidate(
    { title: '  Artichoke Spinach Lasagna ', rating: '4.6', reviewCount: '1,286', nodeId: 41, evidence: '4.6 / 1,286 Ratings' },
    specs
  );
  assert.equal(norm.title, 'Artichoke Spinach Lasagna');
  assert.equal(norm.rating, 4.6);
  assert.equal(norm.reviewCount, 1286);
  assert.equal(norm.nodeId, 41);
  // Missing fields default to null without rejecting the candidate.
  const partial = normalizeCandidate({ title: 'X', nodeId: 1 }, specs);
  assert.equal(partial.title, 'X');
  assert.equal(partial.rating, null);
  assert.equal(partial.reviewCount, null);
});

test('normalizeCriteria coerces strings to numbers and drops non-numeric thresholds', () => {
  const { normalizeCriteria } = __findBestInternals;
  const c = normalizeCriteria({ min: { rating: '4.5', bogus: 'forty' }, max: { price: 50 } });
  assert.equal(c.min.rating, 4.5);
  assert.equal(c.max.price, 50);
  assert.ok(!('bogus' in c.min), 'non-numeric thresholds are dropped');
});

test('normalizeRank picks first numeric/rating/price field when omitted', () => {
  const { normalizeRank } = __findBestInternals;
  const r = normalizeRank(undefined, {
    title: { kind: 'text' },
    rating: { kind: 'rating' },
    reviewCount: { kind: 'number' }
  });
  assert.equal(r.by, 'rating');
  assert.equal(r.order, 'desc');
});

test('normalizeRank respects an explicit { by: null } (no ranking)', () => {
  const { normalizeRank } = __findBestInternals;
  // Without an explicit override, the auto-default would pick `rating`;
  // passing `by: null` means the caller wants the LLM's order preserved.
  const r = normalizeRank({ by: null, order: 'asc' }, {
    rating: { kind: 'rating' }
  });
  assert.equal(r.by, null);
  assert.equal(r.order, 'asc');
});
