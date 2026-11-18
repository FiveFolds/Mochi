/**
 * People in a chat mix their moves: a bare laugh, a question back, a plain answer, now and then a jab. A model left to
 * itself collapses into one move, the clever line, every turn, and it cannot keep a mix across turns (Nov 18: replaying
 * real group messages, nearly every reply was a constructed quip even after the length checks). So the code picks this
 * turn's move from a human-like mix, shaped by what the message is, and she is told which one to make.
 */
export type Move = 'react' | 'ask' | 'plain' | 'jab';
const INSULT = /\b(?:stupid|dumb|idiot|retard(?:ed)?|clown|trash|bitch|shut up|stfu|useless|fuck you)\b/i;
const QUESTION = /^(?:why|what|who|how|when|where|wdym|which|is|are|do|does|did|can|will|would|should|u|you)\b/i;

export function moveWeights(text: string): Record<Move, number> {
  const t = text.replace(/^(?:\s*\[[^\]\n]{0,80}\]\s*)+/, '').trim();
  // Snapped at: mostly shrug it off, sometimes bite back.
  if (INSULT.test(t)) return {react: 0.6, jab: 0.3, plain: 0.1, ask: 0};
  // Asked something: mostly just answer it.
  if (/\?\s*$/.test(t) || QUESTION.test(t)) return {plain: 0.6, react: 0.15, jab: 0.15, ask: 0.1};
  // Anything else: mostly react, sometimes keep it going, now and then a take.
  return {react: 0.45, ask: 0.2, plain: 0.2, jab: 0.15};
}

export function pickMove(text: string, roll = Math.random()): Move {
  let left = roll;
  for (const [move, weight] of Object.entries(moveWeights(text)) as [Move, number][]) {if ((left -= weight) < 0) return move;}
  return 'react';
}

export function moveLine(move: Move): string {
  switch (move) {
    case 'react': return 'MOVE this turn: a bare reaction, one or two words or a laugh (lol, lmao, ew, nah, bro, fr, wait what) or just a react. No take, no joke, no comeback.';
    case 'ask': return 'MOVE this turn: ask them something back or pick up the thread, a few words. No joke.';
    case 'plain': return 'MOVE this turn: just answer or say the plain thing, the way you would text it without thinking. No joke, no comeback, no clever angle.';
    case 'jab': return 'MOVE this turn: a quick jab if one actually comes to you, a few words; if nothing does, a bare reaction instead. Never reuse an earlier bit.';
  }
}
