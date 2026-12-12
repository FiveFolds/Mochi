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
    'how is alices server running right now',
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

/**
 * The reaction move never mentioned a GIF, so she answered every funny line with a word or an emoji: her last sent
 * GIF was Nov 20, three days before this was checked. A reaction is the one move people often make with a GIF instead
 * of typing, so the hint offers it where the transport can actually send one.
 */
test('unaddressed questions in a group do not force a reply (they may be aimed at someone else)', () => {
  assert.equal(owesReply('yo btw hows beat saber going', false, true), false);
  assert.equal(owesReply('what reasoning level is yours tray', false, true), false);
  assert.equal(owesReply('did you test?', false, true), false);
  assert.equal(owesReply('did you test?', true, true), true, 'addressed group question still owes a reply');
  assert.equal(owesReply('did you test?', false, false), true, 'DM question still owes a reply');
});

test('the reaction move offers a GIF only where one can be sent',async()=>{
  const {moveLine}=await import('../src/texting-moves.ts');
  assert.ok(moveLine('react',[],true).includes('reaction GIF'),'gif-capable turn is told about it');
  assert.ok(!moveLine('react',[],false).includes('reaction GIF'),'a turn that cannot send one is not');
  assert.ok(moveLine('react',[],true).includes('no text after it'),'the GIF is the whole reply, not a caption');
});
