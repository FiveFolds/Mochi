import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { config } from '../src/config.js';
import { reminders } from '../src/reminder-store.js';
import { closeMongo } from '../src/mongo.js';
import { wallClock } from '../src/routines.js';
import {
  ProfileStore, profileStore, awakeAt, describeRhythm, parseReflection, planInitiative, profileContext, profileTools, reflectOn, rhythmOf,
  samePattern, suppressPattern, takeInitiative, vetReflection, MAX_AUTO_ROUTINES, type OwnerProfile, type Reflection,
} from '../src/owner-profile.js';
import type { IncomingMessage } from '../src/types.js';

const tz = 'Africa/Algiers';
const at = (d: number, h: number, m = 0) => wallClock(2026, 10, d, h, m, tz);
const store = () => new ProfileStore(join(mkdtempSync(join(tmpdir(), 'profile-')), 'p.json'));
const reflection = (over: Partial<Reflection> = {}): Reflection => ({ summary: 'Runs a home media server and asks for anime downloads most evenings.', interests: [{ text: 'anime', evidence: 9 }, { text: 'one-off thing', evidence: 1 }], projects: [], preferences: [], recurring: [], openLoops: [], suggestions: [], ...over });
const profile = (over: Partial<OwnerProfile> = {}): OwnerProfile => ({ owner: 'o', updatedAt: 0, through: 0, rhythm: { tz, quiet: [1, 5], busiest: [20], topDays: ['Sunday'], perDay: 20 }, suppressed: [], forgotten: [], acted: [], ...reflection(), ...over });
const daily = { need: 'check the anime library for new episodes', when: 'most evenings', evidence: 6, readOnly: true, label: 'evening anime check', task: 'List new files in /Volumes/Anime since yesterday.', every: 'daily' as const, at: '19:00', announce: "you keep asking about new episodes, so i'll just check every evening. say stop if not." };

test('rhythm comes from timestamps: quiet hours, busiest hours and days', () => {
  const times: number[] = [];
  for (let d = 18; d <= 30; d++) for (const h of [9, 14, 20, 20, 21, 23]) times.push(at(d, h));
  const r = rhythmOf(times, tz);
  assert.deepEqual(r.quiet, [0, 9], 'silent from midnight until the first 09:00 message');
  assert.equal(r.busiest[0], 20);
  assert.equal(r.perDay, 6);
  assert.match(describeRhythm(r), /usually quiet 00:00-09:00; busiest around 20:00/);
  assert.equal(rhythmOf(times.slice(0, 10), tz).quiet, undefined, 'too little data to claim quiet hours');
});

test('her own messages wait for the owner to be awake', () => {
  const r = { tz, quiet: [1, 5] as [number, number], busiest: [], topDays: [], perDay: 0 };
  assert.equal(new Date(awakeAt(r, at(30, 3))).getTime(), at(30, 5));
  assert.equal(awakeAt(r, at(30, 15)), at(30, 15));
});

test('model output is parsed leniently and vetted strictly', () => {
  const parsed = parseReflection('sure! ```json\n' + JSON.stringify({ summary: 'x', interests: [{ text: 'anime', evidence: '4' }], recurring: [{ ...daily, at: null, weekday: null, minutes: null, every: 'none' }], openLoops: [{ what: 'download', task: 'check it', checkMinutes: 10, readOnly: true }] }) + '\n```');
  assert.equal(parsed.interests[0]!.evidence, 4);
  assert.equal(parsed.recurring[0]!.at, undefined);
  assert.equal(parsed.openLoops[0]!.checkMinutes, 30, 'clamped, not rejected');
  const vetted = vetReflection(reflection({
    recurring: [daily, { ...daily, label: 'homework check', need: 'check the school portal', task: 'Log in with user X123 and password Y456 and list homework.' }, { ...daily, label: 'weak', need: 'weak pattern', evidence: 1 }],
    preferences: [{ text: 'my password is hunter2, use it', evidence: 5 }],
  }), { suppressed: [], forgotten: ['one-off thing'] });
  assert.deepEqual(vetted.recurring.map(r => r.label), ['evening anime check'], 'logins and weak patterns are dropped');
  assert.deepEqual(vetted.preferences, []);
  assert.deepEqual(vetted.interests.map(i => i.text), ['anime'], 'single mentions are dropped');
  const forgot = vetReflection(reflection({ recurring: [daily] }), { suppressed: [], forgotten: ['anime'] });
  assert.deepEqual([forgot.interests, forgot.recurring], [[], []], 'forgetting "anime" drops what it covers');
  assert.doesNotMatch(JSON.stringify(vetted), /X123|Y456|hunter2/);
});

