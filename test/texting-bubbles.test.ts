import test from 'node:test';
import assert from 'node:assert/strict';
import { bubbleParts } from '../src/texting.js';

test('two short lines in one bubble go as two bubbles; lists, code and long answers stay one', () => {
  assert.deepEqual(bubbleParts("depends who's asking\nnot you tho"), ["depends who's asking", 'not you tho']);
  assert.deepEqual(bubbleParts('i said it once and then panicked, my bad\n\nyou want it that bad, ok'), ['i said it once and then panicked, my bad', 'you want it that bad, ok']);
  for (const text of ['just one line', 'steps:\n- open it\n- click', 'run `ls`\nthen this', 'one\ntwo\nthree\nfour', 'Here is what it found:\nall containers are up', 'a'.repeat(240) + '\nshort']) assert.deepEqual(bubbleParts(text), [text], text);
});
