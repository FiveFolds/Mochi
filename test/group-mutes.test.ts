import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { GroupMutes, muteTools } from '../src/group-mutes.js';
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
