// How the people in one chat actually text, from their own messages: the slang and emoji they use and how often, and the
// fillers she leans on that they don't. Nov 20, five thousand group messages against two thousand of hers: they put 😭 in
// 2.4% of messages, "lol" in 2.2%, 💀 in 1.8%, "wtf" and "idk" in 0.8%, "fr" in 0.7%; she used 0.2%, 0.7%, 0, 0, 0 and 0,
// and "man" at 2.8 times their rate. Learned per chat, never a fixed list of slang to sprinkle on everyone.
import type { HistoryLine } from './history-storage.js';

const SLANG = new Set(`bro bruh vro gng twin fr frfr ngl lowkey lowk highkey istg ts tbh deadass ong bet lmao lmfao lol haha xd wtf wth tf wym wdym fym idk idc ik rn atp smh ofc bro- nah naw yall dawg cuh fam bestie bruv innit mate wahala abeg oya omo yea yeah yep dude cooked aura goat mid valid based crazy insane peak ahh hmm huh sus ight aight sheesh cap yk ion ima finna tryna bruhh broo damn shit shi fuck btw tho js nws obv tbf ig nvm mb imo oh wait prolly kinda omg dang dayum holy wanna gotta cuz`.split(' '));
const FILLER = new Set('man yeah nah real honestly actually literally tragic pest babe mate bro gng tho though then anyway genuinely truly obviously dumbass clown exactly generous course bold bloke whole cope still always youre'.split(' '));
const LAUGH = /^(?:lol+|lmao+|lmfao+|haha+|hehe+|xd)$/i;
const CAPS_WORD = /\b(?:LMAO+|LMFAO+|LOL+|WHAT+|WAIT+|BRO+|BRUH+|NAH+|YES+|NO|OMG|WTF|HOLY|FR|STOP|HELP|WILD|REAL|DEAD|SAME|COOKED|PEAK|NOOO+)\b/;
// Real chat emoji, skipping standalone gender/skin-tone modifiers (♂ ♀ 🏻-🏿).
const EMOJI = /(?![\u2640\u2642\u{1F3FB}-\u{1F3FF}])\p{Extended_Pictographic}/gu;

export interface Register { words: string[]; rarely: string[]; overused: string[]; emojiRate: number; emoji: string[]; laughGap?: boolean; capsGap?: boolean }

const strip = (text: string) => text.replace(/^(?:\s*\[[^\]\n]{0,80}\]\s*)+/, '').trim();
const tokens = (text: string) => new Set(strip(text).toLowerCase().match(/[\p{L}\p{N}'’]+-(?=\s|$)|[\p{L}\p{N}'’]+/gu) ?? []);
const usable = (line: HistoryLine) => Boolean(line.text) && !/https?:\/\/|\[(?:media|image|video|audio) attachment\]|Attachment not opened/.test(line.text) && !line.text.startsWith('[sent ');

