import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { GroupMutes, isMuteProtected, muteTools } from '../src/group-mutes.js';
import { groupRouter } from '../src/group-routing.js';
import type { IncomingMessage } from '../src/types.js';

const call = { toolCallId: 't', messages: [] };
const msg = (senderId: string, sender: string, text: string, extra: Partial<IncomingMessage> = {}): IncomingMessage => ({ transport: 'whatsapp', chatId: '1203@g.us', id: Math.random().toString(36), sender, senderId, isGroup: true, addressed: true, authenticatedOwner: false, text, timestamp: Date.now(), ...extra });

test('once she mutes someone their messages stop starting turns until it ends; the owner can never be muted and can unmute', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'mutes-')); let now = Date.now();
  const mutes = new GroupMutes(join(dir, 'm.json'), () => now), turns: string[] = [], recorded: string[] = [];
  const route = groupRouter(m => turns.push(m.text), m => recorded.push(m.text), 60, () => now, mutes);
  try {
    const rude = msg('wa-guest:1', 'Bob (guest)', 'kamakura you suck');
    route(rude); route(msg('wa-guest:2', 'Carol (guest)', 'lol'));
    const tools = muteTools(rude, mutes) as Record<string, { execute: (i: object, o: object) => Promise<Record<string, unknown>> }>;
    assert.ok(!tools.unmute_person, 'only the owner can unmute');
    assert.equal((await tools.mute_person!.execute({ minutes: 60 }, call)).muted, true);
    route(msg('wa-guest:1', 'Bob (guest)', 'kamakura answer me'));
    route(msg('wa-guest:2', 'Carol (guest)', 'kamakura hi'));
    assert.deepEqual(turns, ['kamakura you suck', 'lol', 'kamakura hi'], 'Bob is muted, Carol is not');
    await new Promise(resolve => setImmediate(resolve));
    assert.ok(recorded.includes('kamakura answer me'), 'still kept as context');

    const ownerMsg = msg('1000001', 'owner', 'kamakura mute carol', { authenticatedOwner: true });
    const ownerTools = muteTools(ownerMsg, mutes) as typeof tools;
    assert.equal((await ownerTools.mute_person!.execute({ minutes: 60 }, call)).muted, false, 'the owner is never muted');
    assert.equal((await ownerTools.mute_person!.execute({ who: 'carol', minutes: 30 }, call)).who, 'Carol (guest)');
    route(msg('wa-guest:2', 'Carol (guest)', 'kamakura?'));
    assert.equal(turns.at(-1), 'kamakura hi');
    assert.equal((await tools.mute_person!.execute({ who: 'owner', minutes: 60 }, call)).muted, false, 'a guest cannot get her to mute the owner');
    route(ownerMsg); assert.equal(turns.at(-1), 'kamakura mute carol', 'the owner always gets through');

    assert.deepEqual((await ownerTools.unmute_person!.execute({ who: 'carol' }, call)).unmuted, ['Carol (guest)']);
    route(msg('wa-guest:2', 'Carol (guest)', 'kamakura back?')); assert.equal(turns.at(-1), 'kamakura back?');
    now += 61 * 60000;
    route(msg('wa-guest:1', 'Bob (guest)', 'kamakura sorry')); assert.equal(turns.at(-1), 'kamakura sorry', 'the mute ends on its own');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('a long back-and-forth with one guest is counted for her and then cools; the owner is never cooled', async () => {
  const { EXCHANGE_LIMIT } = await import('../src/group-routing.js');
  const dir = mkdtempSync(join(tmpdir(), 'mutes-')); let now = Date.now();
  const turns: IncomingMessage[] = [];
  const route = groupRouter(m => turns.push(m), () => {}, 60, () => now, new GroupMutes(join(dir, 'm.json'), () => now));
  try {
    for (let i = 0; i < EXCHANGE_LIMIT + 2; i++) { route(msg('wa-guest:9', 'Dan (guest)', `rat ${i}`)); now += 5000; }
    assert.equal(turns.length, EXCHANGE_LIMIT, 'the bot stops getting turns');
    assert.deepEqual(turns.map(t => t.exchangeStreak), Array.from({ length: EXCHANGE_LIMIT }, (_, i) => i + 1));
    for (let i = 0; i < EXCHANGE_LIMIT + 2; i++) route(msg('1000001', 'owner', `kamakura ${i}`, { authenticatedOwner: true }));
    assert.equal(turns.length, EXCHANGE_LIMIT * 2 + 2, 'the owner always gets through');
    now += 4 * 60000; route(msg('wa-guest:9', 'Dan (guest)', 'back'));
    assert.equal(turns.at(-1)!.exchangeStreak, 1, 'cooled down after a few quiet minutes');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('GROUP_MUTE_PROTECTED prevents muting listed Discord/WhatsApp users by ID while ignoring display names and wildcards', async () => {
  assert.equal(isMuteProtected('discord-guest:123456789012345678', ['123456789012345678']), true);
  assert.equal(isMuteProtected('discord-guest:123456789012345678', ['discord-guest:123456789012345678']), true);
  assert.equal(isMuteProtected('wa-guest:15551234567@s.whatsapp.net', ['+15551234567']), true);
  assert.equal(isMuteProtected('wa-guest:15551234567@s.whatsapp.net', ['15551234567@s.whatsapp.net']), true);
  assert.equal(isMuteProtected('wa-guest:987654321@lid', ['987654321@lid']), true);
  assert.equal(isMuteProtected('discord-guest:999999999999999999', ['*']), false, 'wildcard never protects everyone');
  assert.equal(isMuteProtected('discord-guest:999999999999999999', ['123456789012345678']), false);

  const dir = mkdtempSync(join(tmpdir(), 'mutes-protected-')); let now = Date.now();
  const protectedSet = new Set<string>(['123456789012345678', '+15551234567']);
  const mutes = new GroupMutes(join(dir, 'm.json'), () => now, () => protectedSet);
  const turns: string[] = [];
  const route = groupRouter(m => turns.push(m.text), () => {}, 60, () => now, mutes);
  type Exec = Record<string, { execute: (i: object, o: object) => Promise<Record<string, unknown>> }>;
  try {
    const vipDiscord = msg('discord-guest:123456789012345678', 'Alice (guest)', 'kamakura hi', { transport: 'discord', chatId: 'channel:555555555555555555' });
    const otherDiscord = msg('discord-guest:999999999999999999', '123456789012345678 (guest)', 'kamakura spoof', { transport: 'discord', chatId: 'channel:555555555555555555' });
    const vipWa = msg('wa-guest:15551234567@s.whatsapp.net', 'Mina (guest)', 'kamakura hey');
    const regularWa = msg('wa-guest:15559999999@s.whatsapp.net', 'Dave (guest)', 'kamakura yo');

    route(vipDiscord); route(otherDiscord); route(vipWa); route(regularWa);

    // Direct self-mute of protected Discord sender is rejected, and protected guest still has no unmute_person tool.
    const vipTools = muteTools(vipDiscord, mutes) as Exec;
    assert.ok(!vipTools.unmute_person, 'protected guests do not gain owner tools');
    const directRes = await vipTools.mute_person!.execute({ minutes: 60 }, call);
    assert.equal(directRes.muted, false);
    assert.match(String(directRes.reason), /protected/i);

    // Muting a protected person by name (even from an owner turn) is rejected.
    const ownerWa = msg('1000001', 'owner', 'kamakura mute mina', { authenticatedOwner: true });
    const ownerTools = muteTools(ownerWa, mutes) as Exec;
    const byNameRes = await ownerTools.mute_person!.execute({ who: 'mina', minutes: 60 }, call);
    assert.equal(byNameRes.muted, false);
    assert.match(String(byNameRes.reason), /protected/i);

    // A guest spoofing a protected ID as their display name can still be muted.
    const spoofTools = muteTools(otherDiscord, mutes) as Exec;
    assert.equal((await spoofTools.mute_person!.execute({ minutes: 60 }, call)).muted, true);
    route(msg('discord-guest:999999999999999999', '123456789012345678 (guest)', 'kamakura blocked', { transport: 'discord', chatId: 'channel:555555555555555555' }));
    assert.ok(!turns.includes('kamakura blocked'), 'spoofed display name is still muted');

    // Hot-adding an already-muted guest to the protected list immediately unblocks them.
    const daveTools = muteTools(regularWa, mutes) as Exec;
    assert.equal((await daveTools.mute_person!.execute({ minutes: 60 }, call)).muted, true);
    route(msg('wa-guest:15559999999@s.whatsapp.net', 'Dave (guest)', 'kamakura muted now'));
    assert.ok(!turns.includes('kamakura muted now'));
    protectedSet.add('+15559999999');
    route(msg('wa-guest:15559999999@s.whatsapp.net', 'Dave (guest)', 'kamakura unblocked via list'));
    assert.equal(turns.at(-1), 'kamakura unblocked via list');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
