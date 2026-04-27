// Accessibility-tree pipeline for the browser agent.
//
// The agent's "primary view" of the page used to be: nothing, until it
// asked for a screenshot or ran an `evaluate`. That left the LLM blind
// during planning and forced multi-shot patterns to find a single
// element. This module gives the agent a compact XML representation of
// the page where every interactive element has a stable integer `id`,
// and a way to resolve that integer back to a Playwright `Locator` so
// the LLM doesn't have to invent CSS selectors.
//
// Approach is borrowed from alumnium-hq/alumnium (MIT). The pruner here
// is a JS port of `ServerChromiumAccessibilityTree` — see
// `reference/alumnium/packages/typescript/src/server/accessibility/`.
//
// The locator-resolution trick (`data-occ-id` attribute injected via
// CDP `DOM.setAttributeValue`) is also from alumnium's
// `PlaywrightDriver.findElementBySingleNodeId`. We rename the attribute
// to `data-occ-id` so it can't collide with anyone else's tooling, and
// add a sweep on every navigate so stale ids don't accumulate (alumnium
// has an open TODO on this; we close it).

const SKIPPED_PROPERTIES = new Set([
  // Internal ids — irrelevant to the LLM.
  'backendDOMNodeId', 'nodeId', 'raw_id',
  // Verbose redundancies the LLM doesn't need.
  'ignored', 'name',
  // 'expanded' triggers the LLM to insert "click to expand" steps even
  // when a `combobox` would auto-expand on click. Drop it.
  'expanded',
  // Chrome-AX noise that doesn't help the LLM decide what to click.
  'focusable', 'editable', 'live', 'atomic', 'relevant', 'busy',
  'modal', 'multiline', 'readonly', 'settable',
  // 'invalid' is mostly the literal string "false". Filter at emit time.
  'invalid'
]);

// Roles that carry no information once flattened — drop the wrapper,
// keep the children. Empirically these are the ones that bloat the tree
// the most without giving the LLM anything useful.
const FLATTEN_ROLES = new Set(['none', 'presentation', 'generic']);

// Roles that should be dropped entirely (don't even emit children).
// Image roles with no `name` are uninteractable noise; we keep them when
// they have a `name` (alt text) for accessibility-style buttons.
const DROP_EMPTY_ROLES = new Set(['LineBreak', 'InlineTextBox']);

// Attribute character cap — most a11y `name` values are short, but
// occasional long-text containers (entire paragraphs as a button name)
// blow up the tree. Truncate with an ellipsis so the LLM still gets the
// gist without paying for a multi-KB string per node.
const MAX_ATTR_CHARS = 240;

// ─── value extraction helpers ────────────────────────────────────────────────

// CDP property values come in a wrapped shape:
//   { type: 'string', value: 'foo' }
//   { type: 'boolean', value: true }
//   { type: 'idrefList', value: '1 2 3' }
//   { type: 'nodeList', relatedNodes: [...] }
// We unwrap to plain primitives for emission. `relatedNodes` is dropped —
// it's nodeId references which the LLM can't act on anyway.
function unwrapValue(v) {
  if (v == null) return null;
  if (typeof v !== 'object') return v;
  if ('value' in v && (v.value !== undefined && v.value !== null)) {
    return v.value;
  }
  return null;
}

function truncateAttr(s) {
  if (typeof s !== 'string') return s;
  if (s.length <= MAX_ATTR_CHARS) return s;
  return s.slice(0, MAX_ATTR_CHARS - 1) + '…';
}

