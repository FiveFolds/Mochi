import test from 'node:test';
import assert from 'node:assert/strict';
import { chatTools, repeatsLast, sameThought } from '../src/chat-tools.js';
import type { IncomingMessage } from '../src/types.js';

test('a bubble that repeats the one just sent sends only what is new, or nothing', async () => {
  assert.equal(repeatsLast('morning', 'morning, finally awake huh'), 'finally awake huh');
  for (const [a, b] of [['morning', 'morning'], ['morning.', 'Morning!'], ['hey', 'hey you']]) assert.equal(repeatsLast(a, b), '', `${a} / ${b}`);
  for (const [a, b] of [[undefined, 'morning'], ['no', 'nope'], ['morning', 'mornings are rough']]) assert.equal(repeatsLast(a, b), undefined, `${a} / ${b}`);
  const incoming: IncomingMessage = { transport: 'telegram', chatId: '1', senderId: '1', sender: 'owner', id: 'm1', text: 'hi kamakura', isGroup: false, timestamp: 0 };
  const sent: string[] = [];
  const tools = chatTools(incoming, {} as never, { current: () => true, send: async (t: string) => { sent.push(t); }, react: async () => {} }, [], () => {});
  const send = (text: string) => tools.send_message.execute!({ text, purpose: 'chat', finish_turn: false }, { toolCallId: 't', messages: [] });
  await send('morning'); await send('morning, finally awake huh'); const again = await send('morning') as { sent: boolean };
  assert.deepEqual(sent, ['morning', 'finally awake huh']); assert.equal(again.sent, false);
});

test('another draft of a bubble already sent this turn is refused and ends the turn; a different thought is not', async () => {
  for (const [a, b] of [["then it's a nice mac, dumbass", "so it's a nice mac, good for you"], ["that's your own screen, i sent the pod one to your dm", "i sent the pod shot already, go check your dm"]]) assert.equal(sameThought(a, b), true, b);
  for (const [a, b] of [['morning', 'still waking up, you?'], ['cakes, tarts, croissants, the usual patisserie stuff', 'my lemon tart would ruin your week'], ['first thought', 'last thought'], ['choice 👍', 'choice 👎']]) assert.equal(sameThought(a, b), false, b);
  const incoming: IncomingMessage = { transport: 'telegram', chatId: '1', senderId: '1', sender: 'owner', id: 'm1', text: "THAT'S THE SERVER MAC, the one in the other room", isGroup: false, timestamp: 0 };
  const sent: string[] = [];
  const tools = chatTools(incoming, {} as never, { current: () => true, send: async (t: string) => { sent.push(t); }, react: async () => {} }, [], () => {});
  const send = (text: string) => tools.send_message.execute!({ text, purpose: 'chat', finish_turn: false }, { toolCallId: 't', messages: [] });
  await send("then it's a nice mac, dumbass");
  await assert.rejects(send("so it's a nice mac, good for you"), /Already said this turn/);
  await send('anyway what do you want for dinner');
  assert.deepEqual(sent, ["then it's a nice mac dumbass", 'anyway what do you want for dinner']);
});

test('in casual chat a second bubble on the same subject is another take, not a second thought', async () => {
  const { sameSubject } = await import('../src/chat-tools.js');
  assert.equal(sameSubject("mimo's efficient the way a bot lobby is", "mimo's a spreadsheet with a prompt box"), true);
  assert.equal(sameSubject("mimo's efficient the way a bot lobby is", 'efficient at being a glorified search bar'), true);
  assert.equal(sameSubject("nothing's playing, sent you the screen", 'every free tier runs out the second you actually need it'), false);
  assert.equal(sameSubject('fucking hopeless', 'that was fucking embarrassing'), false, 'a shared swear is not a subject');
  const incoming: IncomingMessage = { transport: 'telegram', chatId: '1', senderId: '1', sender: 'owner', id: 'm1', text: 'mimo is honestly way more efficient than the rest', isGroup: false, timestamp: 0 };
  const run = async (casual: boolean) => {
    const sent: string[] = [];
    const tools = chatTools(incoming, {} as never, { current: () => true, send: async (t: string) => { sent.push(t); }, react: async () => {} }, [], () => {}, () => {}, () => true, undefined, undefined, undefined, casual);
    const send = (text: string) => tools.send_message.execute!({ text, purpose: 'chat', finish_turn: false }, { toolCallId: 't', messages: [] });
    await send("mimo's efficient the way a bot lobby is");
    const second = await Promise.resolve(send("mimo's a spreadsheet with a prompt box")).then(() => 'sent', error => String((error as Error).message));
    return { sent, second };
  };
  const casual = await run(true);
  assert.equal(casual.sent.length, 1); assert.match(casual.second, /Already said this turn/);
  assert.equal((await run(false)).sent.length, 2, 'outside casual chat two bubbles may share a subject');
});

test('casual bubbles carry commas and apostrophes the way a text does', async () => {
  const { textLike, bubbleParts, loosePunctuation } = await import('../src/texting.js');
  assert.equal(textLike('Nah, that is not happening'), 'nah that is not happening');
  assert.equal(textLike('told you, dumbass'), 'told you dumbass');
  assert.deepEqual(bubbleParts(textLike('muted, have fun', false, true)), ['muted', 'have fun']);
  assert.equal(textLike('if you want, i can redo it', false, true), 'if you want i can redo it');
  assert.equal(textLike('muted, have fun'), 'muted, have fun', 'only casual chat splits a pause into two bubbles');
  assert.equal(textLike('cakes, tarts, croissants', false, true), 'cakes, tarts, croissants', 'a list keeps its commas');
  assert.equal(textLike('nah, it is fine', true), 'nah, it is fine', 'answers are left as written');
  const dropped = ["i'm not doing that", "that's your problem", "don't care", "you're late", "can't be bothered"].map(t => loosePunctuation(t)).filter(t => !t.includes("'")).length;
  assert.ok(dropped >= 1 && dropped <= 4, `some contractions lose the apostrophe and some keep it (${dropped} of 5)`);
  assert.equal(loosePunctuation("he's fine"), "he's fine", 'only unambiguous contractions');
});
