import test from 'node:test';
import assert from 'node:assert/strict';
import { generateText } from 'ai';
import { MockLanguageModelV4 } from 'ai/test';
import { usageToday, withUsage } from '../src/model-usage.js';

const usage = (input: number, cached: number, output: number, reasoning: number) => ({ inputTokens: { total: input, noCache: input - cached, cacheRead: cached, cacheWrite: 0 }, outputTokens: { total: output, text: output - reasoning, reasoning } });
test('every call adds tokens in, cached, out and reasoning to its role, and counts cut-offs and failures', async () => {
  let call = 0;
  const model = new MockLanguageModelV4({ doGenerate: async () => {
    call++;
    if (call === 3) throw new Error('provider down');
    return { content: [{ type: 'text', text: 'ok' }], finishReason: { unified: call === 2 ? 'length' : 'stop', raw: undefined }, usage: usage(1000, call === 1 ? 0 : 800, 50, call === 2 ? 50 : 10), warnings: [] };
  } });
  const wrapped = withUsage(model, 'supervisor', 'z-ai/glm-5.3-flash');
  await generateText({ model: wrapped, prompt: 'a' });
  await generateText({ model: wrapped, prompt: 'b' });
  await assert.rejects(generateText({ model: wrapped, prompt: 'c', maxRetries: 0 }));
  assert.deepEqual(usageToday()['supervisor z-ai/glm-5.3-flash'], { calls: 3, input: 2000, cached: 800, output: 100, reasoning: 60, failed: 1, cutOff: 1 });
});
