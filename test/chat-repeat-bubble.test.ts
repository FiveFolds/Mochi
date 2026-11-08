import test from 'node:test';
import assert from 'node:assert/strict';
import { chatTools, repeatsLast } from '../src/chat-tools.js';
import type { IncomingMessage } from '../src/types.js';

test('a bubble that repeats the one just sent sends only what is new, or nothing', async () => {
  assert.equal(repeatsLast('morning', 'morning, finally awake huh'), 'finally awake huh');
  for (const [a, b] of [['morning', 'morning'], ['morning.', 'Morning!'], ['hey', 'hey you']]) assert.equal(repeatsLast(a, b), '', `${a} / ${b}`);
  for (const [a, b] of [[undefined, 'morning'], ['no', 'nope'], ['morning', 'mornings are rough']]) assert.equal(repeatsLast(a, b), undefined, `${a} / ${b}`);
  const incoming: IncomingMessage = { transport: 'telegram', chatId: '1', senderId: '1', sender: 'owner', id: 'm1', text: 'hi nino', isGroup: false, timestamp: 0 };
  const sent: string[] = [];
  const tools = chatTools(incoming, {} as never, { current: () => true, send: async (t: string) => { sent.push(t); }, react: async () => {} }, [], () => {});
  const send = (text: string) => tools.send_message.execute!({ text, purpose: 'chat', finish_turn: false }, { toolCallId: 't', messages: [] }) as Promise<{ sent: boolean }>;
  await send('morning'); await send('morning, finally awake huh'); const again = await send('morning');
  assert.deepEqual(sent, ['morning', 'finally awake huh']); assert.equal(again.sent, false);
});
