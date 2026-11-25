import test from 'node:test';
import assert from 'node:assert/strict';
import type {HistoryStore, StoredMessage} from '../src/history.js';
import type {IncomingMessage} from '../src/types.js';

process.env.OPENAI_MODEL = 'deepseek/deepseek-v4.1-flash'; process.env.OPENAI_API_STYLE = 'chat';
const {think, reminders} = await import('../src/brain.js');
const {config} = await import('../src/config.js');
const {sandboxes} = await import('../src/sandbox.js');
const {whatsappGroups} = await import('../src/whatsapp-groups.js');

const group = '120363000000000009@g.us', owner = '6612253941';
const reply = (calls: {name: string; args: object}[]) => new Response(JSON.stringify({id: 'c', object: 'chat.completion', created: 1, model: 'm', choices: [{index: 0, message: {role: 'assistant', content: '', tool_calls: calls.map((c, i) => ({id: 'k' + i + Math.random(), type: 'function', function: {name: c.name, arguments: JSON.stringify(c.args)}}))}, finish_reason: 'tool_calls'}], usage: {prompt_tokens: 1, completion_tokens: 1}}), {headers: {'content-type': 'application/json'}});
const text = (body: {messages: {content: unknown}[]}) => body.messages.map(m => typeof m.content === 'string' ? m.content : '').join('\n');
const msg = (t: string, id = 'g' + Math.random()): IncomingMessage => ({transport: 'whatsapp', chatId: group, id, sender: 'owner', senderId: owner, text: t, isGroup: true, addressed: true, authenticatedOwner: true, timestamp: Date.now(), credentialEligible: false, learningEligible: false});
// A burst like Nov 18 in China: three people talking, and her on every other line.
const burst = (hers: number): StoredMessage[] => Array.from({length: 20}, (_, i): StoredMessage => i < hers * 2 && i % 2 ? {role: 'assistant', text: 'quip ' + i, at: Date.now() - (20 - i) * 1000} : {role: 'user', sender: ['owner', 'Null (guest)', 'marcel (guest)'][i % 3], senderId: [owner, 'wa-guest:1', 'wa-guest:2'][i % 3], text: 'chat ' + i, at: Date.now() - (20 - i) * 1000});

async function turn(history: StoredMessage[], script: (n: number) => Response, said = 'lol did you see that') {
  const bodies: {messages: {content: unknown}[]}[] = [], sent: string[] = [];
  const original = globalThis.fetch;
  globalThis.fetch = async (_url, init) => {const body = JSON.parse(String(init?.body)); bodies.push(body); return script(bodies.length);};
  try {
    await think(history, msg(said), undefined, undefined, {history: {add: async () => {}, sessionFor: async () => ''} as unknown as HistoryStore, delivery: {current: () => true, send: async (t: string) => {sent.push(t);}, react: async () => {}}});
  } finally {globalThis.fetch = original;}
  return {bodies, sent};
}

test('past her share of a busy group she is told to sit back; at a fair share she is not', async () => {
  const key = process.env.OPENAI_API_KEY; process.env.OPENAI_API_KEY = 'test-key';
  config.sandbox.allowed.add(owner); whatsappGroups().enable(group, owner);
  try {
    const loud = await turn(burst(10), () => reply([{name: 'end_turn', args: {}}]));
    assert.match(text(loud.bodies[0]!), /GROUP PACE: you sent 10 of the last 20 messages/);
    const fair = await turn(burst(4), () => reply([{name: 'end_turn', args: {}}]));
    assert.doesNotMatch(text(fair.bodies[0]!), /GROUP PACE/);
  } finally {if (key === undefined) delete process.env.OPENAI_API_KEY; else process.env.OPENAI_API_KEY = key; whatsappGroups().disable(group); await reminders.close(); sandboxes.stop();}
});

test('a group chat turn allows up to two natural bubbles; a third one is refused', async () => {
  const key = process.env.OPENAI_API_KEY; process.env.OPENAI_API_KEY = 'test-key';
  config.sandbox.allowed.add(owner); whatsappGroups().enable(group, owner);
  try {
    const r = await turn([], n =>
      n === 1 ? reply([{name: 'send_message', args: {text: 'take your time', finish_turn: false}}])
      : n === 2 ? reply([{name: 'send_message', args: {text: 'its only a photo', finish_turn: false}}])
      : n === 3 ? reply([{name: 'send_message', args: {text: 'also one more thing', finish_turn: true}}])
      : reply([{name: 'end_turn', args: {}}]),
      'can you tell me what you think of arch linux');
    // Up to 2 bubbles flow naturally like human batching; a 3rd bubble is refused and ends the turn.
    assert.deepEqual(r.sent, ['take your time', 'its only a photo']);
  } finally {if (key === undefined) delete process.env.OPENAI_API_KEY; else process.env.OPENAI_API_KEY = key; whatsappGroups().disable(group); await reminders.close(); sandboxes.stop();}
});

