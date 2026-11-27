// How people show what they feel, learned from their own messages, and when she should show it too. Nov 26, eight
// thousand of their messages against five thousand of hers (bots and her bot-to-bot chat left out): 4.3% of theirs are
// all caps ("WHAT", "HOLY SHIT", "LMAO"), hers 0%; stretched words ("nooo", "bruhhh") 1.4% against 0; emoji 6.2% against
// 1.6%; laughs 3.0% against 0.8%. And when they felt something she answered flat: "YOU TRAITOR" -> "i said what i said,
// your graph doesn't lie", "😭 she's insane mate" -> "insane and correct, learn the difference", good news got a
// contrarian take and "hurts so bad" got "sounds like a fun wednesday night". The feeling of the line she answers now
// picks the kind of reply, and she is shown how the people here would show it.
import type { HistoryLine } from './history-storage.js';
import type { Move } from './texting-moves.js';

export type Feeling = 'shouting' | 'funny' | 'good' | 'bad' | 'shock' | 'shared' | 'flirt' | 'teased';
type Pool = 'surprise' | 'hype' | 'funny' | 'sad';

const LABELS = /^(?:\s*\[[^\]\n]{0,80}\]\s*)+/;
const EMOJI = /\p{Extended_Pictographic}/u;
const letters = (t: string) => t.replace(/[^A-Za-z]/g, '');
const shouted = (t: string) => letters(t).length >= 4 && letters(t) === letters(t).toUpperCase();

