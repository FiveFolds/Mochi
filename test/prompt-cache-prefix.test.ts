import test from 'node:test';
import assert from 'node:assert/strict';
process.env.OPENAI_MODEL = 'deepseek/deepseek-v4.1-flash'; process.env.OPENAI_API_STYLE = 'chat'; process.env.OPENAI_REASONING_EFFORT = 'low';
const { think, reminders } = await import('../src/brain.js');
const { config } = await import('../src/config.js');
const { sandboxes } = await import('../src/sandbox.js');
// Providers cache the longest unchanged prompt prefix. Everything that does not change between turns must come before
// the history; the trailing runtime note is re-sent uncached on every model call, so it must stay small.
test('two turns in a chat share the whole prompt up to the new message, and the trailing per-step message is small', async () => {
  const bodies: string[] = [];
  config.telegramAllowed.add('1000001'); sandboxes.authorized = () => true;
  globalThis.fetch = (async (_u: unknown, init?: RequestInit) => { bodies.push(String(init?.body)); return new Response(JSON.stringify({ id: 'x', object: 'chat.completion', created: 1, model: 'm', choices: [{ index: 0, message: { role: 'assistant', content: '', tool_calls: [{ id: 'c', type: 'function', function: { name: 'end_turn', arguments: '{}' } }] }, finish_reason: 'tool_calls' }], usage: { prompt_tokens: 1, completion_tokens: 1 } }), { headers: { 'content-type': 'application/json' } }); }) as typeof fetch;
  const base = { transport: 'telegram' as const, chatId: '1000001', senderId: '1000001', sender: 'owner', isGroup: false, credentialEligible: true, learningEligible: false };
  const history = [{ role: 'user' as const, text: 'hey', at: Date.now() - 600000 }, { role: 'assistant' as const, text: 'hi', at: Date.now() - 590000 }];
  const delivery = { current: () => true, send: async () => {}, react: async () => {} };
  await think(history, { ...base, id: '10', text: 'check if the anime downloads finished', timestamp: Date.now() - 60000 }, undefined, undefined, { history: {} as never, delivery });
  const n1 = bodies.length;
  await think([...history, { role: 'user', text: 'check if the anime downloads finished', at: Date.now() - 60000 }, { role: 'assistant', text: 'on it', at: Date.now() - 50000 }], { ...base, id: '11', text: 'also what time is it in tokyo', timestamp: Date.now() }, undefined, undefined, { history: {} as never, delivery });
  const a = JSON.parse(bodies[0]!), b = JSON.parse(bodies[n1]!);
  const order = (x: any) => JSON.stringify({ model: x.model, tools: x.tools, messages: x.messages });
  const sa = order(a), sb = order(b); let i = 0; while (i < sa.length && sa[i] === sb[i]) i++;
  assert.equal(JSON.stringify(a.tools), JSON.stringify(b.tools), 'tool schemas are identical across turns');
  assert.equal(a.messages[0].content, b.messages[0].content, 'the system prompt is identical across turns');
  assert.ok(sa.slice(0, i).includes('(UTC)] hi'), 'the shared prefix reaches into the history');
  const trailing = (x: any) => String(x.messages.at(-1).content);
  assert.equal(a.messages.at(-1).role, 'user');
  assert.match(trailing(a), /^<runtime_instructions>/);
  assert.ok(trailing(a).length < 3000, `trailing per-step message is ${trailing(a).length} characters (it was 17.5k with the static rules in it)`);
  assert.match(a.messages[0].content, /DELIVERY OVERRIDE/, 'the delivery rules are in the cached system prompt');
  await reminders.close(); sandboxes.stop();
});

test('a full history window starts at an anchor, so sliding by one message keeps the same first message', async () => {
  const { stableWindow } = await import('../src/brain.js');
  const all = Array.from({ length: 60 }, (_, i) => ({ at: 1794000000000 + i * 1003, n: i }));
  const firsts: number[] = [];
  for (let end = 40; end <= 60; end++) { const w = stableWindow(all.slice(end - 40, end)); firsts.push(w[0]!.n); assert.ok(w.length >= 27 && w.at(-1)!.n === end - 1); }
  assert.ok(new Set(firsts).size <= 5, `the window start moved ${new Set(firsts).size} times in 21 turns`);
  const short = all.slice(0, 20);
  assert.equal(stableWindow(short), short, 'a short history is left whole');
});