test('in a group a bubble marked progress cannot sneak a second line in; progress then result still works', async () => {
  const {chatTools} = await import('../src/chat-tools.js');
  const sent: string[] = [];
  const m: IncomingMessage = {transport: 'whatsapp', chatId: group, id: 'p1', sender: 'owner', senderId: owner, text: 'can you check the server', isGroup: true, addressed: true, authenticatedOwner: true, timestamp: Date.now(), credentialEligible: false, learningEligible: false};
  const tools = (() => chatTools(m, {} as never, {current: () => true, send: async (t: string) => {sent.push(t);}, react: async () => {}}, [], () => {}) as Record<string, {execute: (i: object, o: object) => Promise<unknown>}>);
  const a = tools();
  await a.send_message!.execute({text: 'she is one', purpose: 'chat', finish_turn: false}, {toolCallId: 't', messages: []});
  await assert.rejects(a.send_message!.execute({text: 'thats just a fact', purpose: 'progress'}, {toolCallId: 't', messages: []}), /Already said this turn/);
  const b = tools();
  await b.send_message!.execute({text: 'checking', purpose: 'progress'}, {toolCallId: 't', messages: []});
  await b.send_message!.execute({text: 'its up', purpose: 'answer'}, {toolCallId: 't', messages: []});
  assert.deepEqual(sent, ['she is one', 'checking', 'its up']);
});

// Two short lines send as two sequential bubbles like humans pressing Enter; a third line or follow-up is capped.
test('a group chat bubble with two short lines posts as two sequential bubbles, capping at two', async () => {
  const {chatTools} = await import('../src/chat-tools.js');
  const sent: string[] = [];
  const m: IncomingMessage = {transport: 'whatsapp', chatId: group, id: 'n1', sender: 'owner', senderId: owner, text: 'hows the shop', isGroup: true, addressed: true, authenticatedOwner: true, timestamp: Date.now(), credentialEligible: false, learningEligible: false};
  const tools = chatTools(m, {} as never, {current: () => true, send: async (t: string) => {sent.push(t);}, react: async () => {}}, [], () => {}, () => {}, () => true, undefined, undefined, undefined, true) as Record<string, {execute: (i: object, o: object) => Promise<unknown>}>;
  await tools.send_message!.execute({text: 'surviving lol\nthanksgiving orders are piling up', purpose: 'chat'}, {toolCallId: 't', messages: []});
  assert.deepEqual(sent, ['surviving lol', 'thanksgiving orders are piling up']);
  // Having already sent 2 bubbles from the split, a follow-up send_message is blocked at the 2-bubble cap.
  await assert.rejects(tools.send_message!.execute({text: 'extra bubble', purpose: 'chat'}, {toolCallId: 't2', messages: []}), /Already said this turn/);
  // Three lines on a non-casual group bubble trim cleanly to the first two lines.
  const sent2: string[] = [];
  const tools2 = chatTools(m, {} as never, {current: () => true, send: async (t: string) => {sent2.push(t);}, react: async () => {}}, [], () => {}) as Record<string, {execute: (i: object, o: object) => Promise<unknown>}>;
  await tools2.send_message!.execute({text: 'line one\nline two\nline three', purpose: 'chat'}, {toolCallId: 't3', messages: []});
  assert.deepEqual(sent2, ['line one', 'line two']);
});

test('in a chat turn a two-line reply labelled "answer" splits cleanly into two short bubbles', async () => {
  const {chatTools} = await import('../src/chat-tools.js');
  const sent: string[] = [];
  const m: IncomingMessage = {transport: 'whatsapp', chatId: group, id: 'w1', sender: 'owner', senderId: owner, text: 'why', isGroup: true, addressed: true, authenticatedOwner: true, timestamp: Date.now(), credentialEligible: false, learningEligible: false};
  const tools = chatTools(m, {} as never, {current: () => true, send: async (t: string) => {sent.push(t);}, react: async () => {}}, [], () => {}, () => {}, () => true, undefined, undefined, undefined, true) as Record<string, {execute: (i: object, o: object) => Promise<unknown>}>;
  await tools.send_message!.execute({text: 'ask him\ni didnt do anything', purpose: 'answer'}, {toolCallId: 't', messages: []});
  assert.deepEqual(sent, ['ask him', 'i didnt do anything']);
});

// Two independent clauses separated by a comma or period become two natural sequential bubbles in groups too.
test('in a group two independent clauses split into two back-to-back bubbles like human texting', async () => {
  const {chatTools} = await import('../src/chat-tools.js');
  const sent: string[] = [];
  const m: IncomingMessage = {transport: 'whatsapp', chatId: group, id: 'c1', sender: 'owner', senderId: owner, text: 'do you guys do apple pie?', isGroup: true, addressed: true, authenticatedOwner: true, timestamp: Date.now(), credentialEligible: false, learningEligible: false};
  const tools = chatTools(m, {} as never, {current: () => true, send: async (t: string) => {sent.push(t);}, react: async () => {}}, [], () => {}, () => {}, () => true, undefined, undefined, undefined, true) as Record<string, {execute: (i: object, o: object) => Promise<unknown>}>;
  await tools.send_message!.execute({text: 'always do, caramel one sells out first', purpose: 'chat'}, {toolCallId: 't', messages: []});
  assert.deepEqual(sent, ['always do', 'caramel one sells out first']);
});
