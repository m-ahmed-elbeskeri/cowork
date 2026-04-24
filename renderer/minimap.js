(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  } else {
    root.CoworkMinimap = api;
  }
}(typeof self !== 'undefined' ? self : typeof globalThis !== 'undefined' ? globalThis : this, function () {
  function inferRole(message) {
    const raw = String(message?.role || '').toLowerCase();
    if (raw.includes('user')) return 'user';
    if (raw.includes('tool')) return 'tool';
    if (raw.includes('system')) return 'system';
    return 'assistant';
  }

  function estimateSize(message) {
    // Rough character count to weight tick height visually — longer messages get bigger ticks.
    const content = message?.content;
    if (typeof content === 'string') return Math.min(1200, content.length);
    if (!Array.isArray(content)) return 0;
    let total = 0;
    for (const block of content) {
      if (!block) continue;
      if (typeof block === 'string') total += block.length;
      else if (typeof block.text === 'string') total += block.text.length;
      else if (typeof block.thinking === 'string') total += block.thinking.length;
      if (total >= 2000) break;
    }
    return Math.min(1200, total);
  }

  function hasThinking(message) {
    const content = message?.content;
    if (!Array.isArray(content)) return false;
    return content.some((block) => {
      if (!block) return false;
      if (block.type === 'thinking') return true;
      if (typeof block.thinking === 'string' && block.thinking.trim()) return true;
      return false;
    });
  }

  function hasToolCall(message) {
    const content = message?.content;
    if (!Array.isArray(content)) return false;
    return content.some((block) => {
      if (!block) return false;
      return block.type === 'toolCall' || block.type === 'tool_call' || block.name || block.toolName;
    });
  }

  // Pure function: transcript → minimap markers.
  function deriveMarkers(transcript) {
    const messages = Array.isArray(transcript) ? transcript : [];
    return messages.map((message, index) => {
      const role = inferRole(message);
      const size = estimateSize(message);
      // Normalise to 1..4 visual weight.
      let weight = 1;
      if (size > 80) weight = 2;
      if (size > 300) weight = 3;
      if (size > 900) weight = 4;
      return {
        index,
        role,
        weight,
        thinking: hasThinking(message),
        toolCall: hasToolCall(message)
      };
    });
  }

  function createMinimap({ container, getTranscript, onJump }) {
    if (!container) throw new Error('createMinimap requires a container element.');

    const el = document.createElement('nav');
    el.className = 'chat-minimap hidden';
    el.setAttribute('aria-label', 'Conversation minimap');
    el.innerHTML = `
      <div class="chat-minimap-track" data-role="minimap-track"></div>
      <div class="chat-minimap-viewport" data-role="minimap-viewport" aria-hidden="true"></div>
    `;
    const track = el.querySelector('[data-role="minimap-track"]');
    const viewport = el.querySelector('[data-role="minimap-viewport"]');
    container.appendChild(el);

    let markers = [];

    function render() {
      markers = deriveMarkers(getTranscript() || []);
      if (markers.length < 4) {
        el.classList.add('hidden');
        track.innerHTML = '';
        return;
      }
      el.classList.remove('hidden');
      track.innerHTML = markers
        .map((m) => `
          <button type="button" class="chat-minimap-tick chat-minimap-tick-${m.role} chat-minimap-weight-${m.weight}${m.thinking ? ' has-thinking' : ''}${m.toolCall ? ' has-tool' : ''}" data-index="${m.index}" aria-label="Jump to message ${m.index + 1}"></button>
        `)
        .join('');
      updateViewport();
    }

    function updateViewport() {
      if (!markers.length) {
        viewport.style.display = 'none';
        return;
      }
      const total = container.scrollHeight - container.clientHeight;
      if (total <= 0) {
        viewport.style.display = 'none';
        return;
      }
      viewport.style.display = 'block';
      const start = container.scrollTop / container.scrollHeight;
      const height = container.clientHeight / container.scrollHeight;
      const trackHeight = track.clientHeight;
      viewport.style.top = `${start * trackHeight}px`;
      viewport.style.height = `${Math.max(12, height * trackHeight)}px`;
    }

    track.addEventListener('click', (event) => {
      const tick = event.target.closest('[data-index]');
      if (!tick) return;
      const index = Number(tick.dataset.index);
      if (!Number.isInteger(index)) return;
      if (typeof onJump === 'function') onJump(index);
    });

    container.addEventListener('scroll', updateViewport, { passive: true });
    window.addEventListener('resize', updateViewport);

    return {
      render,
      updateViewport,
      destroy: () => {
        el.remove();
        container.removeEventListener('scroll', updateViewport);
        window.removeEventListener('resize', updateViewport);
      },
      element: el
    };
  }

  return {
    deriveMarkers,
    createMinimap
  };
}));
