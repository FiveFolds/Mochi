// How people actually text, as opposed to how a model writes. The owner's messages (Nov 7 2026) are a median of 4 words
// and 4% end in a full stop; hers were 27 words and 69%. In a text a closing full stop reads less sincere (Binghamton,
// Klin) and lowercase is a deliberate casual register (McCulloch), so her chat bubbles and reports are texted that way.

// Ordinary words that only start with a capital because they start the bubble; names, acronyms and code keep theirs.
const STARTERS = new Set(['ok', 'okay', 'k', 'yeah', 'yea', 'yes', 'yep', 'no', 'nah', 'nope', 'sure', 'fine', 'fair', 'done', 'on', 'checking', 'better', 'what', 'why', 'how', 'who', 'where', 'when', 'that', 'this', 'it', "it's", 'its', 'i', "i'm", 'im', "i'll", "i've", "i'd", 'you', "you're", 'your', 'we', 'they', 'he', 'she', 'just', 'still', 'not', 'nothing', 'all', 'only', 'also', 'and', 'but', 'so', 'then', 'now', 'well', 'wait', 'oh', 'ah', 'lol', 'lmao', 'bro', 'girl', 'one', 'got', 'give', 'let', "let's", 'lemme', 'gimme', 'go', 'good', 'great', 'nice', 'sorry', 'thanks', 'hey', 'hi', 'yo', 'morning', 'night', 'too', 'very', 'pretty', 'almost', 'already', 'maybe', 'probably', 'there', "there's", 'here', "here's", 'my', 'mine', 'the', 'a', 'an', 'if', 'do', "don't", 'did', "didn't", 'can', "can't", 'will', "won't", 'is', "isn't", 'was', "wasn't", 'are', 'have', "haven't", 'had', 'pulling', 'grabbing', 'rechecking', 'symlinking', 'committing', 'looking', 'trying', 'working', 'starting', 'getting', 'reading', 'running', 'sending', 'deleting', 'downloading', 'installing', 'resuming']);

/**
 * A casual chat bubble as a person would text it: no closing full stop, and an ordinary first word in lowercase.
 * Code, links, ellipses, multi-line text, spoken replies and full answers are left alone.
 */
export function textLike(text: string, keep = false): string {
  if (keep || !text || text.includes('\n') || /```|`|https?:\/\//.test(text)) return text;
  // Empty tails a model hangs on a line ("…eat a lot of shit, honestly", "…still are, funny that").
  let out = text.replace(/,\s*(?:honestly|funny that)[.!]?\s*$/i, '').replace(/(?<![.\s])\.(\s*)$/, '$1').trimEnd();
  const first = /^([A-Z][a-z']*)(?=[\s,!?.]|$)/.exec(out)?.[1];
  if (first && STARTERS.has(first.toLowerCase())) out = first.toLowerCase() + out.slice(first.length);
  return out;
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
