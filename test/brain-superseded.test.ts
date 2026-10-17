import test from 'node:test';
import assert from 'node:assert/strict';
import { think, reminders } from '../src/brain.js';
import { config } from '../src/config.js';
import { sandboxes } from '../src/sandbox.js';
import { closeMongo } from '../src/mongo.js';
import { errorCode } from '../src/turn-trace.js';
import type { HistoryStore } from '../src/history.js';

test('a turn superseded mid-delivery stops instead of retrying tools that can only fail', async () => {
 const original = globalThis.fetch; const auth = sandboxes.authorized; const key = process.env.OPENAI_API_KEY;
 process.env.OPENAI_API_KEY = 'test-key'; sandboxes.authorized = () => true; config.telegramAllowed.add('7000000032');
 const incoming = { transport: 'telegram' as const, chatId: '7000000032', senderId: '7000000032', sender: 'owner', id: '1', text: 'tell me three things', isGroup: false, credentialEligible: true, timestamp: 0, learningEligible: false };
 const response = (name: string, args: unknown) => new Response(JSON.stringify({ id: 'resp_test', created_at: 1, model: config.model, status: 'completed', output: [{ type: 'function_call', id: 'fc_0', call_id: 'call_0', name, arguments: JSON.stringify(args), status: 'completed' }], usage: { input_tokens: 10, output_tokens: 5 } }), { status: 200, headers: { 'content-type': 'application/json' } });
 let current = true; let calls = 0; const sent: string[] = [];
 try {
  // The model keeps trying to send; only the first bubble is current.
  globalThis.fetch = async () => { calls++; return response('send_message', { text: `bubble ${calls}`, purpose: 'chat', finish_turn: false }); };
  await think([], incoming, undefined, undefined, { history: {} as HistoryStore, delivery: { current: () => current, send: async text => { sent.push(text); current = false; }, react: async () => {} } });
  assert.deepEqual(sent, ['bubble 1']);
  assert.equal(calls, 1, 'no further model steps after supersession');
 } finally { globalThis.fetch = original; sandboxes.authorized = auth; if (key === undefined) delete process.env.OPENAI_API_KEY; else process.env.OPENAI_API_KEY = key; await reminders.close(); sandboxes.stop(); await closeMongo(); }
});

test('tool error codes keep only the class and short fixed-vocabulary messages', () => {
 assert.equal(errorCode(new Error('Turn superseded')), 'Error: Turn superseded');
 assert.equal(errorCode(new Error('Workers are busy, try again later')), 'Error: Workers are busy, try again later');
 assert.equal(errorCode(new Error('failed for /work/secret.txt')), 'Error');
 assert.equal(errorCode(new Error('token sk-abc123 rejected')), 'Error');
 assert.equal(errorCode(new Error('Invalid input: {"text":"hi"}')), 'Error');
 assert.equal(errorCode('thrown string'), 'UnknownError');
});
