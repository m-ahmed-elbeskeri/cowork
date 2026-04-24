import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const md = require('../renderer/markdown-export.js');

test('transcriptToMarkdown produces a clean, deterministic document', () => {
  const transcript = [
    { role: 'user', content: 'Plan our Postgres migration' },
    {
      role: 'assistant',
      content: [
        { type: 'thinking', thinking: 'I should enumerate steps.' },
        { type: 'text', text: 'Start by inventorying schemas.' },
        { type: 'toolCall', name: 'search', input: { query: 'schemas' } }
      ]
    }
  ];

  const out = md.transcriptToMarkdown(transcript, {
    title: 'Migration plan',
    workspaceTitle: 'infra',
    model: 'anthropic/haiku-4-5',
    generatedAt: '2026-04-23T00:00:00Z'
  });

  assert.match(out, /^# Migration plan/);
  assert.match(out, /\*\*Workspace:\*\* infra/);
  assert.match(out, /\*\*Model:\*\* anthropic\/haiku-4-5/);
  assert.match(out, /## User/);
  assert.match(out, /Plan our Postgres migration/);
  assert.match(out, /## Assistant/);
  assert.match(out, /Start by inventorying schemas\./);
  assert.match(out, /\*\*Tool call:\*\* `search`/);
  // Thinking is excluded by default.
  assert.ok(!out.includes('I should enumerate steps.'));
  // Trailing newline for clean diffs when saved.
  assert.ok(out.endsWith('\n'));
});

test('transcriptToMarkdown can include thinking when requested', () => {
  const transcript = [
    {
      role: 'assistant',
      content: [
        { type: 'thinking', thinking: 'Private reasoning.' },
        { type: 'text', text: 'Public answer.' }
      ]
    }
  ];
  const out = md.transcriptToMarkdown(transcript, { includeThinking: true });
  assert.ok(out.includes('Private reasoning.'));
  assert.ok(out.includes('<details><summary>Reasoning</summary>'));
});

test('transcriptToMarkdown renders tool results distinctly', () => {
  const transcript = [
    {
      role: 'toolResult',
      toolName: 'bash',
      content: 'total 42\nfile.txt',
      isError: false
    },
    {
      role: 'toolResult',
      toolName: 'write',
      content: [{ type: 'text', text: 'permission denied' }],
      isError: true
    }
  ];
  const out = md.transcriptToMarkdown(transcript);
  assert.match(out, /### Tool result — `bash`/);
  assert.match(out, /### Tool result — `write` _\(error\)_/);
  assert.ok(out.includes('total 42'));
  assert.ok(out.includes('permission denied'));
});

test('transcriptToMarkdown escapes accidental heading-like lines', () => {
  const transcript = [{ role: 'user', content: '# Not a heading' }];
  const out = md.transcriptToMarkdown(transcript);
  assert.ok(out.includes('\\# Not a heading'));
});

test('transcriptToMarkdown collapses triple newlines', () => {
  const transcript = [
    { role: 'user', content: 'one' },
    { role: 'assistant', content: '' },
    { role: 'user', content: 'two' }
  ];
  const out = md.transcriptToMarkdown(transcript);
  assert.ok(!out.includes('\n\n\n'));
});

test('slugForFilename produces a safe lowercase kebab slug', () => {
  assert.equal(md.slugForFilename('Fix auth bug!!!'), 'fix-auth-bug');
  assert.equal(md.slugForFilename(''), 'conversation');
  assert.equal(md.slugForFilename('   \n   '), 'conversation');
  const long = md.slugForFilename('a'.repeat(100));
  assert.ok(long.length <= 40);
});

test('extractText coalesces string content and multi-block arrays', () => {
  assert.equal(md.extractText({ content: 'hello' }), 'hello');
  assert.equal(
    md.extractText({
      content: [{ type: 'text', text: 'foo' }, { type: 'text', text: 'bar' }]
    }),
    'foo\nbar'
  );
});

test('extractToolCalls returns a normalised list with name/input', () => {
  const result = md.extractToolCalls({
    content: [
      { type: 'text', text: 'chatter' },
      { type: 'toolCall', name: 'bash', input: { command: 'ls' } },
      { name: 'read', arguments: { path: '/etc/hosts' } }
    ]
  });
  assert.deepEqual(result, [
    { name: 'bash', input: { command: 'ls' } },
    { name: 'read', input: { path: '/etc/hosts' } }
  ]);
});
