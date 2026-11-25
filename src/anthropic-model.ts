import type { LanguageModelMiddleware } from 'ai';

type CallOptions = Parameters<NonNullable<LanguageModelMiddleware['transformParams']>>[0]['params'];
type Prompt = CallOptions['prompt'];
type Message = Prompt[number];
type ProviderOptions = NonNullable<Message['providerOptions']>;

/**
 * Where the per-turn part of the chat instructions starts. Everything before it (safety rules,
 * persona, standing rules) is identical every turn, so it is cached as its own system block and
 * each new message skips reprocessing it; text after it changes per message.
 */
export const TURN_CONTEXT_MARKER = '\nTURN CONTEXT (changes with every message):\n';
const withCache = <T extends { providerOptions?: ProviderOptions }>(item: T): T => ({ ...item, providerOptions: { ...item.providerOptions, anthropic: { ...item.providerOptions?.anthropic, cacheControl: { type: 'ephemeral' } } } });
const efforts: Record<string, 'low' | 'medium' | 'high' | 'xhigh' | 'max'> = { none: 'low', minimal: 'low', low: 'low', medium: 'medium', high: 'high', xhigh: 'xhigh', max: 'max' };

/** Anthropic rejects empty text blocks ("text content blocks must be non-empty"); tools can return empty output. */
const nonEmpty = <T extends { type: string; text?: string }>(part: T): T => part.type === 'text' && !part.text?.trim() ? { ...part, text: '(empty)' } : part;
/** Commandcode's /v1/messages rejects file and document parts; only images pass. */
const supportedPart = (part: { type: string; mediaType?: string }) => part.type !== 'file' || Boolean(part.mediaType?.startsWith('image/'));
const omitted = (part: { type: string; mediaType?: string }) => ({ type: 'text' as const, text: `[a ${part.mediaType ?? 'file'} attachment was omitted: this model accepts images only]` });

/**
 * Fits Kamakura's prompts to Anthropic's Messages API (served by commandcode on /v1/messages):
 * - Only a leading system prompt is allowed. Kamakura re-sends per-step instructions (with the time) as a
 *   later system message, so those become a user-side note at the same position.
 * - Prompt caching is opt-in: mark the leading system prompt (which also covers the tool list) and the
 *   last conversation message, so each step of a turn re-reads the shared prefix from cache.
 * - Non-image file parts become a short text note instead of failing the whole request.
 * - The OpenAI reasoningEffort Kamakura already sets per role becomes Anthropic's effort.
 * - Earlier steps' thinking blocks are left out: their signatures would no longer match.
 */
export function anthropicPrompt(prompt: Prompt): Prompt {
  let leading = true;
  const out: Prompt = [];
  for (const message of prompt) {
    if (message.role === 'system') {
      if (leading) { out.push(message); continue; }
      out.push({ role: 'user', content: [{ type: 'text', text: `<runtime_instructions>\n${message.content}\n</runtime_instructions>` }] });
      continue;
    }
    leading = false;
    if (message.role === 'user') {
      out.push({ ...message, content: message.content.map(part => nonEmpty(supportedPart(part) ? part : omitted(part))) } as Message);
    } else if (message.role === 'tool') {
      out.push({ ...message, content: message.content.map(part => {
        const output = (part as { output?: { type?: string; value?: unknown } }).output;
        if (part.type !== 'tool-result' || output?.type !== 'content' || !Array.isArray(output.value)) return part;
        return { ...part, output: { ...output, value: output.value.map((item: { type: string; mediaType?: string; text?: string }) => nonEmpty(supportedPart(item) ? item : omitted(item))) } } as typeof part;
      }) } as Message);
    } else if (message.role === 'assistant') {
      // Claude signs each thinking block against everything before it, and the per-step note above
      // changes every step, so a kept block fails ("Invalid `signature` in `thinking` block. The block is
      // bound to a different conversation") and killed every worker that had thought once. The API
      // accepts history without them (verified live; commandcode does not pass the drop_block beta).
      out.push({ ...message, content: message.content.filter(part => part.type !== 'reasoning') } as Message);
    } else out.push(message);
  }
  let firstSystem = out.findIndex(message => message.role === 'system');
  const leadingText = firstSystem >= 0 ? (out[firstSystem] as { content: string }).content : '';
  const split = leadingText.indexOf(TURN_CONTEXT_MARKER);
  if (split > 0) {
    out.splice(firstSystem, 1, withCache({ role: 'system', content: leadingText.slice(0, split) } as Message), { role: 'system', content: leadingText.slice(split) } as Message);
    // The turn context is the second block; the last-message breakpoint below still covers it within a turn.
    firstSystem += 1;
  } else if (firstSystem >= 0) out[firstSystem] = withCache(out[firstSystem]!);
  // The last message before any trailing runtime note: everything up to it repeats on the next step.
  let last = out.length - 1;
  while (last > firstSystem && out[last]!.role === 'user' && (out[last]!.content as { type: string; text?: string }[]).every(part => part.type === 'text' && part.text?.startsWith('<runtime_instructions>'))) last--;
  if (last > firstSystem && last >= 0) out[last] = withCache(out[last]!);
  return out;
}

export const anthropicMiddleware: LanguageModelMiddleware = {
  transformParams: async ({ params }) => {
    const effort = efforts[String((params.providerOptions?.openai as { reasoningEffort?: unknown } | undefined)?.reasoningEffort ?? '')];
    return {
      ...params,
      prompt: anthropicPrompt(params.prompt),
      ...(effort ? { providerOptions: { ...params.providerOptions, anthropic: { ...params.providerOptions?.anthropic, effort } } } : {}),
    };
  },
};