/** One chat's register from its lines: the people's words and emoji, and where hers differ. */
export function registerOf(lines: HistoryLine[]): Register {
  const theirs = lines.filter(l => l.role === 'user' && usable(l)), hers = lines.filter(l => l.role === 'assistant' && usable(l));
  const count = (msgs: HistoryLine[]) => { const c = new Map<string, number>(); for (const m of msgs) for (const t of tokens(m.text)) c.set(t, (c.get(t) ?? 0) + 1); return c; };
  const them = count(theirs), me = count(hers), people = new Map<string, Set<string>>();
  for (const m of theirs) for (const t of tokens(m.text)) if (SLANG.has(t)) { const who = people.get(t) ?? new Set<string>(); who.add(m.senderId ?? m.sender ?? '?'); people.set(t, who); }
  const rate = (c: Map<string, number>, n: number, t: string) => n ? (c.get(t) ?? 0) / n : 0;
  // A high rate the people there do not share, OR an absolute verbal tic (>= 8% of her own replies, like spamming "bro").
  const overused = hers.length >= 30 ? [...FILLER].filter(t => (me.get(t) ?? 0) >= 5 && rate(me, hers.length, t) >= 0.015 && (rate(me, hers.length, t) > 2.5 * rate(them, theirs.length, t) || rate(me, hers.length, t) >= 0.08)) : [];
  // A group's words are ones at least two people use, not one person's quirk; in a chat with one person, theirs.
  const humans = new Set(theirs.map(m => m.senderId ?? m.sender ?? '?')).size, enough = humans >= 3 ? 2 : 1;
  const words = [...people].filter(([t, who]) => who.size >= enough && (them.get(t) ?? 0) >= 3 && !overused.includes(t)).map(([t]) => t)
    .sort((a, b) => (them.get(b) ?? 0) - (them.get(a) ?? 0)).slice(0, 8);
  const rarely = words.filter(t => rate(me, hers.length, t) < rate(them, theirs.length, t) / 3);
  const glyphs = new Map<string, number>();
  let withEmoji = 0, theirLaughs = 0, herLaughs = 0, theirCaps = 0, herCaps = 0;
  for (const m of theirs) {
    const clean = strip(m.text);
    const found = new Set(m.text.match(EMOJI) ?? []);
    if (found.size) withEmoji++;
    for (const e of found) glyphs.set(e, (glyphs.get(e) ?? 0) + 1);
    if ([...tokens(clean)].some(t => LAUGH.test(t))) theirLaughs++;
    if (CAPS_WORD.test(clean)) theirCaps++;
  }
  for (const m of hers) {
    const clean = strip(m.text);
    if ([...tokens(clean)].some(t => LAUGH.test(t))) herLaughs++;
    if (CAPS_WORD.test(clean)) herCaps++;
  }
  const emoji = [...glyphs].filter(([, n]) => n >= 3).sort((a, b) => b[1] - a[1]).slice(0, 4).map(([e]) => e);
  const laughGap = theirs.length >= 40 && hers.length >= 20 && (theirLaughs / theirs.length) >= 0.025 && (herLaughs / hers.length) < (theirLaughs / theirs.length) / 3;
  const capsGap = theirs.length >= 40 && hers.length >= 20 && (theirCaps / theirs.length) >= 0.025 && (herCaps / hers.length) < (theirCaps / theirs.length) / 4;
  return { words, rarely, overused, emojiRate: theirs.length >= 40 ? withEmoji / theirs.length : 0, emoji, ...(laughGap ? { laughGap: true } : {}), ...(capsGap ? { capsGap: true } : {}) };
}

const cache = new Map<string, { at: number; register: Register }>();
/** The register for a chat, recomputed at most every half hour. */
export async function chatRegister(chat: string, lines: () => Promise<HistoryLine[]>, now = Date.now()): Promise<Register> {
  const hit = cache.get(chat);
  if (hit && now - hit.at < 30 * 60000) return hit.register;
  const register = registerOf(await lines());
  cache.delete(chat); cache.set(chat, { at: now, register }); while (cache.size > 64) cache.delete(cache.keys().next().value!);
  return register;
}

/** The line she gets on a chat turn: their words to pick up now and then, and the fillers that are hers, not theirs. */
export function registerLine(r: Register): string {
  const parts: string[] = [];
  if (r.words.length || r.emoji.length) parts.push(`Their words here: ${[...r.words, ...r.emoji].join(' ')}. Use them the way they do, in some messages and never two in one, never forced in${r.rarely.length ? '; you hardly ever use them, so work one in now and then' : ''}.`);
  if (r.overused.length) parts.push(`You say ${r.overused.map(w => `"${w}"`).join(', ')} far more than they do: say it another way.`);
  if (r.laughGap) parts.push('They laugh casually (lol, lmao, lmaooo) way more than you do — actually laugh when something is funny instead of staying deadpan every turn.');
  if (r.capsGap) parts.push('They drop occasional ALL CAPS for real shock or laughing (LMAO, WHAT, WAIT, NO WAY); let yourself do that when it genuinely fits.');
  return parts.join(' ');
}
