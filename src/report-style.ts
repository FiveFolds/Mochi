import { generateText, type LanguageModel } from 'ai';
import { logger, errorType, errorDetail } from './logger.js';

// Worker reports go straight to the owner's DM. Deep workers still write them as reports (headings,
// bullets, PIDs, paths, job ids) despite the prompt asking for a short message, so a long or
// structured one is rewritten into a chat message before delivery. Fails open to the original.

const STRUCTURED = /^\s*(?:#{1,6}\s|[-*•]\s|\d+[.)]\s|\*\*[^*\n]{2,80}\*\*)/m;
export const CONDENSE_CHARS = 220;

/**
 * The owner asked for the output itself ("run fastfetch and send the output", "paste the log"), or the report carries
 * it in a code block: sent as written. Condensing it gave "ran it, all fine, disk 29%" and then "the only output was
 * an OS and system info report, not what you asked for" for a fastfetch run (Nov 8).
 */
const WANTS_OUTPUT = /\b(?:output|verbatim|raw|paste|word for word|full log|logs?|dump|print(?:out)?|contents? of|exact (?:text|output|error))\b/i;
export function keepVerbatim(body: string, request: string): boolean { return /```/.test(body) || WANTS_OUTPUT.test(request); }

/**
 * Bookkeeping nobody texts: "(receipt dfa050d0…)", "with exit 0 and no errors", "(100.64.0.10)". Short reports skip
 * the rewrite below, so these went out as written (Nov 18). Fenced code stays; callers skip asked-for output.
 */
export function plainReport(text: string): string {
  if (/```/.test(text)) return text;
  const out = text.replace(/\s*\((?:receipt\s+)?[0-9a-f]{6,}(?:…|\.{3})?\)/gi, '').replace(/,?\s*\breceipt\s+[0-9a-f]{6,}(?:…|\.{3})?/gi, '')
    .replace(/\s+with exit (?:code )?0(?: and no errors)?\b/gi, '').replace(/\s*\((?:\d{1,3}\.){3}\d{1,3}\)/g, '');
  return out === text ? text : out.replace(/[ \t]+([,.;:!?])/g, '$1').replace(/[ \t]{2,}/g, ' ').trim();
}

/** Long or formatted like a document rather than a chat message. */
export function needsCondense(text: string): boolean {
  return text.length > CONDENSE_CHARS || STRUCTURED.test(text);
}

/** Trailing bracketed notes (supervisor annotations, continuation hints) are kept verbatim, never rewritten. */
export function splitNotes(text: string): { body: string; notes: string } {
  const paragraphs = text.trimEnd().split(/\n{2,}/);
  let cut = paragraphs.length;
  while (cut > 0 && /^\[[\s\S]*\]$/.test(paragraphs[cut - 1]!.trim())) cut--;
  return { body: paragraphs.slice(0, cut).join('\n\n').trim(), notes: paragraphs.slice(cut).join('\n\n').trim() };
}

const instructions = `Rewrite a background worker's report as one short chat message from the assistant to the owner. The worker's report is the only source of facts: never add, guess or soften anything, and never drop a failure.
Lead with the answer. Keep every concrete outcome (what was done, found, deleted, changed, failed or is still running), the numbers that matter, and anything the owner must decide or do, including any question the report asks.
Drop how it was worked out, commands, job ids, PIDs, exit codes, process names, settings, timestamps, file paths and caveats that change nothing, unless the owner needs one to act.
Plain text, no headings, bold, tables or bullet lists. One or two short sentences, under 200 characters, like a text from a friend ("done, both seasons are in the library. s1 is missing episode 13."); go longer only when there are several separate results the owner explicitly asked for. Leave out sizes, counts and locations unless they are the answer. First person, address the owner as you, texted: lowercase, no full stop at the end, no em dashes or semicolons.
Reply with the message only.`;

type Unsupported = readonly { claim: string; why: string }[];
const correction = (problems: Unsupported) => `\n\nA check against what the worker actually did found these claims unsupported. Leave each one out, or say plainly in a few words that it is unconfirmed, using what the check found; never mention the check itself:\n${problems.slice(0, 5).map(problem => `- ${problem.claim} (${problem.why})`).join('\n')}`;
/** When the rewrite is unavailable, a claim the check could not back up is still not stated as fact. */
const unconfirmed = (body: string, problems: Unsupported) => `${body}\n\nnot confirmed: ${problems.slice(0, 2).map(problem => problem.claim.replace(/[.\s]+$/, '')).join('; ')}.`;

export async function condenseReport(text: string, request: string, options: { model: LanguageModel; signal?: AbortSignal; timeoutMs?: number; unsupported?: Unsupported }): Promise<string> {
  const { body, notes } = splitNotes(text);
  const problems = options.unsupported?.length ? options.unsupported : undefined;
  if (!body || (!problems && !needsCondense(body))) return keepVerbatim(body, request) ? text : plainReport(text);
  if (keepVerbatim(body, request)) return problems ? unconfirmed(body, problems) : text;
  try {
    const timeout = AbortSignal.timeout(options.timeoutMs ?? 20000);
    const result = await generateText({
      model: options.model, instructions, maxOutputTokens: 800, maxRetries: 1,
      prompt: `What the owner asked (context only): ${request.slice(0, 1500)}\n\nWorker report:\n${body}${problems ? correction(problems) : ''}`,
      abortSignal: options.signal ? AbortSignal.any([options.signal, timeout]) : timeout,
      providerOptions: { openai: { store: false, reasoningEffort: 'none' } },
    });
    const short = result.text.trim();
    // A rewrite that came back empty or no shorter is not an improvement, unless it had claims to take out.
    if (!short) return problems ? unconfirmed(body, problems) : text;
    if (!problems && short.length >= body.length) return text;
    logger.info({ event: 'worker_report_condensed', from: body.length, to: short.length }, 'Worker report condensed');
    return notes ? `${short}\n\n${notes}` : short;
  } catch (error) {
    logger.warn({ event: 'worker_report_condense_failed', ...errorDetail(error) }, 'Worker report sent as written');
    return problems ? unconfirmed(body, problems) : text;
  }
}
