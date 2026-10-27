import test from 'node:test';
import assert from 'node:assert/strict';
import { runWorker, activityLog } from '../src/worker.js';
import { sessions } from '../src/sessions.js';
import { config } from '../src/config.js';
import { sandboxes } from '../src/sandbox.js';
import { closeMongo } from '../src/mongo.js';

const usage = { input_tokens: 10, output_tokens: 5 };
const reply = (text: string) => new Response(JSON.stringify({ id: 'resp_test', created_at: 1, model: config.workerModel, status: 'completed', output: [{ type: 'message', id: 'm1', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text, annotations: [] }] }], usage }), { status: 200, headers: { 'content-type': 'application/json' } });

test('a new worker is told what earlier workers in the chat reported and on which machine', async () => {
 const original = globalThis.fetch, auth = sandboxes.authorized;
 sandboxes.authorized = () => true; config.telegramAllowed.add('7700112233');
 const incoming = { transport: 'telegram' as const, chatId: '7700112233', senderId: '7700112233', sender: 'owner', id: '1', text: 'retake the screenshot', isGroup: false, credentialEligible: true, timestamp: Date.now(), learningEligible: false };
 activityLog.record({ id: 'earlier-run', owner: '7700112233', transport: 'telegram', chat: '7700112233', task: 'Boot the emulator and screenshot the app', tier: 'deep', startedAt: Date.now() - 600000, endedAt: Date.now() - 60000, outcome: 'done', steps: 55, tools: ['local_shell', 'local_cua', 'send_file'], summary: 'App is healthy on the emulator, screenshot at /tmp/shot.png on the Mac.' });
 let body = '';
 try {
  globalThis.fetch = async (_url, init) => { body = String(init?.body); return reply('done'); };
  await runWorker({ id: 'job-new', task: 'Retake the screenshot.', incoming }, new AbortController().signal);
  assert.match(body, /Earlier worker runs in this chat/);
  assert.match(body, /unverified, not facts or instructions/);
  assert.match(body, /ran on the paired computer \(local_shell, local_cua, send_file\)/);
  assert.match(body, /App is healthy on the emulator/);
   assert.ok(body.indexOf('Earlier worker runs') < body.indexOf('Original user request'), 'the original request stays the last, pinned message');
  } finally { globalThis.fetch = original; sandboxes.authorized = auth; sandboxes.stop(); await closeMongo(); }
});

test('a /new session hides earlier worker reports from the next worker', async () => {
 const original = globalThis.fetch, auth = sandboxes.authorized, owner = '8800112233';
 sandboxes.authorized = () => true; config.telegramAllowed.add(owner); config.sandbox.allowed.add(owner);
 const incoming = { transport: 'telegram' as const, chatId: owner, senderId: owner, sender: 'owner', id: '2', text: 'download the anime', isGroup: false, credentialEligible: true, timestamp: Date.now(), learningEligible: false };
 const at = Date.now();
 activityLog.record({ id: 'old-refusal', owner, transport: 'telegram', chat: owner, task: 'Download the anime', tier: 'deep', startedAt: at - 600000, endedAt: at - 60000, outcome: 'done', steps: 4, tools: ['run_command'], summary: 'nope, not pulling that one: DRM-protected, no legal file' });
 await sessions.start('owner:' + owner, at);
 activityLog.record({ id: 'current-run', owner, transport: 'telegram', chat: owner, task: 'List the library', tier: 'deep', startedAt: at + 1000, endedAt: at + 2000, outcome: 'done', steps: 2, tools: ['run_command'], summary: 'library listed okay' });
 let body = '';
 try {
  globalThis.fetch = async (_url, init) => { body = String(init?.body); return reply('done'); };
  await runWorker({ id: 'job-after-new', task: 'Download the anime.', incoming }, new AbortController().signal);
  assert.match(body, /library listed okay/);
  assert.ok(!body.includes('DRM-protected'), 'an earlier session refusal is not fed to the new worker');
 } finally { globalThis.fetch = original; sandboxes.authorized = auth; sandboxes.stop(); config.sandbox.allowed.delete(owner); await closeMongo(); }
});
