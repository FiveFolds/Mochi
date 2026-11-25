// How people actually text, as opposed to how a model writes. The owner's messages (Nov 7 2026) are a median of 4 words
// and 4% end in a full stop; hers were 27 words and 69%. In a text a closing full stop reads less sincere (Binghamton,
// Klin) and lowercase is a deliberate casual register (McCulloch), so her chat bubbles and reports are texted that way.

// Ordinary words that only start with a capital because they start the bubble; names, acronyms and code keep theirs.
const STARTERS = new Set(['ok', 'okay', 'k', 'yeah', 'yea', 'yes', 'yep', 'no', 'nah', 'nope', 'sure', 'fine', 'fair', 'done', 'on', 'checking', 'better', 'what', 'why', 'how', 'who', 'where', 'when', 'that', 'this', 'it', "it's", 'its', 'i', "i'm", 'im', "i'll", "i've", "i'd", 'you', "you're", 'your', 'we', 'they', 'he', 'she', 'just', 'still', 'not', 'nothing', 'all', 'only', 'also', 'and', 'but', 'so', 'then', 'now', 'well', 'wait', 'oh', 'ah', 'lol', 'lmao', 'bro', 'girl', 'one', 'got', 'give', 'let', "let's", 'lemme', 'gimme', 'go', 'good', 'great', 'nice', 'sorry', 'thanks', 'hey', 'hi', 'yo', 'morning', 'night', 'too', 'very', 'pretty', 'almost', 'already', 'maybe', 'probably', 'there', "there's", 'here', "here's", 'my', 'mine', 'the', 'a', 'an', 'if', 'do', "don't", 'did', "didn't", 'can', "can't", 'will', "won't", 'is', "isn't", 'was', "wasn't", 'are', 'have', "haven't", 'had', 'pulling', 'grabbing', 'rechecking', 'symlinking', 'committing', 'looking', 'trying', 'working', 'starting', 'getting', 'reading', 'running', 'sending', 'deleting', 'downloading', 'installing', 'resuming']);

// The owner's own texts (Nov 2026, 670 messages): 9% contain a comma and 15% an apostrophe; hers were 63% and 49%. People
// texting drop the comma after an opener ("nah im not doing that") and before a tag ("told you dumbass"), and a pause is
// a new message rather than a comma (McCulloch, Because Internet). Contractions lose their apostrophe about half the time.
const OPENER = /^(nah|yeah|yea|yep|nope|no|ok|okay|bet|god|bro|bruh|damn|fine|sure|wait|oh|lol|lmao|well|so|ngl|tbh|honestly|man|girl|babe|right|shit|fuck|hell|look|listen|please|still|also|anyway|actually)\s*,\s+(?=\S)/i;
const TAG = /\s*,\s+(dumbass|idiot|dipshit|weirdo|clown|loser|nerd|bro|bruh|man|babe|bitch|dog|dawg|gng|fam|cuh|twin|mate|boss|chief|kid|pal|dude|buddy|pest|prick|twat|prat|moron|muppet|freak|bastard|cunt|tho|though|lol|lmao|huh|too|ngl|tbh|fr|yeah|right|honestly|actually|genius|asshole|shithead)([!?]*)$/i;
const CONTRACTIONS: Record<string, string> = { "i'm": 'im', "don't": 'dont', "can't": 'cant', "that's": 'thats', "didn't": 'didnt', "isn't": 'isnt', "what's": 'whats', "won't": 'wont', "ain't": 'aint', "wasn't": 'wasnt', "there's": 'theres', "i've": 'ive' };
/** Commas and apostrophes the way a short text carries them. Only short single-clause bubbles: longer ones keep their punctuation to stay readable. */
export function loosePunctuation(text: string, split = false): string {
  if (text.length > 90 || /["“”]/.test(text)) return text;
  let out = text.replace(OPENER, '$1 ').replace(TAG, ' $1$2');
  // One comma between two short clauses: joined by a conjunction it just goes ("x but y"); otherwise the pause is a new
  // message ("muted" / "have fun"), which bubbleParts sends as two bubbles.
  const clauses = /^([^,.;:!?\n]+),\s+([^,.;:\n]+)$/.exec(out);
  if (split && clauses) {
    const [, left, right] = clauses as unknown as [string, string, string];
    const count = (part: string) => part.trim().split(/\s+/).length;
    if (count(left) <= 6 && count(right) <= 6) {
      if (/^(?:and|but|or|so|cause|because|which|who|that|if|when|though|while|then|not|just|even)\b/i.test(right) || /^(?:if|when|since|unless|once|after|before|while|as)\b/i.test(left)) out = `${left} ${right}`;
      else if (count(right) >= 2) out = `${left}\n${right}`;
    }
  }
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
