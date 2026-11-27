/**
 * People in a chat mix their moves: a bare laugh, a question back, a plain answer, now and then a jab. A model left to
 * itself collapses into one move, the clever line, every turn, and it cannot keep a mix across turns (Nov 18: replaying
 * real group messages, nearly every reply was a constructed quip even after the length checks). So the code picks this
 * turn's move from a human-like mix, shaped by what the message is, and she is told which one to make.
 */
import { feelingMix, type Feeling } from './expression.js';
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
 *
 * A request counts too, because it is still someone waiting on her. "Bro check my commits" was ignored outright: she
 * answered the owner's "so you are willingly ignoring him?" with "yep" and "he can wait". A guest asking for work she
 * will not do still gets a sentence back ("not my job, ask the owner"), never nothing.
 */
export function owesAnswer(text: string): boolean {
  const t = text.replace(LABELS, '').trim();
  if (!t) return false;
  // An explicit request for silence outranks everything: honouring it is the answer.
  if (SILENCE_REQUEST.test(t)) return false;
  if (/\?/.test(t)) return true;
  // A bare question mark run ("????", "???", "!!??") is someone asking you to explain yourself.
  if (/^[?!.…\s]{2,}$/.test(t)) return true;
  // "is the git up or down" asks something without a question mark. The inverted form needs a second-person subject
  // or a determiner, so a plain statement ("a personal update", "it works now") does not read as a question.
  if (/^(?:is|are|was|were|do|does|did|can|could|will|would|should|has|have|had)\s+(?:you|your|u|it|that|this|the|there|any|my|we|they)\b/i.test(t)) return true;
  if (UNPUNCTUATED_QUESTION.test(t)) return true;
  // Only a request in a short message is an order aimed at her. "a personal update" ends on "update" and must not
  // read as one, so a verb after the imperative (or a long message) settles it as a statement.
  const words = t.split(/\s+/).filter(Boolean).length;
  return words <= 8 && !ABOUT_THEM.test(t) && REQUEST.test(t) && !VERB_AFTER_REQUEST.test(t) && !NOUN_USE.test(t);
}
/** "a personal update", "the update is here": the verb word is the subject here, not an order. */
const NOUN_USE = /^(?:a|an|the|some|any|another|this|that|my|your|its)\s+(?:\w+\s+){0,2}(?:update|change|check|look|search|send|make|show|run|fix|post|read|see|try)\b/i;
/** A request verb followed by a modal is narration, not an order ("i will check later", "he is gonna send it"). */
const VERB_AFTER_REQUEST = /\b(?:will|would|should|could|may|might|shall|gonna|going to|is going|are going)\s+(?:check|look|send|find|fix|open|run|make|give|tell|see|read|try)\b/i;
/**
 * Whether a turn owes a reply. Two ways in: the text asks something (owesAnswer), or it was addressed straight at her
 * and is not just a laugh or a sign-off.
 *
 * The second half is what actually kept failing. The owner sent "let's hop in bed", "wanna fuck" and "hop in" as
 * replies to her and got nothing, then asked "wow ignored me completely" and got nothing again. Those carry no
 * question mark and no imperative, so owesAnswer alone never saw them. Declining a request is a reply; silence is not.
 */
