import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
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

test('an unrecognized or malformed chat id fails closed instead of being routed to another chat', async () => {
  const groupChat = 'channel:777777777777777777';
  discordGroups().enable(groupChat, owner);
  const sent: [string, string][] = [];
  const discord = { name: 'discord', send: async (chat: string, text: string) => { sent.push([chat, text]); }, groupTitle: (chat: string) => chat === groupChat ? 'Solo Group' : undefined } as unknown as Transport;
  registerChatTransports(new Map([['discord', discord]]));
  // Exactly one reachable chat: an unknown id must not fall back to it.
  const history = { ownerChats: async () => [{ chat: 'discord:' + groupChat, lastAt: Date.now() - 60000, people: ['Dan'], last: '' }] } as never;
  const group = { transport: 'discord', chatId: 'channel:888888888888888888', senderId: owner, sender: 'owner', id: 'm', text: 'send it', isGroup: true, authenticatedOwner: true, timestamp: 0 } as IncomingMessage;
  const tools = otherChatTools(group, history, owner, async () => {}) as Record<string, { execute: (i: object, o: object) => Promise<Record<string, unknown>> }>;
  const only = choice('discord:' + groupChat, 'group', 'Discord', ['Dan'], 'Solo Group');
  for (const chat of ['discord:channel:999999999999999999', 'whatsapp:999@g.us', randomUUID(), 'telegram:12345678', '-1001234567890']) {
    assert.equal(pickChat([only], chat), undefined, chat);
    const r = await tools.message_other_chat!.execute({ chat, text: 'x' }, call);
    assert.equal(r.sent, false, chat);
    assert.match(String(r.reason), /not an id of a chat|Not clear which chat/, chat);
  }
  assert.deepEqual(sent, [], 'nothing was sent to the fallback chat');
  // A name or description still resolves, and profiles the id path did not swallow it.
  assert.equal((await tools.message_other_chat!.execute({ chat: 'Solo Group', text: 'hi' }, call)).sent, true);
});

test('from a DM only an explicit group request opens a group; generic "there"/"them" and unjoined groups do not', async () => {
  const groupChat = 'channel:666666666666666666', joined = 'channel:555555555555555555';
  discordGroups().enable(groupChat, owner);
  const sent: [string, string][] = [];
  const discord = { name: 'discord', send: async (chat: string, text: string) => { sent.push([chat, text]); }, groupTitle: (chat: string) => chat === groupChat ? 'Friends' : undefined } as unknown as Transport;
  registerChatTransports(new Map([['discord', discord]]));
  const history = { ownerChats: async () => [
    { chat: 'discord:' + groupChat, lastAt: Date.now() - 60000, people: ['Ann'], last: '' },
    { chat: 'discord:' + joined, lastAt: Date.now() - 50000, people: ['Bob'], last: '' },
  ] } as never;
  const dm = { transport: 'discord', chatId: 'dm:1', senderId: owner, sender: 'owner', id: 'm', text: '', isGroup: false, authenticatedOwner: true, timestamp: 0 } as IncomingMessage;
  for (const text of ['send this there', 'tell them hi', 'post it in the other chat', 'put it everywhere']) {
    const tools = otherChatTools({ ...dm, text }, history, owner, async () => {}) as Record<string, { execute: (i: object, o: object) => Promise<Record<string, unknown>> }>;
    assert.equal((await tools.message_other_chat!.execute({ chat: 'Friends', text: 'x' }, call)).sent, false, text);
  }
  // A group she was never joined to is not in the choices at all, even when its id is exact.
  const tools = otherChatTools(dm, history, owner, async () => {}) as Record<string, { execute: (i: object, o: object) => Promise<Record<string, unknown>> }>;
  assert.equal((await tools.message_other_chat!.execute({ chat: 'discord:' + joined, text: 'x' }, call)).sent, false);
  // The owner naming the group or the group kind is an explicit request.
  for (const text of ['drop this in the gc', 'send it to Friends']) {
    const asked = otherChatTools({ ...dm, text }, history, owner, async () => {}) as typeof tools;
    assert.equal((await asked.message_other_chat!.execute({ chat: 'Friends', text: 'hi' }, call)).sent, true, text);
  }
  assert.deepEqual(sent.map(([chat]) => chat), [groupChat, groupChat]);
});

test('group pings resolve names against the sidecar member roster and report unknown names', async () => {
  const groupChat = 'channel:1324788711275106377';
  discordGroups().enable(groupChat, owner);
  const sent: [string, string][] = [], recorded: [string, string][] = [];
  const members = [
    { id: '1365151121735290932', name: 'lz (Lucas)' },
    { id: '1112392784117235752', name: 'makieify' },
    { id: '1124047438093766689', name: 'Marcos' },
    { id: '971762450212986982', name: 'Urosh' },
  ];
  const discord = {
    send: async (chat: string, text: string) => { sent.push([chat, text]); },
    groupTitle: (chat: string) => chat === groupChat ? 'RAM Altman fc' : undefined,
    groupMembers: (chat: string) => chat === groupChat ? members : [],
  } as unknown as Transport;
  registerChatTransports(new Map([['discord', discord]]));
  const history = { ownerChats: async () => [{ chat: 'discord:' + groupChat, lastAt: Date.now() - 60000, people: ['Marcos'], last: '' }] } as never;
  const dm = { transport: 'discord', chatId: 'dm:333333333333333333', senderId: owner, sender: 'owner', id: 'm', text: 'send it to RAM Altman fc and ping Lucas, makeify, Marcos, urosh', isGroup: false, authenticatedOwner: true, timestamp: 0 } as IncomingMessage;
  const tools = otherChatTools(dm, history, owner, async (key, text) => { recorded.push([key, text]); }) as Record<string, { execute: (i: object, o: object) => Promise<Record<string, unknown>> }>;
  const out = await tools.message_other_chat!.execute({ chat: 'RAM Altman fc', text: 'watch this', ping: ['Lucas', 'makeify', 'Marcos', 'urosh', 'nobody'] }, call);
  assert.equal(out.sent, true);
  assert.equal(out.pinged, 4);
  assert.deepEqual(out.missing, ['nobody']);
  assert.equal(sent.length, 1);
  assert.equal(sent[0]![1], '<@1365151121735290932> <@1112392784117235752> <@1124047438093766689> <@971762450212986982> watch this');
  assert.equal(recorded[0]![1], sent[0]![1]);

  const unknown = await tools.message_other_chat!.execute({ chat: 'RAM Altman fc', text: 'hello', ping: ['not-a-member'] }, call);
  assert.equal(unknown.sent, false);
  assert.match(String(unknown.reason), /Valid names: lz \(Lucas\), makieify, Marcos, Urosh/);
});
