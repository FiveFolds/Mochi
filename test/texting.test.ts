import test from 'node:test';
import assert from 'node:assert/strict';
import { textLike } from '../src/texting.js';
import { stopNotice } from '../src/jobs.js';

test('a casual bubble loses its closing full stop and an ordinary capitalised first word, nothing else', () => {
  assert.equal(textLike('Better than you, clearly.'), 'better than you, clearly');
  assert.equal(textLike('Checking SMB now'), 'checking SMB now');
  assert.equal(textLike('revolutionary. saturday morning mystery solved.'), 'revolutionary. saturday morning mystery solved');
  assert.equal(textLike('done. 1:30pm, sharp.'), 'done. 1:30pm, sharp');
  for (const keep of ['SMB is up.', 'Homes-MacBook-Air is back', 'wait...', 'see https://example.com/a.', 'run `kama start`.', 'line one.\nline two.', 'you sure?', 'lmao no']) assert.equal(textLike(keep), keep.startsWith('SMB') ? 'SMB is up' : keep, keep);
  assert.equal(textLike('Done. The file is sent.', true), 'Done. The file is sent.', 'answers and voice are untouched');
  // Nov 20: DeepSeek's "how/what exactly" interrogation tic on short casual questions.
  assert.equal(textLike('worse off how exactly'), 'worse off how');
  assert.equal(textLike('with what exactly?'), 'with what?');
  assert.equal(textLike('why exactly'), 'why');
  assert.equal(textLike('exactly'), 'exactly');
  assert.equal(textLike('not exactly'), 'not exactly');
  // Nov 20: vocative insult/address tags drop the comma even in <=4-word lines, while "fine, tired" keeps it.
  assert.equal(textLike('not a chance, prick'), 'not a chance prick');
  assert.equal(textLike('hell nah, gng'), 'hell nah gng');
  assert.equal(textLike('good, tired'), 'good, tired');
});

test('a stopped or failed worker is texted, with where it got and never tool names', () => {
  const at = { steps: 7, minutes: 4, last: ', last i got was: s1 dub at 9/13' };
  assert.equal(stopNotice('failed', { steps: 0, minutes: 1, last: '' }, 10), "couldn't even get that started, something on my side broke. try again in a bit");
  assert.equal(stopNotice('timed out', at, 10), "ran out of time after 10 min before it finished, last i got was: s1 dub at 9/13. something might still be running, say continue and i'll pick it back up");
  assert.match(stopNotice('failed', at, 10), /^that broke partway through, last i got was/);
  assert.match(stopNotice('credits', at, 10), /out of credits/);
  for (const kind of ['failed', 'timed out', 'cancelled', 'interrupted', 'credits'] as const) assert.doesNotMatch(stopNotice(kind, at, 10), /\bworker\b|run_command|steps|\.$/);
});
