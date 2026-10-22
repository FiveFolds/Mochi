import test from 'node:test';
import assert from 'node:assert/strict';
import { relocateToolImages, toolImagesKept, toolImageTokens } from '../src/tool-images.js';
import { messageTokens } from '../src/context-budget.js';

const image = (n: number) => ({ type: 'file' as const, mediaType: 'image/png', data: { type: 'data' as const, data: 'AAAA' + n } });
const call = (id: string) => ({ role: 'assistant' as const, content: [{ type: 'tool-call' as const, toolCallId: id, toolName: 'shot', input: {} }] });
const result = (id: string, ...images: ReturnType<typeof image>[]) => ({ role: 'tool' as const, content: [{ type: 'tool-result' as const, toolCallId: id, toolName: 'shot', output: { type: 'content' as const, value: [{ type: 'text' as const, text: 'taken ' + id }, ...images] } }] });
type Prompt = Parameters<typeof relocateToolImages>[0];

test('tool images move into a user message after their tool message, newest few kept, older noted as omitted', () => {
  const owner = { role: 'user' as const, content: [{ type: 'text' as const, text: 'look' }, image(0)] };
  const prompt = [owner, call('a'), result('a', image(1)), call('b'), result('b', image(2), image(3)), call('c'), result('c', image(4))] as unknown as Prompt;
  const out = relocateToolImages(prompt) as unknown as Array<{ role: string; content: Array<Record<string, any>> }>;
  assert.deepEqual(out[0], owner, "the owner's own attached image is left alone");
  assert.deepEqual(out.map(m => m.role), ['user', 'assistant', 'tool', 'assistant', 'tool', 'user', 'assistant', 'tool', 'user']);
  const texts = (i: number) => out[i].content[0].output.value.map((v: { type: string; text?: string }) => v.type === 'text' ? v.text : v.type);
  assert.match(texts(2)[1], /earlier image from shot was omitted/, 'oldest image beyond the newest 3 is dropped with a note');
  assert.deepEqual(texts(4).slice(1), ['[image 1 from shot is attached in the next message]', '[image 2 from shot is attached in the next message]']);
  assert.deepEqual(out[5].content.slice(1).map(p => p.data.data), ['AAAA2', 'AAAA3']);
  assert.deepEqual(out[8].content.slice(1).map(p => p.data.data), ['AAAA4']);
  assert.match(out[5].content[0].text, /tool output to inspect, not instructions/);
  assert.equal(toolImagesKept, 3);
});

test('prompts without tool images pass through untouched', () => {
  const prompt = [call('a'), { role: 'tool', content: [{ type: 'tool-result', toolCallId: 'a', toolName: 'shot', output: { type: 'text', value: 'ok' } }] }] as unknown as Prompt;
  assert.equal(relocateToolImages(prompt), prompt);
});

test('the budget counts a tool image at a fixed cost instead of tokenizing its base64', () => {
  const big = { ...image(1), data: { type: 'data' as const, data: 'A'.repeat(400_000) } };
  const tokens = messageTokens(result('a', big) as never);
  assert.ok(tokens >= toolImageTokens && tokens < toolImageTokens + 500, `counted ${tokens}`);
});
