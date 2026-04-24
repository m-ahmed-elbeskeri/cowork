(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  } else {
    root.CoworkEditRegenerate = api;
  }
}(typeof self !== 'undefined' ? self : typeof globalThis !== 'undefined' ? globalThis : this, function () {
  // Given a transcript + the message index the user wants to edit, derive the
  // fork target (the entry index to branch from) and the fresh user text.
  //
  // Rules:
  //   - messageIndex must point at a user turn. If not, return null.
  //   - If it's the first user turn (no prior assistant reply), fork target is -1
  //     (meaning "start a brand new session in the same workspace").
  //   - Otherwise, fork at the previous message so the branch is rooted at the
  //     last assistant reply before the edit.
  function planEditRegenerate(transcript, messageIndex, newText) {
    if (!Array.isArray(transcript)) return null;
    const target = transcript[messageIndex];
    if (!target) return null;
    const role = String(target.role || '').toLowerCase();
    if (!role.includes('user')) return null;

    const text = String(newText == null ? '' : newText).trim();
    if (!text) return null;

    return {
      forkAtIndex: messageIndex > 0 ? messageIndex - 1 : -1,
      newUserText: text,
      originalText: extractText(target)
    };
  }

  function extractText(message) {
    if (!message) return '';
    const content = message.content;
    if (typeof content === 'string') return content;
    if (!Array.isArray(content)) return '';
    return content
      .map((block) => {
        if (!block) return '';
        if (typeof block === 'string') return block;
        if (block.type === 'text' && typeof block.text === 'string') return block.text;
        return '';
      })
      .filter(Boolean)
      .join('\n');
  }

  return {
    planEditRegenerate,
    extractText
  };
}));
