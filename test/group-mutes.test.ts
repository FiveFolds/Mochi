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
    const rude = msg('wa-guest:1', 'Kai (guest)', 'nino you suck');
    route(rude); route(msg('wa-guest:2', 'Tunde (guest)', 'lol'));
    const tools = muteTools(rude, mutes) as Record<string, { execute: (i: object, o: object) => Promise<Record<string, unknown>> }>;
    assert.ok(!tools.unmute_person, 'only the owner can unmute');
    assert.equal((await tools.mute_person!.execute({ minutes: 60 }, call)).muted, true);
    route(msg('wa-guest:1', 'Kai (guest)', 'nino answer me'));
    route(msg('wa-guest:2', 'Tunde (guest)', 'nino hi'));
    assert.deepEqual(turns, ['nino you suck', 'lol', 'nino hi'], 'Kai is muted, Tunde is not');
    await new Promise(resolve => setImmediate(resolve));
    assert.ok(recorded.includes('nino answer me'), 'still kept as context');

    const ownerMsg = msg('7000000032', 'owner', 'nino mute tunde', { authenticatedOwner: true });
    const ownerTools = muteTools(ownerMsg, mutes) as typeof tools;
    assert.equal((await ownerTools.mute_person!.execute({ minutes: 60 }, call)).muted, false, 'the owner is never muted');
    assert.equal((await ownerTools.mute_person!.execute({ who: 'tunde', minutes: 30 }, call)).who, 'Tunde (guest)');
    route(msg('wa-guest:2', 'Tunde (guest)', 'nino?'));
    assert.equal(turns.at(-1), 'nino hi');
    assert.equal((await tools.mute_person!.execute({ who: 'owner', minutes: 60 }, call)).muted, false, 'a guest cannot get her to mute the owner');
    route(ownerMsg); assert.equal(turns.at(-1), 'nino mute tunde', 'the owner always gets through');

    assert.deepEqual((await ownerTools.unmute_person!.execute({ who: 'tunde' }, call)).unmuted, ['Tunde (guest)']);
    route(msg('wa-guest:2', 'Tunde (guest)', 'nino back?')); assert.equal(turns.at(-1), 'nino back?');
    now += 61 * 60000;
    route(msg('wa-guest:1', 'Kai (guest)', 'nino sorry')); assert.equal(turns.at(-1), 'nino sorry', 'the mute ends on its own');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
