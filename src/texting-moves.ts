/**
 * People in a chat mix their moves: a bare laugh, a question back, a plain answer, now and then a jab. A model left to
 * itself collapses into one move, the clever line, every turn, and it cannot keep a mix across turns (Nov 18: replaying
 * real group messages, nearly every reply was a constructed quip even after the length checks). So the code picks this
 * turn's move from a human-like mix, shaped by what the message is, and she is told which one to make.
 */
export type Move = 'react' | 'huh' | 'ask' | 'plain' | 'jab' | 'share';
const INSULT = /\b(?:stupid|dumb|idiot|retard(?:ed)?|clown|trash|bitch|shut up|stfu|useless|fuck you)\b/i;
const QUESTION = /^(?:why|what|who|how|when|where|wdym|which|is|are|do|does|did|can|will|would|should|u|you)\b/i;
const LABELS = /^(?:\s*\[[^\]\n]{0,80}\]\s*)+/;

/** Nothing in it to talk about: a wall of encoded text or stray template tags, as incoming-text.ts leaves them. */
export function nothingToSay(text: string): boolean {
  const t = text.replace(LABELS, '').trim();
  return (!t && text.includes('[a long block of encoded text')) || /^(?:\([^)\n]{1,40} tag\)\s*)+$/.test(t);
}

// What ends an exchange: "fine", "ok", "bet", "lol ok", "eh", "well", "sweet", a lone 💀. Goodbyes are not in it: "gn" gets a "gn" back.
const CLOSER_WORD = /^(?:fine|ok|okay|okie|oki|k|kk|bet|alr|alright|aight|ight|sure|whatever|wtv|cool|nice|sweet|true|real|fr|frfr|yeah|yea|ya|yep|yup|mhm|mm|meh|eh|oh|ah|hm|hmm|well|welp|oof|nvm|ig|anyway|anyways|rip|damn|womp|word|facts|valid|same|noted|gotcha|fair|lol|lmao|lmfao|haha|hah|ha|xd|then|enough)$/;
const EMOJI_ONLY = /^[\p{Extended_Pictographic}\p{Emoji_Modifier}\u200D\uFE0F\s]+$/u;
/** A message that only closes the exchange: one to three closing words or emoji, no question. */
export function closer(text: string): boolean {
  const t = text.replace(LABELS, '').trim().toLowerCase().replace(/[.!~]+$/, '');
  if (!t || /\?/.test(t)) return false;
  if (EMOJI_ONLY.test(t)) return true;
  const words = t.replace(/[\p{Extended_Pictographic}\p{Emoji_Modifier}\u200D\uFE0F,]/gu, ' ').split(/\s+/).filter(Boolean).map(w => w.replace(/(.)\1{2,}$/, '$1'));
  return words.length > 0 && words.length <= 3 && words.every(w => CLOSER_WORD.test(w) || CLOSER_WORD.test(w.replace(/(.)\1+$/, '$1')));
}

// Her own questions often drop the "?" ("which name are you joining as", "worse off how", "want me to grab it").
const UNPUNCTUATED_QUESTION = /^(?:(?:with|for|about|on|to)\s+)?(?:why|what|whats|who|whos|how|hows|when|where|wheres|which|wdym|wym|want me to|should i|do you|did you|are you|u |you gonna|you want)\b|\b(?:how|what|who|where|when|why|which)\s*(?:now|then|rn|exactly)?$/i;
/**
 * A message that actually asks her something, so silence is not an option. Told to use end_turn freely, she left
 * direct follow-ups on read: "do it for me then" → "no" → "now why" / "????" went unanswered (Nov 22), and a guest's
 * "is the git up or down" got "cant look it up". A bare ???? or "now why" counts; "lol" and "fine" do not.
 */
export function owesAnswer(text: string): boolean {
  const t = text.replace(LABELS, '').trim();
  if (!t) return false;
  if (/\?/.test(t)) return true;
  // A bare question mark run ("????", "???", "!!??") is someone asking you to explain yourself.
  if (/^[?!.…\s]{2,}$/.test(t)) return true;
  // "is the git up or down" asks something without a question mark: an opening question word is enough.
  if (/^(?:is|are|was|were|do|does|did|can|could|will|would|should|has|have|had)\s+\S/i.test(t)) return true;
  return UNPUNCTUATED_QUESTION.test(t);
}
/** A closer to something she said, not an answer to her question ("want me to grab it?" "ok" is a yes). */
export function closesExchange(text: string, history: {role: string; text: string}[]): boolean {
  const last = [...history].reverse().find(m => m.role === 'assistant');
  const prev = (last?.text ?? '').replace(LABELS, '').trim();
  if (/\?[\s\p{Extended_Pictographic}\uFE0F]*$/u.test(prev) || UNPUNCTUATED_QUESTION.test(prev)) return false;
  return closer(text);
}

