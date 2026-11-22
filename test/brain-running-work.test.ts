import test from 'node:test';
import assert from 'node:assert/strict';
import { think } from '../src/brain.js';
import { startWorkers, stopWorkers } from '../src/worker.js';
import { config } from '../src/config.js';
import { sandboxes } from '../src/sandbox.js';
import type { HistoryStore } from '../src/history.js';

const usage = { input_tokens: 10, output_tokens: 5 };
const json = (output: unknown[]) => new Response(JSON.stringify({ id: 'resp_test', created_at: 1, model: config.model, status: 'completed', output, usage }), { status: 200, headers: { 'content-type': 'application/json' } });
const call = (name: string, args: unknown) => json([{ type: 'function_call', id: 'fc_0', call_id: 'call_0', name, arguments: JSON.stringify(args), status: 'completed' }]);

test('a nudge about running work: she sees it, a second worker is refused, and a spent bubble budget ends the turn', async () => {
  const original = globalThis.fetch, auth = sandboxes.authorized, key = process.env.OPENAI_API_KEY, owner = '1000000001';
  process.env.OPENAI_API_KEY = 'test-key'; sandboxes.authorized = () => true; config.telegramAllowed.add(owner);
  let release!: () => void; const hold = new Promise<void>(resolve => { release = resolve; });
  let workerRuns = 0; startWorkers(async () => {});
  const incoming = (id: string, text: string) => ({ transport: 'telegram' as const, chatId: owner, senderId: owner, sender: 'owner', id, text, isGroup: false, credentialEligible: true, timestamp: Date.now(), learningEligible: false });
  const turn = async (message: ReturnType<typeof incoming>, script: Response[]) => {
    const chat: string[] = [], bodies: string[] = []; let chatCalls = 0;
    globalThis.fetch = async (_url, init) => {
      const body = String(init?.body);
      if (body.includes('You are a background worker')) { workerRuns++; await hold; return json([{ type: 'message', id: 'm', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text: 'done', annotations: [] }] }]); }
      bodies.push(body); return script[Math.min(chatCalls++, script.length - 1)]!.clone();
    };
    await think([], message, undefined, undefined, { history: {} as HistoryStore, delivery: { current: () => true, send: async value => { chat.push(value); }, react: async () => {} } });
    return { chat, bodies, chatCalls };
  };
  try {
    const task = { task: 'Take a screenshot of the owner\'s Mac desktop and send it here.' };
    const first = await turn(incoming('1', 'send a screenshot of yo desktop'), [call('start_worker', { ...task, reply: 'one sec' })]);
    assert.deepEqual(first.chat, ['one sec']);
    for (let i = 0; i < 50 && workerRuns === 0; i++) await new Promise(resolve => setTimeout(resolve, 10));
    assert.equal(workerRuns, 1);

    const nudge = await turn(incoming('2', 'been a min'), [call('start_worker', { ...task, reply: 'grabbing it' }), call('send_message', { text: 'still going, chill', purpose: 'chat', finish_turn: true })]);
    assert.match(nudge.bodies[0]!, /WORK ALREADY RUNNING IN THIS CHAT/);
    assert.match(nudge.bodies[1]!, /not started/);
    assert.deepEqual(nudge.chat, ['still going, chill'], 'no second "on it" note');
    assert.equal(workerRuns, 1, 'no second worker for the same thing');

    const spam = await turn(incoming('3', 'it\'s not coming is it'), [call('send_message', { text: 'it\'s coming', purpose: 'progress', finish_turn: false }), call('send_message', { text: 'i said it\'s coming', purpose: 'progress', finish_turn: false }), call('send_message', { text: 'relax', purpose: 'progress', finish_turn: false }), call('send_message', { text: 'quit whining', purpose: 'progress', finish_turn: false })]);
    assert.ok(spam.chat.length <= config.maxReplyMessages);
    assert.ok(spam.chatCalls <= config.maxReplyMessages + 1, `the turn ends at the first refused bubble, not at the step limit (${spam.chatCalls} calls)`);
  } finally { release(); stopWorkers(); globalThis.fetch = original; sandboxes.authorized = auth; if (key === undefined) delete process.env.OPENAI_API_KEY; else process.env.OPENAI_API_KEY = key; }
});
