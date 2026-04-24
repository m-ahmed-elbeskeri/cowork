import { completeSimple } from '@mariozechner/pi-ai';

export const SUGGESTIONS_SYSTEM_PROMPT =
  'You propose up to three crisp follow-up prompts a user might send next in a chat. ' +
  'Each must be 2 to 10 words, imperative or interrogative, directly actionable from the last assistant turn. ' +
  'Output ONLY a JSON array of strings, e.g. ["Explore edge cases","Write tests","Refactor for clarity"]. ' +
  'No prose, no numbering, no trailing commentary.';

const SUGGESTION_MAX_CHARS = 80;
const SUGGESTION_SOURCE_MAX_CHARS = 2600;
const MAX_SUGGESTIONS = 3;

export function messagesToSuggestionSource(messages, maxChars = SUGGESTION_SOURCE_MAX_CHARS) {
  // Prefer the last user and assistant messages to keep the prompt focused.
  const relevant = [];
  for (let i = (messages || []).length - 1; i >= 0 && relevant.length < 4; i -= 1) {
    const message = messages[i];
    if (!message) continue;
    if (message.role !== 'user' && message.role !== 'assistant') continue;
    const text = extractText(message);
    if (!text) continue;
    relevant.unshift(`${message.role === 'user' ? 'User' : 'Assistant'}: ${text}`);
  }
  const joined = relevant.join('\n\n');
  return joined.length > maxChars ? `${joined.slice(0, maxChars - 1)}…` : joined;
}

function extractText(message) {
  const content = message?.content;
  if (typeof content === 'string') return content.trim();
  if (!Array.isArray(content)) return '';
  return content
    .map((block) => (block && block.type === 'text' && typeof block.text === 'string' ? block.text : ''))
    .filter(Boolean)
    .join(' ')
    .trim();
}

export function parseSuggestions(raw) {
  if (!raw) return [];
  const text = String(raw).trim();

  const arr = tryParseJsonArray(text) ?? fallbackExtract(text);
  return normalizeList(arr);
}

function tryParseJsonArray(text) {
  // Accept either a bare JSON array or the first array-looking span inside the text.
  const candidates = [];
  try {
    const parsed = JSON.parse(text);
    if (Array.isArray(parsed)) candidates.push(parsed);
  } catch {
    // fall through to regex scan
  }

  const firstBracket = text.indexOf('[');
  const lastBracket = text.lastIndexOf(']');
  if (firstBracket !== -1 && lastBracket > firstBracket) {
    try {
      const parsed = JSON.parse(text.slice(firstBracket, lastBracket + 1));
      if (Array.isArray(parsed)) candidates.push(parsed);
    } catch {
      // ignore
    }
  }

  if (!candidates.length) return null;
  return candidates[0].map((item) => (typeof item === 'string' ? item : String(item?.text ?? item ?? '')));
}

function fallbackExtract(text) {
  return text
    .split(/\r?\n|;/)
    .map((line) => line.replace(/^\s*[-*•\d+.)\s]*/, '').trim())
    .filter(Boolean);
}

function normalizeList(list) {
  if (!Array.isArray(list)) return [];
  const seen = new Set();
  const out = [];
  for (const raw of list) {
    const candidate = normalizeSuggestion(raw);
    if (!candidate) continue;
    const key = candidate.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(candidate);
    if (out.length >= MAX_SUGGESTIONS) break;
  }
  return out;
}

function normalizeSuggestion(raw) {
  if (raw == null) return '';
  let text = String(raw).split(/\r?\n/)[0].trim();
  text = text.replace(/^["'`“”‘’\s]+|["'`“”‘’\s]+$/g, '');
  text = text.replace(/\s+/g, ' ');
  if (!text) return '';
  if (text.length > SUGGESTION_MAX_CHARS) {
    text = `${text.slice(0, SUGGESTION_MAX_CHARS - 1).trimEnd()}…`;
  }
  return text;
}

export function hasEnoughForSuggestions(messages) {
  if (!Array.isArray(messages) || messages.length === 0) return false;
  const lastAssistant = [...messages].reverse().find((m) => m?.role === 'assistant');
  if (!lastAssistant) return false;
  return Boolean(extractText(lastAssistant));
}

export function buildSuggestionContext(messages) {
  const source = messagesToSuggestionSource(messages);
  return {
    systemPrompt: SUGGESTIONS_SYSTEM_PROMPT,
    messages: [
      {
        role: 'user',
        content: `Recent conversation:\n${source}\n\nReturn 3 short follow-up prompts as a JSON array of strings.`,
        timestamp: Date.now()
      }
    ]
  };
}

export async function generateSuggestions({ model, messages, complete = completeSimple }) {
  if (!model) throw new Error('A model is required to generate suggestions.');
  if (!hasEnoughForSuggestions(messages)) return [];
  const context = buildSuggestionContext(messages);
  const assistant = await complete(model, context, { reasoning: 'off' });
  const text = assistantText(assistant);
  return parseSuggestions(text);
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
