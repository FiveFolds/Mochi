import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {ActivityLog} from '../src/activity-log.js';
import {moods, BASELINE} from '../src/mood.js';
import {config} from '../src/config.js';

const entry = (owner: string, outcome: string) => ({id: 'j-' + owner + '-' + outcome, owner, transport: 'discord', chat: 'dm:1', task: 'download a thing', startedAt: Date.now() - 1000, endedAt: Date.now(), outcome: outcome as never, summary: 'done'});

// She asked for an emotion mechanism that reacts to how work goes: a finished job lifts her, a real failure sours her.
test('a finished job lifts her mood and a failure sours it; cancelled and quiet do nothing', () => {
  const log = new ActivityLog(join(mkdtempSync(join(tmpdir(), 'act-')), 'a.json'));
  log.record(entry('mood-win', 'done'));
  assert.ok(moods.get('mood-win')!.v > BASELINE.v, 'a win lifts valence');
  log.record(entry('mood-loss', 'failed'));
  assert.ok(moods.get('mood-loss')!.v < BASELINE.v, 'a failure drops valence');
  log.record(entry('mood-limit', 'step-limited'));
  assert.ok(moods.get('mood-limit')!.v < BASELINE.v, 'hitting a limit counts as a failure');
  for (const neutral of ['cancelled', 'interrupted', 'quiet']) {
    log.record(entry('mood-' + neutral, neutral));
    assert.equal(moods.get('mood-' + neutral), undefined, `${neutral} never touches her mood`);
  }
});

test('the enable flag gates worker-outcome mood too', () => {
  const log = new ActivityLog(join(mkdtempSync(join(tmpdir(), 'act-')), 'a.json'));
  const saved = config.mood.enabled; (config as {mood: {enabled: boolean}}).mood.enabled = false;
  try {log.record(entry('mood-off', 'done')); assert.equal(moods.get('mood-off'), undefined);}
  finally {(config as {mood: {enabled: boolean}}).mood.enabled = saved;}
});
