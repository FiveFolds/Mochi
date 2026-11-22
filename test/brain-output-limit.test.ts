import test from 'node:test';
import assert from 'node:assert/strict';
// Models that answer without a forced tool call (DeepSeek reasoning, MiMo) are the ones that can end a turn empty.
process.env.OPENAI_MODEL = 'deepseek/deepseek-v4.1-flash'; process.env.OPENAI_API_STYLE = 'chat'; process.env.OPENAI_REASONING_EFFORT = 'low';
const { think, reminders } = await import('../src/brain.js');
const { config } = await import('../src/config.js');
const { sandboxes } = await import('../src/sandbox.js');
import type { HistoryStore } from '../src/history.js';

const respond = (message: Record<string, unknown>, finish: string) => new Response(JSON.stringify({ id: 'chatcmpl_test', object: 'chat.completion', created: 1, model: 'deepseek/deepseek-v4.1-flash', choices: [{ index: 0, message: { role: 'assistant', content: '', ...message }, finish_reason: finish }], usage: { prompt_tokens: 10, completion_tokens: 2048 } }), { status: 200, headers: { 'content-type': 'application/json' } });
const cutOff = () => respond({ reasoning_content: 'thinking '.repeat(50) }, 'length');
const call = (name: string, args: unknown) => respond({ tool_calls: [{ id: 'call_0', type: 'function', function: { name, arguments: JSON.stringify(args) } }] }, 'tool_calls');
const incoming = { transport: 'telegram' as const, chatId: '1000000001', senderId: '1000000001', sender: 'owner', id: '1', text: 'smb is the server mac name btw, ssh into smb and check there', isGroup: false, credentialEligible: true, timestamp: 0, learningEligible: false };

// Nov 6, 23:02: reasoning spent all 2048 output tokens, the turn ended with nothing sent and no notice.
test('a turn cut off by the output limit before saying anything retries without reasoning, and fails loudly if still empty', async () => {
  const original = globalThis.fetch, key = process.env.OPENAI_API_KEY;
  process.env.OPENAI_API_KEY = 'test-key'; config.telegramAllowed.add(incoming.chatId);
  try {
    for (const [name, second, expected] of [
      ['retry speaks', call('send_message', { text: 'on it', purpose: 'chat', finish_turn: true }), ['on it']],
      ['retry still empty', cutOff(), 'throws'],
    ] as const) {
      const chat: string[] = []; const efforts: unknown[] = [];
      globalThis.fetch = async (_url, init) => { const body = JSON.parse(String(init?.body)); efforts.push(body.reasoning_effort); return efforts.length === 1 ? cutOff() : second.clone(); };
      const run = think([], incoming, undefined, undefined, { history: {} as HistoryStore, delivery: { current: () => true, send: async value => { chat.push(value); }, react: async () => {} } });
      if (expected === 'throws') await assert.rejects(run, /ran out of output/, name);
      else { await run; assert.deepEqual(chat, expected, name); }
      assert.equal(efforts.length, 2, `${name}: one retry`);
      assert.notEqual(efforts[0], 'none'); assert.equal(efforts[1], 'none', `${name}: the retry has reasoning off`);
    }
  } finally { globalThis.fetch = original; if (key === undefined) delete process.env.OPENAI_API_KEY; else process.env.OPENAI_API_KEY = key; await reminders.close(); sandboxes.stop(); }
});
