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

test('chat delegates a task to a worker, ends after a short handoff, and the worker result is delivered', async () => {
 const original = globalThis.fetch; const auth = sandboxes.authorized; const key = process.env.OPENAI_API_KEY;
 process.env.OPENAI_API_KEY = 'test-key'; sandboxes.authorized = () => true; config.telegramAllowed.add('7000000032');
 let workerModel = ''; const priorQuick = config.workerQuickModel; config.workerQuickModel = 'quick-fixture-model';
 const delivered: string[] = []; const chat: string[] = []; const chatTools: string[][] = []; let chatInstructions = ''; let chatCalls = 0;
 startWorkers(async (_job, value) => { delivered.push(value); });
 const incoming = { transport: 'telegram' as const, chatId: '7000000032', senderId: '7000000032', sender: 'owner', id: '1', text: 'install htop in my box', isGroup: false, credentialEligible: true, timestamp: 0, learningEligible: false };
 try {
  globalThis.fetch = async (_url, init) => {
   const body = JSON.parse(String(init?.body));
   if (JSON.stringify(body).includes('You are a background worker')) { workerModel = body.model; return text('htop is installed'); }
   chatCalls++; chatTools.push(body.tools.map((t: { name: string }) => t.name)); chatInstructions ||= JSON.stringify(body);
   if (chatCalls === 1) return call('start_worker', { task: 'Install htop in the owner sandbox and report the installed version.' });
   if (chatCalls === 2) return call('send_message', { text: "on it, i'll work on that now", purpose: 'chat', finish_turn: true });
   return call('end_turn', {});
  };
  let handoffs = 0;
  await think([], incoming, undefined, undefined, { history: {} as HistoryStore, onHandoff: () => { handoffs++; }, delivery: { current: () => true, send: async value => { chat.push(value); }, react: async () => {} } });
  assert.ok(['start_worker','worker_status','recent_activity'].every(name=>chatTools[0]!.includes(name)), 'chat can delegate, check progress and recall finished work');
  assert.match(chatInstructions,/offered, never restarted on its own/);
  for (const name of ['run_command', 'exec_py', 'read_file', 'write_file', 'web_fetch']) assert.ok(!chatTools[0]!.includes(name), `chat must not hold ${name}`);
  assert.ok(chatInstructions.includes('You coordinate and background workers execute'));
  assert.deepEqual(chat, ["on it, i'll work on that now"]);
  assert.equal(handoffs, 1, 'the coordinator learns a worker owns the task');
  assert.ok(chatCalls <= 3, `handoff note does not force more work (${chatCalls} chat calls)`);
  for (let i = 0; i < 100 && !delivered.length; i++) await delay(20);
  assert.deepEqual(delivered, ['htop is installed']);
  assert.equal(workerModel, 'quick-fixture-model', 'start_worker defaults to the quick tier');
 } finally { config.workerQuickModel = priorQuick; stopWorkers(); globalThis.fetch = original; sandboxes.authorized = auth; if (key === undefined) delete process.env.OPENAI_API_KEY; else process.env.OPENAI_API_KEY = key; await reminders.close(); sandboxes.stop(); await closeMongo(); }
});
