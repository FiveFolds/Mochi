import test from 'node:test';
import assert from 'node:assert/strict';
import { tooLongForChat, CHAT_REPLY_CHARS } from '../src/chat-tools.js';

test('long replies are bounced unless the owner asked for detail', () => {
  const long = 'x'.repeat(CHAT_REPLY_CHARS + 50);
  assert.equal(tooLongForChat(long, 'open claude code in ~/Projects/Mochi and ask it what the project does'), true);
  assert.equal(tooLongForChat('it\'s basically an ai companion that runs on your mac and chats over discord.', 'what does it do'), false);
  for (const ask of ['give me the full thing', 'explain it in detail', 'paste exactly what it said', 'write me a cover letter', 'list everything it changed']) assert.equal(tooLongForChat(long, ask), false, ask);
});
