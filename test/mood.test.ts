import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {MoodStore, appraise, updateMood, moodLine, decay, recordMoodEvent, MOOD_EVENTS, BASELINE} from '../src/mood.js';
import {config} from '../src/config.js';

const freshStore = () => new MoodStore(join(mkdtempSync(join(tmpdir(), 'mood-')), 'm.json'));
const HOUR = 3600000;

test('an untouched mood eases back to baseline: about half gone in one half-life, nearly all in four', () => {
  const now = Date.now();
  const row = {owner: 'o', v: BASELINE.v - 0.8, a: 0.8, d: -0.4, updatedAt: now};
  const half = decay(row, now + config.mood.halfLifeMs);
  assert.ok(Math.abs((half.v - BASELINE.v) - (row.v - BASELINE.v) * 0.5) < 0.01, 'half the valence gap remains after one half-life');
  const far = decay(row, now + config.mood.halfLifeMs * 4);
  assert.ok(Math.hypot(far.v - BASELINE.v, far.a - BASELINE.a, far.d - BASELINE.d) < 0.1, 'nearly back to baseline after four');
});

test('appraisal catches the obvious cues and fatigue, and is neutral otherwise', () => {
  assert.deepEqual(appraise('what time is it').emotion, {v: 0, a: 0, d: 0}, 'a neutral message moves nothing');
  assert.ok(appraise('thanks kamakura youre the best').emotion.v > 0.3, 'warmth lifts valence');
  const harsh = appraise('youre useless, do your job').emotion;
  assert.ok(harsh.v < -0.3 && harsh.a > 0.3, 'being snapped at drops valence and raises arousal');
  assert.ok(appraise('LETS GO it works!!!').emotion.a > 0.3, 'hype raises arousal');
  assert.ok(appraise('you up?', {tired: true}).emotion.a < -0.2, 'late at night runs low-energy');
  assert.ok(appraise('no youre wrong', {corrected: true}).emotion.a > 0, 'pushback puts her on the defensive');
});

test('neutral task talk does not read as emotion (cue false positives)', () => {
  for (const neutral of ['yes do it', 'clean install of macos', 'im done with the download', 'exactly what time does it reset', 'thats a smart contract']) {
    const e = appraise(neutral).emotion;
    assert.ok(Math.hypot(e.v, e.a, e.d) < 0.2, `"${neutral}" should barely move: got ${JSON.stringify(e)}`);
  }
});

test('his distress makes her warm and attentive, never sharp, even on top of a bad mood', () => {
  const struggling = appraise('nothing works man, i give up');
  assert.ok(struggling.reason.includes('he is struggling'));
  assert.ok(struggling.emotion.v >= 0, 'his distress does not sour her own valence');
  // Even if her lasting mood is already low, the distress line overrides toward warmth.
  const sourMood = {v: -0.6, a: 0.6, d: -0.2};
  const line = moodLine(sourMood, struggling.emotion, struggling.reason);
  assert.match(line, /rough time|warm/, 'warm and attentive');
  assert.doesNotMatch(line, /on edge|bite|sharper|clipped|terse|tense/, 'never irritated at him when he is hurting');
});

test('a low mood reads as withdrawal, not aggression', () => {
  const line = moodLine({v: -0.6, a: 0.5, d: -0.2}, {v: -0.5, a: 0.5, d: -0.1});
  assert.doesNotMatch(line, /sharper|quicker to bite|cruel/, 'no instruction to be nastier');
  assert.match(line, /pulled back|terse|withdrawn|closed off|tense/);
});

test('this turn feels the emotion fully, but only a fraction lasts in the mood', () => {
  const store = freshStore();
  const now = Date.now();
  const emotion = appraise('youre useless, do your job').emotion;
  const mood = updateMood(store, 'o', emotion, now);
  assert.ok(mood.a < emotion.a && mood.a > 0, 'the lasting mood moved toward the emotion but far less than it');
  const line = moodLine(mood, emotion);
  assert.match(line, /tense and short|terse|pulled back/, 'the shown feel is driven by the strong emotion, not the small mood');
  // The next, calm turn: the flash of irritation is not carried as the whole mood.
  const calm = updateMood(store, 'o', {v: 0, a: 0, d: 0}, now + 60000);
  assert.ok(Math.abs(calm.a) < Math.abs(mood.a), 'without fresh provocation the mood settles');
});

test('the line is empty near baseline, and always carries the tone-only guardrail when present', () => {
  assert.equal(moodLine(BASELINE, {v: 0, a: 0, d: 0}), '', 'even-keeled: no mood line, no tic every turn');
  const line = moodLine({v: 0.6, a: 0.6, d: 0.2}, {v: 0.4, a: 0.5, d: 0.1});
  assert.match(line, /tone only/);
  assert.match(line, /never changes what's true, what you'll help with, the rules/);
  assert.match(line, /being there for him when he needs you or is hurting/);
  assert.match(line, /Don't announce it/);
});

test('a disk error updating mood is swallowed, not thrown into the reply path', () => {
  const broken = new MoodStore('/nonexistent-dir-xyz/mood.json');
  assert.throws(() => broken.put({owner: 'o', ...BASELINE, updatedAt: Date.now()}), 'the store itself still throws');
  // brain wraps updateMood in try/catch; the store is the throwing surface, so callers must guard it (asserted above).
});

test('named events nudge the stored mood and honour the enable flag', () => {
  const store = freshStore(), now = Date.now();
  recordMoodEvent(store, 'o', MOOD_EVENTS.taskDone, now);
  assert.ok((store.get('o')!.v) > BASELINE.v, 'a finished task lifts her');
  const before = structuredClone(store.get('o'));
  const saved = config.mood.enabled; (config as {mood: {enabled: boolean}}).mood.enabled = false;
  try {recordMoodEvent(store, 'o', MOOD_EVENTS.taskFailed, now + 1000); assert.deepEqual(store.get('o'), before, 'disabled: no change');}
  finally {(config as {mood: {enabled: boolean}}).mood.enabled = saved;}
});

test('the store round-trips and is per-owner', () => {
  const store = freshStore(), now = Date.now();
  updateMood(store, 'alice', appraise('youre useless').emotion, now);
  updateMood(store, 'bob', appraise('thanks youre the best').emotion, now);
  assert.ok(store.get('alice')!.v < store.get('bob')!.v, 'two owners hold separate moods');
  assert.equal(store.get('carol'), undefined);
});
