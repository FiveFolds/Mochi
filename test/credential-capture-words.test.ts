import test from 'node:test';
import assert from 'node:assert/strict';
import {captureCredentials,redactCredentials,redactStoredCredentials} from '../src/credentials.js';

// Nov 17: a guest wrote "send the virtual key as a Bearer token"; the word "token" was captured as a secret, and every
// "tokens" she said for the rest of the day became "[credential redacted] redacted] redacted]s".
test('a plain word after Bearer is not captured as a secret for the whole process',()=>{
 captureCredentials('LiteLLM is a gateway. Send the virtual key as a Bearer token (Authorization header).');
 assert.equal(redactCredentials('you used 226.7M tokens this week'),'you used 226.7M tokens this week');
 assert.equal(redactStoredCredentials('fable charging by the token now'),'fable charging by the token now');
});
test('redacting already redacted text does not cascade',()=>{
 const once='Send the key as a Bearer [credential redacted] header';
 captureCredentials(once);
 assert.equal(redactStoredCredentials(once),once);
 assert.equal(redactStoredCredentials(redactStoredCredentials(once)),once);
 assert.equal(redactCredentials('no secrets in this credential talk'),'no secrets in this credential talk');
});
test('real bearer values are still captured and redacted everywhere',()=>{
 const secret='sk-litellm-9f8e7d6c5b4a3210';
 captureCredentials('curl -H "Authorization: Bearer '+secret+'"');
 assert.equal(redactCredentials('later: '+secret),'later: [credential redacted]');
 captureCredentials('Bearer eyJhbGciOiJIUzI1NiJ9abcdefgh');
 assert.equal(redactCredentials('jwt eyJhbGciOiJIUzI1NiJ9abcdefgh'),'jwt [credential redacted]');
});
