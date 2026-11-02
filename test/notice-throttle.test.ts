import test from 'node:test';
import assert from 'node:assert/strict';
import {failureNoticeAllowed, failureNoticeCleared, resetFailureNotices} from '../src/notice-throttle.js';

test('a failure speaks once per chat until a success re-arms it', () => {
  resetFailureNotices();
  const key = 'whatsapp:123';
  assert.equal(failureNoticeAllowed(key, 1_000), true, 'first failure is delivered');
  assert.equal(failureNoticeAllowed(key, 2_000), false, 'repeats are suppressed');
  assert.equal(failureNoticeAllowed(key, 60_000), false, 'still suppressed inside the window');
  failureNoticeCleared(key);
  assert.equal(failureNoticeAllowed(key, 61_000), true, 'a success lets the next failure through');
  assert.equal(failureNoticeAllowed('whatsapp:999', 62_000), true, 'chats are independent');
  const afterWindow = 61_000 + 15 * 60_000 + 1;
  assert.equal(failureNoticeAllowed(key, afterWindow), true, 'a long gap speaks again without a success');
  resetFailureNotices();
});
