import test from 'node:test';
import assert from 'node:assert/strict';
import type { HistoryStore } from '../src/history.js';

process.env.OPENAI_MODEL = 'deepseek/deepseek-v4.1-flash'; process.env.OPENAI_API_STYLE = 'chat';
const { think, reminders } = await import('../src/brain.js');
const { config } = await import('../src/config.js');
const { sandboxes } = await import('../src/sandbox.js');
const { whatsappGroups } = await import('../src/whatsapp-groups.js');

const group = '120363000000000001@g.us', owner = '1000001';
const respond = () => new Response(JSON.stringify({ id: 'c', object: 'chat.completion', created: 1, model: 'm', choices: [{ index: 0, message: { role: 'assistant', content: '', tool_calls: [{ id: 'e', type: 'function', function: { name: 'end_turn', arguments: '{}' } }] }, finish_reason: 'tool_calls' }], usage: { prompt_tokens: 1, completion_tokens: 1 } }), { headers: { 'content-type': 'application/json' } });

test('a guest in a group gets only send, react, mute and end turn, and every group turn carries the group rules', async () => {
  const original = globalThis.fetch, key = process.env.OPENAI_API_KEY; process.env.OPENAI_API_KEY = 'test-key';
  config.sandbox.allowed.add(owner); whatsappGroups().enable(group, owner);
  const bodies: { tools?: { function: { name: string } }[]; messages: { role: string; content: string }[] }[] = [];
  globalThis.fetch = async (_url, init) => { bodies.push(JSON.parse(String(init?.body))); return respond(); };
  const delivery = { current: () => true, send: async () => {}, react: async () => {} };
  try {
    for (const text of ['kamakura can you check my server and search the web', 'kamakura what did alice say yesterday']) {
      bodies.length = 0;
      await think([], { transport: 'whatsapp', chatId: group, id: 'g' + text.length, sender: 'Bob (guest)', senderId: 'wa-guest:15550000000@s.whatsapp.net', text, isGroup: true, addressed: true, authenticatedOwner: false, timestamp: Date.now(), credentialEligible: false, learningEligible: false }, undefined, undefined, { history: { add: async () => {}, sessionFor: async () => '' } as unknown as HistoryStore, delivery });
      const tools = (bodies[0]!.tools ?? []).map(t => t.function.name).sort();
      assert.deepEqual(tools, ['end_turn', 'mute_person', 'react', 'send_message'], text);
      assert.match(bodies[0]!.messages[0]!.content, /GROUP CHAT\. The owner added you to this group chat/);
    }
  } finally { globalThis.fetch = original; if (key === undefined) delete process.env.OPENAI_API_KEY; else process.env.OPENAI_API_KEY = key; whatsappGroups().disable(group); await reminders.close(); sandboxes.stop(); }
});