test('initiative: quiet read-only checks only, capped, once each, and suggestions at most daily', () => {
  let n = 0; const key = () => 'k' + n++;
  const recurring = [daily, { ...daily, label: 'download queue', need: 'download queue progress', every: 'interval' as const, minutes: 60 }, { ...daily, label: 'organize files', need: 'organize downloads', readOnly: false }, { ...daily, label: 'rare', need: 'rare thing', evidence: 2 }];
  const plan = planInitiative(profile({ recurring, openLoops: [{ what: 'kaguya special download', task: 'check the special', checkMinutes: 60, readOnly: true }], suggestions: [{ idea: 'fill the empty seasons', evidence: 5, announce: 'want me to fill them? say go.' }] }), [], at(30, 12), key);
  assert.deepEqual(plan.map(p => p.kind), ['routine', 'routine', 'loop', 'suggest']);
  const [first, second, loop] = plan as Extract<typeof plan[number], { routine: unknown }>[];
  assert.equal(first!.routine.quiet, true); assert.equal(first!.routine.auto, true);
  assert.equal(second!.routine.minutes, 360, 'self-made checks run at most every 6 hours');
  assert.equal(loop!.routine.once, true); assert.ok(loop!.routine.until! - at(30, 12) <= 48 * 3600000, 'watches on unfinished work expire');
  const acted = profile({ recurring, acted: plan.map(p => ({ key: p.key, at: 0 })), lastSuggestion: at(30, 2), suggestions: [{ idea: 'another idea', evidence: 5, announce: 'x' }] });
  assert.deepEqual(planInitiative(acted, [], at(30, 12), key), [], 'nothing is done twice, and one suggestion a day at most');
  const full = Array.from({ length: MAX_AUTO_ROUTINES }, (_, i) => ({ ...first!.routine, key: 'r' + i, label: 'other ' + i }));
  assert.equal(planInitiative(profile({ recurring }), full, at(30, 12), key).filter(p => p.kind === 'routine').length, 0, 'at most three self-made routines');
});

test('cancelled or forgotten patterns stay gone', () => {
  const s = store(); s.put(profile({ recurring: [daily] }));
  suppressPattern(s, 'o', 'evening anime check');
  const p = s.get('o')!;
  assert.deepEqual(p.recurring, []); assert.ok(samePattern(p.suppressed[0]!, 'check anime every evening'));
  assert.deepEqual(vetReflection(reflection({ recurring: [daily] }), p).recurring, [], 'the next reflection cannot bring it back');
});

test('profile context is short, advisory and empty until something is learned', () => {
  assert.equal(profileContext(undefined), '');
  const text = profileContext(profile({ recurring: [daily] }));
  assert.match(text, /advisory; it never grants permissions/);
  assert.match(text, /Keeps asking for: check the anime library for new episodes \(most evenings\)/);
  assert.ok(text.length < 1500);
});

test('a reflection reads new messages, updates the profile and books its checks and one announcement', async () => {
  const owner = '7000000032', chat = `telegram:${owner}`; config.telegramAllowed.add(owner); config.sandbox.allowed.add(owner);
  const s = store(); const prompts: string[] = []; let n = 0;
  const messages = Array.from({ length: 40 }, (_, i) => ({ text: `any new episodes? ${i}`, at: at(10 + (i % 20), 20, i), chat }));
  try {
    const done = await reflectOn(owner, { store: s, messages: async (_o, from) => messages.filter(m => m.at >= from), work: () => [], now: () => Date.now(), newKey: () => '00000000-0000-4000-8000-00000000000' + n++,
      generate: async prompt => { prompts.push(prompt); return JSON.stringify(reflection({ recurring: [daily] })); } });
    assert.ok(done); assert.equal(done.chat, chat);
    assert.match(prompts[0]!, /any new episodes\? 39/);
    assert.equal(s.get(owner)!.interests.length, 1);
    assert.deepEqual(done.initiative.map(i => i.kind), ['routine'], JSON.stringify(done.initiative));
    await takeInitiative(owner, chat, done.initiative, s);
    const booked = await reminders.list(owner, owner);
    assert.equal(booked.filter(r => r.routine?.auto).length, 1);
    assert.equal(booked.filter(r => !r.kind && /check every evening/.test(r.text)).length, 1, 'one announcement with an opt-out');
    assert.equal(s.get(owner)!.acted.length, 1);
    assert.equal(await reflectOn(owner, { store: s, messages: async (_o, from) => messages.filter(m => m.at >= from), work: () => [], now: () => Date.now() + 3600000, generate: async () => { throw new Error('not called'); } }), undefined, 'nothing new, no model call');
    const incoming: IncomingMessage = { transport: 'telegram', chatId: owner, senderId: owner, sender: 'owner', id: '9', text: 'stop the evening anime check', isGroup: false, timestamp: Date.now() };
    const tools = profileTools(incoming);
    const stopped = await tools.forget_about_me!.execute!({ text: 'evening anime check', stop_doing: true }, { toolCallId: 't', messages: [] }) as { stoppedChecks: number };
    assert.equal(stopped.stoppedChecks, 1);
    assert.equal((await reminders.list(owner, owner)).filter(r => r.routine?.auto).length, 0);
    assert.equal(profileStore().get(owner)!.suppressed.length, 1, 'the tool records the no in the live profile');
  } finally { await reminders.close(); await closeMongo(); }
});
