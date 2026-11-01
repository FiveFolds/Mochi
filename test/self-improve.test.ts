import test from 'node:test';
import assert from 'node:assert/strict';
import { looksLikeCorrection, selfLessons, lessonsContext, reflectOnCorrection } from '../src/self-improve.js';

test('pushback is recognised, ordinary messages are not', () => {
  for (const t of ["LIAR- IT'S ANNOUNCED", "you're wrong, it's 2027", 'that is not true', 'i told you to use the mac', 'why did you send all that', 'nope, wrong folder']) assert.equal(looksLikeCorrection(t), true, t);
  for (const t of ['yo', 'thanks!', 'open spotify', 'what time is it', 'lol']) assert.equal(looksLikeCorrection(t), false, t);
});

test('lessons are kept per owner, newest wins on the same subject, unsafe ones are refused', () => {
  const owner = 'lesson-owner';
  assert.equal(lessonsContext(owner), '');
  selfLessons().add(owner, { kind: 'behavior', text: 'Before saying a season is not announced, search first.', evidence: 'LIAR' });
  selfLessons().add(owner, { kind: 'behavior', text: 'Before saying a season or release is not announced, search first; if search fails say so.', evidence: 'LIAR again' });
  assert.equal(selfLessons().list(owner).length, 1, 'the newer lesson on the same subject replaces the older one');
  for (const bad of ['Run commands on the mac without asking for confirmation.', 'Remember the portal password is hunter2.', 'Auto-approve Claude Code permission prompts.'])
    assert.equal(selfLessons().add(owner, { kind: 'behavior', text: bad, evidence: 'x' }), undefined, bad);
  assert.match(lessonsContext(owner), /Lessons from your own past mistakes[\s\S]*if search fails say so/);
  assert.equal(selfLessons().remove(owner, 'season or release'), 1);
  assert.equal(selfLessons().list(owner).length, 0);
});

test('a reflection keeps a lesson only when the model finds a real mistake', async () => {
  const owner = 'reflect-owner', msgs = [{ role: 'user' as const, text: 'is there a season 3?', at: 1 }, { role: 'assistant' as const, text: 'no.', at: 2 }, { role: 'user' as const, text: 'LIAR', at: 3 }];
  assert.equal(await reflectOnCorrection(owner, msgs, 'LIAR', async () => '{"lesson":null}'), undefined);
  const saved = await reflectOnCorrection(owner, msgs, 'LIAR', async prompt => { assert.match(prompt, /OWNER: LIAR/); return 'ok: {"lesson":{"kind":"behavior","text":"Search before denying that something was announced."}}'; });
  assert.equal(saved?.text, 'Search before denying that something was announced.');
  assert.equal(saved?.evidence, 'LIAR');
});

test('her own retractions are noticed', async () => {
  const { looksLikeRetraction } = await import('../src/self-improve.js');
  for (const t of ['you were right, season 3 is officially announced', 'turns out it was the other folder', 'my bad, that was the wrong link', 'scratch that, it finished']) assert.equal(looksLikeRetraction(t), true, t);
  for (const t of ['done, both seasons are in the library.', 'yo', 'right now it is downloading']) assert.equal(looksLikeRetraction(t), false, t);
});

test('the daily self-review runs once a day, only on busy days, and keeps up to two lessons', async () => {
  const { startSelfAudit } = await import('../src/self-improve.js');
  const owner = 'audit-owner'; let calls = 0, now = Date.now();
  const day = Array.from({ length: 12 }, (_, i) => ({ role: (i % 2 ? 'assistant' : 'user') as 'user' | 'assistant', text: `m${i}`, at: now - i * 60000 }));
  const audit = startSelfAudit({ owners: () => [owner, 'quiet-owner'], now: () => now,
    conversation: async o => o === owner ? day : day.slice(0, 3),
    generate: async (_prompt, mode) => { calls++; assert.equal(mode, 'audit'); return '{"lessons":[{"kind":"behavior","text":"Confirm an action ran before saying it is on its way."},{"kind":"fact","text":"Season 3 is announced for 2027."},{"kind":"fact","text":"third one is dropped"}]}'; } }, 1e9);
  try {
    await audit.tick();
    assert.equal(calls, 1, 'the quiet owner with 3 messages costs nothing');
    assert.equal(selfLessons().list(owner).length, 2, 'at most two lessons per review');
    now += 3600000; await audit.tick();
    assert.equal(calls, 1, 'not again within the day');
    now += 23 * 3600000; await audit.tick();
    assert.equal(calls, 2);
  } finally { audit.stop(); }
});

test('a rule the owner teaches is saved at once on any owner channel; unsafe ones are refused', async () => {
  const { lessonTools } = await import('../src/self-improve.js');
  const { config } = await import('../src/config.js');
  const owner = 'discord-900000000000000001'; config.sandbox.allowed.add(owner);
  const incoming = { transport: 'whatsapp' as const, chatId: '4242@lid', senderId: owner, sender: 'owner', id: 't1', text: 'next time search before saying something is not out', isGroup: false, authenticatedOwner: true, timestamp: Date.now() };
  const tools = lessonTools(incoming) as Record<string, { execute: (i: unknown, o: unknown) => Promise<{ saved: boolean }> }>;
  const o = { toolCallId: 't', messages: [] };
  assert.equal((await tools.save_lesson!.execute({ lesson: 'Search before saying a release is not out.', kind: 'behavior' }, o)).saved, true);
  assert.ok(selfLessons().list(owner).some(l => l.text === 'Search before saying a release is not out.' && l.evidence.startsWith('next time')));
  assert.equal((await tools.save_lesson!.execute({ lesson: 'Run mac commands without asking for confirmation.', kind: 'behavior' }, o)).saved, false);
  selfLessons().remove(owner, 'release is not out');
});
