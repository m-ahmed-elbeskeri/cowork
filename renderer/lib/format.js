// Generic formatters / small pure helpers. Zero DOM, zero state — safe to
// import from anywhere (including unit tests).

export function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function humanizeToken(value) {
  return String(value || '')
    .replace(/[_-]+/g, ' ')
    .replace(/\b\w/g, (letter) => letter.toUpperCase());
}

export function humanizeQueueMode(value) {
  return value === 'followUp' ? 'Follow-up' : 'Steer';
}

export function truncate(value, max) {
  const text = String(value ?? '');
  return text.length > max ? `${text.slice(0, max - 3)}...` : text;
}

export function stringifyForDisplay(value) {
  if (typeof value === 'string') return value;
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
}

export function titleFromPrompt(prompt) {
  const title = String(prompt ?? '').replace(/\s+/g, ' ').trim().slice(0, 56);
  return title || 'New chat';
}

export function shortPath(path) {
  const parts = String(path || '').split(/[\\/]/).filter(Boolean);
  return parts.slice(-2).join('/');
}

export function stripProtocol(url) {
  return String(url || '').replace(/^https?:\/\//i, '');
}

export function deriveRemoteLabel(url) {
  try {
    const parsed = new URL(url);
    return parsed.hostname === 'localhost' ? 'Localhost' : parsed.hostname;
  } catch {
    return stripProtocol(url);
  }
}

export function formatRelativeTime(value, now = Date.now()) {
  const date = value ? new Date(value) : null;
  if (!date || Number.isNaN(date.getTime())) return 'just now';

  const deltaMs = now - date.getTime();
  const seconds = Math.max(1, Math.round(deltaMs / 1000));
  const minutes = Math.round(seconds / 60);
  const hours = Math.round(minutes / 60);
  const days = Math.round(hours / 24);

  if (seconds < 60) return 'just now';
  if (minutes < 60) return `${minutes}m ago`;
  if (hours < 24) return `${hours}h ago`;
  if (days < 7) return `${days}d ago`;

  return new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' }).format(date);
}

export function formatCurrency(value) {
  const amount = Number(value);
  if (!Number.isFinite(amount)) return '--';
  return new Intl.NumberFormat(undefined, {
    style: 'currency',
    currency: 'USD',
    minimumFractionDigits: amount < 0.01 ? 4 : 2,
    maximumFractionDigits: amount < 0.01 ? 4 : 2
  }).format(amount);
}

export function formatNumber(value) {
  const amount = Number(value);
  return Number.isFinite(amount) ? new Intl.NumberFormat().format(amount) : '--';
}

export function formatContextSize(n) {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(n % 1_000_000 === 0 ? 0 : 1)}M`;
  if (n >= 1_000) return `${Math.round(n / 1_000)}K`;
  return String(n);
}

export function delay(ms) {
  return new Promise((resolve) => { window.setTimeout(resolve, ms); });
}
