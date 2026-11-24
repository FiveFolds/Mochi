import test from 'node:test';
import assert from 'node:assert/strict';
import { conversationalOnly } from '../src/brain.js';
import { providerBody } from '../src/provider-settings.js';
import type { IncomingMessage } from '../src/types.js';

const m = (text: string, over: Partial<IncomingMessage> = {}): IncomingMessage => ({ transport: 'discord', chatId: '1', senderId: '1', sender: 'o', id: '1', text, isGroup: false, timestamp: 0, ...over });

test('plain conversation skips thinking; anything that looks like a request keeps it', () => {
  for (const text of ['lol', 'i almost fell off my chair 😭', 'good night bbg', 'that was so funny']) assert.equal(conversationalOnly(m(text)), true, text);
  for (const text of ['open spotify', 'can you check my downloads', 'send me a screenshot', 'how much space is left', 'what is on my screen', 'https://youtu.be/x', 'skim my chats now', 'remind me at 5', 'wdym', 'Kamakura tell him', 'why does the git keep going down', 'now get to fucking work']) assert.equal(conversationalOnly(m(text)), false, text);
  assert.equal(conversationalOnly(m('lol', { media: [{ kind: 'image' } as never] })), false, 'attachments need thought');
  assert.equal(conversationalOnly(m('x'.repeat(200))), false, 'long messages need thought');
});

test('commandcode gets reasoning_effort off where the SDK says none; other hosts are untouched', () => {
  const body = JSON.stringify({ model: 'm', reasoning_effort: 'none' });
  assert.match(String(providerBody('https://api.commandcode.ai/provider/v1/chat/completions', body)), /"reasoning_effort":"off"/);
  assert.equal(providerBody('https://api.openai.com/v1/chat/completions', body), body);
  assert.equal(providerBody('https://api.commandcode.ai/x', JSON.stringify({ reasoning_effort: 'low' })), JSON.stringify({ reasoning_effort: 'low' }));
});

test('GLM on commandcode cannot turn thinking off: none becomes low there, off elsewhere', () => {
  const url = 'https://api.commandcode.ai/provider/v1/chat/completions';
  for (const model of ['z-ai/glm-5.3-flash', 'zai-org/GLM-5.3']) assert.match(String(providerBody(url, JSON.stringify({ model, reasoning_effort: 'none' }))), /"reasoning_effort":"low"/, model);
  assert.match(String(providerBody(url, JSON.stringify({ model: 'deepseek/deepseek-v4.1-flash', reasoning_effort: 'none' }))), /"reasoning_effort":"off"/);
});
