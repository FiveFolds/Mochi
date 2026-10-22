/** Remove provider citation artifacts, never ordinary URLs or quoted code. */
// The context labels history rows carry (owner-history.ts historyLabel, brain.ts message/voice lines). A model that copies them
// into a reply must not send them, so they are removed from the start of outgoing text, where models echo them.
const historyLabelLine = /^\s*\[(?:CHANNEL [^\]\n]*|message sent [^\]\n]*|Voice call [^\]\n]*)\][ \t]*\n?/;
export function stripHistoryLabels(text: string): string {
  let out = text;
  for (let i = 0; i < 6 && historyLabelLine.test(out); i++) out = out.replace(historyLabelLine, '');
  return out === text ? text : out.trimStart();
}
export function outgoingText(text: string): string {
  return stripHistoryLabels(text).split(/(```[\s\S]*?```|`[^`\n]*`|https?:\/\/[^\s<>]+|\[[^\]\n]*\]\([^\s)]*\))/g).map((part, index) => index % 2 ? part : part
    .replace(/\uE200cite\uE202[^\uE201]*\uE201/g, '')
    .replace(/\bcite(?:turn\d+(?:search|news|fetch|view)\d+)+\b/g, '')
  ).join('').trim();
}
