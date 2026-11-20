import test from 'node:test';
import assert from 'node:assert/strict';
import type { HistoryLine } from '../src/history-storage.js';

const { registerOf, registerLine } = await import('../src/register.js');
const { recentChatStyle } = await import('../src/chat-style.js');
const them = (who: string, text: string, i: number): HistoryLine => ({ role: 'user', senderId: who, sender: who + ' (guest)', text, at: i });
const her = (text: string, i: number): HistoryLine => ({ role: 'assistant', text, at: i });

// Nov 20: they put 😭 in 2.4% of messages and "lol" in 2.2%; she used 0.2% and 0.7%, and "man" at 2.8 times their rate.
test('a chat\'s register is the words several of them use, the ones she skips, and the fillers that are hers', () => {
  const lines: HistoryLine[] = [];
  for (let i = 0; i < 60; i++) {
    lines.push(them(['a', 'b', 'c'][i % 3]!, i % 4 === 0 ? 'lol thats crazy 😭' : i % 5 === 0 ? 'idk fr' : 'whatever happened there', i));
    lines.push(her(i % 3 === 0 ? 'man thats rough' : 'no idea', i));
  }
  lines.push(them('a', 'skibidi skibidi skibidi', 99), them('a', 'skibidi', 100));
  const r = registerOf(lines);
  assert.deepEqual(r.words.slice(0, 3), ['lol', 'crazy', 'idk']);
  assert.ok(!r.words.includes('skibidi'), 'one person\'s word is not the group\'s');
  assert.ok(r.rarely.includes('lol') && r.overused.includes('man'));
  assert.deepEqual(r.emoji, ['😭']);
  assert.ok(r.emojiRate > 0.2);
  assert.match(registerLine(r), /Their words here: lol crazy idk fr 😭\. .*never two in one.*you hardly ever use "lol".*You say "man" far more than they do/);
});

test('the emoji budget follows the people in the chat, and their usual emoji can repeat', () => {
  const plain = (n: number) => Array.from({ length: n }, (_, i) => ({ role: 'assistant' as const, text: 'ok ' + i, at: i }));
  const group = { emojiRate: 0.08, emoji: ['😭', '💀'] };
  assert.match(recentChatStyle(plain(12), group), /Emoji fit this turn the way the people here use them \(😭 💀\)/);
  assert.match(recentChatStyle([...plain(12), { role: 'assistant', text: 'bro 😭', at: 99 }], group), /No emoji this turn: at most one message in 13/);
  assert.doesNotMatch(recentChatStyle([{ role: 'assistant', text: 'bro 😭', at: 0 }, ...plain(12)], group), /Do not reuse/, 'a group\'s own emoji is not a signature');
  assert.match(recentChatStyle(plain(12), { emojiRate: 0.005, emoji: ['🙂'] }), /Use no emoji/, 'too little to go by: the old rule');
});
