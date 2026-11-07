import test from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { think, reminders } from '../src/brain.js';
import { startWorkers, stopWorkers } from '../src/worker.js';
import { config } from '../src/config.js';
import { sandboxes } from '../src/sandbox.js';
import { closeMongo } from '../src/mongo.js';
import type { HistoryStore } from '../src/history.js';

const usage = { input_tokens: 10, output_tokens: 5 };
const json = (output: unknown[]) => new Response(JSON.stringify({ id: 'resp_test', created_at: 1, model: config.model, status: 'completed', output, usage }), { status: 200, headers: { 'content-type': 'application/json' } });
const call = (name: string, args: unknown) => json([{ type: 'function_call', id: 'fc_0', call_id: 'call_0', name, arguments: JSON.stringify(args), status: 'completed' }]);
const text = (value: string) => json([{ type: 'message', id: 'msg_0', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text: value, annotations: [] }] }]);

test('a handoff with a reply note starts the worker, delivers the note and ends the turn in one model call', async () => {
  const original = globalThis.fetch; const auth = sandboxes.authorized; const key = process.env.OPENAI_API_KEY;
  process.env.OPENAI_API_KEY = 'test-key'; sandboxes.authorized = () => true; config.telegramAllowed.add('7000000032');
  const delivered: string[] = []; const chat: string[] = []; let chatCalls = 0; let schema = '';
  startWorkers(async (_job, value) => { delivered.push(value); });
  const incoming = { transport: 'telegram' as const, chatId: '7000000032', senderId: '7000000032', sender: 'owner', id: '1', text: 'check the kaguya queue', isGroup: false, credentialEligible: true, timestamp: 0, learningEligible: false };
  try {
    globalThis.fetch = async (_url, init) => {
      const body = JSON.parse(String(init?.body));
      if (JSON.stringify(body).includes('You are a background worker')) return text('3 of 12 episodes done');
      chatCalls++;
      schema ||= JSON.stringify(body.tools.find((t: { name: string }) => t.name === 'start_worker'));
      if (chatCalls === 1) return call('start_worker', { task: 'Check the Kaguya-sama download queue on the Mac and report progress.', reply: 'on it, checking the queue now' });
      return call('end_turn', {});
    };
    let handoffs = 0;
    await think([], incoming, undefined, undefined, { history: {} as HistoryStore, onHandoff: () => { handoffs++; }, delivery: { current: () => true, send: async value => { chat.push(value); }, react: async () => {} } });
    assert.match(schema, /"reply"/, 'start_worker offers the reply field');
    assert.deepEqual(chat, ['on it, checking the queue now']);
    assert.equal(handoffs, 1);
    assert.equal(chatCalls, 1, 'no follow-up send_message or end_turn call');
    for (let i = 0; i < 100 && !delivered.length; i++) await delay(20);
    assert.deepEqual(delivered, ['3 of 12 episodes done'], 'the worker gets only the task and reports as usual');
  } finally { stopWorkers(); globalThis.fetch = original; sandboxes.authorized = auth; if (key === undefined) delete process.env.OPENAI_API_KEY; else process.env.OPENAI_API_KEY = key; await reminders.close(); sandboxes.stop(); await closeMongo(); }
});

