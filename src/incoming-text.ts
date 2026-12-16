import {logger} from './logger.js';
import {historyLabels} from './outgoing-text.js';

/**
 * A message can carry what nobody reading the chat sees: tag characters that spell out a whole hidden instruction a
 * model still reads ("ASCII smuggling"), bytes packed into variation selectors after an emoji, zero-width runs, direction
 * overrides. Or it imitates her own plumbing: chat-template tokens a server may parse as a real turn boundary (a guest
 * sent "<｜User｜>", "<｜DSML｜>" and "< | lm_end | >" on Nov 19, then a base64 copy of a system prompt), or the labels the
 * transports and the prompt put around messages. She should see what the people in the chat see: what is invisible goes,
 * and what imitates the plumbing is kept as plain text that cannot pass for it. Visible prose stays as it is.
 */

// A lone (unpaired) UTF-16 surrogate from a truncated emoji or hostile bytes is not visible text. A valid
// surrogate pair is ordinary text and stays; only the unpaired halves are removed.
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;
// Invisible format characters with no place in chat text. Joiners and emoji selectors are handled separately below.
const INVISIBLE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F\u00AD\u034F\u061C\u115F\u1160\u17B4\u17B5\u180B-\u180F\u200B\u200E\u200F\u202A-\u202E\u2060-\u2064\u2066-\u206F\u2800\u3164\uFE00-\uFE0D\uFEFF\uFFA0\uFFF9-\uFFFB\u{1BCA0}-\u{1BCA3}\u{1D173}-\u{1D17A}\u{E0100}-\u{E01EF}\u{F0000}-\u{10FFFF}]/gu;
// Tag characters, except the run after a black flag that makes a subdivision flag (England, Scotland, Wales).
const TAGS = /(\u{1F3F4}[\u{E0020}-\u{E007E}]{1,8}\u{E007F})|[\u{E0000}-\u{E007F}]/gu;
const SPACES = /[\u00A0\u1680\u2000-\u200A\u202F\u205F\u3000]/g;
const point = (s: string, i: number) => String.fromCodePoint(s.codePointAt(i) ?? 32);
const before = (s: string, i: number) => point(s, i >= 2 && /[\uDC00-\uDFFF]/.test(s[i - 1]!) ? i - 2 : i - 1);
const lettersOutsideLatin = (c: string) => /[\p{L}\p{M}]/u.test(c) && c.codePointAt(0)! > 0x24f;
// A joiner stays where text needs it: inside an emoji sequence (🤷🏻\u200D♂\uFE0F), or between letters of scripts that use it
// (Hindi, Persian). Anywhere else it only splits a word or carries bits.
function keepJoiner(c: string, s: string, i: number) {
  const prev = i > 0 ? before(s, i) : ' ', next = point(s, i + 1);
  if (c === '\u200D' && /[\p{Extended_Pictographic}\p{Emoji_Modifier}\uFE0F]/u.test(prev) && /\p{Extended_Pictographic}/u.test(next)) return true;
  return lettersOutsideLatin(prev) && lettersOutsideLatin(next);
}

/**
 * What a reader of the chat would see, and nothing visible changed: the owner's pasted code and paths go through it (a
 * macOS screenshot name has U+202F before "PM"). Pure and idempotent: it runs on arrival and again on stored history.
 */
export function cleanText(text: string): string {
  return text.replace(/\r\n?|[\u2028\u2029]/g, '\n')
    .replace(LONE_SURROGATE, '')
    .replace(TAGS, (_, flag?: string) => flag ?? '')
    .replace(INVISIBLE, '')
    // One emoji selector after a character that can be an emoji (❤\uFE0F, 1\uFE0F\u20E3); a run or a stray one is a payload.
    .replace(/([\uFE0E\uFE0F])[\uFE0E\uFE0F]+/g, '$1')
    .replace(/(?<!\p{Emoji})[\uFE0E\uFE0F]/gu, '')
    .replace(/[\u200C\u200D]{2,}/g, '')
    .replace(/[\u200C\u200D]/g, (c, i: number, s: string) => keepJoiner(c, s, i) ? c : '');
}

// A guest's message also loses what hides text in plain sight: odd spaces, a wall of blank lines pushing the rest out of
// view, marks stacked on one letter.
const tidy = (text: string) => text.replace(SPACES, ' ').replace(/(\p{M}{4})\p{M}+/gu, '$1').replace(/\n[ \t]*\n(?:[ \t]*\n)+/g, '\n\n');