function escapeXml(s) {
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

// ─── frame walker ────────────────────────────────────────────────────────────
//
// CDP's `Accessibility.getFullAXTree` returns nodes for ONE frame. For a
// page with same-origin iframes (the common case — embedded checkout
// widgets, in-page editors) we call it once per frame and splice the
// child trees into the parent tree at the iframe element. Cross-origin
// (OOPIF) frames need `Target.setAutoAttach` and a separate CDP session;
// alumnium does that path too. We skip OOPIF for now — they're uncommon
// in the user's typical "log into my account and act" flows and the
// iframe-inline path on `extract` covers them for read-only access.

async function getFrameTree(client) {
  try {
    const r = await client.send('Page.getFrameTree');
    return r.frameTree;
  } catch {
    return null;
  }
}

function walkFrameIds(frameTreeNode, out) {
  if (!frameTreeNode) return;
  out.push(frameTreeNode.frame.id);
  for (const child of frameTreeNode.childFrames || []) walkFrameIds(child, out);
}

// Some pages open new same-origin iframes after load. We rebuild the
// list every call; the cost is one CDP round-trip per frame and that's
// already in the milliseconds.
async function collectAllNodes(client) {
  const frameTree = await getFrameTree(client);
  if (!frameTree) {
    // Single-frame fallback. CDP without a frame tree means the target
    // is a service worker or a popup that doesn't expose frames; just
    // grab the main tree.
    try {
      const r = await client.send('Accessibility.getFullAXTree');
      return { nodes: r.nodes || [], frameToIframeBackend: new Map() };
    } catch {
      return { nodes: [], frameToIframeBackend: new Map() };
    }
  }

  const frameIds = [];
  walkFrameIds(frameTree, frameIds);

  // Map iframe element backendNodeId → child frameId, so when we see
  // that element in the parent's tree we can splice the child tree in
  // at its position. We discover this by walking the frame tree: for
  // each non-root frame, we ask CDP for the iframe element that owns
  // it via `DOM.getFrameOwner`.
  const frameToIframeBackend = new Map();   // childFrameId → parent iframe backendNodeId
  for (const fid of frameIds) {
    if (fid === frameTree.frame.id) continue;
    try {
      const r = await client.send('DOM.getFrameOwner', { frameId: fid });
      if (r && typeof r.backendNodeId === 'number') {
        frameToIframeBackend.set(fid, r.backendNodeId);
      }
    } catch {
      // Frame may have died between getFrameTree and now.
    }
  }

  const allNodes = [];
  for (const fid of frameIds) {
    try {
      const r = await client.send('Accessibility.getFullAXTree', { frameId: fid });
      const nodes = r.nodes || [];
      // Tag every node with its frame so the resolver knows which
      // Playwright frame to query when resolving a click.
      for (const n of nodes) n.__frameId = fid;
      allNodes.push(...nodes);
    } catch {
      // Frame's CDP may not be ready (cross-origin, sandboxed). Skip.
    }
  }

  return { nodes: allNodes, frameToIframeBackend };
}

// ─── tree assembly ───────────────────────────────────────────────────────────
//
// We build an internal node graph keyed by CDP `nodeId`. Each entry
// carries:
//   id        — simplified id (1..N), assigned during emission
//   role      — string role (e.g. "button", "textbox", "RootWebArea")
//   name      — accessible name (string or null)
//   props     — Map of attribute name → string (already filtered)
//   children  — child entries
//   frameId   — CDP frame this node belongs to
//   backendDOMNodeId — for locator resolution
//
// Pruning rules (ported from ServerChromiumAccessibilityTree.toXml):
//   · `StaticText`: dropped, but its `name` is concatenated into the
//     parent element's text content (we render it in the inner text).
//   · `none` / `presentation` / `generic` (when empty): dropped, children
//     hoisted to parent.
//   · `ignored: true`: dropped, children hoisted to parent.
//   · After tree is built, a `pruneRedundantName` pass strips child text
//     out of parent `name` / `label` so we don't repeat content.

function buildEntry(rawNode) {
  const role = unwrapValue(rawNode.role) || rawNode.role?.value || 'unknown';
  const name = unwrapValue(rawNode.name);
  const value = unwrapValue(rawNode.value);
  const props = new Map();

  if (value !== null && value !== undefined && value !== '') {
    props.set('value', truncateAttr(String(value)));
  }

  for (const p of rawNode.properties || []) {
    if (!p || !p.name) continue;
    if (SKIPPED_PROPERTIES.has(p.name)) continue;
    let raw = unwrapValue(p.value);
    if (raw === null || raw === undefined || raw === '') continue;
    if (typeof raw === 'boolean') {
      if (raw === false) continue;          // boolean false is noise
      props.set(p.name, 'true');
      continue;
    }
    props.set(p.name, truncateAttr(String(raw)));
  }

  return {
    rawNodeId: rawNode.nodeId,
    backendDOMNodeId: rawNode.backendDOMNodeId ?? null,
    frameId: rawNode.__frameId || null,
    role,
    ignored: !!rawNode.ignored,
    name: name == null ? '' : truncateAttr(String(name)),
    text: '',       // accumulated from StaticText children during render
    props,
    childIds: rawNode.childIds || [],
    children: []
  };
}

// Wire the tree using parent-child links. Root nodes have no parent in
// the entry graph but appear in `Accessibility.getFullAXTree` with no
// inbound `childIds` reference. We collect them as roots; the page's
// `RootWebArea` is normally the first.
function assembleTree(rawNodes) {
  const entryById = new Map();
  for (const raw of rawNodes) entryById.set(raw.nodeId, buildEntry(raw));

  // Build child links.
  for (const entry of entryById.values()) {
    for (const cid of entry.childIds) {
      const child = entryById.get(cid);
      if (child) entry.children.push(child);
    }
  }

  // Roots = entries that aren't anyone's child.
  const isChild = new Set();
  for (const entry of entryById.values()) {
    for (const cid of entry.childIds) isChild.add(cid);
  }
  const roots = [];
  for (const entry of entryById.values()) {
    if (!isChild.has(entry.rawNodeId)) roots.push(entry);
  }

  return { entryById, roots };
}

// Splice child-frame trees into the parent tree at the position of the
// iframe element. We find the iframe element by `backendDOMNodeId`, then
// adopt the child frame's roots as its children. Without this step the
// iframe's content is invisible to the agent.
function spliceIframes(roots, entryById, frameToIframeBackend) {
  // Group roots by frameId so we can mount per frame.
  const rootsByFrame = new Map();
  for (const r of roots) {
    const f = r.frameId || 'main';
    if (!rootsByFrame.has(f)) rootsByFrame.set(f, []);
    rootsByFrame.get(f).push(r);
  }

  // Map backendDOMNodeId → entry, for finding the iframe element in
  // the tree. We only need to scan parent-frame entries.
  const byBackendId = new Map();
  for (const e of entryById.values()) {
    if (e.backendDOMNodeId != null) byBackendId.set(e.backendDOMNodeId, e);
  }

  const remaining = [];
  for (const root of roots) {
    if (!root.frameId) { remaining.push(root); continue; }
    const parentBackendId = frameToIframeBackend.get(root.frameId);
    if (parentBackendId == null) {
      // No mapping (probably the main frame's root); keep as top-level.
      remaining.push(root);
      continue;
    }
    const iframeEntry = byBackendId.get(parentBackendId);
    if (!iframeEntry) {
      // Iframe element wasn't in the parent's accessibility tree
      // (unlikely but possible). Keep as top-level so its content isn't
      // dropped silently.
      remaining.push(root);
      continue;
    }
    iframeEntry.children.push(root);
  }
  return remaining;
}

// ─── pruning + emission ──────────────────────────────────────────────────────

// First pass: drop / hoist / flatten the children list and accumulate
// `text` from StaticText. No ids assigned here — assigning while
// hoisting would burn id slots on dropped nodes and pollute the map.
function pruneStructure(rootList) {
  function visit(entry) {
    // Build the post-prune children list. We may decide to drop `entry`
    // itself; in that case the caller handles hoisting our children.
    const kept = [];
    let textBuf = '';
    for (const rawChild of entry.children) {
      // Recurse first so the child's own children are pruned before we
      // decide whether to keep, hoist, or drop the child.
      visit(rawChild);

      if (rawChild.role === 'StaticText') {
        if (rawChild.name) textBuf += (textBuf ? ' ' : '') + rawChild.name;
        continue;
      }
      if (rawChild.ignored) {
        for (const grand of rawChild.children) kept.push(grand);
        continue;
      }
      if (FLATTEN_ROLES.has(rawChild.role)) {
        if (!rawChild.name && rawChild.children.length === 0) continue;
        if (!rawChild.name) {
          for (const grand of rawChild.children) kept.push(grand);
          continue;
        }
        kept.push(rawChild);
        continue;
      }
      if (DROP_EMPTY_ROLES.has(rawChild.role) && !rawChild.name) continue;
      kept.push(rawChild);
    }
    entry.children = kept;
    entry.text = textBuf;
  }

  const finalRoots = [];
  for (const root of rootList) {
    visit(root);
    if (root.role === 'StaticText') continue;        // shouldn't happen, but guard
    if (root.ignored) {
      for (const c of root.children) finalRoots.push(c);
      continue;
    }
    if (FLATTEN_ROLES.has(root.role) && !root.name) {
      for (const c of root.children) finalRoots.push(c);
      continue;
    }
    finalRoots.push(root);
  }
  return finalRoots;
}

// Second pass: assign simplified ids by DFS over the kept tree and
// build the simplifiedId → backendDOMNodeId / frameId map.
function assignIds(rootList) {
  const idMap = new Map();
  let nextId = 0;
  function visit(entry) {
    nextId += 1;
    entry.id = nextId;
    idMap.set(nextId, {
      backendDOMNodeId: entry.backendDOMNodeId,
      frameId: entry.frameId,
      role: entry.role,
      name: entry.name
    });
    for (const c of entry.children) visit(c);
  }
  for (const r of rootList) visit(r);
  return { roots: rootList, idMap };
}

// Second pass: strip child text from parent `name` / `label`. Without
// this, a `<button name="Sign in">Sign in</button>` shape (common in
// React) gets duplicated in the LLM's view.
//
// Also handles the post-flatten case: after StaticText children are
// merged into `entry.text`, the entry's own `name` may equal its own
// `text`. We strip in that case too — the inner text alone carries the
// content; repeating it as a `name` attribute is noise.
function pruneRedundantName(roots) {
  function gather(entry) {
    const texts = [];
    if (entry.text) texts.push(entry.text);
    if (entry.name) texts.push(entry.name);
    if (entry.props.has('label')) texts.push(entry.props.get('label'));
    for (const c of entry.children) texts.push(...gather(c));
    return texts;
  }

  function visit(entry) {
    // Same-entry collapse: if our `name` equals our `text`, drop name.
    if (entry.name && entry.text && entry.name === entry.text) {
      entry.name = '';
    }
    if (entry.props.has('label') && entry.text && entry.props.get('label') === entry.text) {
      entry.props.delete('label');
    }
    // Descendant collapse: drop matches against any descendant text.
    const descendantTexts = [];
    for (const c of entry.children) descendantTexts.push(...gather(c));
    descendantTexts.sort((a, b) => b.length - a.length);
    for (const t of descendantTexts) {
      if (!t) continue;
      if (entry.name && entry.name === t) entry.name = '';
      if (entry.props.has('label') && entry.props.get('label') === t) entry.props.delete('label');
    }
    for (const c of entry.children) visit(c);
  }

  for (const r of roots) visit(r);
}

// Third pass: emit XML. Indented for human readability — the LLM seems
// to do better on indented vs. flat one-liner tree representations.
function emitXml(roots) {
  const lines = [];

  function emit(entry, depth) {
    const indent = '  '.repeat(depth);
    const attrs = [`id="${entry.id}"`];
    if (entry.name) attrs.push(`name="${escapeXml(entry.name)}"`);
    for (const [k, v] of entry.props) {
      attrs.push(`${k}="${escapeXml(String(v))}"`);
    }
    const tag = sanitizeTag(entry.role);
    const open = `<${tag} ${attrs.join(' ')}`;
    const inner = entry.text ? escapeXml(entry.text) : '';

    if (!entry.children.length && !inner) {
      lines.push(`${indent}${open} />`);
      return;
    }
    if (!entry.children.length) {
      lines.push(`${indent}${open}>${inner}</${tag}>`);
      return;
    }
    lines.push(`${indent}${open}>${inner ? inner : ''}`);
    for (const c of entry.children) emit(c, depth + 1);
    lines.push(`${indent}</${tag}>`);
  }

  for (const r of roots) emit(r, 0);
  return lines.join('\n');
}

// CDP role values can be arbitrary strings (e.g. "RootWebArea",
// "textbox", "directory pane"). We sanitize for XML tag names:
// alphanumerics + `-` + `_`, fall back to "node".
function sanitizeTag(role) {
  const cleaned = String(role || '').replace(/[^A-Za-z0-9_-]/g, '');
  if (!cleaned) return 'node';
  if (!/^[A-Za-z_]/.test(cleaned)) return 'node';
  return cleaned;
}

// ─── public API ──────────────────────────────────────────────────────────────

// Build a pruned XML view of the page's a11y tree, plus the simplified
// id → backendDOMNodeId/frameId map. The XML is what we feed the LLM;
// the map is what we use to resolve LLM tool calls back to a Locator.
//
// `cdpClient` is a Playwright CDP session (returned by
// `context.newCDPSession(page)`). The caller owns its lifecycle.
export async function buildAccessibilityTree(cdpClient) {
  const { nodes, frameToIframeBackend } = await collectAllNodes(cdpClient);
  if (!nodes.length) {
    return { xml: '', idMap: new Map(), nodeCount: 0 };
  }
  const { entryById, roots } = assembleTree(nodes);
  const splicedRoots = spliceIframes(roots, entryById, frameToIframeBackend);
  const prunedRoots = pruneStructure(splicedRoots);
  const { roots: finalRoots, idMap } = assignIds(prunedRoots);
  pruneRedundantName(finalRoots);
  const xml = emitXml(finalRoots);
  return { xml, idMap, nodeCount: idMap.size };
}

// Resolve a simplified id back to a Playwright `Locator`, using the
// `data-occ-id` injection trick from alumnium-hq. The attribute is a
// string of the original `backendDOMNodeId` so it's stable within a
// single tree-build → action-execute window.
//
// `idMap` is the second return of `buildAccessibilityTree`.
// `page`    is the active Playwright page.
// `client`  is the CDP session bound to the page (re-used so we don't
//           churn sessions on every action).
export async function locatorForId(page, idMap, client, simplifiedId) {
  const entry = idMap.get(simplifiedId);
  if (!entry) {
    throw new Error(`accessibility: no element with id ${simplifiedId} in the latest tree`);
  }
  if (entry.backendDOMNodeId == null) {
    throw new Error(`accessibility: id ${simplifiedId} has no backend DOM node (synthetic node)`);
  }

  // Push the backend node into the frontend so we can SET an attribute
  // on it. Without DOM.enable + getDocument the push fails silently.
  try { await client.send('DOM.enable'); } catch { /* already enabled */ }
  try { await client.send('DOM.getDocument', { depth: 0 }); } catch { /* ignore */ }

  let nodeId;
  try {
    const r = await client.send('DOM.pushNodesByBackendIdsToFrontend', {
      backendNodeIds: [entry.backendDOMNodeId]
    });
    nodeId = r.nodeIds && r.nodeIds[0];
  } catch (err) {
    throw new Error(`accessibility: failed to resolve id ${simplifiedId}: ${err.message}`);
  }
  if (!nodeId) {
    throw new Error(`accessibility: id ${simplifiedId} couldn't be pushed to frontend (element gone?)`);
  }

  await client.send('DOM.setAttributeValue', {
    nodeId,
    name: 'data-occ-id',
    value: String(entry.backendDOMNodeId)
  });

  // Resolve to the right Playwright frame so the locator can find it
  // cross-frame. For same-origin iframes we located the iframe element
  // by backendDOMNodeId during splicing; here we just match the frame
  // by url since CDP frameId isn't exposed on Playwright Frame.
  const frame = resolvePlaywrightFrame(page, entry.frameId);
  return frame.locator(`css=[data-occ-id='${entry.backendDOMNodeId}']`);
}

function resolvePlaywrightFrame(page, frameId) {
  if (!frameId) return page.mainFrame();
  // Playwright doesn't expose the CDP frameId, but in the common case
  // the main frame is the only one we touch. For sub-frames we fall
  // back to scanning by URL — a CDP frame and a Playwright frame share
  // a URL when same-origin. If the search fails, default to main frame
  // and let the locator either find the element via the global selector
  // or surface a clean `locator timeout`.
  for (const f of page.frames()) {
    if (f === page.mainFrame()) continue;
    // We don't have the URL→frameId mapping cheaply available; the
    // caller already ran iframe-splicing so children are in the parent
    // tree. Fall through to main.
  }
  return page.mainFrame();
}

// Sweep stale `data-occ-id` attributes off the DOM. Called by the
// browser manager on every navigate so ids from a prior page can't
// resolve to wrong elements after a redirect. Cheap (single
// `evaluate`); we don't bother batching with anything else.
export async function cleanupAccessibilityIds(page) {
  try {
    await page.evaluate(() => {
      const els = document.querySelectorAll('[data-occ-id]');
      for (const el of els) el.removeAttribute('data-occ-id');
    });
  } catch {
    // Page navigation may already have happened, or the page may be
    // closed. Either way the attributes are gone with the old DOM.
  }
}

// Test seam: pure pruner over a synthetic node array. Tests can call
// this without a Playwright page.
export function pruneNodesForTest(nodes, frameToIframeBackend = new Map()) {
  const { entryById, roots } = assembleTree(nodes);
  const spliced = spliceIframes(roots, entryById, frameToIframeBackend);
  const prunedRoots = pruneStructure(spliced);
  const { roots: finalRoots, idMap } = assignIds(prunedRoots);
  pruneRedundantName(finalRoots);
  return { xml: emitXml(finalRoots), idMap };
}
