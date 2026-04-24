(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  } else {
    root.CoworkFuzzy = api;
  }
}(typeof self !== 'undefined' ? self : typeof globalThis !== 'undefined' ? globalThis : this, function () {
  function normalize(value) {
    return String(value == null ? '' : value).toLowerCase();
  }

  // Subsequence match with per-character scoring. Higher scores for:
  // - matches at word boundaries
  // - consecutive matches
  // - earlier matches in the string
  // Returns { score, indices } or null if no match. Empty query returns score 0.
  function fuzzyMatch(query, target) {
    const q = normalize(query);
    const t = normalize(target);
    if (!q) return { score: 0, indices: [] };
    if (!t) return null;

    const indices = [];
    let score = 0;
    let prevIdx = -2;
    let qi = 0;
    for (let ti = 0; ti < t.length && qi < q.length; ti += 1) {
      if (t[ti] !== q[qi]) continue;
      indices.push(ti);
      let bonus = 1;
      if (ti === 0) bonus += 6;
      else {
        const prevChar = t[ti - 1];
        if (prevChar === ' ' || prevChar === '-' || prevChar === '_' || prevChar === '/' || prevChar === '.') {
          bonus += 4;
        }
      }
      if (prevIdx === ti - 1) bonus += 3;
      score += bonus;
      prevIdx = ti;
      qi += 1;
    }

    if (qi < q.length) return null;

    // Penalise longer targets slightly so exact matches win over loose matches.
    score -= Math.max(0, t.length - q.length) * 0.02;
    return { score, indices };
  }

  function rankItems(query, items, getText) {
    const pick = typeof getText === 'function' ? getText : (item) => item?.text || '';
    const scored = [];
    for (const item of items || []) {
      const text = pick(item);
      const match = fuzzyMatch(query, text);
      if (!match) continue;
      scored.push({ item, score: match.score, indices: match.indices });
    }
    scored.sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      return pick(a.item).length - pick(b.item).length;
    });
    return scored;
  }

  function highlightHtml(text, indices, escape) {
    const esc = typeof escape === 'function' ? escape : defaultEscape;
    if (!indices || !indices.length) return esc(text);
    const chars = String(text).split('');
    const marks = new Set(indices);
    let out = '';
    for (let i = 0; i < chars.length; i += 1) {
      const ch = esc(chars[i]);
      out += marks.has(i) ? `<mark>${ch}</mark>` : ch;
    }
    return out;
  }

  function defaultEscape(value) {
    return String(value == null ? '' : value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  return { fuzzyMatch, rankItems, highlightHtml };
}));