export function owesReply(text: string, addressed: boolean, isGroup = false): boolean {
  // An explicit "do not reply" outranks both halves: honouring it is the answer.
  if (SILENCE_REQUEST.test(text)) return false;
  // In a group, an unaddressed follow-up may be someone asking ANOTHER person ("how's beat saber going",
  // "what reasoning level is yours tray"): silence must always stay allowed there (Nov 25).
  if (isGroup && !addressed) return false;
  if (owesAnswer(text)) return true;
  if (!addressed) return false;
  const t = text.replace(LABELS, '').trim();
  if (!t || nothingToSay(t)) return false;
  // A bare laugh, "ok", "fine" or a lone emoji is them closing, not a bid she has to pick up.
  return !closer(t);
}
/** "please do not reply", "dont answer", "silence": an explicit ask to stay quiet. */
const SILENCE_REQUEST = /\b(?:do not|don'?t|dont|no need to|stop)\s+(?:reply|respond|answer|talk)\b|\b(?:stay|be)\s+(?:quiet|silent)\b|\bshut up\b/i;
/**
 * A bare imperative aimed at her: "check my commits", "send the crack download", "alright just look it up". Up to
 * three short lead-in words are allowed ("alright just"), and the verb must be the word that carries the sentence, so
 * a noun use ("a personal update", "the update is here") is not an order.
 */
const REQUEST = /^(?:(?:[a-z']{1,10}\s+){0,3})?(?:check|look|send|show|find|search|get|grab|fetch|fix|try|download|install|open|run|make|give|tell|explain|confirm|verify|see|read|pull|post|upload|convert|summari[sz]e|restart|update|change|remove|delete)\b/i;
/** Lead-in words that make the next verb an order only when nothing substantive follows ("a personal update"). */
const LEAD_IN = /^(?:(?:bro|bruh|yo|oi|ayy?|alright|right|ok(?:ay)?|so|and|now|please|pls|just|hey)\s+)*$/i;
const ABOUT_THEM = /^(?:i|im|i'm|we|he|she|it|they|my|our|his|her|their)\b/i;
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
  // A short tease aimed at her ("someone got selective reading", "you're so slow"): a bare "??" is what people send back,
  // not a question about it (Nov 19). Before the question check: "you're" matches it.
  const wordCount = t.split(/\s+/).length;
  if (toHer && wordCount <= 5 && !/\?/.test(t) && !/^(?:why|what|who|how|when|where|which|wdym)\b/i.test(t)) return {huh: 0.35, react: 0.15, jab: 0.2, share: wordCount <= 2 ? 0 : 0.15, ask: 0.05, plain: wordCount <= 2 ? 0.25 : 0.1};
  // Asked something: mostly just answer it.
  if (/\?\s*$/.test(t) || QUESTION.test(t)) return {plain: 0.5, share: 0.25, ask: 0.1, huh: 0.05, jab: 0.1, react: 0};
  // Tiny 1-2 word statement ("eh", "well", "important", "nothing"): never roll `share`, which asks for a multi-word
  // take and fights directly against the 4-word reply cap (Nov 20 screenshot: "eh" -> 15-word aphorism).
  if (wordCount <= 2) return {plain: 0.35, react: 0.3, huh: 0.2, jab: 0.15, ask: 0, share: 0};
  // Anything else: keep the conversation going (her own thing, a question back, casual reaction), and save jabs for ~16%.
  return {share: 0.26, ask: 0.18, huh: 0.06, jab: 0.16, plain: 0.14, react: 0.20};
}

export function pickMove(text: string, roll = Math.random(), toHer = false, feeling?: Feeling): Move {
  let left = roll;
  for (const [move, weight] of Object.entries(feeling ? feelingMix(feeling) : moveWeights(text, toHer)) as [Move, number][]) {if ((left -= weight) < 0) return move;}
  return 'react';
}

export function moveLine(move: Move, emoji: string[] = [], canGif = false, canSticker = false, emojiOnly = false): string {
  // 29% of the emoji people send in her chats are a message on their own ("💀", "😭"); hers were 5 of 68, and none
  // since Nov 26. Some reactions are just that.
  if (move === 'react' && emojiOnly) return `MOVE this turn: the whole message is an emoji or two and nothing else (${(emoji.length ? emoji : ['😭', '💀']).slice(0, 3).join(' or ')}). People here send that on its own all the time.`;
  switch (move) {
    // A reaction is the one move that is often not words at all: people answer a funny line with a GIF or sticker instead of
    // typing. Told only about emoji and a three-word reply, she almost never reached for send_image; the last GIF she
    // sent was Nov 20 (checked Nov 23).
    case 'react': return `MOVE this turn: a bare reaction. Sometimes that is one to three words (lol, lmao, LMAOOO, oh, "oh shi", "oh tf", "wait what", damn, "holy shit", nah, fr, "no way", wtf, ew), sometimes just a react${canGif ? ', and sometimes a reaction GIF instead of any words at all: if what they said has a face or a well-known bit for it, send one with send_image gif true (it counts as the whole reply, no text after it)' : ''}${canSticker ? ', or a sticker with send_sticker instead of typing' : ''}${emoji.length ? `. Their usual emoji: ${emoji.slice(0, 2).join(' or ')}` : ''}. No take, no joke, no comeback.`;
    case 'huh': return 'MOVE this turn: the whole message is "?", "??", "what", "huh" or "wdym". One of those and nothing else.';
    case 'ask': return 'MOVE this turn: ask them something you actually want to know like a friend in chat ("wait how", "since when", "which one", "eh why lol", "did it work", "what happened"), usually in one tiny bubble. Never end a question with "exactly".';
    // Nov 25 this said "agree, relate ... do NOT argue, negate or one-up them", and she turned into a commentator who
    // agreed and asked: "nah same", "true / niche feature nobody'd bother building natively", three questions in a row
    // about a visa. On Nov 22, before it, she played the bit ("come closer and say that again", "youre cooked") and the
    // owner asked "WHY ARE YOU SO HUMAN". The tics that made her contrarian stay banned on their own (STIFF_LINE).
    case 'share': return 'MOVE this turn: be in the conversation, not a commentator on it. If there is a bit going (they tease you, flirt, dare you, brag), play it: answer in character and push it back at them. Otherwise add your own thing: a take, what you would do, a side you pick ("i think...", "nah id...", "prolly..."). Never describe or sum up what they said or sent, no "so [recap] then", no "X isnt Y its Z", no similes, no clever aphorisms. One bubble.';
    case 'plain': return 'MOVE this turn: just say the plain thing you would text in two seconds without overthinking ("oh", "oh damn", "idk", "prolly", "i think so", "yeah fr", "nah", or a straight answer), one bubble. No joke, no comeback, no trailing "then"/"though"/"huh"/"exactly".';
    case 'jab': return 'MOVE this turn: roast them casually in a few words, about them (something they did or said here), the way friends actually talk shit in chat. Specific beats scripted: no British pub words, no debate-club lines, no recycling their nickname every time, and never reuse an earlier bit.';
  }
}
