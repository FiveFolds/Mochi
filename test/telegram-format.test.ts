import test from 'node:test';
import assert from 'node:assert/strict';
import { telegramText } from '../src/telegram-format.js';

test('a fenced code block ending in a blank line keeps its pre entity', () => {
  const out = telegramText('```\ncode\n\n```');
  assert.equal(out.text, 'code');
  assert.deepEqual(out.entities, [{ type: 'pre', offset: 0, length: 4 }]);
});

test('a Markdown table renders as delimited rows, not mashed cells', () => {
  const out = telegramText('a | b\n---|---\nc | d');
  assert.equal(out.text, 'a | b\nc | d');
  assert.deepEqual(out.entities, []);
});

test('a table after text is separated and its header and body rows stay aligned', () => {
  const out = telegramText('intro\n\n| h1 | h2 |\n|---|---|\n| r1 | r2 |');
  assert.equal(out.text, 'intro\nh1 | h2\nr1 | r2');
});

test('bold at the end of a line is still emitted as an entity', () => {
  const out = telegramText('say **hi**');
  assert.equal(out.text, 'say hi');
  assert.deepEqual(out.entities, [{ type: 'bold', offset: 4, length: 2 }]);
});
