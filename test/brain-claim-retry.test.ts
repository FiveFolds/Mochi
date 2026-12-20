import test from 'node:test';
import assert from 'node:assert/strict';
import type { HistoryStore } from '../src/history.js';

// Models that may answer in plain text (DeepSeek reasoning) reach the owner through the fallback, after the claim check.
process.env.OPENAI_MODEL = 'deepseek/deepseek-v4.1-flash'; process.env.OPENAI_API_STYLE = 'chat'; process.env.OPENAI_REASONING_EFFORT = 'low'; process.env.ENABLE_CLAIM_CHECK = 'true'; process.env.OPENAI_REVIEW_API_STYLE = 'chat';
const { think, reminders } = await import('../src/brain.js');
const { config } = await import('../src/config.js');
const { sandboxes } = await import('../src/sandbox.js');

const respond = (message: Record<string, unknown>, finish: string) => new Response(JSON.stringify({ id: 'c', object: 'chat.completion', created: 1, model: 'm', choices: [{ index: 0, message: { role: 'assistant', content: '', ...message }, finish_reason: finish }], usage: { prompt_tokens: 10, completion_tokens: 10 } }), { status: 200, headers: { 'content-type': 'application/json' } });
const incoming = { transport: 'whatsapp' as const, chatId: '900000000000001@lid', senderId: 'owner-claim', sender: 'owner', id: 'w1', text: 'can you resume that session', isGroup: false, credentialEligible: true, timestamp: 0, learningEligible: false };

// Nov 7, 13:43: the plain-text reply failed the claim check, the turn had already ended, and the owner got "something broke".
test('a plain-text reply the claim check refuses gets one more round with the reason instead of failing the turn', async () => {
  const original = globalThis.fetch, key = process.env.OPENAI_API_KEY; process.env.OPENAI_API_KEY = 'test-key';
  const sent: string[] = []; let chatCalls = 0; let feedback = '';
  globalThis.fetch = async (_url, init) => {
    const raw = String(init?.body), body = JSON.parse(raw);
    assert.equal(Object.hasOwn(body, 'verbosity'), false);
    let seenConversation = false;
    for (const message of body.messages) {
      if (message.role === 'system') assert.equal(seenConversation, false, 'system messages must be first');
      else seenConversation = true;
    }
    if (raw.includes('Check one unsent chat reply')) return respond({ content: JSON.stringify({ unsupported: true, reason: 'no tool showed the session is gone' }) }, 'stop');
    chatCalls++;
    if (chatCalls === 1) return respond({ content: "i can't resume it, that session is gone" }, 'stop');
    const correction = body.messages.find((message: { content: string }) => message.content?.includes('Your reply above was not sent'));
    assert.equal(correction?.role, 'user');
    feedback = JSON.stringify(correction);
    return respond({ tool_calls: [{ id: 'c2', type: 'function', function: { name: 'send_message', arguments: JSON.stringify({ text: 'checking the session first', purpose: 'chat', finish_turn: true }) } }] }, 'tool_calls');
  };
  try {
    await think([], incoming as never, undefined, undefined, { history: {} as HistoryStore, delivery: { current: () => true, send: async value => { sent.push(value); }, react: async () => {} } });
    assert.deepEqual(sent, ['checking the session first']);
    assert.equal(chatCalls, 2, 'one extra round, not a loop');
    assert.match(feedback, /was not sent: Unsupported claim/);
  } finally { globalThis.fetch = original; if (key === undefined) delete process.env.OPENAI_API_KEY; else process.env.OPENAI_API_KEY = key; await reminders.close(); sandboxes.stop(); config.claimCheck.enabled = false; }
});
