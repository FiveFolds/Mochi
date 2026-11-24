import test from 'node:test';
import assert from 'node:assert/strict';
import { otherChatTools, pickChat, registerChatTransports, type ChatChoice } from '../src/other-chats.js';
import { discordGroups } from '../src/whatsapp-groups.js';
import type { IncomingMessage, Transport } from '../src/types.js';

const owner = 'discord-333333333333333333', call = { toolCallId: 't', messages: [] };
const choice = (id: string, kind: ChatChoice['kind'], app: string, people: string[], title?: string): ChatChoice => ({ id, kind, app, people, ...(title ? { title } : {}), lastActive: '5 min ago', last: '' });

test('she finds the chat he means by name, by someone in it, by app or as the other group, and asks when it is unclear', () => {
  const devChat = choice('discord:channel:111111111111111111', 'group', 'Discord', ['Dan', 'Eve'], 'Dev Chat'), sam = choice('discord:channel:222222222222222222', 'group', 'Discord', ['Sam']), wa = choice('whatsapp:1203@g.us', 'group', 'WhatsApp', ['Bob', 'Carol']), dm = choice('discord:dm:333333333333333333', 'private chat', 'Discord', []), wadm = choice('whatsapp:9001@lid', 'private chat', 'WhatsApp', []);
  const all = [devChat, sam, wa, dm, wadm];
  assert.equal(pickChat(all, 'Dev Chat'), devChat);
  assert.equal(pickChat(all, 'the one with sam'), sam);
  assert.equal(pickChat(all, 'the whatsapp gc'), wa);
  assert.equal(pickChat(all, 'my whatsapp dm'), wadm);
  assert.equal(pickChat(all, 'discord:channel:222222222222222222'), sam, 'an id from the list');
  assert.equal(pickChat(all, 'the other gc'), undefined, 'three groups: ask which');
  assert.equal(pickChat([devChat, dm], 'the other gc'), devChat, 'only one other group');
  assert.equal(pickChat(all, 'my dm'), undefined, 'two private chats: ask which');
});

test('the message goes to that chat and into its history; a DM turn reaches a group only when he asks; two per turn', async () => {
  discordGroups().enable('channel:111111111111111111', owner);
  const sent: [string, string][] = [], recorded: [string, string][] = [];
  const discord = { name: 'discord', send: async (chat: string, text: string) => { sent.push([chat, text]); }, groupTitle: (chat: string) => chat === 'channel:111111111111111111' ? 'Dev Chat' : undefined } as unknown as Transport;
  registerChatTransports(new Map([['discord', discord]]));
  const history = { ownerChats: async () => [
    { chat: 'discord:channel:111111111111111111', lastAt: Date.now() - 60000, people: ['Dan'], last: 'Dan: lmao' },
    { chat: 'discord:dm:333333333333333333', lastAt: Date.now() - 120000, people: [], last: 'the owner: hi' },
    { chat: 'discord:channel:444444444444444444', lastAt: Date.now() - 1000, people: ['x'], last: '' },
  ] } as never;
  const fromGroup = { transport: 'discord', chatId: 'channel:222222222222222222', senderId: owner, sender: 'owner', id: 'm', text: 'kamakura go to Dev Chat and say hi acting like a teacher', isGroup: true, authenticatedOwner: true, timestamp: 0 } as IncomingMessage;
  const tools = otherChatTools(fromGroup, history, owner, async (key, text) => { recorded.push([key, text]); }) as Record<string, { execute: (i: object, o: object) => Promise<Record<string, unknown>> }>;
  assert.deepEqual(await tools.message_other_chat!.execute({ chat: 'Dev Chat', text: 'good morning class' }, call), { sent: true, to: 'Dev Chat (Discord group)' });
  assert.deepEqual(sent, [['channel:111111111111111111', 'good morning class']]);
  assert.deepEqual(recorded, [['discord:channel:111111111111111111', 'good morning class']]);
  const unclear = await tools.message_other_chat!.execute({ chat: 'somewhere', text: 'x' }, call);
  assert.equal(unclear.sent, false); assert.deepEqual((unclear.chats as ChatChoice[]).map(c => c.id), ['discord:channel:111111111111111111', 'discord:dm:333333333333333333'], 'a group she left is not offered');
  await tools.message_other_chat!.execute({ chat: 'my dm', text: 'one' }, call);
  assert.match(String((await tools.message_other_chat!.execute({ chat: 'Dev Chat', text: 'three' }, call)).reason), /per turn/);

  const fromDM = { ...fromGroup, chatId: 'dm:333333333333333333', isGroup: false, text: 'lol what did he say' } as IncomingMessage;
  const dmTools = otherChatTools(fromDM, history, owner, async () => {}) as typeof tools;
  assert.match(String((await dmTools.message_other_chat!.execute({ chat: 'Dev Chat', text: 'private stuff' }, call)).reason), /only when he asks/);
  const asked = otherChatTools({ ...fromDM, text: 'tell the gc i said hi' }, history, owner, async () => {}) as typeof tools;
  assert.equal((await asked.message_other_chat!.execute({ chat: 'Dev Chat', text: 'alice says hi' }, call)).sent, true);
});
