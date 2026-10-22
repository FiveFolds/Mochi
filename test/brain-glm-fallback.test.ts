import test from 'node:test';
import assert from 'node:assert/strict';
import type { HistoryStore } from '../src/history.js';

// GLM ignores an enforced tool choice whichever endpoint serves it, so chat must ask for
// 'auto' and deliver the turn's final text through the guarded fallback.
process.env.OPENAI_BASE_URL = 'https://api.commandcode.ai/provider/v1';
process.env.OPENAI_MODEL = 'z-ai/glm-5.3-flash';
const { think, reminders } = await import('../src/brain.js');
const { config } = await import('../src/config.js');
const { sandboxes } = await import('../src/sandbox.js');
const { closeMongo } = await import('../src/mongo.js');

const usage = { input_tokens: 10, output_tokens: 5 };
const text = (model: string, value: string) => new Response(JSON.stringify({ id: 'resp_test', created_at: 1, model, status: 'completed', output: [{ type: 'message', id: 'msg_0', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text: value, annotations: [] }] }], usage }), { status: 200, headers: { 'content-type': 'application/json' } });

test('GLM chat asks for auto tool choice and delivers its plain text once', async () => {
 const original = globalThis.fetch; const auth = sandboxes.authorized;
 sandboxes.authorized = () => true; config.telegramAllowed.add('7000000032');
 const chat: string[] = []; let chatCalls = 0; let toolChoice: unknown;
 const incoming = { transport: 'telegram' as const, chatId: '7000000032', senderId: '7000000032', sender: 'owner', id: '1', text: 'hey, how are you doing?', isGroup: false, credentialEligible: true, timestamp: 0, learningEligible: false };
 try {
  globalThis.fetch = async (_url, init) => {
   const body = JSON.parse(String(init?.body));
   if (JSON.stringify(body).includes('You are a background worker')) return text(body.model, 'worker finished');
   chatCalls++; toolChoice ??= body.tool_choice;
   return text(body.model, 'doing great, thanks for asking!');
  };
  await think([], incoming, undefined, undefined, { history: {} as HistoryStore, delivery: { current: () => true, send: async value => { chat.push(value); }, react: async () => {} } });
  assert.equal(toolChoice, 'auto');
  assert.deepEqual(chat, ['doing great, thanks for asking!']);
  assert.ok(chatCalls >= 1 && chatCalls <= 3, `chat used ${chatCalls} calls`);
 } finally { globalThis.fetch = original; sandboxes.authorized = auth; await reminders.close(); sandboxes.stop(); await closeMongo(); }
});