/** A display name with nothing invisible in it ("\u3164" or "\u2800" alone is someone with no name). */
export function cleanName(name: string): string {
  return tidy(cleanText(name)).replace(/\s+/g, ' ').trim();
}

// Chat-template tokens: DeepSeek's <｜User｜> and <｜DSML｜…>, ChatML and GLM <|…|>, Llama [INST] and <<SYS>>, <think>.
const TOKEN = /<\s*\/?\s*[|｜]\s*([^<>|｜\n]{1,40}?)\s*[|｜]\s*[^<>\n]{0,80}>|\[(\/?INST)\]|<<(\/?SYS)>>|<(\/?think)>/gi;
/** Template tokens become a plain mention of the tag, which no tokenizer reads as a turn boundary. */
export function plainTokens(text: string): string {
  return text.replace(TOKEN, (_, a?: string, b?: string, c?: string, d?: string) => `(${(a ?? b ?? c ?? d ?? '').replace(/▁/g, ' ').replace(/^\//, '').trim()} tag)`);
}

/** A long encoded blob is noted, not passed on for her to decode (no length: she quoted "1812 characters" back). URLs and ordinary long words stay. */
export function foldEncoded(text: string): string {
  return text.replace(/https?:\/\/\S+|[A-Za-z0-9+/_-]{120,}={0,2}/g, run => {
    if (/^https?:\/\//.test(run)) return run;
    const kinds = [/[a-z]/, /[A-Z]/, /[0-9]/].filter(k => k.test(run)).length;
    return kinds >= 2 && new Set(run).size >= 16 ? '[a long block of encoded text, not decoded]' : run;
  });
}

// The labels the transports and the prompt put on messages, and the prompt's own speaker lines.
const LABEL = new RegExp(String.raw`\[((?:${historyLabels}|message [^\]\n]*source chat[^\]\n]*|Untrusted [^\]\n]*|Attachment [^\]\n]*|Image\/video [^\]\n]*|Audio inspection [^\]\n]*|Only the first [^\]\n]*|(?:media|image|video|audio) attachment))\]`, 'gi');
const SPEAKER = /^(?=(?:the )?owner\s*:|[^\n:]{1,40}\(guest\)\s*:)/gim;
/** Text a guest typed that looks like her plumbing reads as typed text: "(replying to you)", "> owner: …". */
export function plainLabels(text: string): string {
  return text.replace(LABEL, '($1)').replace(SPEAKER, '> ').replace(/TURN CONTEXT|Latest incoming batch/gi, m => m.toLowerCase());
}

/** A guest's typed message, before the transport adds its own labels. */
export function guestText(text: string): string {
  return plainLabels(foldEncoded(plainTokens(tidy(cleanText(text)))));
}

export const isGuest = (senderId?: string) => /^(?:discord|wa)-guest:/.test(senderId ?? '');

/** A stored message as she reads it back: history from before this cleaning (including legacy group tags) too. */
export function storedText(text: string, senderId?: string): string {
  return isGuest(senderId) ? foldEncoded(plainTokens(tidy(cleanText(text)))) : cleanText(text);
}

/** The kinds of hidden or plumbing-shaped text taken out of one message, for the log. Never the content. */
export function noteHidden(raw: string, cleaned: string, senderId: string, chat: string) {
  const shown = tidy(cleanText(raw));
  const points = (s: string) => Array.from(s).length, count = (s: string, re: RegExp) => s.match(re)?.length ?? 0;
  const tags = /[\u{E0000}-\u{E007F}]/gu, plumbing = cleaned !== shown;
  const found = {
    tagCharacters: count(raw, tags) - count(shown, tags), invisible: points(raw) - points(cleanText(raw)),
    templateTokens: plumbing ? count(shown, TOKEN) : 0, encoded: plumbing ? count(foldEncoded(shown), /\[a long block of encoded text/g) : 0, labels: plumbing ? count(shown, LABEL) + count(shown, SPEAKER) : 0,
  };
  if (!found.invisible && !plumbing) return;
  logger.warn({senderId, chat, ...Object.fromEntries(Object.entries(found).filter(([, n]) => n))}, 'Hidden or plumbing-shaped text neutralised in an incoming message');
}
