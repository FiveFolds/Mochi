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

test('a group chat turn delivers one bubble; a second one is refused', async () => {
  const key = process.env.OPENAI_API_KEY; process.env.OPENAI_API_KEY = 'test-key';
  config.sandbox.allowed.add(owner); whatsappGroups().enable(group, owner);
  try {
    const r = await turn([], n => n === 1 ? reply([{name: 'send_message', args: {text: 'take your time', finish_turn: false}}]) : n === 2 ? reply([{name: 'send_message', args: {text: 'its only a photo', finish_turn: true}}]) : reply([{name: 'end_turn', args: {}}]), 'can you tell me what you think of arch linux');
    // Without the group rule both went out ("take your time" then "its only a photo", Nov 18); the refused second bubble ends the turn.
    assert.deepEqual(r.sent, ['take your time']);
  } finally {if (key === undefined) delete process.env.OPENAI_API_KEY; else process.env.OPENAI_API_KEY = key; whatsappGroups().disable(group); await reminders.close(); sandboxes.stop();}
});

test('in a group a bubble marked progress cannot sneak a second line in; progress then result still works', async () => {
  const {chatTools} = await import('../src/chat-tools.js');
  const sent: string[] = [];
  const m: IncomingMessage = {transport: 'whatsapp', chatId: group, id: 'p1', sender: 'owner', senderId: owner, text: 'can you check the server', isGroup: true, addressed: true, authenticatedOwner: true, timestamp: Date.now(), credentialEligible: false, learningEligible: false};
  const tools = (() => chatTools(m, {} as never, {current: () => true, send: async (t: string) => {sent.push(t);}, react: async () => {}}, [], () => {}) as Record<string, {execute: (i: object, o: object) => Promise<unknown>}>);
  const a = tools();
  await a.send_message!.execute({text: 'she is one', purpose: 'chat', finish_turn: false}, {toolCallId: 't', messages: []});
  await assert.rejects(a.send_message!.execute({text: 'thats just a fact', purpose: 'progress'}, {toolCallId: 't', messages: []}), /in a group a reply is one message/);
  const b = tools();
  await b.send_message!.execute({text: 'checking', purpose: 'progress'}, {toolCallId: 't', messages: []});
  await b.send_message!.execute({text: 'its up', purpose: 'answer'}, {toolCallId: 't', messages: []});
  assert.deepEqual(sent, ['she is one', 'checking', 'its up']);
});

// Nov 18: "obama too⏎drone strike energy" was one send that posted as two messages (setup, then punchline).
test('a group chat bubble with a line break posts its first line only', async () => {
  const {chatTools} = await import('../src/chat-tools.js');
  const sent: string[] = [];
  const m: IncomingMessage = {transport: 'whatsapp', chatId: group, id: 'n1', sender: 'owner', senderId: owner, text: 'what about obama', isGroup: true, addressed: true, authenticatedOwner: true, timestamp: Date.now(), credentialEligible: false, learningEligible: false};
  const tools = chatTools(m, {} as never, {current: () => true, send: async (t: string) => {sent.push(t);}, react: async () => {}}, [], () => {}) as Record<string, {execute: (i: object, o: object) => Promise<unknown>}>;
  await tools.send_message!.execute({text: 'obama too\ndrone strike energy', purpose: 'chat'}, {toolCallId: 't', messages: []});
  assert.deepEqual(sent, ['obama too']);
});

test('in a chat turn a reply labelled "answer" still posts one line', async () => {
  const {chatTools} = await import('../src/chat-tools.js');
  const sent: string[] = [];
  const m: IncomingMessage = {transport: 'whatsapp', chatId: group, id: 'w1', sender: 'owner', senderId: owner, text: 'why', isGroup: true, addressed: true, authenticatedOwner: true, timestamp: Date.now(), credentialEligible: false, learningEligible: false};
  const tools = chatTools(m, {} as never, {current: () => true, send: async (t: string) => {sent.push(t);}, react: async () => {}}, [], () => {}, () => {}, () => true, undefined, undefined, undefined, true) as Record<string, {execute: (i: object, o: object) => Promise<unknown>}>;
  await tools.send_message!.execute({text: 'ask him\ni didnt do anything', purpose: 'answer'}, {toolCallId: 't', messages: []});
  assert.deepEqual(sent, ['ask him']);
});

// The texting split turned "no clue, ask him" into two messages in a group, after every check had passed.
test('in a group a comma does not become a second message', async () => {
  const {chatTools} = await import('../src/chat-tools.js');
  const sent: string[] = [];
  const m: IncomingMessage = {transport: 'whatsapp', chatId: group, id: 'c1', sender: 'owner', senderId: owner, text: 'why', isGroup: true, addressed: true, authenticatedOwner: true, timestamp: Date.now(), credentialEligible: false, learningEligible: false};
  const tools = chatTools(m, {} as never, {current: () => true, send: async (t: string) => {sent.push(t);}, react: async () => {}}, [], () => {}, () => {}, () => true, undefined, undefined, undefined, true) as Record<string, {execute: (i: object, o: object) => Promise<unknown>}>;
  await tools.send_message!.execute({text: 'no clue, ask him', purpose: 'chat'}, {toolCallId: 't', messages: []});
  assert.equal(sent.length, 1, JSON.stringify(sent));
});
