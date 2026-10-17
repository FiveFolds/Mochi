import test from 'node:test';
import assert from 'node:assert/strict';
import { runWorker } from '../src/worker.js';
import { config } from '../src/config.js';
import { sandboxes } from '../src/sandbox.js';
import { closeMongo } from '../src/mongo.js';

const usage = { input_tokens: 10, output_tokens: 5 };
const json = (output: unknown[]) => new Response(JSON.stringify({ id: 'resp_test', created_at: 1, model: config.workerModel, status: 'completed', output, usage }), { status: 200, headers: { 'content-type': 'application/json' } });

test('a worker stopped by the step cap says so instead of passing a progress line off as its result', async () => {
 const original = globalThis.fetch, run = sandboxes.run, auth = sandboxes.authorized, steps = config.workerMaxSteps;
 sandboxes.authorized = () => true; config.telegramAllowed.add('7000000032'); config.workerMaxSteps = 2;
 sandboxes.run = async () => ({ exitCode: 0, output: 'ok', timedOut: false, truncated: false });
 let calls = 0;
 try {
  globalThis.fetch = async () => { calls++; return json([
   { type: 'message', id: `m${calls}`, role: 'assistant', status: 'completed', content: [{ type: 'output_text', text: 'splitting the search into a simpler step.', annotations: [] }] },
   { type: 'function_call', id: `fc${calls}`, call_id: `c${calls}`, name: 'run_command', arguments: JSON.stringify({ command: 'true', risk: 'normal', purpose: 'fixture' }), status: 'completed' },
  ]); };
  const incoming = { transport: 'telegram' as const, chatId: '7000000032', senderId: '7000000032', sender: 'owner', id: '1', text: 'download three seasons', isGroup: false, credentialEligible: true, timestamp: 0, learningEligible: false };
  const text = await runWorker({ id: 'job', task: 'Download three seasons.', incoming }, new AbortController().signal);
  assert.equal(calls, 2);
  assert.match(text, /splitting the search/);
  assert.match(text, /stopped at the 2-step limit before finishing/);
  assert.match(text, /tell me to continue/);
 } finally { globalThis.fetch = original; sandboxes.run = run; sandboxes.authorized = auth; config.workerMaxSteps = steps; sandboxes.stop(); await closeMongo(); }
});
