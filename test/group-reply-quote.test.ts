import test from 'node:test';
import assert from 'node:assert/strict';
import { busyGroup, chatTools } from '../src/chat-tools.js';
import type { IncomingMessage } from '../src/types.js';
import type { StoredMessage } from '../src/history.js';

const call = { toolCallId: 't', messages: [] };
const msg = (over: Partial<IncomingMessage> = {}): IncomingMessage => ({ transport: 'discord', chatId: 'channel:1', id: '1569459740189392900', senderId: 'discord-guest:9', sender: 'bob (guest)', text: 'kamakura do you like rust', isGroup: true, timestamp: 0, ...over });
const row = (senderId: string | undefined, role: 'user' | 'assistant' = 'user'): StoredMessage => ({ role, senderId, text: 'x', at: 0, id: String(Math.random()) });

test('a busy group gets a quoted reply; a one-to-one exchange or a DM does not', () => {
  assert.equal(busyGroup(msg(), [row('discord-guest:7'), row('discord-guest:9')]), true, 'someone else spoke just before');
  assert.equal(busyGroup(msg(), [row('discord-guest:9'), row(undefined, 'assistant'), row('discord-guest:9')]), false, 'only the sender and her');
  assert.equal(busyGroup(msg({ replyContext: { id: 'q', text: 'hi', toHer: true } }), []), true, 'a reply is answered as a reply');
  assert.equal(busyGroup(msg({ isGroup: false }), [row('discord-guest:7')]), false);
  assert.equal(busyGroup(msg(), [row('discord-guest:7'), row('a'), row('b'), row('c'), row('discord-guest:9'), row(undefined, 'assistant'), row('discord-guest:9'), row(undefined, 'assistant')]), false, 'only the last four messages count');
});

test('her first bubble quotes the message; her own reply_to wins; an expired quote falls back to a plain message', async () => {
  const sent: [string, string | undefined][] = [];
  let expired = false;
  const delivery = { current: () => true, send: async (t: string, id?: string) => { sent.push([t, id]); }, react: async () => {}, preflight: (_k: string, id?: string) => { if (id && expired) throw new Error('Group target unavailable'); } };
  const busy = [row('discord-guest:7'), row('discord-guest:9')];
  const tools = chatTools(msg(), {} as never, delivery, busy, () => {}) as Record<string, { execute: (i: object, o: object) => Promise<unknown> }>;
  await tools.send_message!.execute({ text: 'no and youre done talking to me', purpose: 'chat', finish_turn: false }, call);
  // First bubble quotes the message; an optional second bubble sends plain right after; a third is blocked.
  await tools.send_message!.execute({ text: 'rust is fine i guess', purpose: 'chat', finish_turn: true }, call);
  assert.deepEqual(sent, [['no and youre done talking to me', '1569459740189392900'], ['rust is fine i guess', undefined]], 'only the first bubble quotes the message');
  await assert.rejects(tools.send_message!.execute({ text: 'and another thing', purpose: 'chat' }, call), /Already said this turn/);
  sent.length = 0; expired = true;
  const late = chatTools(msg(), {} as never, delivery, busy, () => {}) as typeof tools;
  await late.send_message!.execute({ text: 'took me a minute', purpose: 'chat' }, call);
  assert.deepEqual(sent, [['took me a minute', undefined]]);
  sent.length = 0; expired = false;
  const quiet = chatTools(msg(), {} as never, delivery, [row('discord-guest:9')], () => {}) as typeof tools;
  await quiet.send_message!.execute({ text: 'nah', purpose: 'chat' }, call);
  assert.deepEqual(sent, [['nah', undefined]]);
});

test('a quote the platform refuses is sent again plain; a turn where every send was refused gets the failure notice', async () => {
  const { DeliveryRefusedError } = await import('../src/delivery-preflight.js');
  const { replyFailureGate } = await import('../src/reply-failure.js');
  const sent: [string, string | undefined][] = [];
  const delivery = { current: () => true, react: async () => {}, send: async (t: string, id?: string) => { if (id) throw new DeliveryRefusedError(); sent.push([t, id]); } };
  const tools = chatTools(msg(), {} as never, delivery, [row('discord-guest:7'), row('discord-guest:9')], () => {}) as Record<string, { execute: (i: object, o: object) => Promise<unknown> }>;
  await tools.send_message!.execute({ text: 'here', purpose: 'chat' }, call);
  assert.deepEqual(sent, [['here', undefined]]);

  const gate = replyFailureGate(() => true);
  gate.deliveryStarted(); gate.deliveryRefused();
  assert.equal(gate.noticeKind(new Error('Reply could not be delivered')), 'failure', 'nothing went out: say something broke');
  const partly = replyFailureGate(() => true);
  partly.deliveryStarted(); partly.deliveryRefused(); partly.deliveryStarted(); partly.deliveryConfirmed();
  assert.equal(partly.noticeKind(new Error('x')), undefined, 'something went out: no notice');
  const unsure = replyFailureGate(() => true);
  unsure.deliveryStarted();
  assert.equal(unsure.noticeKind(new Error('Discord delivery unconfirmed, do not retry')), undefined, 'unconfirmed delivery is never followed by a notice');
});
