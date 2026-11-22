import test from 'node:test';
import assert from 'node:assert/strict';
import {owesAnswer, owesReply} from '../src/texting-moves.js';

/**
 * Nov 22: "do it for me then" → "no", then "now why" and "????" got nothing. Then a guest asked "Bro check my commits"
 * and got nothing at all; asked why, she said "nothing to say to him" / "he can wait". Told she may leave things on
 * read, she left questions and requests on read.
 */
test('a question is one she owes an answer to', () => {
  for (const text of [
    'now why', '????', '??', 'why', 'why not', 'what', 'and?',
    'what was the issue with it',
    'how is owners server running right now',
    'you did it?',
    'is the git up or down',
    'is it down',
    'do you love me',
    'are you racist',
    'does it work',
  ]) assert.equal(owesAnswer(text), true, text);
});

test('a request aimed at her is one she owes an answer to, even when she refuses it', () => {
  for (const text of [
    'Bro check my commits',
    'alright just check my commits mate',
    'send the crack download',
    'search online and send',
    'look it up',
    'yo check this',
    'fix proton instead',
    'can you check',
    'check it works',
    'yo send it',
  ]) assert.equal(owesAnswer(text), true, text);
});

test('a plain statement, a closer or a laugh is not', () => {
  for (const text of [
    'lol', 'fine', 'ok', 'bet', 'nice', 'good', '💀',
    '[replying to you] lol',
    'i bought it on steam',
    'it works now',
    'that is wild',
    'checkmate is a good word',
    'this is a good check',
    'i will check later',
    'thats just me bro',
    'nothing to say to him',
    'a personal update',
    'the update is here',
    'he is gonna send it',
  ]) assert.equal(owesAnswer(text), false, text);
});

test('an explicit ask for silence outranks everything', () => {
  for (const text of ['please do not reply', 'dont answer me', 'stop replying', 'stay quiet', 'shut up'])
    assert.equal(owesAnswer(text), false, text);
});