export function moveWeights(text: string, toHer = false): Record<Move, number> {
  const t = text.replace(LABELS, '').trim();
  // What a person sends to a base64 wall is "wtf is that???" or "?".
  if (!t || nothingToSay(text)) return {react: 0.6, huh: 0.4, ask: 0, jab: 0, plain: 0, share: 0};
  // Snapped at: mostly bite back.
  if (INSULT.test(t)) return {jab: 0.65, huh: 0.05, plain: 0.1, share: 0, ask: 0, react: 0.2};
  // A short tease aimed at her ("nino got selective reading", "you're so slow"): a bare "??" is what people send back,
  // not a question about it (Nov 19). Before the question check: "you're" matches it.
  const wordCount = t.split(/\s+/).length;
  if (toHer && wordCount <= 5 && !/\?/.test(t) && !/^(?:why|what|who|how|when|where|which|wdym)\b/i.test(t)) return {huh: 0.35, react: 0.15, jab: 0.2, share: wordCount <= 2 ? 0 : 0.15, ask: 0.05, plain: wordCount <= 2 ? 0.25 : 0.1};
  // Asked something: mostly just answer it.
  if (/\?\s*$/.test(t) || QUESTION.test(t)) return {plain: 0.5, share: 0.25, ask: 0.1, huh: 0.05, jab: 0.1, react: 0};
  // Tiny 1-2 word statement ("eh", "well", "important", "nothing"): never roll `share`, which asks for a multi-word
  // take and fights directly against the 4-word reply cap (Nov 20 screenshot: "eh" -> 15-word aphorism).
  if (wordCount <= 2) return {plain: 0.35, react: 0.3, huh: 0.2, jab: 0.15, ask: 0, share: 0};
  // Anything else: keep the conversation going (her own thing, a question back), a jab, or a bare "??" or reaction. 23%
  // of the people's replies in her groups are one word and 41% three or fewer; hers were 9% and 25% (Nov 19). Told to
  // ask "in the fewest words", she still wrote "selective about what exactly" where "??" was the reply, so the bare
  // one is its own move. What the owner didn't want (Nov 18) was a message describing her reaction, not a bare "??".
  return {share: 0.25, ask: 0.15, huh: 0.15, jab: 0.2, plain: 0.1, react: 0.15};
}

export function pickMove(text: string, roll = Math.random(), toHer = false): Move {
  let left = roll;
  for (const [move, weight] of Object.entries(moveWeights(text, toHer)) as [Move, number][]) {if ((left -= weight) < 0) return move;}
  return 'react';
}

export function moveLine(move: Move, emoji: string[] = []): string {
  switch (move) {
    case 'react': return `MOVE this turn: a bare reaction, one to three words: a laugh, wtf, "wtf is that", nah, bro, fr, ew, wait what, ${emoji.length ? `${emoji.slice(0, 2).join(' or ')} on its own (how people here react), ` : ''}or just a react. No take, no joke, no comeback.`;
    case 'huh': return 'MOVE this turn: the whole message is "?", "??", "what", "huh" or "wdym". One of those and nothing else.';
    case 'ask': return 'MOVE this turn: ask them something you actually want to know, in as few words as it takes. Never end a question with "exactly".';
    case 'share': return 'MOVE this turn: chat, do not just react to their line. Add something of your own about what they are talking about — an offhand opinion, a quick thought, or a related thing you know, said to them the way you would text it out loud. Stay on their topic, never a random thing from your day. No clever aphorisms or "X is Y" definitions. A few words.';
    case 'plain': return 'MOVE this turn: just answer or say the plain thing, the way you would text it in two seconds without thinking. No joke, no comeback, no clever angle, no trailing "exactly".';
    case 'jab': return 'MOVE this turn: roast them, a quick blunt insult or jab in a few words, the way friends talk shit in Discord. Never reuse an earlier bit, and no essay punchlines.';
  }
}
