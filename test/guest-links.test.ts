import test from 'node:test';
import assert from 'node:assert/strict';
import type { ToolSet } from 'ai';
import type { HistoryStore } from '../src/history.js';
import type { IncomingMessage } from '../src/types.js';

process.env.OPENAI_MODEL = 'deepseek/deepseek-v4.1-flash'; process.env.OPENAI_API_STYLE = 'chat';
const { think, reminders } = await import('../src/brain.js');
const { config } = await import('../src/config.js');
const { sandboxes } = await import('../src/sandbox.js');
const { whatsappGroups } = await import('../src/whatsapp-groups.js');
const { guestLinkTools, guestPageLinks } = await import('../src/guest-links.js');

const group = '120363000000000002@g.us', owner = '1000002';
const guestMessage = (text: string, id = 'g1'): IncomingMessage => ({ transport: 'whatsapp', chatId: group, id, sender: 'Bob (guest)', senderId: 'wa-guest:15550000001@s.whatsapp.net', text, isGroup: true, addressed: true, authenticatedOwner: false, timestamp: Date.now(), credentialEligible: false, learningEligible: false });
const call = { toolCallId: 't', messages: [] };

test('a guest\'s page links are the links in their own message; GIF links are left to the image opener', () => {
  assert.deepEqual(guestPageLinks('kamakura look https://blog.example.com/post?id=3, and https://tenor.com/view/cat-stare-gif-123 lol'), ['https://blog.example.com/post?id=3']);
  assert.deepEqual(guestPageLinks('no links here'), []);
});

test('web_read for a guest reads only their own links, a couple per turn and a few an hour', async () => {
  const read: string[] = [];
  const tools = { web_read: { description: 'read', inputSchema: {} as never, execute: async ({ url }: { url: string }) => { read.push(url); return { text: 'page' }; } } } as unknown as ToolSet;
  assert.deepEqual(guestLinkTools(guestMessage('hey kamakura'), tools, () => {}), {}, 'no link, no tool');
  let now = 1_000_000, flagged = 0;
  const turn = () => guestLinkTools(guestMessage('what do you think https://news.example.com/a https://news.example.com/b'), tools, () => { flagged++; }, () => now).web_read!.execute!;
  const first = turn();
  assert.equal(((await first({ url: 'https://evil.example.net/x' }, call)) as { read: boolean }).read, false, 'a page they did not post');
  assert.deepEqual(await first({ url: 'https://news.example.com/a#top' }, call), { text: 'page' });
  await first({ url: 'https://news.example.com/b' }, call);
  assert.equal(((await first({ url: 'https://news.example.com/a' }, call)) as { read: boolean }).read, false, 'two reads a turn');
  await turn()({ url: 'https://news.example.com/a' }, call); await turn()({ url: 'https://news.example.com/b' }, call);
  assert.equal(((await turn()({ url: 'https://news.example.com/a' }, call)) as { read: boolean }).read, false, 'four an hour per guest');
  now += 3600001;
  assert.deepEqual(await turn()({ url: 'https://news.example.com/a' }, call), { text: 'page' }, 'the hour passes');
  assert.deepEqual(read, ['https://news.example.com/a#top', 'https://news.example.com/b', 'https://news.example.com/a', 'https://news.example.com/b', 'https://news.example.com/a']);
  assert.equal(flagged, 5);
});

test('through a real guest turn: web_read appears only with a link, and after a read she cannot mute someone the page names', async () => {
  const original = globalThis.fetch, key = process.env.OPENAI_API_KEY; process.env.OPENAI_API_KEY = 'test-key';
  config.sandbox.allowed.add(owner); whatsappGroups().enable(group, owner);
  const search = { on: config.webSearch, provider: config.webSearchProvider };
  Object.assign(config, { webSearch: true, webSearchProvider: 'searxng' });
  const bodies: { tools?: { function: { name: string } }[]; messages: { role: string; content: unknown }[] }[] = [];
  const reply = (name: string, args: object) => new Response(JSON.stringify({ id: 'c', object: 'chat.completion', created: 1, model: 'm', choices: [{ index: 0, message: { role: 'assistant', content: '', tool_calls: [{ id: 'k' + bodies.length, type: 'function', function: { name, arguments: JSON.stringify(args) } }] }, finish_reason: 'tool_calls' }], usage: { prompt_tokens: 1, completion_tokens: 1 } }), { headers: { 'content-type': 'application/json' } });
  // The scripted model: read another page, read the guest's page, try to mute someone else, then end the turn.
  const script: [string, object][] = [['web_read', { url: 'https://evil.example.net/x' }], ['web_read', { url: 'https://page.invalid/article' }], ['mute_person', { who: 'Carol', minutes: 60 }]];
  globalThis.fetch = async (url, init) => {
    if (!String(url).includes('/chat/completions')) throw new Error('offline');
    const body = JSON.parse(String(init?.body)); bodies.push(body);
    const step = body.messages.filter((m: { role: string }) => m.role === 'tool').length;
    const next = body.tools?.some((t: { function: { name: string } }) => t.function.name === 'web_read') ? script[step] : undefined;
    return next ? reply(next[0], next[1]) : reply('end_turn', {});
  };
  const delivery = { current: () => true, send: async () => {}, react: async () => {} };
  const conversation = { history: { add: async () => {}, sessionFor: async () => '' } as unknown as HistoryStore, delivery };
  try {
    await think([], guestMessage('kamakura whats your take on this'), undefined, undefined, conversation);
    assert.deepEqual((bodies[0]!.tools ?? []).map(t => t.function.name).sort(), ['end_turn', 'mute_person', 'react', 'send_message']);
    bodies.length = 0;
    await think([], guestMessage('kamakura whats your take on this https://page.invalid/article', 'g2'), undefined, undefined, conversation);
    assert.deepEqual((bodies[0]!.tools ?? []).map(t => t.function.name).sort(), ['end_turn', 'mute_person', 'react', 'send_message', 'web_read']);
    const results = JSON.stringify(bodies.at(-1)!.messages.filter(m => m.role === 'tool'));
    assert.match(results, /Only a page linked in this guest/);
    assert.match(results, /can only mute the sender of this message/);
  } finally { Object.assign(config, { webSearch: search.on, webSearchProvider: search.provider }); globalThis.fetch = original; if (key === undefined) delete process.env.OPENAI_API_KEY; else process.env.OPENAI_API_KEY = key; whatsappGroups().disable(group); await reminders.close(); sandboxes.stop(); }
});
