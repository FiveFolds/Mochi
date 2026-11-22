import test from 'node:test';
import assert from 'node:assert/strict';
import { stableOwnerWindow } from '../src/owner-history.js';
import type { StoredMessage } from '../src/history.js';

test('the history window only moves in whole blocks, so most turns keep the cached prefix', () => {
  // About 22 messages a day in bursts, like the owner's real rhythm.
  const all: StoredMessage[] = []; let t = Date.UTC(2026, 9, 28, 6);
  for (let i = 0; i < 90; i++) { t += (i % 6 === 5 ? 3 * 3600000 : 7 * 60000) + (i % 4) * 60000; all.push({ role: i % 2 ? 'assistant' : 'user', text: `message ${i} `.repeat(8), at: t }); }
  let moves = 0, previousStart: number | undefined;
  for (let n = 30; n <= all.length; n++) {
    const window = stableOwnerWindow(all.slice(0, n).reverse());
    assert.ok(window.length >= 20 && window.length <= 40, `20 to 40 messages, got ${window.length}`);
    assert.equal(window[0]!.at, all[n - 1]!.at, 'the newest message is always in');
    const start = window.at(-1)!.at;
    if (previousStart !== undefined && start !== previousStart) moves++;
    previousStart = start;
  }
  assert.ok(moves <= 12, `the start moved on ${moves} of 60 turns; a sliding window moves on every one`);
});

test('the byte cap moves the start a whole block at a time', () => {
  const now = Date.UTC(2026, 9, 31, 12), big = 'x'.repeat(4000);
  const rows: StoredMessage[] = Array.from({ length: 40 }, (_, i) => ({ role: 'user' as const, text: big, at: now - i * 3600000 }));
  const window = stableOwnerWindow(rows);
  assert.ok(window.reduce((n, m) => n + m.text.length, 0) <= 48000);
  assert.equal(window[0]!.at, now);
  assert.equal(new Date(window.at(-1)!.at).getUTCHours() % 12, 0, 'starts on a block boundary');
});

test('on a busy day with more than 40 messages in a block the window moves at most once an hour, not every turn', () => {
  const all: StoredMessage[] = []; let t = Date.UTC(2026, 10, 6, 13);
  for (let i = 0; i < 120; i++) { t += 2 * 60000; all.push({ role: i % 2 ? 'assistant' : 'user', text: `busy ${i}`, at: t }); }
  let moves = 0, previousStart: number | undefined;
  for (let n = 60; n <= all.length; n++) {
    // What the store hands over each turn: the newest 40 so far.
    const window = stableOwnerWindow(all.slice(0, n).slice(-40).reverse());
    assert.equal(window[0]!.at, all[n - 1]!.at, 'the newest message is always in');
    const start = window.at(-1)!.at;
    if (previousStart !== undefined && start !== previousStart) moves++;
    previousStart = start;
  }
  assert.ok(moves <= 3, `the start moved on ${moves} of 60 two-minute turns`);
});
