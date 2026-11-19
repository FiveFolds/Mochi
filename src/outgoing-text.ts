/** Remove provider citation artifacts, never ordinary URLs or quoted code. */
// The context labels history rows carry (owner-history.ts historyLabel, brain.ts message/voice lines). A model that copies them
// into a reply must not send them, so they are removed from the start of outgoing text, where models echo them.
export const historyLabels = String.raw`CHANNEL [^\]\n]*|message sent [^\]\n]*|Voice call [^\]\n]*|replying to [^\]\n]*|sent an? (?:GIF|picture|file):[^\]\n]*|you deleted [^\]\n]*`;
const historyLabelLine = new RegExp(String.raw`^\s*\[(?:${historyLabels})\][ \t]*\n?`);
export function stripHistoryLabels(text: string): string {
  let out = text;
  for (let i = 0; i < 6 && historyLabelLine.test(out); i++) out = out.replace(historyLabelLine, '');
  return out === text ? text : out.trimStart();
}
export function outgoingText(text: string): string {
  // Terminal colour codes (fastfetch, ls --color) show as junk in a chat message.
  return stripHistoryLabels(text.replace(/\u001b\[[0-9;?]*[A-Za-z]/g, '')).split(/(```[\s\S]*?```|`[^`\n]*`|https?:\/\/[^\s<>]+|\[[^\]\n]*\]\([^\s)]*\))/g).map((part, index) => index % 2 ? part : part
    .replace(/\uE200cite\uE202[^\uE201]*\uE201/g, '')
    .replace(/\bcite(?:turn\d+(?:search|news|fetch|view)\d+)+\b/g, '')
    // Mochi labels history rows with "[message <id>, source chat <chat>, sender <sender>]". A model that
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
    // Internal routine sentinels are control words, never a reply.
    .replace(/\b(?:NOTHING_TO_REPORT|UNAVAILABLE)\b/g, '')
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/[ \t]+([,.!?;:])/g, '$1')
  ).join('').trim();
}
/**
 * Casual chat is one human thought: keep the first sentence and drop an appended reaction,
 * consolation or follow-up such as "fuck, let it go. barely worth the rage."
 */
export function firstSentence(text: string): string {
  const trimmed = text.trim();
  const match = trimmed.match(/^([\s\S]*?[.!?…]+["'”’)\]]*)(?=\s+["'“(\[]?[A-Za-z0-9])/);
  return match?.[1]?.trim() || trimmed;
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
    parts.push(rest.slice(0, cut).trimEnd());
    rest = rest.slice(cut).trimStart();
  }
  if (rest) parts.push(rest);
  return parts;
}
