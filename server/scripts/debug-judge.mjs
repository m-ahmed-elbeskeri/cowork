// One-shot debugger: replay the judge call against the v3-large run
// and dump exactly what Mistral returns. If the assistant message has
// no text content blocks, we see why instead of silently defaulting
// to NOT SUCCESS.
import { readFile } from 'node:fs/promises';
import { config as loadDotenv } from 'dotenv';
import { fileURLToPath } from 'node:url';
import { dirname, resolve, join } from 'node:path';
import { completeSimple, getModel } from '@mariozechner/pi-ai';

const HERE = dirname(fileURLToPath(import.meta.url));
loadDotenv({ path: resolve(HERE, '..', '..', '.env') });

const dir = process.argv[2] || resolve(HERE, '..', '.webvoyager', 'runs', 'v3-large', 'Allrecipes--0');
const run = JSON.parse(await readFile(join(dir, 'run.json'), 'utf8'));

// Same screenshot picking the bench uses: first + last 5.
const { readdir } = await import('node:fs/promises');
const files = (await readdir(join(dir, 'screenshots'))).filter((f) => f.startsWith('step-')).sort();
const picked = files.length <= 6 ? files : [files[0], ...files.slice(-5)];
const shots = await Promise.all(picked.map(async (f) => ({
  name: f,
  base64: (await readFile(join(dir, 'screenshots', f))).toString('base64')
})));

console.log(`Replaying judge call with ${shots.length} screenshots: ${picked.join(', ')}`);
console.log(`Total image bytes (base64): ${shots.reduce((s, x) => s + x.base64.length, 0)}`);

const model = getModel('mistral', 'mistral-large-latest');
const sys = `As an evaluator, return a JSON object: { "reasoning": string, "result": "SUCCESS" | "NOT SUCCESS" }`;
const userText = [
  `TASK: ${run.task.ques}`,
  `WEBSITE: ${run.task.web_name} — ${run.task.web}`,
  '',
  `RESULT RESPONSE: ${run.finalAnswer}`
].join('\n');

const message = await completeSimple(model, {
  systemPrompt: sys,
  messages: [{
    role: 'user',
    content: [
      { type: 'text', text: userText },
      ...shots.map((s) => ({
        type: 'image',
        data: s.base64,
        mimeType: 'image/jpeg'
      }))
    ]
  }]
}, { reasoning: 'off' });

console.log('\n=== Returned AssistantMessage ===');
console.log('Top-level keys:', Object.keys(message || {}));
console.log('content blocks:', (message.content || []).length);
for (let i = 0; i < (message.content || []).length; i++) {
  const b = message.content[i];
  const meta = { type: b.type };
  if (b.text) meta.textPreview = b.text.slice(0, 300);
  console.log(`  [${i}]`, JSON.stringify(meta, null, 2));
}
console.log('stopReason:', message.stopReason);
console.log('errorMessage:', message.errorMessage);
if (message.usage) console.log('usage:', JSON.stringify(message.usage));
