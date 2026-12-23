import test from 'node:test';
import assert from 'node:assert/strict';
import { chatTools, explicitMultiBubble } from '../src/chat-tools.js';
import type { HistoryStore, StoredMessage } from '../src/history.js';
import type { IncomingMessage } from '../src/types.js';

const options = { toolCallId: 't', messages: [] };

function delivery(sent: string[]) {
  return {
    current: () => true,
    send: async (text: string) => { sent.push(text); },
    react: async () => {},
  };
}

test('a reused bit only rejects casual turns that consulted no tool', async () => {
  const incoming: IncomingMessage = {
    transport: 'telegram', chatId: '1', senderId: '1', sender: 'owner', id: 'm1',
    text: "what's the update on that project i asked you about earlier today", isGroup: false, timestamp: 0,
  };
  const recent = [
    { role: 'assistant' as const, text: 'donkey business before', at: 1 },
    { role: 'assistant' as const, text: 'donkey business again', at: 2 },
  ] as StoredMessage[];
  const run = async (casual: boolean, toolBacked: boolean) => {
    const sent: string[] = [];
    const tools = chatTools(incoming, {} as HistoryStore, delivery(sent), recent, () => {},
      undefined, undefined, undefined, undefined, undefined, casual, undefined, () => toolBacked);
    const result = await Promise.resolve(tools.send_message.execute!({ text: 'the donkey thing is done', purpose: 'chat' }, options))
      .then(() => 'sent', error => String((error as Error).message));
    return { sent, result };
  };
  const nonCasual = await run(false, false);
  assert.equal(nonCasual.result, 'sent', 'a non-casual answer can repeat a technical term from earlier');
  assert.equal(nonCasual.sent.length, 1);
  const plainCasual = await run(true, false);
  assert.equal(plainCasual.sent.length, 0);
  assert.match(plainCasual.result, /donkey/);
  const toolBacked = await run(true, true);
  assert.equal(toolBacked.result, 'sent', 'a tool-backed follow-up answer is not a running bit');
  assert.equal(toolBacked.sent.length, 1);
});

test('an explicit multi-bubble request is not collapsed by the casual single-bubble guard', async () => {
  const incoming: IncomingMessage = {
    transport: 'telegram', chatId: '1', senderId: '1', sender: 'owner', id: 'm2',
    text: 'send it as two separate messages', isGroup: false, timestamp: 0,
  };
  const run = async (text: string) => {
    const sent: string[] = [];
    const tools = chatTools({ ...incoming, text }, {} as HistoryStore, delivery(sent), [], () => {},
      undefined, undefined, undefined, undefined, undefined, true);
    const send = (reply: string) => Promise.resolve(tools.send_message.execute!({ text: reply, purpose: 'chat' }, options))
      .then(() => 'sent', error => String((error as Error).message));
    return { sent, first: await send("mimo's efficient the way a bot lobby is"), second: await send("mimo's a spreadsheet with a prompt box") };
  };
  const requested = await run('send it as two separate messages');
  assert.equal(requested.first, 'sent');
  assert.equal(requested.second, 'sent', 'both requested bubbles are delivered even on the same subject');
  assert.equal(requested.sent.length, 2);
  const ordinary = await run('mimo is honestly way more efficient than the rest');
  assert.equal(ordinary.first, 'sent');
  assert.match(ordinary.second, /Already said this turn/);
  assert.equal(ordinary.sent.length, 1);
  assert.equal(explicitMultiBubble('send it as two separate messages'), true);
  assert.equal(explicitMultiBubble('one bubble per item'), true);
  assert.equal(explicitMultiBubble('reply in 3 messages'), true);
  assert.equal(explicitMultiBubble('mimo is honestly way more efficient than the rest'), false);
});

test('a tool-backed answer to a short follow-up is not capped to a few words', async () => {
  const incoming: IncomingMessage = {
    transport: 'discord', chatId: 'channel:1570078919405863073', senderId: '1', sender: 'owner', id: 'm3',
    text: 'How far', isGroup: true, authenticatedOwner: true, timestamp: 0,
  };
  const sent: string[] = [];
  const tools = chatTools(incoming, {} as HistoryStore, delivery(sent), [], () => {},
    undefined, undefined, undefined, undefined, undefined, true, undefined, () => true);
  const result = await Promise.resolve(tools.send_message.execute!(
    { text: 'the queue is still downloading with three episodes left', purpose: 'chat' }, options,
  )).then(() => 'sent', error => String((error as Error).message));
  assert.equal(result, 'sent');
  assert.deepEqual(sent, ['the queue is still downloading with three episodes left']);
});
