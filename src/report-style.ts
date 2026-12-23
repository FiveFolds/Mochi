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
    .replace(/\s+with exit (?:code )?0(?: and no errors)?\b/gi, '').replace(/\s*\((?:(?:\d{1,3}\.){3})\d{1,3}\)/g, '')
    .replace(/\bjob\s+(?:[0-9]{8}-[0-9]{6}-[0-9]+|[0-9a-f]{8})\b/gi, '')
    .replace(/\b(?:finished|exited)\s+(?:clean(?:ly)?|with\s+exit(?:\s+code)?\s+0|exit(?:\s+code)?\s+0)\b/gi, '')
    .replace(/\s*\((?:finished\s+)?\d{1,2}:\d{2}(?:\s*[-–]\s*\d{1,2}:\d{2})?\)/gi, '');
  return out === text ? text : out.replace(/[ \t]+([,.;:!?])/g, '$1').replace(/[ \t]{2,}/g, ' ').replace(/\s*,\s*(?=[,.;!?])/g, '').replace(/\(\s*\)/g, '').trim();
}

/** Flatten report formatting and internal bookkeeping into plain chat prose (used before and after the rewrite). */
export function humanizeReport(text: string): string {
  if (/```/.test(text)) return text;
  const lines = plainReport(text).split(/\r?\n/).map(line => line.trim())
    .map(line => line.replace(/^(?:#{1,6}\s+|[-*•]\s+|\d+[.)]\s+)/, '').replace(/\*\*([^*\n]+)\*\*/g, '$1').trim())
    .filter(Boolean);
  if (!lines.length) return text.trim();
  let out = lines.map((line, index) => {
    if (index === lines.length - 1) return line;
    return /[.!?…;:,]$/.test(line) ? line : `${line}.`;
  }).join(' ');
  out = out.replace(/\b(?:job|pid)\s+(?:[0-9]{8}-[0-9]{6}-[0-9]+|[0-9a-f]{8}|\d{2,10})\b/gi, '')
    .replace(/\b(?:finished clean(?:ly)?|clean exit|exit(?:\s+code)?\s+0)\b/gi, '')
    .replace(/[ \t]{2,}/g, ' ').replace(/\s+([,.;:!?])/g, '$1').replace(/,\s*([.;!?])/g, '$1')
    .replace(/;\s*/g, '. ').replace(/\.\s*\./g, '.').trim();
  return out.replace(/\(\s*,\s*/g, '(').replace(/[ \t]{2,}/g, ' ').replace(/^[\s,;.-]+/, '').replace(/[\s,;-]+$/, '').replace(/\s+([,.;:!?])/g, '$1');
}/** Long or formatted like a document rather than a chat message. */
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

const instructions = `Rewrite a background worker's completion report as one short, natural chat message from the assistant to the owner, in the same voice as the owner's own chat.
The worker's report is the only source of facts: never add, guess, soften or drop a failure.
Match the originating message and recent chat tone: reply in the same language, with the same casing (if the owner types lowercase casual shorthand, use lowercase), slang, emoji habits, punctuation, energy and level of detail. Never sound like a status report, assistant summary, dashboard, job log or changelog.
Lead with the concrete outcome (what was done, found, deleted, changed, failed or is still running), the numbers that actually matter and anything the owner must decide or do, including any question the report asks.
Drop how it was worked out, commands, job ids, PIDs, exit codes, process names, settings, timestamps, file paths, sizes, counts, retry/internal step details and caveats that change nothing, unless the owner explicitly asked for that detail or needs one to act.
Plain chat prose only: no headings, bold, tables, bullet lists, newlines, semicolons or em dashes. One or two short sentences, usually under 200 characters; go longer only when there are several separate results the owner explicitly asked for.
Do not open with a stiff status phrase such as "all three ... are done" when a natural human phrasing fits better. First person, address the owner as you, texted. Reply with the message only.`;


type Unsupported = readonly { claim: string; why: string }[];
const correction = (problems: Unsupported) => `\n\nA check against what the worker actually did found these claims unsupported. Leave each one out, or say plainly in a few words that it is unconfirmed, using what the check found; never mention the check itself:\n${problems.slice(0, 5).map(problem => `- ${problem.claim} (${problem.why})`).join('\n')}`;
/** When the rewrite is unavailable, a claim the check could not back up is still not stated as fact. */
const unconfirmed = (body: string, problems: Unsupported) => `${body}\n\nnot confirmed: ${problems.slice(0, 2).map(problem => problem.claim.replace(/[.\s]+$/, '')).join('; ')}.`;

export async function condenseReport(text: string, request: string, options: { model: LanguageModel; signal?: AbortSignal; timeoutMs?: number; unsupported?: Unsupported; tone?: string; force?: boolean }): Promise<string> {
  const { body, notes } = splitNotes(text);
  const problems = options.unsupported?.length ? options.unsupported : undefined;
  if (!body || (!options.force && !problems && !needsCondense(body))) return keepVerbatim(body, request) ? text : humanizeReport(text);
  if (keepVerbatim(body, request)) return problems ? unconfirmed(humanizeReport(body), problems) : text;
  try {
    const timeout = AbortSignal.timeout(options.timeoutMs ?? 20000);
    const result = await generateText({
      model: options.model, instructions, maxOutputTokens: 800, maxRetries: 1,
      prompt: `Owner's originating message — match their language, casing, register, slang and energy (context and tone only; do not answer it literally):\n${request.slice(0, 1500)}${options.tone?.trim() ? `\n\nRecent chat lines — voice/tone reference only, never facts to report:\n${options.tone.trim().slice(0, 2000)}` : ''}\n\nWorker report:\n${body}${problems ? correction(problems) : ''}`,
      abortSignal: options.signal ? AbortSignal.any([options.signal, timeout]) : timeout,
      providerOptions: { openai: { store: false, reasoningEffort: 'none' } },
    });
    const raw = result.text.trim();
    const short = humanizeReport(raw);
    // A rewrite that came back empty or no shorter is not an improvement, unless it had claims to take out.
    if (!short) return problems ? unconfirmed(humanizeReport(body), problems) : humanizeReport(text);
    if (!problems && raw.length >= body.length) return humanizeReport(text);
    logger.info({ event: 'worker_report_condensed', from: body.length, to: short.length }, 'Worker report condensed');
    return notes ? `${short}\n\n${notes}` : short;
  } catch (error) {
    logger.warn({ event: 'worker_report_condense_failed', ...errorDetail(error) }, 'Worker report sent as written');
    return problems ? unconfirmed(humanizeReport(body), problems) : humanizeReport(text);
  }
}
