/** Remove provider citation artifacts, never ordinary URLs or quoted code. */
// The context labels history rows carry (owner-history.ts historyLabel, brain.ts message/voice lines). A model that copies them
// into a reply must not send them, so they are removed from the start of outgoing text, where models echo them.
/**
 * A context label the model copied into a reply. "message sent <ISO> | <long date> (<zone>)" is the installed
 * clock and history stamp; it leaked into a chat bubble on Nov 22 ("[2026-11-22T13:11:41.103Z | Sunday November
 * 22 2026 14:11:41 GMT+01:00 (Africa/Algiers)] unfortunately yea"), so every shape of it is stripped here.
 */
export const historyLabels = String.raw`CHANNEL [^\]\n]*|message sent [^\]\n]*|Voice call [^\]\n]*|replying to [^\]\n]*|sent an? (?:GIF|picture|file):[^\]\n]*|you deleted [^\]\n]*|\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z[^\]\n]*|(?:Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday)[^\]\n]{0,80}(?:GMT|UTC)[^\]\n]*|TRUSTED CURRENT CLOCK[^\n]*`;
const historyLabelLine = new RegExp(String.raw`^\s*\[(?:${historyLabels})\][ \t]*\n?`);
const copiedLabelLine = new RegExp(String.raw`^\s*\[(?!sent an? (?:GIF|picture|file):)(?:${historyLabels})\][ \t]*\n?`);
/** A whole clock/history stamp, bracketed or bare: ISO stamp, optional " | <long date> (<zone>)", or a long date alone. */
const bareStamp = new RegExp(
  String.raw`(?:Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday),? (?:January|February|March|April|May|June|July|August|September|October|November|December) \d{1,2},? \d{4} at \d{1,2}:\d{2}(?::\d{2})?\s*(?:(?:AM|PM)\s*)?(?:GMT|UTC)[+-]\d{2}:\d{2}(?:\s*\([A-Za-z_]+/[A-Za-z_+-]+\))?|(?:\[\s{0,16})?(?:\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z)(?:\s*\|[^\n]{0,160}?(?:\([A-Za-z_]+/[A-Za-z_+-]+\)))?|TRUSTED CURRENT CLOCK[^\n]*|(?:GMT|UTC)[+-]\d{2}:\d{2}(?:\s*\([A-Za-z_]+/[A-Za-z_+-]+\))?`,
  'giu',
);
/** A half-copied label: "[message sent" with no closing bracket, or a bare "message sent <date>" run. */
const partialLabel = /\[\s*(?:message sent|CHANNEL|Voice call|replying to|sent an? (?:GIF|picture|file)|you deleted)\b[^\n]*$|\bmessage sent\s+(?:Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday)[^\n]*/giu;
/**
 * keepSent leaves her "[sent a file: x]" rows alone: they are her memory of what she sent, and rendering history through
 * this emptied every one of them, so on Nov 28 she guessed the name of a file she had sent five minutes before.
 */
export function stripHistoryLabels(text: string, keepSent = false): string {
  const line = keepSent ? copiedLabelLine : historyLabelLine;
  let out = text;
  for (let i = 0; i < 6 && line.test(out); i++) out = out.replace(line, '');
  return out === text ? text : out.trimStart();
}
/** Strip stray unmatched closing brackets leaked by models mid-sentence (Nov 25: "thats kind of the problem] i'll watch"). */
function stripStrayClosingBrackets(part: string): string {
  if (!part.includes(']')) return part;
  let depth = 0, out = '';
  for (let i = 0; i < part.length; i++) {
    const ch = part[i]!;
    if (ch === '[') { depth++; out += ch; }
    else if (ch === ']') {
      if (depth > 0) { depth--; out += ch; }
      else {
        const before = out.at(-1) ?? '', after = part[i + 1] ?? '';
        if (/[A-Za-z0-9]/.test(before) && /\s/.test(after)) out += '.';
      }
    } else out += ch;
  }
  return out;
}
/** A reply that is only a control/tool marker the model printed instead of calling: never a chat message. */
export function controlOnlyReply(text: string): boolean {
  return /^(?:end_turn|<\s*\/?\s*end_turn\s*\/?\s*>|<\s*\/?\s*skip\s*>|<\|[^|]*\|>|\[end_turn\])$/i.test(text.trim());
}
export function outgoingText(text: string): string {
  // Terminal colour codes (fastfetch, ls --color) show as junk in a chat message.
  const cleaned = stripHistoryLabels(text.replace(/\u001b\[[0-9;?]*[A-Za-z]/g, '')).split(/(```[\s\S]*?```|`[^`\n]*`|https?:\/\/[^\s<>]+|\[[^\]\n]*\]\([^\s)]*\))/g).map((part, index) => index % 2 ? part : stripStrayClosingBrackets(part
    .replace(/\uE200cite\uE202[^\uE201]*\uE201/g, '')
    .replace(/\bcite(?:turn\d+(?:search|news|fetch|view)\d+)+\b/g, '')
    // The clock and history stamps the model can echo even when it does not copy the whole label.
    .replace(bareStamp, '')
    .replace(partialLabel, '')
    // History rows were labelled with "[message <id>, source chat <chat>, sender <sender>]". A model that
    // copies that plumbing into a reply must not send it, nor a bare transport/owner identifier.
    .replace(/\[\s*message\b[^\]]*\]/gi, '')
    .replace(/\b(?:discord-\d{15,}|whatsapp:\d{8,}(?:@[a-z.]+)?|telegram:\d{5,})\b/gi, '')
    // Supervisor bookkeeping that older replies carried; a model copying one from history must not resend it.
    .replace(/\[\s*(?:the worker hit|checked against what the worker|supervisor:|not checked by the supervisor|corrected after a supervisor check|could not continue automatically)[^\]]*\]/gi, '')
    // A model that cannot call a tool may print the call as text instead.
    .replace(/<\s*tool_call\s*>[\s\S]*?<\s*\/\s*tool_call\s*>/gi, '')
    .replace(/<\s*\/?\s*(?:tool_call|function|parameter)\b[^>]*>/gi, '')
    // DeepSeek's own tool markup, printed instead of called ("<｜DSML｜ invoke name=\"end_turn\" />" reached a group, Nov 12).
    .replace(/<\s*\/?\s*[｜|]\s*DSML\s*[｜|][^>]*>/gi, '')
    // Leaked control tags printed as text ("<end_turn>" / "end_turn" reached a group, Dec 19).
    .replace(/<\s*\/?\s*end_turn\s*\/?\s*>/gi, '')
    // Reply control tags are instructions to the transport, never text for the owner.
    .replace(/<\s*skip\s*>/gi, '')
    .replace(/<\s*react:[^>\n]{1,16}>/gi, '')
    // Stray BBCode tags leaked by models on Discord/WhatsApp ("[i]aegis?[/i]", Nov 25).
    .replace(/\[([biu])\]([^\]\n]{1,120})\[\/\1\]/gi, '$2')
    // Internal routine sentinels are control words, never a reply.
    .replace(/\b(?:NOTHING_TO_REPORT|UNAVAILABLE)\b/g, '')
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/[ \t]+([,.!?;:])/g, '$1')
  )).join('').trim().replace(WHOLE_QUOTED, '$1');
  return controlOnlyReply(cleaned) ? '' : cleaned;
}
/** A whole message in quotes, as if reading out a line: '"the shower's not big enough for me and your ego"' (Nov 27). */
const WHOLE_QUOTED = /^["“]([^"“”\n]+)["”]$/u;
/**
 * Casual chat is one human thought: keep the first sentence and drop an appended reaction,
 * consolation or follow-up such as "fuck, let it go. barely worth the rage."
 */
export function firstSentence(text: string): string {
  const trimmed = text.trim();
  const next = /\s+["'“(\[]?[A-Za-z0-9]/y;
  for (const end of trimmed.matchAll(/[.!?…]+["'”’)\]]*/gu)) {
    const boundary = end.index + end[0].length;
    next.lastIndex = boundary;
    if (next.test(trimmed)) return trimmed.slice(0, boundary);
  }
  return trimmed;
}
/**
 * Split a long message for delivery at the last paragraph, line, sentence or word boundary that fits, never inside a
 * fenced code block unless the block alone is too long, and hard-cut only a single run longer than the limit.
 * Only whitespace at the cuts is dropped.
 */
export function splitMessage(text: string, size: number): string[] {
  const parts: string[] = [];
  let rest = text.trim();
  while (rest.length > size) {
    const window = rest.slice(0, size + 1);
    const inFence = (at: number) => (rest.slice(0, at).match(/```/g)?.length ?? 0) % 2 === 1;
    let cut = -1;
    for (const [pattern, keep] of [[/\n[ \t]*\n/g, 0], [/\n/g, 0], [/[.!?…](?=\s)/g, 1], [/\s/g, 0]] as const) {
      let best = -1;
      for (const match of window.matchAll(pattern)) { const at = match.index! + keep; if (at > 0 && at <= size && at >= size * 0.4 && !inFence(at)) best = at; }
      if (best > 0) { cut = best; break; }
    }
    if (cut <= 0) cut = size;
    // Never split a UTF-16 surrogate pair (an emoji or astral glyph) across the boundary.
    if (cut < rest.length) {
      const prev = rest.charCodeAt(cut - 1), next = rest.charCodeAt(cut);
      if (prev >= 0xd800 && prev <= 0xdbff && next >= 0xdc00 && next <= 0xdfff) cut--;
    }
    parts.push(rest.slice(0, cut).trimEnd());
    rest = rest.slice(cut).trimStart();
  }
  if (rest) parts.push(rest);
  return parts;
}
