(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  } else {
    root.CoworkMarkdown = api;
  }
}(typeof self !== 'undefined' ? self : typeof globalThis !== 'undefined' ? globalThis : this, function () {
  function escapeForMarkdown(text) {
    // Markdown is resilient — we only escape the minimal set that would otherwise
    // accidentally form a heading or horizontal rule in a quoted user turn.
    return String(text == null ? '' : text).replace(/^(#{1,6}\s)/gm, '\\$1');
  }

  function extractText(message) {
    const content = message?.content;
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

  function extractThinking(message) {
    const content = message?.content;
    if (!Array.isArray(content)) return '';
    return content
      .map((block) => {
        if (!block) return '';
        if (block.type === 'thinking' && typeof block.thinking === 'string') return block.thinking;
        if (typeof block.thinking === 'string') return block.thinking;
        return '';
      })
      .filter(Boolean)
      .join('\n\n');
  }

  function extractToolCalls(message) {
    const content = message?.content;
    if (!Array.isArray(content)) return [];
    return content
      .filter((block) => block && (block.type === 'toolCall' || block.type === 'tool_call' || block.name || block.toolName))
      .map((block) => ({
        name: block.name || block.toolName || 'tool',
        input: block.input || block.arguments || block.result || null
      }));
  }

  function stringify(value) {
    if (value == null) return '';
    if (typeof value === 'string') return value;
    try {
      return JSON.stringify(value, null, 2);
    } catch {
      return String(value);
    }
  }

  function inferRole(message) {
    const raw = String(message?.role || '').toLowerCase();
    if (raw.includes('user')) return 'user';
    if (raw.includes('assistant')) return 'assistant';
    if (raw.includes('tool')) return 'tool';
    if (raw.includes('system')) return 'system';
    return raw || 'message';
  }

  function headingForRole(role) {
    if (role === 'user') return 'User';
    if (role === 'assistant') return 'Assistant';
    if (role === 'tool') return 'Tool';
    if (role === 'system') return 'System';
    return role.charAt(0).toUpperCase() + role.slice(1);
  }

  function formatToolResult(message) {
    const name = message.toolName || 'tool';
    const content = message.content;
    let body = '';
    if (typeof content === 'string') body = content;
    else if (Array.isArray(content)) {
      body = content
        .map((block) => {
          if (!block) return '';
          if (typeof block === 'string') return block;
          if (block.type === 'text' && typeof block.text === 'string') return block.text;
          if (block.type === 'image') return '*[image result]*';
          return '';
        })
        .filter(Boolean)
        .join('\n');
    } else body = stringify(content);
    return { name, body: body.trim(), isError: Boolean(message.isError) };
  }

  function renderMessage(message, { includeThinking = false, includeTools = true } = {}) {
    const role = inferRole(message);

    if (role === 'tool') {
      const parsed = formatToolResult(message);
      const header = `### Tool result — \`${parsed.name}\`${parsed.isError ? ' _(error)_' : ''}`;
      const body = parsed.body ? codeBlock(parsed.body) : '_(no output)_';
      return `${header}\n\n${body}`;
    }

    const heading = `## ${headingForRole(role)}`;
    const pieces = [];

    if (includeThinking && role === 'assistant') {
      const thinking = extractThinking(message);
      if (thinking) {
        pieces.push('<details><summary>Reasoning</summary>\n\n' + codeBlock(thinking, '') + '\n\n</details>');
      }
    }

    const text = extractText(message);
    if (text) pieces.push(escapeForMarkdown(text.trim()));

    if (includeTools) {
      const tools = extractToolCalls(message);
      for (const call of tools) {
        const name = `\`${call.name}\``;
        const input = call.input != null ? codeBlock(stringify(call.input), 'json') : '';
        pieces.push(`**Tool call:** ${name}${input ? `\n\n${input}` : ''}`);
      }
    }

    if (!pieces.length) pieces.push('_(empty message)_');

    return `${heading}\n\n${pieces.join('\n\n')}`;
  }

  function codeBlock(body, lang = '') {
    return '```' + lang + '\n' + String(body == null ? '' : body) + '\n```';
  }

  function transcriptToMarkdown(transcript, { title, workspaceTitle, model, generatedAt, includeThinking = false, includeTools = true } = {}) {
    const lines = [];
    const displayTitle = (title && title.trim()) || 'Conversation';
    lines.push(`# ${escapeForMarkdown(displayTitle)}`);

    const metaLines = [];
    if (workspaceTitle) metaLines.push(`- **Workspace:** ${workspaceTitle}`);
    if (model) metaLines.push(`- **Model:** ${model}`);
    if (generatedAt) metaLines.push(`- **Exported:** ${generatedAt}`);
    if (metaLines.length) lines.push(metaLines.join('\n'));

    lines.push('---');

    const messages = Array.isArray(transcript) ? transcript : transcript?.messages || [];
    for (const message of messages) {
      lines.push(renderMessage(message, { includeThinking, includeTools }));
    }

    return lines.join('\n\n').replace(/\n{3,}/g, '\n\n').trim() + '\n';
  }

  function slugForFilename(title) {
    const fallback = 'conversation';
    const base = String(title || '').toLowerCase()
      .replace(/[^a-z0-9\-_\s]/g, '')
      .trim()
      .replace(/\s+/g, '-')
      .slice(0, 40);
    return base || fallback;
  }

  return {
    transcriptToMarkdown,
    renderMessage,
    slugForFilename,
    extractText,
    extractThinking,
    extractToolCalls
  };
}));
