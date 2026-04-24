import test from 'node:test';
import assert from 'node:assert/strict';
import { pickCheapModel } from '../cheap-model.js';

function registry(available) {
  return { getAvailable: () => available };
}

test('pickCheapModel prefers haiku/flash/mini/nano by name', () => {
  const available = [
    { provider: 'anthropic', id: 'claude-opus-4-7', name: 'Opus' },
    { provider: 'anthropic', id: 'claude-haiku-4-5', name: 'Haiku' },
    { provider: 'openai', id: 'gpt-5', name: 'GPT-5' }
  ];
  const picked = pickCheapModel(registry(available));
  assert.equal(picked.id, 'claude-haiku-4-5');
});

test('pickCheapModel falls back to provider preference when no cheap match exists', () => {
  const available = [
    { provider: 'openai', id: 'gpt-5', name: 'GPT-5' },
    { provider: 'anthropic', id: 'opus-4-7', name: 'Opus' },
    { provider: 'google', id: 'gemini-pro', name: 'Gemini Pro' }
  ];
  const picked = pickCheapModel(registry(available));
  assert.equal(picked.provider, 'anthropic');
});

test('pickCheapModel breaks ties by shorter id', () => {
  const available = [
    { provider: 'anthropic', id: 'claude-haiku-3-5-20240307', name: 'Legacy haiku' },
    { provider: 'anthropic', id: 'claude-haiku-4-5', name: 'Haiku' }
  ];
  const picked = pickCheapModel(registry(available));
  assert.equal(picked.id, 'claude-haiku-4-5');
});

test('pickCheapModel returns fallback when registry is empty', () => {
  const fallback = { provider: 'anthropic', id: 'opus', name: 'Opus fallback' };
  const picked = pickCheapModel(registry([]), { fallbackModel: fallback });
  assert.equal(picked, fallback);
});

test('pickCheapModel returns null when registry is missing and no fallback', () => {
  assert.equal(pickCheapModel(null), null);
});

test('pickCheapModel tolerates registries that throw', () => {
  const broken = {
    getAvailable: () => {
      throw new Error('boom');
    }
  };
  const fallback = { provider: 'x', id: 'y' };
  assert.equal(pickCheapModel(broken, { fallbackModel: fallback }), fallback);
});
