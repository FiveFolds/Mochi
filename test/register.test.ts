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
  assert.match(registerLine(r), /Their words here: lol crazy idk fr 😭\. .*never two in one.*you hardly ever use them.*You say "man" far more than they do/);
  assert.ok(!registerLine(r).includes('"lol"'), 'the words are not listed twice');
});

test('the emoji budget follows the people in the chat, works in persona mode, and their usual emoji can repeat', async () => {
  const { config } = await import('../src/config.js');
  const plain = (n: number) => Array.from({ length: n }, (_, i) => ({ role: 'assistant' as const, text: 'ok ' + i, at: i }));
  const group = { emojiRate: 0.08, emoji: ['😭', '💀'] };
  // Works after just 2 replies (no 12-reply cold-start lockout after /new) and with gap=Math.round(0.65/0.08)-1=7.
  assert.match(recentChatStyle(plain(2), group), /Emoji fit this turn the way the people here use them \(😭 💀\)/);
  assert.match(recentChatStyle([...plain(7), { role: 'assistant', text: 'bro 😭', at: 99 }], group), /No emoji this turn: at most one message in 8/);
  assert.doesNotMatch(recentChatStyle([{ role: 'assistant', text: 'bro 😭', at: 0 }, ...plain(7)], group), /Do not reuse/, 'a group\'s own emoji is not a signature');
  assert.match(recentChatStyle(plain(12), { emojiRate: 0.005, emoji: ['🙂'] }), /Use no emoji/, 'too little to go by: the old rule');
  // In persona mode (production with persona.local.md + BOT_NAME), the per-chat emoji register still runs!
  const prevMode = config.chatStyleMode;
  config.chatStyleMode = 'persona';
  try {
    assert.match(recentChatStyle(plain(2), group), /Emoji fit this turn the way the people here use them \(😭 💀\)/);
    assert.equal(recentChatStyle(plain(2)), '');
  } finally { config.chatStyleMode = prevMode; }
});

test('register skips stray gender/skin-tone modifiers and flags repetitive assistant verbal tics like obviously/exactly', () => {
  const lines: HistoryLine[] = [];
  for (let i = 0; i < 40; i++) {
    lines.push(them(['a', 'b', 'c'][i % 3]!, i % 4 === 0 ? 'btw thats crazy 💀' : 'nah tho 🤷🏻‍♂️', i));
    lines.push(her(i % 4 === 0 ? 'obviously not' : 'with what exactly', i));
  }
  const r = registerOf(lines);
  assert.ok(r.words.includes('btw') && r.words.includes('tho'));
  assert.ok(r.overused.includes('obviously') && r.overused.includes('exactly'));
  assert.ok(!r.emoji.includes('♂') && !r.emoji.includes('🏻'), `no stray modifiers in ${JSON.stringify(r.emoji)}`);
});

test('register detects laugh/caps gaps and gng/then overuse relative to the humans in the chat', () => {
  const lines: HistoryLine[] = [];
  for (let i = 0; i < 60; i++) {
    lines.push(them(['a', 'b', 'c'][i % 3]!, i % 5 === 0 ? 'LMAO wait what' : i % 4 === 0 ? 'oh lol fr' : 'pretty solid tbh', i));
    lines.push(her(i % 3 === 0 ? 'do it then gng' : 'not doing that', i));
  }
  const r = registerOf(lines);
  assert.equal(r.laughGap, true);
  assert.equal(r.capsGap, true);
  assert.ok(r.overused.includes('gng') && r.overused.includes('then'), `expected gng/then in ${JSON.stringify(r.overused)}`);
  assert.match(registerLine(r), /laugh casually.*ALL CAPS/s);
});
