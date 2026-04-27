// Render an entry on the AI activity timeline. Three card variants:
//
//   - tool : a presentation_* tool call by the agent (running / done / failed)
//   - user : a turn the human typed into the command bar
//   - ai   : a free-form text reply from the agent
//   - error: a transport error
//
// All cards have the same outer shape so the horizontal scroll stays tidy.

import { icons } from './icons.js';

export function renderToolCallCard(call) {
  if (!call) return '';
  if (call.kind === 'user') return renderUserCard(call);
  if (call.kind === 'ai') return renderAiCard(call);
  if (call.kind === 'error') return renderErrorCard(call);
  if (call.kind === 'tool') return renderToolCard(call);
  return '';
}

function renderUserCard(c) {
  return [
    `<article class="ppt-tc ppt-tc-user" data-tc-id="${escAttr(c.id)}">`,
    `<header class="ppt-tc-head">${icons.sparkle({ size: 12 })}<span>You</span><time>${shortTime(c.ts)}</time></header>`,
    `<div class="ppt-tc-body">${escHtml(truncate(c.label || '', 240))}</div>`,
    `</article>`
  ].join('');
}

function renderAiCard(c) {
  return [
    `<article class="ppt-tc ppt-tc-ai" data-tc-id="${escAttr(c.id)}">`,
    `<header class="ppt-tc-head"><span>AI</span><time>${shortTime(c.ts)}</time></header>`,
    `<div class="ppt-tc-body">${escHtml(truncate(c.label || '', 320))}</div>`,
    `</article>`
  ].join('');
}

function renderErrorCard(c) {
  return [
    `<article class="ppt-tc ppt-tc-error" data-tc-id="${escAttr(c.id)}">`,
    `<header class="ppt-tc-head"><span>Error</span><time>${shortTime(c.ts)}</time></header>`,
    `<div class="ppt-tc-body">${escHtml(c.label || '')}</div>`,
    `</article>`
  ].join('');
}

function renderToolCard(c) {
  // Render the op name as a humanised label (e.g. presentation_set_text →
  // "Set text"). Show targeted slide if known.
  const opLabel = humanise(c.toolName || c.op || 'op');
  const status = c.status || 'done';
  const statusIcon = status === 'running' ? icons.spinner()
                  : status === 'failed'  ? icons.close({ size: 12 })
                  : icons.check({ size: 12 });
  const target = c.slideIndex != null ? `Slide ${c.slideIndex + 1}` : '';
  return [
    `<article class="ppt-tc ppt-tc-tool ppt-tc-status-${status}" data-tc-id="${escAttr(c.id)}">`,
    `<header class="ppt-tc-head">${statusIcon}<span>${escHtml(opLabel)}</span><time>${shortTime(c.ts)}</time></header>`,
    target ? `<div class="ppt-tc-target">${escHtml(target)}</div>` : '',
    c.detail ? `<div class="ppt-tc-body">${escHtml(truncate(c.detail, 200))}</div>` : '',
    c.canUndo ? `<button type="button" class="ppt-tc-action" data-action="undo-tc">${icons.undo({ size: 12 })}<span>Undo</span></button>` : '',
    `</article>`
  ].join('');
}

// presentation_set_text → "Set text". Strips the namespace prefix and
// converts snake_case to sentence case.
export function humanise(name) {
  if (!name) return '';
  const stripped = String(name).replace(/^presentation_/, '');
  const words = stripped.split('_').filter(Boolean);
  if (!words.length) return stripped;
  const head = words[0][0].toUpperCase() + words[0].slice(1);
  return [head, ...words.slice(1)].join(' ');
}

function shortTime(ts) {
  if (!ts) return '';
  const d = new Date(ts);
  const now = Date.now();
  const diff = now - ts;
  if (diff < 60_000) return 'just now';
  if (diff < 3_600_000) return Math.floor(diff / 60_000) + 'm ago';
  return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

function truncate(s, n) { return s && s.length > n ? s.slice(0, n - 1) + '…' : s; }
function escHtml(s) { return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'); }
function escAttr(s) { return escHtml(s).replace(/"/g, '&quot;'); }
