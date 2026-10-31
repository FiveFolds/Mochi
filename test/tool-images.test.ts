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

test('a model that rejects images gets the same step again without them, and no images afterwards', async () => {
  const { MockLanguageModelV4 } = await import('ai/test');
  const { APICallError, generateText, wrapLanguageModel } = await import('ai');
  const { toolImagesFor, isTextOnly } = await import('../src/tool-images.js');
  const usage = { inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 1, text: 1, reasoning: 0 } };
  const seen: string[] = []; let learned = '';
  const images = (prompt: unknown) => JSON.stringify(prompt).includes('"mediaType":"image/png"');
  const base = new MockLanguageModelV4({ doGenerate: async ({ prompt }) => {
    seen.push(images(prompt) ? 'image' : 'text');
    if (images(prompt)) throw new APICallError({ message: 'GLM 5.3 serves text only. Images, audio and video are not accepted on this deployment.', url: 'x', requestBodyValues: {}, statusCode: 400, responseBody: '{"error":{"code":"hosted_parameter_not_supported"}}', isRetryable: false });
    return { content: [{ type: 'text', text: 'read the element tree instead' }], finishReason: { unified: 'stop', raw: 'stop' }, usage, warnings: [] };
  } });
  const model = wrapLanguageModel({ model: base, middleware: toolImagesFor('text-only-test-model', m => { learned = m; }) });
  const png = { type: 'file' as const, mediaType: 'image/png', data: { type: 'data' as const, data: 'iVBORw0KGgo=' } };
  const messages = [{ role: 'user' as const, content: 'look' }, call('1'), result('1', png)];
  const first = await generateText({ model, messages, maxRetries: 0 });
  assert.equal(first.text, 'read the element tree instead');
  assert.deepEqual(seen, ['image', 'text'], 'rejected once, then the same step without the image');
  assert.equal(learned, 'text-only-test-model'); assert.equal(isTextOnly('text-only-test-model'), true);
  await generateText({ model, messages, maxRetries: 0 });
  assert.deepEqual(seen, ['image', 'text', 'text'], 'no image is sent to it again');
});

test('a text-only model hands image steps to the vision model, and keeps text-only steps', async () => {
  const { MockLanguageModelV4 } = await import('ai/test');
  const { APICallError, generateText, wrapLanguageModel } = await import('ai');
  const { toolImagesFor } = await import('../src/tool-images.js');
  const usage = { inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 1, text: 1, reasoning: 0 } };
  const done = (text: string) => ({ content: [{ type: 'text' as const, text }], finishReason: { unified: 'stop' as const, raw: 'stop' }, usage, warnings: [] });
  const images = (prompt: unknown) => JSON.stringify(prompt).includes('"mediaType":"image/png"');
  const calls: string[] = [];
  const deep = new MockLanguageModelV4({ doGenerate: async ({ prompt }) => {
    calls.push(images(prompt) ? 'deep+image' : 'deep');
    if (images(prompt)) throw new APICallError({ message: 'GLM 5.3 serves text only. Images are not accepted.', url: 'x', requestBodyValues: {}, statusCode: 400, isRetryable: false });
    return done('deep');
  } });
  const flash = new MockLanguageModelV4({ doGenerate: async ({ prompt }) => { calls.push(images(prompt) ? 'flash+image' : 'flash'); return done('flash saw it'); } });
  const model = wrapLanguageModel({ model: deep, middleware: toolImagesFor('deep-vision-test', undefined, flash) });
  const png = { type: 'file' as const, mediaType: 'image/png', data: { type: 'data' as const, data: 'iVBORw0KGgo=' } };
  const withImage = [{ role: 'user' as const, content: 'look' }, call('1'), result('1', png)];
  assert.equal((await generateText({ model, messages: withImage, maxRetries: 0 })).text, 'flash saw it');
  assert.equal((await generateText({ model, messages: withImage, maxRetries: 0 })).text, 'flash saw it');
  assert.equal((await generateText({ model, prompt: 'plain text step', maxRetries: 0 })).text, 'deep');
  assert.deepEqual(calls, ['deep+image', 'flash+image', 'flash+image', 'deep'], 'one rejection, then image steps go straight to flash with the image intact');
});
