// Inline artifact-card preprocessor for the chat rendering pipeline.
// Replaces <artifact>…</artifact> tag spans in the assistant text with a
// compact DOM card BEFORE marked/DOMPurify run. Users see a clickable
// summary in the message stream; clicking opens the panel to that artifact.

import { parseArtifactMarkers } from './artifacts.js';
import { escapeHtml } from '../../lib/format.js';

const PREVIEW_LINES = 6;

function escapeAttr(value) {
  return escapeHtml(String(value == null ? '' : value));
}

function previewSnippet(body) {
  const src = String(body || '').replace(/\r\n/g, '\n').trimStart();
  if (!src) return '';
  const lines = src.split('\n');
  const head = lines.slice(0, PREVIEW_LINES).join('\n');
  const remaining = Math.max(0, lines.length - PREVIEW_LINES);
  const note = remaining
    ? `\n<span class="artifact-card-preview-more">… +${remaining} more line${remaining === 1 ? '' : 's'}</span>`
    : '';
  return escapeHtml(head) + note;
}

function kindMeta(marker) {
  const lang = (marker.lang || marker.kind || '').toLowerCase();
  const kind = String(marker.kind || '').toLowerCase();
  if (kind === 'react')      return { label: 'React',     sub: lang || 'jsx' };
  if (kind === 'html')       return { label: 'HTML',      sub: 'markup' };
  if (kind === 'svg')        return { label: 'SVG',       sub: 'vector' };
  if (kind === 'mermaid')    return { label: 'Diagram',   sub: 'mermaid' };
  if (kind === 'javascript') return { label: 'JavaScript',sub: lang || 'js' };
  if (kind === 'python')     return { label: 'Python',    sub: lang || 'py' };
  if (kind === 'csv')        return { label: 'Table',     sub: 'csv' };
  return { label: marker.kind || 'Artifact', sub: lang || '' };
}

function cardHtml(marker, index) {
  const { label, sub } = kindMeta(marker);
  const idx = Number.isFinite(index) ? index + 1 : 1;
  const title = marker.title || (`${label} ${idx}`);
  return [
    '<div class="artifact-card" data-artifact-id="', escapeAttr(marker.id),
    '" data-artifact-kind="', escapeAttr(marker.kind), '" role="button" tabindex="0" ',
    'aria-label="Open artifact ', escapeAttr(title), ' in panel">',
      '<div class="artifact-card-head">',
        '<span class="artifact-card-dot artifact-chip-dot artifact-chip-dot-', escapeAttr(marker.kind), '"></span>',
        '<span class="artifact-card-title">', escapeHtml(title), '</span>',
        '<span class="artifact-card-type">', escapeHtml(label),
          sub ? ' · <span class="artifact-card-type-sub">' + escapeHtml(sub) + '</span>' : '',
        '</span>',
        '<span class="artifact-card-spacer"></span>',
        '<span class="artifact-card-cta">Open in panel →</span>',
      '</div>',
      (marker.body && marker.body.length
        ? '<pre class="artifact-card-preview"><code>' + previewSnippet(marker.body) + '</code></pre>'
        : ''),
    '</div>'
  ].join('');
}

// Replaces every <artifact>…</artifact> span in `text` with a card HTML
// placeholder. Returns the transformed text (still markdown, except where the
// cards now sit as HTML blocks). The transform:
//   · leaves content outside tags untouched (markdown intact)
//   · ensures cards sit on their own line so marked treats them as HTML blocks
//   · if a marker is malformed (unrecognised type, no id), leaves it in place
//     so the user at least sees the raw text rather than a silently-dropped
//     fragment.
export function preprocessArtifactMarkers(text) {
  const src = String(text == null ? '' : text);
  if (!src) return src;
  const markers = parseArtifactMarkers(src);
  if (!markers.length) return src;

  const parts = [];
  let cursor = 0;
  for (let i = 0; i < markers.length; i += 1) {
    const m = markers[i];
    if (m.start > cursor) parts.push(src.slice(cursor, m.start));
    const card = cardHtml(m, i);
    // Force the card to land on its own line(s) so marked recognises it as a
    // raw HTML block rather than inline HTML inside a paragraph.
    const needsLeadNl = parts.length && !/\n\n$/.test(parts[parts.length - 1]);
    const needsTrailNl = m.end < src.length && src[m.end] !== '\n';
    parts.push((needsLeadNl ? '\n\n' : '') + card + (needsTrailNl ? '\n\n' : '\n'));
    cursor = m.end;
  }
  if (cursor < src.length) parts.push(src.slice(cursor));
  return parts.join('');
}

export default { preprocessArtifactMarkers };
