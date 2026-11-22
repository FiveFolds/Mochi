import test from 'node:test';
import assert from 'node:assert/strict';
import {bareLinkShare} from '../src/video-link.js';

/**
 * Dropping a link is sharing, not a research request. Search grounding answers with a bearer result page instead of a
 * sentence, which is how a shared song link came back as "https://…/video-result/4b824a…" on Nov 22.
 */
test('a link with no real question is sharing, not research', () => {
  for (const text of [
    'https://www.youtube.com/shorts/8xkOn3hla_M',
    'https://youtu.be/abc12345678',
    'no way lol https://youtu.be/abc12345678',
    'lol look at this https://youtu.be/abc12345678',
  ]) assert.equal(bareLinkShare(text, text.match(/https?:\/\/\S+/)?.[0]), true, text);
});

test('a real question about a link keeps search grounding', () => {
  for (const text of [
    'what is this https://youtu.be/abc12345678',
    'is this the saekano one https://youtu.be/abc12345678',
    'what song is this https://youtu.be/abc12345678',
    'https://youtu.be/abc12345678 who sings this',
  ]) assert.equal(bareLinkShare(text, text.match(/https?:\/\/\S+/)?.[0]), false, text);
});

test('no link is never a share', () => {
  assert.equal(bareLinkShare('banger lol', undefined), false);
});
