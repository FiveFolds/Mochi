import test from 'node:test';
import assert from 'node:assert/strict';
import { APICallError, RetryError } from 'ai';
import { outOfCredits, failureNotice, CREDITS_NOTICE } from '../src/reply-failure.js';

test('an out-of-credits refusal is recognised however the SDK wraps it, and gets a plain notice', () => {
  const body = '{"error":{"message":"You have insufficient credits to make this request. Please purchase more credits to continue using the service.","code":"BAD_REQUEST"}}';
  const api = new APICallError({ message: 'Bad Request', url: 'x', requestBodyValues: {}, statusCode: 400, responseBody: body, isRetryable: false });
  assert.equal(outOfCredits(api), true);
  assert.equal(outOfCredits(new RetryError({ message: 'failed', reason: 'maxRetriesExceeded', errors: [api] })), true);
  assert.equal(outOfCredits(new Error('You have insufficient credits to make this request.')), true);
  assert.equal(outOfCredits(new Error('Thinking mode does not support this tool_choice')), false);
  assert.equal(failureNotice('failure', false, true), CREDITS_NOTICE);
  assert.match(failureNotice('failure', true, true), /ran out of credits/);
  assert.match(failureNotice('failure', false), /something broke/);
});
