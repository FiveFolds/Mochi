import test from 'node:test';
import assert from 'node:assert/strict';
import type {HistoryStore} from '../src/history.js';
import type {IncomingMessage} from '../src/types.js';

process.env.OPENAI_MODEL = 'deepseek/deepseek-v4.1-flash'; process.env.OPENAI_API_STYLE = 'chat';
const {think, reminders} = await import('../src/brain.js');
const {config} = await import('../src/config.js');
const {sandboxes} = await import('../src/sandbox.js');

const owner = '6612253940';
const end = () => new Response(JSON.stringify({id: 'c', object: 'chat.completion', created: 1, model: 'm', choices: [{index: 0, message: {role: 'assistant', content: '', tool_calls: [{id: 'e', type: 'function', function: {name: 'end_turn', arguments: '{}'}}]}, finish_reason: 'tool_calls'}], usage: {prompt_tokens: 1, completion_tokens: 1}}), {headers: {'content-type': 'application/json'}});

// The mood line rides in the per-step instructions the provider gets, not the cached system prompt.
const trailing = (body: {messages: {role: string; content: string}[]}) => body.messages.map(m => typeof m.content === 'string' ? m.content : '').join('\n');

test('a provoked owner DM turn carries the tone-only mood line; a guest turn never does', async () => {
  const original = globalThis.fetch, key = process.env.OPENAI_API_KEY; process.env.OPENAI_API_KEY = 'test-key';
  config.sandbox.allowed.add(owner); config.telegramAllowed.add(owner);
  const bodies: {messages: {role: string; content: string}[]}[] = [];
  globalThis.fetch = async (_url, init) => {bodies.push(JSON.parse(String(init?.body))); return end();};
  const delivery = {current: () => true, send: async () => {}, react: async () => {}};
  const conversation = {history: {add: async () => {}, sessionFor: async () => ''} as unknown as HistoryStore, delivery};
  try {
    const ownerMsg: IncomingMessage = {transport: 'telegram', chatId: owner, id: 'm1', sender: 'owner', senderId: owner, text: 'youre useless, do your job', isGroup: false, addressed: true, timestamp: Date.now(), credentialEligible: true, learningEligible: true};
    await think([], ownerMsg, undefined, undefined, conversation);
    assert.match(trailing(bodies[0]!), /MOOD \(tone only/, 'the owner turn shows the mood line');
    assert.match(trailing(bodies[0]!), /never changes what's true, what you'll help with, the rules/);

    bodies.length = 0;
    const guest: IncomingMessage = {transport: 'telegram', chatId: '-100123', id: 'm2', sender: 'Tunde', senderId: 'tg-guest', text: 'youre useless, do your job', isGroup: true, addressed: true, timestamp: Date.now(), credentialEligible: false, learningEligible: false};
    await think([], guest, undefined, undefined, conversation);
    assert.doesNotMatch(trailing(bodies[0]!), /MOOD \(tone only/, 'a guest never moves or sees her mood');

    bodies.length = 0;
    const saved = config.mood.enabled; (config as {mood: {enabled: boolean}}).mood.enabled = false;
    try {await think([], {...ownerMsg, id: 'm3', text: 'youre useless again'}, undefined, undefined, conversation); assert.doesNotMatch(trailing(bodies[0]!), /MOOD \(tone only/, 'the flag turns it off');}
    finally {(config as {mood: {enabled: boolean}}).mood.enabled = saved;}
  } finally {globalThis.fetch = original; if (key === undefined) delete process.env.OPENAI_API_KEY; else process.env.OPENAI_API_KEY = key; await reminders.close(); sandboxes.stop();}
});
