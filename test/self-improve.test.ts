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
