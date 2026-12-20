import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { config } from '../src/config.js';
import { discordConfig } from '../src/discord-config.js';
import { DiscordSelfTransport } from '../src/transports/discord-self.js';
import { discordGroups } from '../src/whatsapp-groups.js';
import { groupControl, localDMOwner, uploadScope } from '../src/local-dm-context.js';
import { contextOwner } from '../src/owner-context.js';
import { canWork } from '../src/work-tools.js';
import type { IncomingMessage } from '../src/types.js';

const a = '111111111111111111', self = '333333333333333333', owner = '91', guest = '555555555555555555', channel = '777777777777777777', chat = 'channel:' + channel;
const env = { DISCORD_ENABLED: 'false', DISCORD_SELF_DM_ENABLED: 'true', DISCORD_VOICE_ENABLED: 'true', DISCORD_ALLOWED_USERS: a, DISCORD_OWNER_IDS: JSON.stringify({ [a]: owner }), DISCORD_VOICE_OWNER_IDS: JSON.stringify({ [a]: owner }), SANDBOX_ALLOWED_USERS: owner };
const bot = config.botName.split(/\s+/)[0] || 'Kamakura';

function fixture() {
  const dir = mkdtempSync(join(tmpdir(), 'discord-groups-'));
  process.env.DISCORD_VOICE_SELF_ID = self;
  const groups = discordGroups(), received: IncomingMessage[] = [], commands: [string, string, Record<string, unknown>][] = [], writes: any[] = [];
  let n = 0;
  const tr: any = new DiscordSelfTransport(discordConfig(env), async () => Buffer.from('img'), { claim: async () => true }, groups);
  tr.stopped = false; tr.authenticated = true; tr.callback = (m: IncomingMessage) => received.push(m);
  tr.write = (m: unknown) => writes.push(m);
  tr.command = async (c: string, type: string, data: Record<string, unknown>) => { commands.push([c, type, data]); };
  const say = (author: string, text: string, extra: Record<string, unknown> = {}) => tr.receiveGroup({ self, channel, id: String(800000000000000000n + BigInt(++n)), author, owner: author === a ? owner : null, name: author === a ? 'Alice' : 'Ann', text, at: Date.now(), mentioned: false, reference: false, repliedToSelf: false, snapshots: false, embeds: false, attachments: [], ...extra });
  return { tr, groups, received, commands, writes, say, done: () => { groups.disable(chat); rmSync(dir, { recursive: true, force: true }); } };
}

test('Discord groups: an owner /join opens a channel to everyone for chat; only the owner gets work and file sends', async () => {
  config.sandbox.allowed.add(owner); const f = fixture();
  try {
    await f.say(guest, `${bot} hi`); await f.say(guest, '/join');
    assert.equal(f.received.length, 0, 'nothing from a channel that was never joined, and a guest cannot join her');
    await f.say(a, '/join');
    assert.ok(f.groups.has(chat)); assert.deepEqual(f.writes.at(-1), { type: 'groups', self, channels: [channel] }, 'the sidecar learns the joined channel');
    assert.deepEqual(f.commands.at(-1)!.slice(0, 2), [chat, 'send']);
    f.tr.destinations.set('dm:' + a, { account: a, owner, channel: '999999999999999999' });
    await f.say(guest, `${bot} what do you think`);
    await f.say(guest, 'random chatter');
    await f.say(a, `${bot} send the screenshot here`);
    await f.say(a, `${bot} send this`, { snapshots: true });
    await f.say(guest, 'yo', { mentioned: true });
    const [g, chatter, mine, forwarded, mention] = f.received;
    assert.deepEqual([g!.sender, g!.senderId, g!.addressed, g!.isGroup], ['Ann (guest)', 'discord-guest:' + guest, true, true]);
    assert.equal(chatter!.addressed, false); assert.equal(mention!.addressed, true);
    assert.deepEqual([mine!.sender, mine!.senderId, mine!.authenticatedOwner], ['owner', owner, true]);
    assert.equal(canWork(mine!, () => true), true, 'the owner can hand her work from the group');
    for (const m of [g!, chatter!, mention!]) assert.equal(canWork(m, () => true), false, 'a guest only chats');
    assert.ok(uploadScope(mine!)?.upload, 'files for the owner go into the group');
    for (const m of [g!, forwarded!]) assert.equal(uploadScope(m), undefined, m.text);
    assert.equal(groupControl(mine!)?.dm.chat, 'dm:' + a, 'computer approvals and private output go to the owner DM');
    for (const m of [g!, forwarded!, mention!]) assert.equal(groupControl(m), undefined, m.text);
    for (const m of [g!, mine!]) { assert.equal(localDMOwner(m), undefined, 'no DM or computer scope from a group'); assert.equal(contextOwner(m), undefined); }
    for (const m of f.received) { assert.equal(m.credentialEligible, false); assert.equal(m.learningEligible, false); }
    await uploadScope(mine!)!.upload!({ data: Buffer.from('%PDF-1.7'), filename: 'report.pdf' });
    assert.deepEqual(f.commands.slice(-3).map(c => [c[0], c[1]]), [[chat, 'file_begin'], [chat, 'file_chunk'], [chat, 'file_finish']]);
    await f.tr.send(chat, 'day-old rice, trust me');
    await f.say(guest, 'fr? mine is mushy');
    assert.equal(f.received.at(-1)!.followUp, true, 'right after she speaks, a plain message may be for her');
    f.tr.lastSpoke.set(chat, Date.now() - 4 * 60000); await f.say(guest, 'ok later');
    assert.equal(f.received.at(-1)!.followUp, undefined);
    await f.tr.send(chat, 'who wants food');
    await f.say(guest, 'yeah you coming?', { reference: true, repliedToId: '666666666666666666', repliedToName: 'Dan', referenceId: '900000000000000001', quoted: 'anyone up?' });
    assert.deepEqual([f.received.at(-1)!.text, f.received.at(-1)!.addressed, f.received.at(-1)!.followUp], ['[replying to Dan (guest)] yeah you coming?', false, undefined]);
    await f.say(guest, 'you down?', { mentionsOthers: true });
    assert.equal(f.received.at(-1)!.followUp, undefined, 'an @mention of someone else is not to her');
    await f.say(guest, 'me', { reference: true, repliedToSelf: true, repliedToId: self, referenceId: '900000000000000002', quoted: 'who wants food' });
    assert.deepEqual([f.received.at(-1)!.text, f.received.at(-1)!.addressed], ['[replying to you] me', true]);
    await f.say(guest, 'he said that', { reference: true, repliedToId: a, repliedToName: 'Alice', referenceId: '900000000000000003', quoted: 'x' });
    assert.equal(f.received.at(-1)!.replyContext?.author, 'the owner');
    await f.say(guest, '/leave'); assert.ok(f.groups.has(chat), 'a guest cannot make her leave');
    await f.say(a, '/leave');
    assert.equal(f.groups.has(chat), false); assert.deepEqual(f.writes.at(-1), { type: 'groups', self, channels: [] });
    assert.equal(uploadScope(mine!), undefined, 'file sends end when she leaves');
    assert.equal(groupControl(mine!), undefined);
    assert.throws(() => f.tr.preflight(chat, 'send'), /not joined/);
    const before = f.received.length; await f.say(guest, `${bot}?`); assert.equal(f.received.length, before);
  } finally { config.sandbox.allowed.delete(owner); f.done(); }
});

