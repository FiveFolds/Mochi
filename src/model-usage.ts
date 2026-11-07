import { wrapLanguageModel, type LanguageModel } from 'ai';
import { logger } from './logger.js';

// Every model call, every role: tokens in, served from cache, out (and how much of that was reasoning), how it
// finished and how long it took. Workers, the supervisor and background loops were invisible before, so cost and
// caching were guesses. No prompt or output content is recorded.

type Usage = { inputTokens: { total?: number; cacheRead?: number }; outputTokens: { total?: number; reasoning?: number } };
export type UsageTotals = { calls: number; input: number; cached: number; output: number; reasoning: number; failed: number; cutOff: number };
const DAY_MS = 86400000;
const today = new Map<string, UsageTotals>();
let day = Math.floor(Date.now() / DAY_MS);

function record(role: string, model: string, usage: Usage | undefined, finish: string | undefined, ms: number, failed: boolean): void {
  const now = Math.floor(Date.now() / DAY_MS);
  if (now !== day) { today.clear(); day = now; }
  const entry = { input: usage?.inputTokens.total ?? 0, cached: usage?.inputTokens.cacheRead ?? 0, output: usage?.outputTokens.total ?? 0, reasoning: usage?.outputTokens.reasoning ?? 0 };
  const key = `${role} ${model}`, t = today.get(key) ?? { calls: 0, input: 0, cached: 0, output: 0, reasoning: 0, failed: 0, cutOff: 0 };
  t.calls++; t.input += entry.input; t.cached += entry.cached; t.output += entry.output; t.reasoning += entry.reasoning;
  if (failed) t.failed++; if (finish === 'length') t.cutOff++;
  today.set(key, t);
  logger.info({ event: 'model_usage', role, model, ...entry, finish: failed ? 'error' : finish ?? 'unknown', ms: Math.round(ms) }, 'Model call');
}

/** Today's (UTC) usage per role and model since this process started. */
export function usageToday(): Record<string, UsageTotals> { return Object.fromEntries([...today].map(([key, totals]) => [key, { ...totals }])); }

export function withUsage(model: Exclude<LanguageModel, string>, role: string, name: string): Exclude<LanguageModel, string> {
  return wrapLanguageModel({ model, middleware: {
    wrapGenerate: async ({ doGenerate }) => {
      const start = performance.now();
      try { const result = await doGenerate(); record(role, name, result.usage as Usage, result.finishReason.unified, performance.now() - start, false); return result; }
      catch (error) { record(role, name, undefined, undefined, performance.now() - start, true); throw error; }
    },
    wrapStream: async ({ doStream }) => {
      const start = performance.now();
      try {
        const result = await doStream();
        let done = false;
        return { ...result, stream: result.stream.pipeThrough(new TransformStream({
          transform(part, controller) {
            if (part.type === 'finish' && !done) { done = true; record(role, name, part.usage as Usage, part.finishReason.unified, performance.now() - start, false); }
            controller.enqueue(part);
          },
          flush() { if (!done) record(role, name, undefined, undefined, performance.now() - start, true); },
        })) };
      } catch (error) { record(role, name, undefined, undefined, performance.now() - start, true); throw error; }
    },
  } });
}