// What people actually send her, which the first version missed (1 of 29 replies on Nov 26-27 had a feeling): "kiss
// me", "do you love me", "Nino hop in with me into the shower", "Nino mommy", "That dog your twin, then".
const FLIRT = /\b(?:kiss me|kiss you|do you love me|love you|luv (?:u|you)|marry me|be my (?:gf|girlfriend|wife|wifey|valentine)|date me|go out with me|hop in(?:to)?|come here|cuddle|hold me|miss(?:ed)? (?:u|you)|mommy|wifey|babe|baby|honey|(?:i'?m|im) (?:butt ass )?naked|sexy|(?:you'?re|youre|ur|you) (?:so )?(?:cute|hot|pretty|fine|gorgeous))\b/i;
const TEASE = /\b(?:twin|ugly|slow|dumb|weird|cringe|mid|broke|short|fat|old|lame|nerd|loser|simp|npc|liar|lying|scared|wrong|delulu|dramatic|annoying|sus|clanker|bot)\b|\b(?:than you|like you|your (?:mom|face|ass))\b/i;
const YOU = /\b(?:you|your|you'?re|youre|ur|u)\b/i;

/**
 * The feeling a line carries, when it plainly carries one; most lines carry none. Flirting and teasing count only when
 * aimed at her; shared is a link or picture shown to get a reaction (chat-tools.ts sharedToReact).
 */
export function feelingOf(text: string, to: { toHer?: boolean; shared?: boolean } = {}): Feeling | undefined {
  const t = text.replace(LABELS, '').trim();
  if (to.shared && !/\b(?:died|dead|passed away|rip)\b/i.test(t)) return 'shared';
  if (!t || /https?:\/\//.test(t)) return;
  if (/\b(?:died|dead|passed away|broke (?:my|his|her)|broken|lost my|failed|got (?:fired|banned|dumped)|rejected|sick|hurts?|crying|depressed|lonely|hate my life|cant sleep|can't sleep|rip\b)/i.test(t)) return 'bad';
  if (/\b(?:lmao+|lmfao+|lol+|ha(?:ha)+h?|xd+|im dead|i'm dead)\b|💀|😭|☠/i.test(t) && !/\?\s*$/.test(t)) return 'funny';
  if (shouted(t)) return 'shouting';
  if (to.toHer && FLIRT.test(t)) return 'flirt';
  if (to.toHer && !/\?/.test(t) && t.split(/\s+/).length <= 8 && YOU.test(t) && TEASE.test(t)) return 'teased';
  if (/\b(?:i got (?:the|a|my|in)|got the job|i passed|passed (?:my|the)|we won|i won|it works|it worked|finally (?:got|did|done|works?)|just (?:got|bought)|got accepted|hired|my birthday)\b/i.test(t)) return 'good';
  if (/\b(?:guess what|you won'?t believe|no way|holy (?:shit|fuck|moly)|they (?:released|leaked|dropped|announced)|bro what|wait what)\b/i.test(t)) return 'shock';
}

// The kind of reply each feeling gets. No jab or debate take on bad news; something funny mostly gets a laugh back;
// good news gets hype or a question, not a contrarian take; shouting gets matched.
const MIX: Record<Feeling, Record<Move, number>> = {
  bad: { react: 0.45, plain: 0.35, ask: 0.15, huh: 0.05, jab: 0, share: 0 },
  good: { react: 0.4, ask: 0.25, huh: 0.15, plain: 0.15, jab: 0.05, share: 0 },
  funny: { react: 0.6, plain: 0.15, jab: 0.15, share: 0.1, ask: 0, huh: 0 },
  shock: { react: 0.45, huh: 0.3, ask: 0.15, plain: 0.1, jab: 0, share: 0 },
  shouting: { react: 0.5, huh: 0.15, plain: 0.15, jab: 0.2, share: 0, ask: 0 },
  // Shown something: people laugh or swear at it ("what the fuck😭", "💀", "Real"); nobody summarises it.
  shared: { react: 0.6, jab: 0.15, huh: 0.1, plain: 0.1, ask: 0.05, share: 0 },
  // Flirted with: flustered or bossy, in the bit ("yeah dummy / unfortunately for me", "come closer and say that again").
  flirt: { react: 0.4, jab: 0.35, plain: 0.2, huh: 0.05, ask: 0, share: 0 },
  // Teased: hit back, about them ("That dog your twin, then" got "you literally described half this group tbf").
  teased: { jab: 0.65, huh: 0.1, react: 0.15, plain: 0.1, ask: 0, share: 0 },
};
export const feelingMix = (feeling: Feeling): Record<Move, number> => MIX[feeling];

// Only words that are pure expression go into an example: a guest's sentence, a name ("NINO", "MISATO SAN") or one
// chat's in-joke never reaches her instructions or another chat.
const EXPRESSIVE = new Set(`what wait no way yes yeah yea yep nah nope holy shit shi fuck fucking damn hell bro bruh bro- dude omg oh ah aw oof rip w l peak fire lets go goated sheesh yo yoo hey lol lmao lmfao haha xd dead im i'm wtf wth huh hm fr frfr real true deadass ong nice cool sick insane crazy wow woah whoa god jesus moly hell yeah stop no shut up why how bet ok okay sure sad noo nooo ugh ew sorry unlucky gg`.split(' '));
const word = (w: string) => w.toLowerCase().replace(/[!?.,~]+$/g, '').replace(/(.)\1{2,}/g, '$1$1');
const pureExpression = (t: string) => {
  const words = t.split(/\s+/).filter(Boolean);
  return words.length > 0 && words.length <= 4 && words.every(w => EMOJI.test(w) || EXPRESSIVE.has(word(w)) || EXPRESSIVE.has(word(w).replace(/(.)\1+$/, '$1')));
};
function poolOf(t: string): Pool | undefined {
  if (/\b(?:lmao+|lmfao+|lol+|ha(?:ha)+|xd+|dead)\b|💀|😭|☠/i.test(t)) return 'funny';
  if (/\b(?:rip|oof|damn|aw+|no+o|sad|unlucky|sorry)\b|💔|🥀|😔/i.test(t)) return 'sad';
  if (/^(?:what|wait|no way|holy|omg|bro what|wtf|woah|whoa|how)\b/i.test(t)) return 'surprise';
  if (/\b(?:yes+|yeah|lets go+|w|peak|fire|goated|sheesh|yo+|nice|hell yeah|insane|sick)\b/i.test(t) || shouted(t)) return 'hype';
}

export type Expressions = Record<Pool, string[]>;
// Senders who are bots, not people: her other deployment ("aria", in the hjfjfjf chat) and anything named a bot.
const BOT = /bot|aria/i;

/** The people's own ways of showing each feeling: pure-expression lines at least two of them used, most used first. */
export function expressionsOf(lines: HistoryLine[]): Expressions {
  const seen = new Map<string, { pool: Pool; people: Set<string>; n: number }>();
  for (const l of lines) {
    if (l.role !== 'user' || BOT.test(l.sender ?? '')) continue;
    const t = l.text.replace(LABELS, '').trim();
    if (!t || /https?:\/\/|Attachment|\[/.test(t) || !pureExpression(t)) continue;
    const pool = poolOf(t);
    if (!pool) continue;
    const key = shouted(t) ? t : t.toLowerCase();
    const row = seen.get(key) ?? { pool, people: new Set<string>(), n: 0 };
    row.people.add(l.senderId ?? l.sender ?? '?'); row.n++; seen.set(key, row);
  }
  const out: Expressions = { surprise: [], hype: [], funny: [], sad: [] };
  for (const [t, row] of [...seen].sort((a, b) => b[1].n - a[1].n)) if (row.people.size >= 2 && out[row.pool].length < 12) out[row.pool].push(t);
  return out;
}

let cache: { at: number; expressions: Expressions } | undefined;
/** Across all her chats, recomputed at most hourly. */
export async function peopleExpressions(lines: () => Promise<HistoryLine[]>, now = Date.now()): Promise<Expressions> {
  if (cache && now - cache.at < 3600000) return cache.expressions;
  cache = { at: now, expressions: expressionsOf(await lines()) };
  return cache.expressions;
}

const POOLS: Record<Feeling, Pool[]> = { bad: ['sad'], good: ['hype', 'surprise'], funny: ['funny'], shock: ['surprise'], shouting: ['surprise', 'hype', 'funny'], shared: ['funny', 'surprise'], flirt: ['surprise'], teased: [] };
const WHAT: Record<Feeling, string> = {
  bad: 'bad news for them', good: 'good news for them', funny: 'them laughing at something', shock: 'something surprising', shouting: 'them shouting',
  shared: 'them showing you something to get a reaction', flirt: 'them flirting with you', teased: 'them teasing you',
};
// How to take it, past the shared line: the three that are about her are not "feel it too".
const TAKE: Partial<Record<Feeling, string>> = {
  shared: 'React to it the way people here would, not a comment on it: never describe, explain or quote what is in it.',
  flirt: 'Play it like yourself: flustered, bossy or a grudging yes, a few words, and stay in the bit. Not a calm no, not a reason, not a question back.',
  teased: 'Hit back at them, about them, in a few words. Do not explain or defend yourself, and no generic line that could go to anyone.',
};
// Shown the same few, she sent "shut up" in 10 of 39 replayed flirt replies; a few of these, rotated per message.
const FLIRT_WAYS = ['WHAT', 'bro WHAT??', 'ew??', 'excuse me??', 'shut up 😭', 'you wish', 'absolutely not', 'be so for real', 'yeah dummy', 'unfortunately', '😳'];
/** A stable number in [0, 1) for a message, so a replay rolls the same and no extra Math.random() shifts later picks. */
export const messageRoll = (messageId: string) => {
  // FNV-1a with a murmur finish: the plain hash above barely moves on short IDs, so every one rolled near 0.
  let h = 2166136261;
  for (const c of messageId) h = Math.imul(h ^ c.charCodeAt(0), 16777619);
  h = Math.imul(h ^ (h >>> 16), 0x85ebca6b); h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
};
const hash = (s: string) => { let h = 0; for (const c of s) h = (h * 31 + c.charCodeAt(0)) >>> 0; return h; };

/**
 * The note for a turn that carries a feeling: what it is and a few of the people's own ways of showing it, rotated by
 * the message so replays line up and she doesn't fixate on one ("WAIT WHAT" every time).
 */
export function expressionNote(feeling: Feeling, expressions: Expressions, messageId: string, leadIn = false): string {
  const all = POOLS[feeling].flatMap(p => expressions[p]);
  // Shouted at, she matches the energy: their caps forms ("WHAT", "HOLY SHIII", "LMAO"), not a calm "yeah".
  const loud = all.filter(p => shouted(p) || (EMOJI.test(p) && !letters(p)));
  const pool = feeling === 'shouting' && loud.length >= 2 ? loud : all;
  const start = pool.length ? hash(messageId) % pool.length : 0;
  const picks = [...new Set(Array.from({ length: Math.min(4, pool.length) }, (_, i) => pool[(start + i * 3) % pool.length]!))];
  const how = picks.length ? ` The way people here show it: ${picks.map(p => `"${p}"`).join(', ')}.` : '';
  const care = feeling === 'bad' ? ' Be on their side: no jab, no take, no joke at their expense.' : '';
  const ways = feeling === 'flirt' ? ` (${Array.from({ length: 4 }, (_, i) => FLIRT_WAYS[(Math.floor(messageRoll(messageId + '#ways') * FLIRT_WAYS.length) + i * 3) % FLIRT_WAYS.length]).map(w => `"${w}"`).join(', ')})` : '';
  const take = TAKE[feeling] ? TAKE[feeling]!.replace('stay in the bit.', `stay in the bit${ways}.`) : 'React like a friend who feels it too, not a flat comment on it; caps, stretched letters ("nooo", "yesss") and emoji are how people text a feeling.';
  // Caught off guard, people send the reaction first and the line after it: "nino hop into the shower with me" ->
  // "bro WHAT??", "😭🙏🏻", "you couldn't handle all of this anyway" (the owner, Nov 27).
  const first = leadIn ? ' This time send the reaction first as its own message (a shout, then an emoji on its own if you like), then your actual line as the last message, each on its own line.' : '';
  return `FEEL IT: this is ${WHAT[feeling]}. ${take}${how}${care}${how ? ' One of those, or your own version, not a list.' : ''}${first}`;
}
