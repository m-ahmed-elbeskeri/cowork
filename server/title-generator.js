import { completeSimple } from '@mariozechner/pi-ai';

export const TITLE_SYSTEM_PROMPT =
  'You generate concise, specific titles for chat conversations. ' +
  'Output ONLY the title — 3 to 6 words, Title Case, no surrounding quotes, no trailing punctuation. ' +
  'Make it descriptive of the user\'s intent: favour concrete nouns and verbs over filler words.';

const TITLE_MAX_CHARS = 64;
const TITLE_SOURCE_MAX_CHARS = 1800;

export function messagesToTitleSource(messages, maxChars = TITLE_SOURCE_MAX_CHARS) {
  const lines = [];
  for (const message of messages || []) {
    const role = message?.role;
    if (role !== 'user' && role !== 'assistant') continue;
    const text = extractText(message);
    if (!text) continue;
    lines.push(`${role === 'user' ? 'User' : 'Assistant'}: ${text}`);
  }
  const joined = lines.join('\n\n');
  return joined.length > maxChars ? `${joined.slice(0, maxChars - 1)}…` : joined;
}

function extractText(message) {
  const content = message?.content;
  if (typeof content === 'string') return content.trim();
  if (!Array.isArray(content)) return '';
  return content
    .map((block) => {
      if (!block) return '';
      if (typeof block === 'string') return block;
      if (block.type === 'text' && typeof block.text === 'string') return block.text;
      return '';
    })
    .filter(Boolean)
    .join(' ')
    .trim();
}

export function normalizeTitle(raw, { maxChars = TITLE_MAX_CHARS } = {}) {
  if (raw == null) return '';
  let title = String(raw).split(/\r?\n/)[0].trim();
  title = title.replace(/^["'`“”‘’\s]+|["'`“”‘’\s]+$/g, '');
  title = title.replace(/^(title|chat|subject)\s*[:\-–—]\s*/i, '');
  title = title.replace(/\s+/g, ' ');
  title = title.replace(/[.!?,:;]+$/g, '');
  if (!title) return '';
  if (title.length > maxChars) {
    title = `${title.slice(0, maxChars - 1).trimEnd()}…`;
  }
  return title;
}

export function shouldAutoTitle(record) {
  if (!record) return false;
  if (record._autoTitleInFlight) return false;
  if (record._autoTitleDone) return false;
  const title = String(record.title || '').trim().toLowerCase();
  if (!title) return true;
  // Any of the default / trivial titles trigger re-generation.
  if (title === 'new chat' || title === 'new session' || title === 'untitled chat') return true;
  return false;
}

export function hasEnoughTranscript(messages) {
  if (!Array.isArray(messages) || messages.length < 2) return false;
  const hasUser = messages.some((m) => m?.role === 'user' && extractText(m));
  const hasAssistant = messages.some((m) => m?.role === 'assistant' && extractText(m));
  return hasUser && hasAssistant;
}

export function buildTitleContext(messages) {
  const source = messagesToTitleSource(messages);
  return {
    systemPrompt: TITLE_SYSTEM_PROMPT,
    messages: [
      {
        role: 'user',
        content: `Generate a title for this conversation.\n\nConversation:\n${source}\n\nRespond with just the title.`,
        timestamp: Date.now()
      }
    ]
  };
}

export async function generateTitle({ model, messages, complete = completeSimple }) {
  if (!model) throw new Error('A model is required to generate a title.');
  if (!hasEnoughTranscript(messages)) {
    throw new Error('Not enough transcript content for a title yet.');
  }

  const context = buildTitleContext(messages);
  const assistant = await complete(model, context, { reasoning: 'off' });
  const rawText = assistantText(assistant);
  const title = normalizeTitle(rawText);
  if (!title) throw new Error('Model returned an empty title.');
  return title;
}

function assistantText(assistant) {
  if (!assistant) return '';
  if (typeof assistant === 'string') return assistant;
  if (Array.isArray(assistant.content)) {
    return assistant.content
      .filter((block) => block?.type === 'text' && typeof block.text === 'string')
      .map((block) => block.text)
      .join(' ')
      .trim();
  }
  return '';
}
