// How people actually text, as opposed to how a model writes. The owner's messages (Nov 7 2026) are a median of 4 words
// and 4% end in a full stop; hers were 27 words and 69%. In a text a closing full stop reads less sincere (Binghamton,
// Klin) and lowercase is a deliberate casual register (McCulloch), so her chat bubbles and reports are texted that way.

// Ordinary words that only start with a capital because they start the bubble; names, acronyms and code keep theirs.
const STARTERS = new Set(['ok', 'okay', 'k', 'yeah', 'yea', 'yes', 'yep', 'no', 'nah', 'nope', 'sure', 'fine', 'fair', 'done', 'on', 'checking', 'better', 'what', 'why', 'how', 'who', 'where', 'when', 'which', 'since', 'because', 'cause', 'cuz', 'after', 'before', 'until', 'unless', 'that', 'this', 'it', "it's", 'its', 'i', "i'm", 'im', "i'll", "i've", "i'd", 'you', "you're", 'your', 'we', 'they', 'he', 'she', 'just', 'still', 'not', 'nothing', 'all', 'only', 'also', 'and', 'but', 'so', 'then', 'now', 'well', 'wait', 'oh', 'ah', 'lol', 'lmao', 'bro', 'bruh', 'man', 'girl', 'one', 'got', 'give', 'let', "let's", 'lemme', 'gimme', 'go', 'good', 'great', 'nice', 'sorry', 'thanks', 'hey', 'hi', 'yo', 'morning', 'night', 'too', 'very', 'pretty', 'almost', 'already', 'always', 'never', 'maybe', 'probably', 'prolly', 'kinda', 'lowkey', 'literally', 'actually', 'honestly', 'same', 'true', 'idk', 'fr', 'ngl', 'tbh', 'wtf', 'tf', 'damn', 'holy', 'there', "there's", 'here', "here's", 'my', 'mine', 'the', 'a', 'an', 'if', 'do', "don't", 'did', "didn't", 'can', "can't", 'will', "won't", 'is', "isn't", 'was', "wasn't", 'are', 'have', "haven't", 'had', 'come', 'tell', 'ask', 'think', 'depends', 'makes', 'sounds', 'looks', 'feels', 'seems', 'surviving', 'pulling', 'grabbing', 'rechecking', 'symlinking', 'committing', 'looking', 'trying', 'working', 'starting', 'getting', 'reading', 'running', 'sending', 'deleting', 'downloading', 'installing', 'resuming']);

// The owner's own texts (Nov 2026, 670 messages): 9% contain a comma and 15% an apostrophe; hers were 63% and 49%. People
// texting drop the comma after an opener ("nah im not doing that") and before a tag ("told you dumbass"), and a pause is
// a new message rather than a comma (McCulloch, Because Internet). Contractions lose their apostrophe about half the time.
const OPENER = /^(nah|yeah|yea|yep|nope|no|ok|okay|bet|god|bro|bruh|damn|fine|sure|wait|oh|lol|lmao|well|so|ngl|tbh|honestly|man|girl|babe|right|shit|fuck|hell|look|listen|please|still|also|anyway|actually)\s*,\s+(?=\S)/i;
const TAG = /\s*,\s+(dumbass|idiot|dipshit|weirdo|clown|loser|nerd|bro|bruh|man|babe|bitch|dog|dawg|gng|fam|cuh|twin|mate|boss|chief|kid|pal|dude|buddy|pest|prick|twat|prat|moron|muppet|freak|bastard|cunt|tho|though|lol|lmao|huh|too|ngl|tbh|fr|yeah|right|honestly|actually|genius|asshole|shithead)([!?]*)$/i;
const CONTRACTIONS: Record<string, string> = { "i'm": 'im', "don't": 'dont', "can't": 'cant', "that's": 'thats', "didn't": 'didnt', "isn't": 'isnt', "what's": 'whats', "won't": 'wont', "ain't": 'aint', "wasn't": 'wasnt', "there's": 'theres', "i've": 'ive' };
/**
 * Split a single casual bubble containing two short independent thoughts (two sentences or two non-conjunction
 * clauses separated by a comma) into a newline pair so `bubbleParts` delivers them as two back-to-back messages,
 * the way humans press Enter instead of cramming two thoughts into one punctuated sentence.
 */
