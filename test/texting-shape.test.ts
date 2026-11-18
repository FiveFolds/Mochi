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