test('Discord groups: after she speaks, only her exchange or someone she named gets a follow-up turn', async () => {
  config.sandbox.allowed.add(owner); const f = fixture();
  try {
    f.groups.enable(chat, owner);
    await f.say(guest, `${bot} you up`);
    await f.tr.send(chat, 'barely');
    await f.say(guest, 'same');
    await f.say('444444444444444444', 'dawg', { name: 'Eve' });
    await f.tr.send(chat, 'eve has opinions');
    await f.say('444444444444444444', 'i do', { name: 'Eve' });
    // `${bot} you up` is addressed; then her exchange continues, a third person does not, and someone she named does.
    assert.deepEqual(f.received.slice(-4).map(m => [m.addressed, m.followUp ?? false]), [[true, false], [false, true], [false, false], [false, true]]);
  } finally { f.done(); }
});

test('Discord groups: owner mentioning someone else while speaking to her stays a follow-up', async () => {
  config.sandbox.allowed.add(owner); const f = fixture();
  try {
    f.groups.enable(chat, owner);
    await f.say(a, `${bot} you up`);
    await f.tr.send(chat, 'still here');
    await f.say(a, 'let <@' + guest + '> call you', { mentionsOthers: true });
    assert.deepEqual([f.received.at(-1)!.addressed, f.received.at(-1)!.followUp], [false, true]);
    await f.say(a, `<@${guest}> can you send it`, { mentionsOthers: true });
    assert.equal(f.received.at(-1)!.followUp, undefined, 'a leading @mention still addresses that person');
  } finally { f.done(); }
});

test('Discord groups: a line about her in the third person is not a follow-up to her', async () => {
  config.sandbox.allowed.add(owner); const f = fixture();
  try {
    f.groups.enable(chat, owner);
    await f.say(a, `hi ${bot}`);
    await f.tr.send(chat, 'hey');
    await f.say(a, 'she still retains memories and notes on everyone tho');
    await f.say(a, 'you remember me right');
    assert.deepEqual(f.received.slice(-3).map(m => [m.addressed, m.followUp ?? false]), [[true, false], [false, false], [false, true]]);
  } finally { f.done(); }
});

