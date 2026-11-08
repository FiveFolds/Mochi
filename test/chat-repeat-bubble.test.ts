import test from 'node:test';
import assert from 'node:assert/strict';
import { chatTools, repeatsLast, sameThought } from '../src/chat-tools.js';
import type { IncomingMessage } from '../src/types.js';

test('a bubble that repeats the one just sent sends only what is new, or nothing', async () => {
  assert.equal(repeatsLast('morning', 'morning, finally awake huh'), 'finally awake huh');
  for (const [a, b] of [['morning', 'morning'], ['morning.', 'Morning!'], ['hey', 'hey you']]) assert.equal(repeatsLast(a, b), '', `${a} / ${b}`);
  for (const [a, b] of [[undefined, 'morning'], ['no', 'nope'], ['morning', 'mornings are rough']]) assert.equal(repeatsLast(a, b), undefined, `${a} / ${b}`);
  const incoming: IncomingMessage = { transport: 'telegram', chatId: '1', senderId: '1', sender: 'owner', id: 'm1', text: 'hi nino', isGroup: false, timestamp: 0 };
  const sent: string[] = [];
  const tools = chatTools(incoming, {} as never, { current: () => true, send: async (t: string) => { sent.push(t); }, react: async () => {} }, [], () => {});
  const send = (text: string) => tools.send_message.execute!({ text, purpose: 'chat', finish_turn: false }, { toolCallId: 't', messages: [] });
  await send('morning'); await send('morning, finally awake huh'); const again = await send('morning') as { sent: boolean };
  assert.deepEqual(sent, ['morning', 'finally awake huh']); assert.equal(again.sent, false);
});

test('another draft of a bubble already sent this turn is refused and ends the turn; a different thought is not', async () => {
  for (const [a, b] of [["then it's a nice mac, dumbass", "so it's a nice mac, good for you"], ["that's your own screen, i sent the pod one to your dm", "i sent the pod shot already, go check your dm"]]) assert.equal(sameThought(a, b), true, b);
  for (const [a, b] of [['morning', 'still waking up, you?'], ['cakes, tarts, croissants, the usual patisserie stuff', 'my lemon tart would ruin your week'], ['first thought', 'last thought'], ['choice 👍', 'choice 👎']]) assert.equal(sameThought(a, b), false, b);
  const incoming: IncomingMessage = { transport: 'telegram', chatId: '1', senderId: '1', sender: 'owner', id: 'm1', text: "THAT'S THE SERVER MAC", isGroup: false, timestamp: 0 };
  const sent: string[] = [];
  const tools = chatTools(incoming, {} as never, { current: () => true, send: async (t: string) => { sent.push(t); }, react: async () => {} }, [], () => {});
  const send = (text: string) => tools.send_message.execute!({ text, purpose: 'chat', finish_turn: false }, { toolCallId: 't', messages: [] });
  await send("then it's a nice mac, dumbass");
  await assert.rejects(send("so it's a nice mac, good for you"), /Already said this turn/);
  await send('anyway what do you want for dinner');
  assert.deepEqual(sent, ["then it's a nice mac, dumbass", 'anyway what do you want for dinner']);
});
