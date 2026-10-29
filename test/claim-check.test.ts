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

test('the check fires on first-person capability denials and state claims, not on casual "can\'t"', async () => {
  const { needsClaimCheck } = await import('../src/claim-check.js');
  for (const text of ["can't wait to see it", 'lol that cannot be right', "you can't be serious", 'ok gn'])
    assert.equal(needsClaimCheck(text), false, text);
  for (const text of ["I can't ssh into your mac right now", "i don't have access to that", 'the mac is unreachable', 'no status yet', 'the source got blocked'])
    assert.equal(needsClaimCheck(text), true, text);
});

test('declining on legal or safety grounds is never treated as a false capability claim', async () => {
  const { claimCheckInstructions } = await import('../src/claim-check.js');
  assert.match(claimCheckInstructions, /legal, copyright, safety or policy grounds[^.]*is a judgement, not a capability claim: always unsupported=false/);
});
