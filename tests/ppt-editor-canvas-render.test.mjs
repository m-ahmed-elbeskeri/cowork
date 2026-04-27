import test from 'node:test';
import assert from 'node:assert/strict';
import { renderSlideToSvg } from '../renderer/features/ppt-editor/canvas.js';

const deck = { layout: '16x9' };

test('renders an empty slide with white background', () => {
  const svg = renderSlideToSvg({ slideId: '256', elements: [] }, deck);
  assert.match(svg, /^<svg[^>]+>/);
  assert.match(svg, /<rect[^>]+data-role="bg"/);
  assert.match(svg, /<\/svg>$/);
});

test('renders a text element', () => {
  const view = {
    slideId: '256',
    elements: [{
      id: 'e1', type: 'text', x: 100000, y: 200000, w: 4000000, h: 1000000,
      text: { paragraphs: [{ runs: [{ text: 'Hello world', bold: true, color: '#ff0000' }] }] }
    }]
  };
  const svg = renderSlideToSvg(view, deck);
  assert.match(svg, /Hello world/);
  assert.match(svg, /font-weight="700"/);
  assert.match(svg, /fill="#ff0000"/);
  assert.match(svg, /data-element-id="e1"/);
});

test('renders a shape element', () => {
  const view = {
    slideId: '256',
    elements: [{
      id: 'r1', type: 'shape', x: 0, y: 0, w: 1000000, h: 1000000,
      shape: { kind: 'oval', fill: '#4472c4' }
    }]
  };
  const svg = renderSlideToSvg(view, deck);
  assert.match(svg, /<ellipse/);
  assert.match(svg, /fill="#4472c4"/);
});

test('renders an image placeholder', () => {
  const view = {
    slideId: '256',
    elements: [{
      id: 'i1', type: 'image', x: 0, y: 0, w: 1000000, h: 1000000,
      image: { mediaPart: 'ppt/media/img.png', alt: 'Logo' }
    }]
  };
  const svg = renderSlideToSvg(view, deck);
  assert.match(svg, /Logo/);
  assert.match(svg, /data-element-type="image"/);
});

test('renders a table grid', () => {
  const view = {
    slideId: '256',
    elements: [{
      id: 't1', type: 'table', x: 0, y: 0, w: 4000000, h: 2000000,
      table: { rows: 3, cols: 2, cells: [
        [{ text: 'A' }, { text: 'B' }],
        [{ text: '1' }, { text: '2' }],
        [{ text: '3' }, { text: '4' }]
      ] }
    }]
  };
  const svg = renderSlideToSvg(view, deck);
  assert.match(svg, /<line/);
  assert.match(svg, />A</);
  assert.match(svg, />4</);
});

test('renders a chart placeholder when there is no series data', () => {
  const view = {
    slideId: '256',
    elements: [{
      id: 'c1', type: 'chart', x: 0, y: 0, w: 4000000, h: 2000000,
      chart: { kind: 'bar', categories: [], series: [] }
    }]
  };
  const svg = renderSlideToSvg(view, deck);
  assert.match(svg, /chart/);
  // Axes are drawn with #9ca3af; the value-zero baseline is on the bottom.
  assert.match(svg, /<line[^>]+stroke="#9ca3af"/);
});

test('renders bar-chart series as filled bars when series data is present', () => {
  const view = {
    slideId: '256',
    elements: [{
      id: 'c2', type: 'chart', x: 0, y: 0, w: 4000000, h: 2000000,
      chart: {
        kind: 'bar',
        categories: ['Q1', 'Q2', 'Q3'],
        series: [{ name: 'Sales', values: [3, 5, 4] }]
      }
    }]
  };
  const svg = renderSlideToSvg(view, deck);
  // First palette colour is the host accent (#bf7743). Three bars present.
  const matches = svg.match(/fill="#bf7743"/g) || [];
  assert.equal(matches.length, 3);
});

test('selection frame and eight named anchor handles appear when selected', () => {
  const view = {
    slideId: '256',
    elements: [{
      id: 'e1', type: 'text', x: 100, y: 100, w: 200, h: 100,
      text: { paragraphs: [{ runs: [{ text: 'sel' }] }] }
    }]
  };
  const svg = renderSlideToSvg(view, deck, { selectedElementId: 'e1' });
  assert.match(svg, /class="ppt-selection-frame"/);
  // Each direction must be present so the drag layer can hit-test by name.
  for (const dir of ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w']) {
    assert.match(svg, new RegExp(`data-handle="${dir}"`));
  }
});

test('inline-editing element hides its rendered text so the textarea overlay can show', () => {
  const view = {
    slideId: '256',
    elements: [{
      id: 'e1', type: 'text', x: 100, y: 100, w: 200, h: 100,
      text: { paragraphs: [{ runs: [{ text: 'will hide' }] }] }
    }]
  };
  const svg = renderSlideToSvg(view, deck, { selectedElementId: 'e1', editingElementId: 'e1' });
  assert.ok(!/will hide/.test(svg));
  assert.match(svg, /data-editing="true"/);
});

test('paragraph alignment maps to text-anchor', () => {
  // EMU coordinates: 6_000_000 EMU ≈ 630 px, plenty wide to keep the runs
  // on a single line so we can pattern-match the rendered tspans.
  const view = {
    slideId: '256',
    elements: [{
      id: 'e1', type: 'text', x: 100000, y: 100000, w: 6000000, h: 2000000,
      text: { paragraphs: [
        { align: 'center', runs: [{ text: 'centered' }] },
        { align: 'right', runs: [{ text: 'rightside' }] }
      ] }
    }]
  };
  const svg = renderSlideToSvg(view, deck);
  assert.match(svg, /text-anchor="middle"[^>]*>.*<tspan[^>]*>centered/);
  assert.match(svg, /text-anchor="end"[^>]*>.*<tspan[^>]*>rightside/);
});

test('bullet markers render alongside the paragraph text', () => {
  const view = {
    slideId: '256',
    elements: [{
      id: 'e1', type: 'text', x: 0, y: 0, w: 6000000, h: 2000000,
      text: { paragraphs: [
        { bullet: 'disc', runs: [{ text: 'first' }] },
        { bullet: 'numeric', runs: [{ text: 'second' }] }
      ] }
    }]
  };
  const svg = renderSlideToSvg(view, deck);
  assert.match(svg, /class="ppt-bullet"/);
  assert.match(svg, />•</);
  assert.match(svg, />1\.</);
});

test('escapes HTML in text content', () => {
  const view = {
    slideId: '256',
    elements: [{
      id: 'e1', type: 'text', x: 0, y: 0, w: 1000, h: 100,
      text: { paragraphs: [{ runs: [{ text: '<script>alert(1)</script>' }] }] }
    }]
  };
  const svg = renderSlideToSvg(view, deck);
  assert.ok(!svg.includes('<script>'));
  assert.match(svg, /&lt;script&gt;/);
});

test('uses 16x9 dims for unknown layout', () => {
  const svg = renderSlideToSvg({ slideId: '1', elements: [] }, { layout: 'huh' });
  assert.match(svg, /viewBox="0 0 \d+\s\d+"/);
});
