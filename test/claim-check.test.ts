import test from 'node:test';
import assert from 'node:assert/strict';
import {claimEvidence, checkClaims} from '../src/claim-check.js';

test('claim evidence keeps injected system facts and tool output, which the style reviewer drops', () => {
  const evidence = claimEvidence([
    {role: 'system', content: 'Worker runs in this session: "Download kaguya" done 42 min ago.'},
    {role: 'user', content: 'any update?'},
    {role: 'tool', content: [{type: 'tool-result', toolCallId: 't1', toolName: 'recent_activity', output: {type: 'json', value: {runs: ['kaguya done']}}}]},
  ] as never);
  assert.match(evidence, /Worker runs in this session/);
  assert.match(evidence, /kaguya done/);
});

test('only a negative capability/state phrase is worth a model check', async () => {
  assert.deepEqual(await checkClaims('all good, see you later'), {ok: true});
  assert.deepEqual(await checkClaims('sounds fun, go for it'), {ok: true});
});
