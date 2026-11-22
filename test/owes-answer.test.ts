import test from 'node:test';
import assert from 'node:assert/strict';
import {owesAnswer} from '../src/texting-moves.js';

/**
 * Nov 22: "do it for me then" → "no", then "now why" and "????" got nothing. A guest's "is the git up or down" got
 * "cant look it up rn man ask the owner". Told she may leave things on read, she left direct questions on read.
 */
test('a direct question is one she owes an answer to', () => {
  for (const text of [
    'now why', '????', '??', 'why', 'why not', 'what', 'and?',
    'what was the issue with it',
    'how is owners server running right now',
    'you did it?',
    'is the git up or down',
    'is it down',
    'do you love me',
    'are you racist',
  ]) assert.equal(owesAnswer(text), true, text);
});

test('a plain statement, a closer or a laugh is not a question', () => {
  for (const text of [
    'lol', 'fine', 'ok', 'bet', 'nice', 'good', '💀',
    '[replying to you] lol',
    'i bought it on steam',
    'it works now',
    'that is wild',
  ]) assert.equal(owesAnswer(text), false, text);
});
