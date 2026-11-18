import test from 'node:test';
import assert from 'node:assert/strict';

process.env.OPENAI_MODEL = 'deepseek/deepseek-v4.1-flash'; process.env.OPENAI_API_STYLE = 'chat';
const {brevityHint} = await import('../src/brain.js');

// Nov 18: 69% of her group replies were one-clause verdicts and 6% asked anything. The casual hints banned questions
// and second clauses outright, so every reply came out as a comment on the last message instead of texting back.
test('casual hints keep the length limits but let her text back instead of passing verdicts', () => {
  const tiny = brevityHint('guess what bro'), casual = brevityHint('man this new kernel broke my wifi again');
  for (const hint of [tiny, casual]) assert.doesNotMatch(hint, /no question|no follow-up question/, 'questions are allowed when she would ask');
  assert.match(tiny, /one to three words/, 'still tiny for a tiny message');
  assert.match(casual, /ask something back|carry the thread/);
  assert.match(casual, /not a verdict on what they said/);
  assert.match(brevityHint('yo'), /exactly one word/, 'a bare greeting is still one word');
});

// Nov 18 screenshot: "The donkey in the back" -> 12 words of correction; "Same thing bruh" -> a comeback built from his words.
test('a casual reply far longer than the message, or made of its words, is sent back for a rewrite', async () => {
  const {casualReplyIssue} = await import('../src/chat-tools.js');
  assert.match(casualReplyIssue('thats an 18th century engraving and the donkey is a horse, pocket', '[replying to Nino Nakano] The donkey in the back')!, /they wrote 5 words, you wrote 12/);
  assert.match(casualReplyIssue('same thing to a man who cant tell a horse from a donkey', 'Same thing bruh')!, /Too long|their own words/);
  assert.match(casualReplyIssue('same thing bro', 'Same thing bruh')!, /their own words/);
  for (const [them, her] of [['The donkey in the back', 'thats a horse lmao'], ['Same thing bruh', 'its really not'], ['fr', 'fr'], ['yo', 'yo'], ['man this new kernel broke my wifi again', 'which kernel, the 6.18 one?']])
    assert.equal(casualReplyIssue(her, them), undefined, `"${them}" -> "${her}" is fine`);
});

test('through a real group turn the long reply is bounced and the short rewrite is what goes out', async () => {
  const {think, reminders} = await import('../src/brain.js');
  const {config} = await import('../src/config.js');
  const {sandboxes} = await import('../src/sandbox.js');
  const {whatsappGroups} = await import('../src/whatsapp-groups.js');
  const group = '120363000000000011@g.us', owner = '6612253943';
  const key = process.env.OPENAI_API_KEY; process.env.OPENAI_API_KEY = 'test-key';
  config.sandbox.allowed.add(owner); whatsappGroups().enable(group, owner);
  const reply = (name: string, args: object) => new Response(JSON.stringify({id: 'c', object: 'chat.completion', created: 1, model: 'm', choices: [{index: 0, message: {role: 'assistant', content: '', tool_calls: [{id: 'k' + Math.random(), type: 'function', function: {name, arguments: JSON.stringify(args)}}]}, finish_reason: 'tool_calls'}], usage: {prompt_tokens: 1, completion_tokens: 1}}), {headers: {'content-type': 'application/json'}});
  let n = 0; const sent: string[] = []; const original = globalThis.fetch;
  globalThis.fetch = async () => {n++; return n === 1 ? reply('send_message', {text: 'thats an 18th century engraving and the donkey is a horse, pocket', finish_turn: true}) : n === 2 ? reply('send_message', {text: 'thats a horse lmao', finish_turn: true}) : reply('end_turn', {});};
  try {
    await think([], {transport: 'whatsapp', chatId: group, id: 'd1', sender: 'owner', senderId: owner, text: 'The donkey in the back', isGroup: true, addressed: true, authenticatedOwner: true, timestamp: Date.now(), credentialEligible: false, learningEligible: false}, undefined, undefined, {history: {add: async () => {}, sessionFor: async () => ''} as never, delivery: {current: () => true, send: async (t: string) => {sent.push(t);}, react: async () => {}}});
    assert.deepEqual(sent, ['thats a horse lmao']);
  } finally {globalThis.fetch = original; if (key === undefined) delete process.env.OPENAI_API_KEY; else process.env.OPENAI_API_KEY = key; whatsappGroups().disable(group); await reminders.close(); sandboxes.stop();}
});
