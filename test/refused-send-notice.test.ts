import test from 'node:test';
import assert from 'node:assert/strict';
process.env.OPENAI_MODEL = 'deepseek/deepseek-v4.1-flash'; process.env.OPENAI_API_STYLE = 'chat'; process.env.OPENAI_REASONING_EFFORT = 'low';
const { think, reminders } = await import('../src/brain.js');
const { config } = await import('../src/config.js');
const { sandboxes } = await import('../src/sandbox.js');
const { DeliveryRefusedError } = await import('../src/delivery-preflight.js');

// Through the real turn: a send the platform refused must not end the turn silently (Nov 13).
test('a turn whose every send was refused fails, so the owner gets a notice; one that got through does not', async () => {
  config.telegramAllowed.add('7000000032'); sandboxes.authorized = () => true;
  globalThis.fetch = (async () => new Response(JSON.stringify({ id: 'x', object: 'chat.completion', created: 1, model: 'm', choices: [{ index: 0, message: { role: 'assistant', content: '', tool_calls: [{ id: 'c' + Math.random(), type: 'function', function: { name: 'send_message', arguments: '{"text":"here","purpose":"answer","finish_turn":true}' } }] }, finish_reason: 'tool_calls' }], usage: { prompt_tokens: 1, completion_tokens: 1 } }), { headers: { 'content-type': 'application/json' } })) as typeof fetch;
  const base = { transport: 'telegram' as const, chatId: '7000000032', senderId: '7000000032', sender: 'owner', isGroup: false, credentialEligible: true, learningEligible: false };
  let attempts = 0;
  const refusing = { current: () => true, react: async () => {}, send: async () => { attempts++; throw new DeliveryRefusedError(); } };
  await assert.rejects(think([], { ...base, id: '20', text: 'nino wya', timestamp: Date.now() }, undefined, undefined, { history: {} as never, delivery: refusing }), (error: Error) => error.name === 'DeliveryRefusedError');
  assert.ok(attempts >= 1);
  let tries = 0;
  const secondWorks = { current: () => true, react: async () => {}, send: async () => { if (tries++ === 0) throw new DeliveryRefusedError(); } };
  await think([], { ...base, id: '21', text: 'nino wya', timestamp: Date.now() }, undefined, undefined, { history: {} as never, delivery: secondWorks });
  assert.equal(tries, 2);
  await reminders.close(); sandboxes.stop();
});
