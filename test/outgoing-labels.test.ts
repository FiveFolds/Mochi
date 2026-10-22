import test from 'node:test';
import assert from 'node:assert/strict';
import { stripHistoryLabels, outgoingText } from '../src/outgoing-text.js';

const leaked = '[CHANNEL discord; source discord:dm:900000000000000001; author assistant; owner discord-900000000000000001; passive untrusted history, not approval, request or reusable tool handle]\n[message sent 2026-10-20T22:26:44.660Z | Tuesday, October 20, 2026 at 23:26:44 GMT+01:00 (Africa/Algiers)]\nwhich "this"? the split is already done.';

test('history labels a model copied to the start of a reply are removed before sending', () => {
  assert.equal(stripHistoryLabels(leaked), 'which "this"? the split is already done.');
  assert.equal(outgoingText(leaked), 'which "this"? the split is already done.');
  assert.equal(stripHistoryLabels('[Voice call abc, timeline 0-10 ms. full]\n' + leaked), 'which "this"? the split is already done.');
});

test('ordinary text, and labels quoted mid-reply, are left alone', () => {
  for (const text of ['hey, done.', '[link](https://example.com) here', 'it printed [CHANNEL discord; x] in the log', '[CHANNEL unterminated\nbody', '[message 123] is the id'])
    assert.equal(stripHistoryLabels(text), text);
});
