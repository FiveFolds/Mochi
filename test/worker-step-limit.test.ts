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

test('a step that runs past the output cap is reported as unfinished, not as a vague token budget', async () => {
 const original = globalThis.fetch, auth = sandboxes.authorized;
 sandboxes.authorized = () => true; config.telegramAllowed.add('7000000032');
 try {
  globalThis.fetch = async () => new Response(JSON.stringify({ id: 'resp_len', created_at: 1, model: config.workerModel, status: 'incomplete', incomplete_details: { reason: 'max_output_tokens' }, output: [], usage }), { status: 200, headers: { 'content-type': 'application/json' } });
  const incoming = { transport: 'telegram' as const, chatId: '7000000032', senderId: '7000000032', sender: 'owner', id: '1', text: 'download three seasons', isGroup: false, credentialEligible: true, timestamp: 0, learningEligible: false };
  let flagged = '';
  const text = await runWorker({ id: 'job2', task: 'Download three seasons.', incoming, setOutcome: o => { flagged = o; } }, new AbortController().signal);
  assert.match(text, /ran past the \d+-token output limit before finishing/);
  assert.match(text, /tell me to continue/);
  assert.equal(flagged, 'output-limited');
 } finally { globalThis.fetch = original; sandboxes.authorized = auth; sandboxes.stop(); await closeMongo(); }
});

test('the tool-free last step is told to write the result, and reaching the cap is still flagged', async () => {
 const original = globalThis.fetch, run = sandboxes.run, auth = sandboxes.authorized, steps = config.workerMaxSteps;
 sandboxes.authorized = () => true; config.telegramAllowed.add('7000000032'); config.workerMaxSteps = 2;
 sandboxes.run = async () => ({ exitCode: 0, output: 'ok', timedOut: false, truncated: false });
 const bodies: Record<string, unknown>[] = [];
 try {
  globalThis.fetch = async (_url, init) => {
   const body = JSON.parse(String(init?.body)); bodies.push(body);
   if (JSON.stringify(body).includes('FINAL STEP')) return json([{ type: 'message', id: 'm2', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text: 'APK builds; the app was not launched yet. Next: launch it and check the screen.', annotations: [] }] }]);
   return json([{ type: 'function_call', id: 'fc1', call_id: 'c1', name: 'run_command', arguments: JSON.stringify({ command: 'true', risk: 'normal', purpose: 'fixture' }), status: 'completed' }]);
  };
  const incoming = { transport: 'telegram' as const, chatId: '7000000032', senderId: '7000000032', sender: 'owner', id: '1', text: 'build the app', isGroup: false, credentialEligible: true, timestamp: 0, learningEligible: false };
  let flagged = '';
  const text = await runWorker({ id: 'job3', task: 'Build the app.', incoming, setOutcome: o => { flagged = o; } }, new AbortController().signal);
  assert.equal(bodies.length, 2);
  assert.ok(!(bodies[1].tools as unknown[] | undefined)?.length, 'the last step declares no tools');
  const last = JSON.stringify(bodies[1]);
  assert.ok(last.includes('TRUSTED CURRENT CLOCK') && last.indexOf('FINAL STEP') > last.lastIndexOf('TRUSTED CURRENT CLOCK'), 'the final-step instruction comes after the clock');
  assert.match(text, /^APK builds; the app was not launched yet/);
  assert.match(text, /stopped at the 2-step limit before finishing/);
  assert.equal(flagged, 'step-limited');
 } finally { globalThis.fetch = original; sandboxes.run = run; sandboxes.authorized = auth; config.workerMaxSteps = steps; sandboxes.stop(); await closeMongo(); }
});
