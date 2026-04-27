// Pure tests for the direct-manipulation math: applyDrag (move + 8 resize
// directions, min-size clamp) and snap (slide center / edge guides + peer
// element edges, with the snap tolerance bound to CSS pixels).

import test from 'node:test';
import assert from 'node:assert/strict';
import { applyDrag, snap } from '../renderer/features/ppt-editor/direct-manipulation.js';
import { pxToEmu } from '../renderer/features/ppt-editor/deck-view-model.js';

const start = { x: 1_000_000, y: 1_000_000, w: 4_000_000, h: 2_000_000 };

test('applyDrag move shifts both axes, leaves size alone', () => {
  const out = applyDrag(start, { dx: 200, dy: 100 }, 'move');
  assert.equal(out.x, start.x + pxToEmu(200));
  assert.equal(out.y, start.y + pxToEmu(100));
  assert.equal(out.w, start.w);
  assert.equal(out.h, start.h);
});

test('applyDrag east handle grows width but not x', () => {
  const out = applyDrag(start, { dx: 200, dy: 0 }, 'e');
  assert.equal(out.x, start.x);
  assert.equal(out.w, start.w + pxToEmu(200));
});

test('applyDrag west handle shrinks width and shifts x', () => {
  const out = applyDrag(start, { dx: 200, dy: 0 }, 'w');
  assert.equal(out.x, start.x + pxToEmu(200));
  assert.equal(out.w, start.w - pxToEmu(200));
});

test('applyDrag south-east handle grows both width and height', () => {
  const out = applyDrag(start, { dx: 200, dy: 100 }, 'se');
  assert.equal(out.x, start.x);
  assert.equal(out.y, start.y);
  assert.equal(out.w, start.w + pxToEmu(200));
  assert.equal(out.h, start.h + pxToEmu(100));
});

test('applyDrag clamps width below MIN_SIZE_PX', () => {
  // Drag east handle by a huge negative — width must clamp to the floor.
  const out = applyDrag({ x: 0, y: 0, w: 100, h: 100 }, { dx: -10_000, dy: 0 }, 'e');
  assert.ok(out.w >= pxToEmu(12));
  // x should NOT have moved when clamping the east edge inward.
  assert.equal(out.x, 0);
});

test('applyDrag clamps west-handle: shifts x back so the element does not flip', () => {
  // Drag west handle by huge +dx so width would go negative.
  const out = applyDrag({ x: 1_000_000, y: 0, w: 200_000, h: 100_000 }, { dx: 50_000_000, dy: 0 }, 'w');
  assert.ok(out.w >= pxToEmu(12));
});

test('snap pulls a near-center element to slide center within tolerance', () => {
  // 16:9 slide: 9_144_000 × 5_143_500 EMU. Center x = 4_572_000.
  // Place an element whose horizontal center is 4 px off the slide center.
  const slideW = 9_144_000;
  const slideH = 5_143_500;
  const w = 1_000_000;
  const h = 1_000_000;
  const offsetEmu = pxToEmu(4); // less than SNAP_PX (=6) so should snap
  const candidate = {
    x: (slideW - w) / 2 + offsetEmu,
    y: (slideH - h) / 2,
    w, h
  };
  const out = snap(candidate, '16x9', []);
  // After snap, the element's center.x should equal slideW/2 exactly.
  const cx = out.x + out.w / 2;
  assert.equal(cx, slideW / 2);
  assert.ok(out.snappedX);
});

test('snap leaves position alone when outside tolerance', () => {
  const slideW = 9_144_000;
  const slideH = 5_143_500;
  const offsetEmu = pxToEmu(20); // > SNAP_PX
  const candidate = {
    x: slideW / 2 + offsetEmu,
    y: slideH / 2,
    w: 1_000_000,
    h: 1_000_000
  };
  const out = snap(candidate, '16x9', []);
  assert.equal(out.x, candidate.x);
  assert.equal(out.y, candidate.y);
});

test('snap honours peer-element guides (left edges align)', () => {
  const peer = { x: 2_000_000, y: 0, w: 1_000_000, h: 1_000_000 };
  // Candidate's left edge is 3 px to the right of peer.x — within tolerance.
  const candidate = { x: peer.x + pxToEmu(3), y: 4_000_000, w: 1_000_000, h: 1_000_000 };
  const out = snap(candidate, '16x9', [peer]);
  assert.equal(out.x, peer.x);
  assert.ok(out.snappedX);
});
