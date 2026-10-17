import test from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import type { HistoryStore } from '../src/history.js';

// Production chat runs DeepSeek in thinking mode: tool choice is auto and plain final text is delivered by fallback.
process.env.OPENAI_BASE_URL = 'https://api.deepseek.com';
process.env.OPENAI_MODEL = 'deepseek-flash';
const { think, reminders } = await import('../src/brain.js');
const { startWorkers, stopWorkers } = await import('../src/worker.js');
const { config } = await import('../src/config.js');
const { sandboxes } = await import('../src/sandbox.js');
const { closeMongo } = await import('../src/mongo.js');

const usage = { input_tokens: 10, output_tokens: 5 };
const json = (model: string, output: unknown[]) => new Response(JSON.stringify({ id: 'resp_test', created_at: 1, model, status: 'completed', output, usage }), { status: 200, headers: { 'content-type': 'application/json' } });
const text = (model: string, value: string) => json(model, [{ type: 'message', id: 'msg_0', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text: value, annotations: [] }] }]);

test('DeepSeek thinking chat delegates, then its plain handoff text is delivered once and the turn ends', async () => {
 const original = globalThis.fetch; const auth = sandboxes.authorized;
 sandboxes.authorized = () => true; config.telegramAllowed.add('7000000032');
 const delivered: string[] = []; const chat: string[] = []; let chatCalls = 0; let toolChoice: unknown;
 startWorkers(async (_job, value) => { delivered.push(value); });
 const incoming = { transport: 'telegram' as const, chatId: '7000000032', senderId: '7000000032', sender: 'owner', id: '1', text: 'clone my repo and run the tests', isGroup: false, credentialEligible: true, timestamp: 0, learningEligible: false };
 try {
  globalThis.fetch = async (_url, init) => {
   const body = JSON.parse(String(init?.body));
   if (JSON.stringify(body).includes('You are a background worker')) return text(body.model, 'tests pass: 42 of 42');
   chatCalls++; toolChoice ??= body.tool_choice;
   assert.ok(!body.tools.some((t: { name: string }) => t.name === 'run_command'), 'DeepSeek chat must not hold run_command');
   if (chatCalls === 1) return json(body.model, [{ type: 'function_call', id: 'fc_0', call_id: 'call_0', name: 'start_worker', arguments: JSON.stringify({ task: 'Clone the owner repo and run its test suite; report the pass count.' }), status: 'completed' }]);
   return text(body.model, 'on it, running them in the background');
  };
  await think([], incoming, undefined, undefined, { history: {} as HistoryStore, delivery: { current: () => true, send: async value => { chat.push(value); }, react: async () => {} } });
  assert.equal(toolChoice, 'auto');
  assert.deepEqual(chat, ['on it, running them in the background']);
  assert.ok(chatCalls <= 3, `no forced extra work after the handoff (${chatCalls} chat calls)`);
  for (let i = 0; i < 100 && !delivered.length; i++) await delay(20);
  assert.deepEqual(delivered, ['tests pass: 42 of 42']);
 } finally { stopWorkers(); globalThis.fetch = original; sandboxes.authorized = auth; await reminders.close(); sandboxes.stop(); await closeMongo(); }
});
