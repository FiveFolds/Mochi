import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

/**
 * Every history row is re-sent on every model call, so its wrapper is a per-turn tax. The old form
 * carried a long-form date, a message id, the source chat and the sender id on every row: measured
 * 393 tokens of actual messages became 2688 (584% overhead). The compact form keeps the facts
 * (time, who, cross-chat origin) and drops the plumbing.
 */
test('history rows carry a compact wrapper, not per-row ids and long-form dates', () => {
  const source = readFileSync('src/brain.ts', 'utf8');
  assert.doesNotMatch(source, /\[message \$\{item\.id/, 'no message id in a history row');
  assert.doesNotMatch(source, /source chat \$\{item\.sourceChat \?\? key\}/, 'no source chat on every row');
  assert.doesNotMatch(source, /sender \$\{item\.senderId \?\? 'unknown'\}\]/, 'no sender id on every row');
  assert.match(source, /const shortWhen=/, 'the date is shortened');
  // A cross-chat row still says which chat it came from.
  assert.match(source, /item\.sourceChat&&item\.sourceChat!==key\?`\[\$\{item\.sourceChat\}\] `/, 'other-chat rows keep their origin');
  // The voice-call annotation is still there: it is evidence, not plumbing.
  assert.match(source, /Voice call \$\{item\.voiceCall\}/);
});