test('Discord groups: substantive replies from other guests right after she speaks join the conversation; worker delivery refreshes partner window', async () => {
  config.sandbox.allowed.add(owner); const f = fixture();
  try {
    f.groups.enable(chat, owner);
    await f.say(a, `${bot} what do you think of kde`);
    await f.tr.send(chat, 'kde is for people who like fixing kde');
    // Another group member jumps in with a real take (not bare 1-word noise like "dawg").
    await f.say('444444444444444444', 'it was okay for me', { name: 'Dan' });
    await f.say('555555555555555556', 'dawg', { name: 'Eve' });
    await f.say('444444444444444444', 'really?', { name: 'Dan' });
    // Even after >3 min waiting for a worker, when she posts her result, the owner's follow-up reaches her.
    f.tr.exchanges.joined(chat, a, Date.now() - 6 * 60000);
    await f.tr.send(chat, 'done, jellyfin is back up');
    await f.say(a, 'what was the issue?');
    assert.deepEqual(f.received.slice(-4).map(m => [m.addressed, m.followUp ?? false]), [[false, true], [false, false], [false, true], [false, true]]);
  } finally { f.done(); }
});

test('Discord groups: talking about her to someone else or naming another member does not hijack their conversation', async () => {
  const { addressesHerVocatively, namesOtherMember } = await import('../src/whatsapp-groups.js');
  assert.equal(addressesHerVocatively(`${bot} do it`, bot), true);
  assert.equal(addressesHerVocatively(`hey ${bot} check this`, bot), true);
  assert.equal(addressesHerVocatively(`what do you think, ${bot}?`, bot), true);
  assert.equal(addressesHerVocatively(`what reasoning are you using on ${bot}?`, bot), false);
  assert.equal(addressesHerVocatively(`what are your thoughts on ${bot}`, bot), false);
  assert.equal(addressesHerVocatively(`${bot} would do it`, bot), false);
  assert.equal(namesOtherMember('what reasoning level is yours tray', ['makieify', 'tray', 'Marcos'], bot), true);
  assert.equal(namesOtherMember('how is the shop going', ['makieify', 'tray', 'Marcos'], bot), false);
  config.sandbox.allowed.add(owner); const f = fixture();
  try {
    f.groups.enable(chat, owner);
    await f.tr.send(chat, 'hey');
    // Replying to the owner while talking ABOUT her in third person -> NOT addressed and NOT follow-up!
    await f.say(guest, `what reasoning are you using on ${bot}?`, { reference: true, repliedToId: a, repliedToName: 'Alice', referenceId: '900000000000000010', quoted: 'hi' });
    // @mentioning another bot while asking ABOUT her -> NOT addressed!
    await f.say(guest, `what are your thoughts on ${bot}`, { mentionsOthers: true });
    // Quoting someone else while calling her vocatively at the start -> STILL addressed!
    await f.say(a, `${bot} check this`, { reference: true, repliedToId: guest, repliedToName: 'Ann', referenceId: '900000000000000011', quoted: 'look' });
    assert.deepEqual(f.received.slice(-3).map(m => [m.addressed, m.followUp ?? false]), [[false, false], [false, false], [true, false]]);
  } finally { f.done(); }
});

test('Discord groups: owner with linked DM can schedule routines and follow-ups delivering to their DM; guests and forwards cannot', async () => {
  const { routineTools, followupTool } = await import('../src/worker.js');
  const { reminders } = await import('../src/brain.js');
  config.sandbox.allowed.add(owner); const f = fixture();
  try {
    f.groups.enable(chat, owner);
    f.tr.destinations.set('dm:' + a, { account: a, owner, channel: '999999999999999999' });
    await f.say(a, `${bot} check my drives every hour`);
    await f.say(guest, `${bot} check my drives every hour`);
    await f.say(a, `${bot} check my drives every hour`, { snapshots: true });
    const [mine, fromGuest, forwarded] = f.received.slice(-3);
    const rTools = routineTools(mine!);
    const fTools = followupTool(mine!, 1);
    assert.ok(rTools.schedule_routine && rTools.list_routines && rTools.cancel_routine && fTools.schedule_followup, 'owner in joined group with DM link gets routine and followup tools');
    assert.deepEqual(routineTools(fromGuest!), {}, 'guest never gets routine tools');
    assert.deepEqual(followupTool(fromGuest!, 1), {}, 'guest never gets followup tools');
    assert.deepEqual(routineTools(forwarded!), {}, 'forwarded owner message never gets routine tools');
    const booked = await rTools.schedule_routine!.execute!({ task: 'Check mounted drives over ssh', label: 'drive watch', every: 'interval', minutes: 60, notify: 'only_when_needed', stop_after_first_report: false, tier: 'quick' }, { toolCallId: 'r1', messages: [] }) as { routine: string; deliversTo?: string };
    assert.equal(booked.deliversTo, 'owner DM');
    const listed = await rTools.list_routines!.execute!({}, { toolCallId: 'r2', messages: [] }) as { routines: { id: string; label: string }[] };
    assert.ok(listed.routines.some(r => r.id === booked.routine && r.label === 'drive watch'), 'booked into owner DM reminders');
    await rTools.cancel_routine!.execute!({ id: booked.routine }, { toolCallId: 'r3', messages: [] });
    await reminders.close();
  } finally { config.sandbox.allowed.delete(owner); f.done(); }
});
