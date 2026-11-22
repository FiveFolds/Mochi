import test from 'node:test';
import assert from 'node:assert/strict';
import {unbackedWorkClaim} from '../src/chat-tools.js';

/**
 * Nov 22, a group: "send's still grinding through taildrop" described a job that had failed 80 minutes earlier, and
 * "cancelled. nothing moved" came while a worker was still making model calls. Neither had a tool result behind it.
 */
test('progress and cancel claims need a work check behind them', () => {
  const claims = [
    "send's still grinding through taildrop",
    'cancelled. nothing moved',
    'still going',
    'still downloading',
    'it is running',
    'i stopped it',
    'killed the download',
  ];
  for (const text of claims) {
    assert.ok(unbackedWorkClaim(text, false), `should block: ${text}`);
    assert.equal(unbackedWorkClaim(text, true), undefined, `should pass with evidence: ${text}`);
  }
});

test('ordinary banter and forward commitments are not work claims', () => {
  for (const text of ["piano's harder anyway", 'on it', 'ramen', 'no clue yet', 'not with an audience bro', 'yeah course i do you muppet'])
    assert.equal(unbackedWorkClaim(text, false), undefined, text);
});
