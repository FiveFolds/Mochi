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

const calls = (...list: [string, unknown][]) => json(list.map(([name, args], i) => ({ type: 'function_call', id: `fc_${i}`, call_id: `call_${i}`, name, arguments: JSON.stringify(args), status: 'completed' })));
test('a handoff gets one note: a bubble already sent drops the reply, and the note blocks a second bubble, also in parallel', async () => {
  const original = globalThis.fetch; const auth = sandboxes.authorized; const key = process.env.OPENAI_API_KEY;
  process.env.OPENAI_API_KEY = 'test-key'; sandboxes.authorized = () => true; config.telegramAllowed.add('7000000032');
  // Each scenario starts a worker; they must not run into the concurrency cap.
  const concurrency = config.workerConcurrency, perOwner = config.workerPerOwner;
  Object.assign(config, { workerConcurrency: 10, workerPerOwner: 10 });
  startWorkers(async () => {});
  const incoming = { transport: 'telegram' as const, chatId: '7000000032', senderId: '7000000032', sender: 'owner', id: '1', text: 'check smb', isGroup: false, credentialEligible: true, timestamp: 0, learningEligible: false };
  const task = { task: 'Check the server Mac smb and report its status.' };
  try {
    for (const [name, script] of [
      ['bubble, then a handoff with a reply, then more narration', [call('send_message', { text: 'on it, checking smb now', purpose: 'progress', finish_turn: false }), call('start_worker', { ...task, reply: 'checking smb now' }), call('send_message', { text: 'a worker is on smb', purpose: 'chat', finish_turn: true }), call('end_turn', {})]],
      ['handoff note, then another bubble', [call('start_worker', { ...task, reply: 'checking smb now' }), call('send_message', { text: 'started a worker on smb', purpose: 'chat', finish_turn: true }), call('end_turn', {})]],
      ['both in one step', [calls(['start_worker', { ...task, reply: 'checking smb now' }], ['send_message', { text: 'on it, checking smb now', purpose: 'progress', finish_turn: false }]), call('end_turn', {})]],
    ] as const) {
      const chat: string[] = []; let chatCalls = 0;
      globalThis.fetch = async (_url, init) => {
        const body = JSON.parse(String(init?.body));
        if (JSON.stringify(body).includes('You are a background worker')) return text('smb is up');
        return script[Math.min(chatCalls++, script.length - 1)]!.clone();
      };
      await think([], incoming, undefined, undefined, { history: {} as HistoryStore, delivery: { current: () => true, send: async value => { chat.push(value); }, react: async () => {} } });
      assert.equal(chat.length, 1, `${name}: ${JSON.stringify(chat)}`);
    }
  } finally { stopWorkers(); Object.assign(config, { workerConcurrency: concurrency, workerPerOwner: perOwner }); globalThis.fetch = original; sandboxes.authorized = auth; if (key === undefined) delete process.env.OPENAI_API_KEY; else process.env.OPENAI_API_KEY = key; await reminders.close(); sandboxes.stop(); await closeMongo(); }
});