const MID_EMOJI = /^([^\p{Extended_Pictographic}]*[\p{L}\p{N}][^\p{Extended_Pictographic}]*?)\s*(\p{Extended_Pictographic}[\p{Extended_Pictographic}\p{Emoji_Modifier}\u200D\uFE0F]*)\s+([^\p{Extended_Pictographic}]*[\p{L}\p{N}].*)$/u;
const REACTION_LEAD = /^(?:l+m+f*a+o+|lo+l+|(?:ha){2,}h?|pf+t+|bro+ (?:what|wtf|huh)|wh?a+t+\b|wa+i+t+\b|wtf|omg|oh my god|no way|holy|wo+a+h+|who+a+|ayo+)/i;
/**
 * A bubble that is a reaction rather than a thought: a laugh, a shout, "bro WHAT??", an emoji. People send these on
 * their own before the line ("bro WHAT??", "😭🙏🏻", then "you couldn't handle all of this anyway"), so a reaction
 * may take a bubble of its own even when a reply is otherwise held to one.
 */
export function reactionBubble(text: string): boolean {
  const t = text.trim(), letters = t.replace(/[^A-Za-z]/g, '');
  return Boolean(t) && (REACTION_LEAD.test(t) || !/[\p{L}\p{N}]/u.test(t) || letters.length >= 3 && letters === letters.toUpperCase() && t.split(/\s+/).length <= 4);
}
const CLAUSE_JOIN = /^(?:and|but|or|so|cause|cuz|because|which|who|that|if|when|though|tho|while|then|unless|not|just|even)\b/i;
const SUBORDINATE_LEAD = /^(?:if|when|since|unless|once|after|before|while|as)\b/i;
export function splitCasualThoughts(text: string): string {
  if (text.length > 130 || text.includes('\n') || /```|`|https?:\/\/|["“”]/.test(text)) return text;
  const wc = (part: string) => part.trim().split(/\s+/).filter(Boolean).length;
  // 0) An emoji in the middle ends the bubble: "LMAO relax 😭 it's 9am" is "LMAO relax 😭" and then "it's 9am" (the
  // owner, Nov 27). One at the start or the end stays where it is.
  const mid = MID_EMOJI.exec(text);
  if (mid) return `${mid[1]!.trim()} ${mid[2]}\n${mid[3]!.trim()}`;
  // 1) Two short sentences separated by `. `, `? `, or `! ` ("yeah we do. the caramel one sells out first", "oh wait? since when?").
  // Skip ellipses ("wait... what") and numbered lists ("1. foo").
  if (!/^\d+[.)]\s/.test(text) && !/\.\./.test(text)) {
    const sent = /^([^.!?\n]+)([.!?])\s+([^.!?\n]+[.!?]*)$/.exec(text);
    if (sent) {
      const [, rawLeft, punct, rawRight] = sent as unknown as [string, string, string, string];
      const left = rawLeft.trim(), right = rawRight.trim();
      // Skip abbreviations/decimals ("e.g.", "v1.2") and overly long chunks.
      if (left && right && !/(?:^|\s)[a-zA-Z]$/.test(left) && wc(left) <= 10 && wc(right) <= 10) {
        const cleanLeft = punct === '.' ? left : `${left}${punct}`;
        return `${cleanLeft}\n${right}`;
      }
    }
  }
  // 2) One comma between two independent short clauses ("always do, caramel one sells out first", "muted, have fun").
  // Lists (2+ commas), 1-word tags ("homework?", "tragic"), tiny <=4w lines ("fine, tired") and conjunction joins stay one bubble.
  const clauses = /^([^,.;:!?\n]+),\s+([^,.;:\n]+)$/.exec(text);
  if (clauses) {
    const [, rawLeft, rawRight] = clauses as unknown as [string, string, string];
    const left = rawLeft.trim(), right = rawRight.trim();
    if (wc(left) <= 8 && wc(right) <= 10) {
      if (CLAUSE_JOIN.test(right) || SUBORDINATE_LEAD.test(left)) return `${left} ${right}`;
      if (wc(right) >= 2 && wc(left) + wc(right) >= 3) return `${left}\n${right}`;
    }
  }
  return text;
}

/** Commas and apostrophes the way a short text carries them. Only short bubbles: longer ones keep their punctuation to stay readable. */
export function loosePunctuation(text: string, split = false): string {
  if (text.length > 130 || /["“”]/.test(text)) return text;
  let out = text.replace(OPENER, '$1 ').replace(TAG, ' $1$2');
  if (split) out = splitCasualThoughts(out);
  // The same bubble always comes out the same way, and about half of them keep their apostrophes, like a real phone does.
  let sum = 0; for (const ch of out) sum = (sum * 31 + ch.charCodeAt(0)) >>> 0;
  if (sum % 2 === 0) out = out.replace(/\b[A-Za-z]+'[a-z]+\b/g, word => CONTRACTIONS[word.toLowerCase()] ?? word);
  return out;
}

/**
 * A casual chat bubble as a person would text it: no closing full stop, and an ordinary first word in lowercase.
 * Code, links, ellipses, multi-line text, spoken replies and full answers are left alone.
 */
export function textLike(text: string, keep = false, split = false): string {
  if (keep || !text || text.includes('\n') || /```|`|https?:\/\//.test(text)) return text;
  // Empty tails a model hangs on a line ("…eat a lot of shit, honestly", "…still are, funny that") and courtroom
  // "how/what exactly" interrogation tics ("worse off how exactly", "with what exactly", "why exactly").
  let out = text.replace(/,\s*(?:honestly|funny that|anyway|obviously)[.!]?\s*$/i, '').replace(/(?<![.\s])\.(\s*)$/, '$1').trimEnd();
  if (out.length <= 70 && /\b(?:what|how|who|where|when|why|which)\b/i.test(out) && out.split(/\s+/).length <= 7) {
    out = out.replace(/\s+exactly([?!]*)$/i, '$1');
  }
  const first = /^([A-Z][a-z']*)(?=[\s,!?.]|$)/.exec(out)?.[1];
  if (first && STARTERS.has(first.toLowerCase())) out = first.toLowerCase() + out.slice(first.length);
  return loosePunctuation(out, split);
}

/**
 * In a group a pause can't be a second message (one bubble a turn), and the people there drop commas on short
 * opener/tag shapes ("bro what is this, homework?", "then you cant come try one, tragic"). Never strip a comma
 * between two full multi-word clauses ("always do, caramel one sells out first" -> gibberish without it, Nov 25).
 */
const GROUP_OPENER = /^(?:nah|yeah|yea|yep|nope|no|ok|okay|bet|god|bro|bruh|damn|fine|sure|wait|oh|lol|lmao|haha|well|so|ngl|tbh|honestly|man|girl|babe|right|shit|fuck|hell|look|listen|please|still|also|anyway|actually|fr)$/i;
const GROUP_JOIN = /^(?:and|but|or|so|cause|cuz|because|which|who|that|if|when|though|tho|while|then|unless|not|just|even)\b/i;
export function groupCommas(text: string): string {
  if (text.length > 120 || text.includes('\n') || /```|`|https?:\/\/|["“”]/.test(text)) return text;
  const parts = text.split(/\s*,\s+/);
  // A tiny line keeps it: "fine, tired" run together read "fine tired" (Nov 20).
  if (text.split(/\s+/).length <= 4) return text;
  if (parts.length >= 3 && parts.every(part => part.trim().split(/\s+/).length <= 3)) return text;
  if (parts.length !== 2) return text;
  const left = parts[0]!.trim(), right = parts[1]!.trim();
  const lw = left.split(/\s+/).filter(Boolean), rw = right.split(/\s+/).filter(Boolean);
  // Strip comma only for a 1-2 word trailing tag ("..., tragic", "..., homework?", "no clue, ask him"),
  // a single discourse opener ("yeah, ..."), or a natural conjunction ("..., but ..."). Keep comma between two full clauses!
  if (rw.length <= 2 || (lw.length === 1 && GROUP_OPENER.test(lw[0]!)) || GROUP_JOIN.test(right)) {
    return `${left} ${right}`;
  }
  return text;
}

/**
 * Two short lines in one bubble ("depends who's asking\nnot you tho") read as one stiff message: a person sends them
 * as two. Lists, code, labelled lines and longer multi-line answers stay one bubble.
 */
export function bubbleParts(text: string): string[] {
  if (!text.includes('\n') || /`/.test(text)) return [text];
  const parts = text.split(/\n+/).map(part => part.trim()).filter(Boolean);
  if (parts.length < 2 || parts.length > 3 || parts.some(part => part.length > 220 || /^(?:[-*•>]|\d+[.)])\s/.test(part) || /:$/.test(part))) return [text];
  return parts;
}
