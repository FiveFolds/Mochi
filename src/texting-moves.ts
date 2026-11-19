/**
 * People in a chat mix their moves: a bare laugh, a question back, a plain answer, now and then a jab. A model left to
 * itself collapses into one move, the clever line, every turn, and it cannot keep a mix across turns (Nov 18: replaying
 * real group messages, nearly every reply was a constructed quip even after the length checks). So the code picks this
 * turn's move from a human-like mix, shaped by what the message is, and she is told which one to make.
 */
export type Move = 'react' | 'ask' | 'plain' | 'jab' | 'share';
const INSULT = /\b(?:stupid|dumb|idiot|retard(?:ed)?|clown|trash|bitch|shut up|stfu|useless|fuck you)\b/i;
const QUESTION = /^(?:why|what|who|how|when|where|wdym|which|is|are|do|does|did|can|will|would|should|u|you)\b/i;

export function moveWeights(text: string): Record<Move, number> {
  const t = text.replace(/^(?:\s*\[[^\]\n]{0,80}\]\s*)+/, '').trim();
  // Nothing to talk about, only a wall of encoded text or a stray template tag: what a person sends is "wtf is this".
  if (!t || /^(?:\([^)\n]{1,40} tag\)\s*)+$/.test(t)) return {react: 0.5, ask: 0.3, jab: 0.2, plain: 0, share: 0};
  // Snapped at: mostly bite back.
  if (INSULT.test(t)) return {jab: 0.65, react: 0.25, plain: 0.1, share: 0, ask: 0};
  // Asked something: mostly just answer it.
  if (/\?\s*$/.test(t) || QUESTION.test(t)) return {plain: 0.5, share: 0.25, ask: 0.15, jab: 0.1, react: 0};
  // Anything else: mostly keep the conversation going (her own thing, a question back), often a jab, rarely a bare
  // reaction. Messages that were only her reaction to the last line, instead of chatting, were the complaint (Nov 18).
  return {share: 0.35, ask: 0.3, jab: 0.2, plain: 0.1, react: 0.05};
}

export function pickMove(text: string, roll = Math.random()): Move {
  let left = roll;
  for (const [move, weight] of Object.entries(moveWeights(text)) as [Move, number][]) {if ((left -= weight) < 0) return move;}
  return 'react';
}

export function moveLine(move: Move): string {
  switch (move) {
    case 'react': return 'MOVE this turn: a bare reaction, one or two words or a laugh (lol, lmao, ew, nah, bro, fr, wtf, wait what) or just a react. No take, no joke, no comeback.';
    case 'ask': return 'MOVE this turn: ask them something you actually want to know, or pick up the thread with a question. A few words.';
    case 'share': return 'MOVE this turn: chat, do not just react to their line. Add something of your own about what they are talking about: what you would do, a related thing you saw or know, your own angle on it, said to them the way you would say it out loud. Stay on their topic, never a random thing from your day. A few words.';
    case 'plain': return 'MOVE this turn: just answer or say the plain thing, the way you would text it without thinking. No joke, no comeback, no clever angle.';
    case 'jab': return 'MOVE this turn: roast them, a quick insult or jab in a few words, the way friends talk shit. Never reuse an earlier bit.';
  }
}
