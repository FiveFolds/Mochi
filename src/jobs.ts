import {copyDiscordDM} from './discord-dm-context.js';
import {copyApprovalRoute} from './local-dm-context.js';
import {ProviderConfigError} from './provider-settings.js';
import { randomUUID } from 'node:crypto';
import { logger, errorType } from './logger.js';
import {failureNoticeAllowed, failureNoticeCleared} from './notice-throttle.js';
import { QUIET_REPLY, isQuietReply, unavailableReason } from './routines.js';
import { outOfCredits } from './reply-failure.js';
import { redactCredentials } from './credentials.js';
import type { IncomingMessage } from './types.js';
import type { ActivityEntry, ActivityOutcome } from './activity-log.js';

export interface WorkJob {
  id: string; task: string; incoming: IncomingMessage;
  /** Recent chat lines from the originating turn, used only to match tone when rewriting a completion report. */
  tone?: string;
  /** A quiet routine run: a QUIET_REPLY result is recorded, not delivered. */
  quiet?: boolean;
  /** Called once after a real result was delivered (one-time watches end themselves here). */
  onReported?: () => unknown;
  /** Called when a quiet routine run had nothing to report. */
  onQuiet?: () => unknown;
  /** Called when a quiet routine could not look at all (computer paused, app logged out). */
  onUnavailable?: (reason: string) => unknown;
  /** Observation runs: the result is handed here and never delivered to the owner. */
  capture?: (text: string) => unknown;
  /** Follow-up chain depth: 0 for owner-requested work, n for the nth scheduled follow-up. */
  depth?: number;
  /** quick: fast cheaper model for well-defined work; deep: the strongest worker model. */
  tier?: 'quick' | 'deep';
  /** When the job's time limit aborts it (epoch ms); work that would run past it is skipped. */
  deadline?: number;
  /** 0 for a fresh job, n for the nth automatic continuation of a cut-off one. */
  continuation?: number;
  /** Started from a group without the owner's approval for his computers: it works only in her own box. */
  boxOnly?: boolean;
  takeMessages?: () => string[];
  sendMessage?: (text: string) => Promise<{ sent: boolean; reason?: string }>;
  /** Content-free progress trail for status questions: tool names only. */
  report?: (step: { tools: string[]; note?: string; errors?: string[] }) => void;
  /** Runner-known outcomes the job runner cannot infer: hit the step cap, or nothing worth telling the owner. */
  setOutcome?: (outcome: 'step-limited' | 'output-limited' | 'quiet') => void;
  /** The run has written its final text (a supervisor check may still follow): held progress notes are dropped. */
  settling?: () => void;
  /** A quiet routine's last word on a report: false keeps a report the owner does not need silent. */
  worthTelling?: (text: string) => Promise<boolean>;
}
type ActiveJob = { id: string; owner: string; task: string; tier: 'quick' | 'deep'; incoming: IncomingMessage; inbox: string[]; sent: number; notes: string[]; held: string[]; holdTimer?: NodeJS.Timeout; settling?: boolean; /** Her own quiet check or observation, not work the owner is waiting on. */ background?: boolean; chain: ProgressChain; toolsUsed: Set<string>; cancelled?: boolean; errors: string[]; startedAt: number; steps: number; recentTools: string[]; lastUpdate?: string; latestNote?: string; finished?: boolean; abortReason?: 'timed out' | 'cancelled' | 'interrupted'; flagged?: 'step-limited' | 'output-limited' | 'quiet'; controller: AbortController; done: Promise<void> };
/** Progress notes are budgeted across a job and its automatic continuations, which the owner sees as one task. */
type ProgressChain = { startedAt: number; sent: number; lastAt?: number };
type Runner = (job: WorkJob, signal: AbortSignal) => Promise<string>;
type Deliver = (job: WorkJob, text: string) => Promise<void>;
/** A run cut off by a limit, as handed to the supervisor. */
export type EarlyStop = { outcome: 'step-limited' | 'output-limited' | 'timed out'; steps: number; minutes: number; notes: string[]; tools: string[]; errors: string[]; report: string };
/** A run that finished on its own but whose report says the task failed. */
export type ReportedFailure = Omit<EarlyStop, 'outcome'>;
export type SuperviseDecision = { continue: true; task: string; tier: 'quick' | 'deep'; note: string } | { continue: false; note: string };
export interface JobSettings { concurrency: number; timeoutMs: number; perOwner?: number; /** How many times a cut-off run may be continued automatically. */ autoContinue?: number; /** Decides whether a cut-off run continues; undefined means "no decision", and the normal notice goes out. */ supervise?: (job: WorkJob, stop: EarlyStop) => Promise<SuperviseDecision | undefined>; /** Decides whether a finished run whose report says it failed is retried with a different approach (shares the autoContinue budget). */ recover?: (job: WorkJob, failure: ReportedFailure) => Promise<SuperviseDecision | undefined>; /** Hold worker progress messages this long and drop them if the result arrives first; 0 sends at once. */ progressHoldMs?: number; /** Progress notes only once the task has run this long (the owner was just told it is underway), and this far apart. */ progressAfterMs?: number; progressGapMs?: number; /** Progress notes per task, continuations included. */ progressLimit?: number; activity?: { record(entry: ActivityEntry): void }; ledger?: { add(entry: { id: string; transport: string; chat: string; owner: string; task: string; request?: string; startedAt: number }): void; remove(id: string): void } }
export interface WorkerStatus { id: string; task: string; tier: 'quick' | 'deep'; status: 'running' | 'stopping' | 'finished, delivering its result'; elapsedSeconds: number; steps: number; recentTools: string[]; recentErrors?: string[]; latestNote?: string; lastUpdate?: string; pendingMessages: number }

/** Where an unfinished worker got, in one clause: its newest unsent note or step note, texted, never tool names. */
function lastWord(entry: ActiveJob): string {
  const note = (entry.held.at(-1) ?? entry.notes.at(-1) ?? '').replace(/\s+/g, ' ').trim().replace(/[.\s]+$/, '');
  return note ? `, last i got was: ${note.charAt(0).toLowerCase()}${note.slice(1, 220)}` : '';
}
/** A stopped or failed worker as she would text it (the owner saw "the worker failed after 0 steps (1 min)..." three times). */
export function stopNotice(kind: 'timed out' | 'cancelled' | 'interrupted' | 'failed' | 'credits', entry: { steps: number; minutes: number; last: string }, limitMinutes: number): string {
  if (kind === 'credits') return "couldn't do that, my model provider's out of credits. top up your provider balance and say continue";
  if (kind === 'timed out') return `ran out of time after ${limitMinutes} min before it finished${entry.last}. something might still be running, say continue and i'll pick it back up`;
  if (kind === 'failed' && entry.steps === 0) return "couldn't even get that started, something on my side broke. try again in a bit";
  if (kind === 'failed') return `that broke partway through${entry.last}. some of it might've happened, say continue and i'll pick it back up`;
  return `stopped that after ${entry.minutes} min before it finished${entry.last}. say continue if you want it picked back up`;
}

/** The task for a worker that takes over from one that crashed: same goal, check what already happened first. */
export function crashRetryTask(task: string, steps: number, notes: readonly string[]): string {
  const where = notes.length ? `\n\nIts last notes (unverified):\n${notes.map(note => `- ${note.replace(/\s+/g, ' ').slice(0, 300)}`).join('\n')}` : '';
  return `Pick up a task whose previous worker crashed after ${steps} step${steps === 1 ? '' : 's'}, before finishing. Some of it may already be done: check the current state first (files it made, running processes, logs), do not redo finished work or relaunch something still running, then finish the task.\n\nOriginal handoff task:\n${task.slice(0, 6500)}${where}`.slice(0, 8000);
}

// "I can't verify it's English" is a caveat on finished work, not a failed approach.
const HEDGE = /\b(?:couldn'?t|could not|can'?t|cannot|unable to|wasn'?t able to|was not able to)\s+(?:actually\s+|fully\s+)?(?:verify|confirm|check whether|tell (?:if|whether)|be sure|listen|hear)\b[^.!?\n]*/gi;
/**
 * A finished report that says the work did not succeed: worth a supervisor look before it goes out.
 * Workers lead with the answer, so only the opening sentence counts; a failure word deeper in a
 * success report ("one link was not found, used another") would otherwise trigger a pointless retry.
 */
export function reportsFailure(text: string): boolean {
  const lead = text.trim().split(/(?<=[.!?])\s+|\n/)[0]?.replace(HEDGE, '') ?? '';
  return /\b(?:couldn'?t|could not|can'?t|cannot|failed|fails|unable to|wasn'?t able|was not able|didn'?t work|did not work|no sources?|not available|not found|errored|blocked|gave up)\b/i.test(lead);
}

// Minimal in-process handoff. No unbounded queue; a few concurrent jobs per owner.
// Jobs are never persisted/replayed because they can have external side effects.
export class BackgroundJobs {
  private readonly active = new Map<string, ActiveJob>();
  private stopped = false;
  constructor(private readonly run: Runner, private readonly deliver: Deliver,
    private readonly authorize: (incoming: IncomingMessage) => boolean,
    private readonly settings: JobSettings = { concurrency: 2, timeoutMs: 600000 },
    private readonly reportDeliveryFailure: (error: unknown) => void = () => {},
    private readonly activity: (incoming: IncomingMessage) => (() => void) = () => () => {}) {}

  private ownerJobs(owner: string): ActiveJob[] { return [...this.active.values()].filter(entry => entry.owner === owner); }

  start(incoming: IncomingMessage, task: string, options: { depth?: number; tier?: 'quick' | 'deep'; continuation?: number; boxOnly?: boolean; quiet?: boolean; onReported?: () => unknown; onQuiet?: () => unknown; onUnavailable?: (reason: string) => unknown; capture?: (text: string) => unknown; worthTelling?: (text: string) => Promise<boolean>; chain?: ProgressChain; tone?: string } = {}): { id: string; status: 'started'; tier: 'quick' | 'deep' } {
    if (this.stopped) throw new Error('Workers are shutting down');
    if (!this.authorize(incoming)) throw new Error('Background work requires an authenticated authorized owner and chat');
    if (!task.trim() || task.length > 8000) throw new Error('Worker task must be 1-8000 characters');
    const owner = incoming.senderId!;
    const perOwner = this.settings.perOwner ?? 3;
    const running = this.ownerJobs(owner).length;
    if (running >= perOwner) throw new Error(perOwner === 1 ? 'You already have a worker running' : `You already have ${running} workers running; wait for one or cancel one first`);
    if (this.active.size >= this.settings.concurrency) throw new Error('Workers are busy, try again later');
    // Copy trusted routing fields. The model never chooses another owner/chat.
    const job: WorkJob = { id: randomUUID(), task, incoming: copyDiscordDM(incoming,{ ...incoming, media: undefined }), ...(options.tone ? { tone: options.tone } : {}), depth: options.depth ?? 0, tier: options.tier ?? 'deep', continuation: options.continuation ?? 0, ...(options.boxOnly ? { boxOnly: true } : {}), ...(options.quiet ? { quiet: true } : {}), ...(options.onReported ? { onReported: options.onReported } : {}), ...(options.onQuiet ? { onQuiet: options.onQuiet } : {}), ...(options.onUnavailable ? { onUnavailable: options.onUnavailable } : {}), ...(options.capture ? { capture: options.capture } : {}), ...(options.worthTelling ? { worthTelling: options.worthTelling } : {}) };
    // A worker started from a group keeps the owner's DM route, so an external action it declares can still ask them
    // there instead of dying on "Dangerous actions require a direct owner DM" (Nov 22).
    copyApprovalRoute(incoming, job.incoming, () => this.authorize(job.incoming));
    const controller = new AbortController();
    const entry: ActiveJob = { id: job.id, owner, task: task.trim(), tier: job.tier!, incoming: job.incoming, inbox: [], sent: 0, notes: [], held: [], chain: options.chain ?? { startedAt: Date.now(), sent: 0 }, background: Boolean(options.quiet || options.capture), toolsUsed: new Set(), errors: [], startedAt: Date.now(), steps: 0, recentTools: [], controller, done: Promise.resolve() };
    this.active.set(job.id, entry);
    this.settings.ledger?.add({ id: job.id, transport: job.incoming.transport, chat: job.incoming.chatId, owner, task: entry.task, request: job.incoming.text.slice(0, 300), startedAt: entry.startedAt });
    job.takeMessages = () => {
      controller.signal.throwIfAborted();
      if (!this.authorize(job.incoming)) throw new Error('Authorization revoked');
      return entry.inbox.splice(0);
    };
    job.sendMessage = async text => {
      controller.signal.throwIfAborted();
      if (this.stopped || !this.authorize(job.incoming)) throw new Error('Worker cannot send messages');
      if (!text.trim() || text.length > 2000 || entry.chain.sent >= (this.settings.progressLimit ?? 4)) throw new Error('Worker progress message limit reached');
      entry.lastUpdate = text.trim().slice(0, 300);
      // The owner was just told the work is underway and gets the result anyway: a note only earns a bubble on long work, spaced out.
      const now = Date.now();
      if (entry.settling || now - entry.chain.startedAt < (this.settings.progressAfterMs ?? 0) || now - (entry.chain.lastAt ?? 0) < (this.settings.progressGapMs ?? 0)) return { sent: false, reason: 'not sent: the owner already knows this is underway and gets your result when you finish. Keep working.' };
      entry.sent++; entry.chain.sent++; entry.chain.lastAt = now;
      const hold = this.settings.progressHoldMs ?? 0;
      if (!hold) { await this.deliver(job, text.trim()); return { sent: true }; }
      // A result right behind a progress note repeats it: hold notes briefly, drop them if the result comes first.
      entry.held.push(text.trim());
      entry.holdTimer ??= setTimeout(() => {
        entry.holdTimer = undefined;
        const due = entry.held.splice(0);
        if (entry.finished || entry.settling || this.stopped) return;
        void (async () => { for (const note of due) await this.deliver(job, note); })().catch(error => this.reportDeliveryFailure(error));
      }, hold);
      entry.holdTimer.unref?.();
      return { sent: true };
    };
    job.setOutcome = outcome => { entry.flagged = outcome; };
    job.settling = () => { entry.settling = true; entry.held.length = 0; };
    job.report = ({ tools, note, errors }) => {
      if (errors?.length) entry.errors = [...entry.errors, ...errors].slice(-5);
      entry.steps++;
      if (note?.trim()) { entry.latestNote = note.trim().slice(-300); entry.notes = [...entry.notes, entry.latestNote].slice(-3); }
      if (tools.length) entry.recentTools = [...entry.recentTools, ...tools].slice(-6);
      for (const tool of tools) entry.toolsUsed.add(tool);
    };
    let stopActivity: () => void = () => {};
    try {
      stopActivity = this.activity(job.incoming);
    } catch (error) {
      // A synchronous throw before the queued runner must still free the worker slot and the ledger entry.
      this.active.delete(job.id);
      if (!this.stopped) this.settings.ledger?.remove(job.id);
      this.settings.activity?.record({ id: job.id, owner, transport: job.incoming.transport, chat: job.incoming.chatId, task: entry.task, tier: entry.tier, startedAt: entry.startedAt, endedAt: Date.now(), outcome: 'failed', steps: 0, tools: [], summary: 'could not start the worker' });
      throw error;
    }
    entry.done = new Promise<void>(resolve => setImmediate(resolve)).then(async () => {
      job.deadline = Date.now() + this.settings.timeoutMs;
      const timer = setTimeout(() => { entry.abortReason ??= 'timed out'; controller.abort(); }, this.settings.timeoutMs);
      let text: string;
      let outcome: ActivityOutcome = 'done';
      // Failed on its own (a dropped connection, a provider hiccup), not cancelled, out of credits or misconfigured.
      let crashed = false;
      try {
        if (!this.authorize(job.incoming)) throw new Error('Authorization revoked');
        controller.signal.throwIfAborted();
        const result = await this.run(job, controller.signal);
        controller.signal.throwIfAborted();
        text = result.trim() || 'the worker finished without a written result.';
        outcome = entry.flagged ?? 'done';
      } catch(error) {
        if(error instanceof ProviderConfigError)this.reportDeliveryFailure(error);
        // The owner only gets a generic notice; the operator log keeps the cause (redacted, bounded).
        if (!controller.signal.aborted) logger.warn({ event: 'worker_failed', job: job.id.slice(0, 8), steps: entry.steps, err: errorType(error), detail: redactCredentials(String((error as Error)?.message ?? error)).replace(/\s+/g, ' ').slice(0, 300) }, 'Worker failed');
        // Never send provider/tool error bodies, which may contain secrets.
        outcome = controller.signal.aborted ? entry.abortReason ?? 'cancelled' : 'failed';
        crashed = outcome === 'failed' && !outOfCredits(error) && !(error instanceof ProviderConfigError);
        const minutes = Math.max(1, Math.round((Date.now() - entry.startedAt) / 60000));
        text = stopNotice(outcome === 'timed out' ? 'timed out' : controller.signal.aborted ? (entry.abortReason === 'interrupted' ? 'interrupted' : 'cancelled') : outOfCredits(error) ? 'credits' : 'failed', { steps: entry.steps, minutes, last: lastWord(entry) }, Math.max(1, Math.round(this.settings.timeoutMs / 60000)));
      } finally { clearTimeout(timer); clearTimeout(entry.holdTimer); entry.holdTimer = undefined; entry.finished = true; }
      // The result supersedes progress notes still on hold; failure notices above already carry them.
      entry.held.length = 0;
      const notice = text;
      let next: { task: string; tier: 'quick' | 'deep' } | undefined;
      // A continuation or retry carries on silently: the owner hears the chain's result, not the supervisor's bookkeeping.
      let handedOn: string | undefined;
      // A run cut off by a limit goes to the supervisor, which continues it (a bounded number of times) or says why not.
      // Quiet and captured runs are her own checks: no automatic continuations or retries, which would cost more than they find.
      if (!job.quiet && !job.capture && (outcome === 'step-limited' || outcome === 'output-limited' || outcome === 'timed out') && this.settings.supervise && (job.continuation ?? 0) < (this.settings.autoContinue ?? 0) && !this.stopped && !entry.cancelled && this.authorize(job.incoming)) {
        const plan = await this.settings.supervise(job, { outcome, steps: entry.steps, minutes: Math.max(1, Math.round((Date.now() - entry.startedAt) / 60000)), notes: [...entry.notes], tools: [...entry.toolsUsed], errors: [...entry.errors], report: text }).catch(() => undefined);
        if (plan && !entry.cancelled && !this.stopped) {
          if (plan.continue) { next = { task: plan.task, tier: plan.tier }; handedOn = plan.note; }
          else text = `${text}\n\n${plan.note}`;
        }
      }
      // A run that finished but reports a failed approach gets one more try with a different one, within the same budget,
      // before the failure reaches the owner. "No retry" leaves the report exactly as written.
      else if (!job.quiet && !job.capture && outcome === 'done' && this.settings.recover && reportsFailure(text) && (job.continuation ?? 0) < (this.settings.autoContinue ?? 0) && !this.stopped && !entry.cancelled && this.authorize(job.incoming)) {
        const plan = await this.settings.recover(job, { steps: entry.steps, minutes: Math.max(1, Math.round((Date.now() - entry.startedAt) / 60000)), notes: [...entry.notes], tools: [...entry.toolsUsed], errors: [...entry.errors], report: text }).catch(() => undefined);
        if (plan?.continue && !entry.cancelled && !this.stopped) { next = { task: plan.task, tier: plan.tier }; handedOn = plan.note; }
      }
      // A run that crashed partway is picked up again without the owner having to say "continue" (Nov 9: a form fill died
      // three steps into its continuation and waited twenty minutes for "yes obv"). Same budget as the other continuations.
      else if (!job.quiet && !job.capture && crashed && (job.continuation ?? 0) < (this.settings.autoContinue ?? 0) && !this.stopped && !entry.cancelled && this.authorize(job.incoming)) {
        next = { task: crashRetryTask(job.task, entry.steps, entry.notes), tier: entry.tier }; handedOn = 'crashed partway; picked up again automatically';
      }
      // A quiet routine's report goes out only when it tells the owner something new they need; the judge fails open.
      if (job.quiet && job.worthTelling && outcome === 'done' && !next && !isQuietReply(text) && unavailableReason(text) === undefined) {
        const worth = await job.worthTelling(text).catch(() => true);
        if (!worth) { logger.info({ event: 'routine_report_held', chars: text.length }, 'Quiet routine found nothing new worth a message'); text = QUIET_REPLY; }
      }
      // A quiet routine with nothing to say stays silent; every other result reaches the owner.
      const unavailable = (job.quiet || job.capture) && outcome === 'done' ? unavailableReason(text) : undefined;
      // What a silent run actually did, for the work log: she answers "how did it go" from this.
      let captured: string | undefined;
      const silent = !!job.capture || (job.quiet === true && outcome === 'done' && !next && (isQuietReply(text) || unavailable !== undefined));
      if (silent) {
        if (!job.capture || unavailable !== undefined) outcome = 'quiet';
        try {
          if (unavailable !== undefined) { captured = `could not look: ${unavailable}`; await job.onUnavailable?.(unavailable); }
          else if (job.capture) { if (outcome === 'done') { const said = await job.capture(text); captured = typeof said === 'string' ? said : 'finished; result kept, not reported'; } }
          else await job.onQuiet?.();
        } catch (error) { logger.warn({ event: 'routine_note_failed', err: errorType(error) }, 'Could not record a quiet routine run'); }
      }
      try {
        // Every transport gets the result or failure; a finished worker is never silent unless it is a quiet routine.
        // A failing provider or connector can fail many runs in a row, so a failure speaks once until a run succeeds.
        const noticeKey = `${job.incoming.transport}:${job.incoming.chatId}`;
        // A cancel the owner asked for needs no notice: she already said she stopped it, and "say continue if you want it
        // picked back up" contradicted them (Nov 13).
        if (!silent && !next && !(entry.cancelled && outcome === 'cancelled') && !this.stopped && this.authorize(job.incoming) && (outcome === 'done' || failureNoticeAllowed(noticeKey))) {
          await this.deliver(job, text.slice(0, 12000));
          if (outcome === 'done') failureNoticeCleared(noticeKey);
          if (outcome === 'done' && !next) { try { await job.onReported?.(); } catch (error) { logger.warn({ event: 'routine_end_failed', err: errorType(error) }, 'Could not end a one-time routine'); } }
        }
      } catch (error) { this.reportDeliveryFailure(error); }
      // A shutdown abort leaves the ledger entry so the next boot reports the interruption.
      finally {
        stopActivity(); this.active.delete(job.id); if (!this.stopped) this.settings.ledger?.remove(job.id);
        this.settings.activity?.record({ id: job.id, owner, transport: job.incoming.transport, chat: job.incoming.chatId, task: entry.task, tier: entry.tier, startedAt: entry.startedAt, endedAt: Date.now(), outcome, steps: entry.steps, tools: [...entry.toolsUsed], summary: outcome === 'interrupted' ? 'interrupted by a restart before finishing' : job.capture ? (captured ?? `did not finish (${outcome})`) : captured ?? (handedOn ? `${notice}\n\n${handedOn}` : notice) });
        // Started only after this job left the active set, so it counts against no limits twice.
        if (next && !entry.cancelled && !this.stopped) {
          try { this.start(job.incoming, next.task, { depth: job.depth, tier: next.tier, continuation: (job.continuation ?? 0) + 1, chain: entry.chain, ...(job.boxOnly ? { boxOnly: true } : {}) }); }
          catch (error) { void this.deliver(job, `${notice}\n\ni couldn't keep it going on my own just now (${error instanceof Error ? error.message.toLowerCase().replace(/[.\s]+$/, '') : 'unavailable'}).`.slice(0, 12000)).catch(failure => this.reportDeliveryFailure(failure)); }
        }
      }
    });
    return { id: job.id, status: 'started', tier: job.tier! };
  }

  /** Every worker of this owner, in any chat, for self_status: what she is doing right now. */
  ownerStatus(owner: string): (WorkerStatus & { transport: string; background: boolean })[] {
    const now = Date.now();
    return this.ownerJobs(owner).map(entry => ({ id: entry.id, task: entry.task.slice(0, 200), tier: entry.tier, status: entry.finished ? 'finished, delivering its result' : entry.controller.signal.aborted ? 'stopping' : 'running', elapsedSeconds: Math.round((now - entry.startedAt) / 1000), steps: entry.steps, recentTools: entry.recentTools, ...(entry.errors.length ? { recentErrors: entry.errors.slice(-2) } : {}), ...(entry.latestNote ? { latestNote: entry.latestNote } : {}), ...(entry.lastUpdate ? { lastUpdate: entry.lastUpdate } : {}), pendingMessages: entry.inbox.length, transport: entry.incoming.transport, background: Boolean(entry.background) }));
  }

  /** Whether the owner's own (not quiet or observation) work is still running in this chat. */
  runningIn(transport: string, chatId: string): boolean {
    return [...this.active.values()].some(entry => !entry.finished && entry.incoming.transport === transport && entry.incoming.chatId === chatId && !entry.background);
  }

  private owned(incoming: IncomingMessage, id: string): ActiveJob {
    if (!this.authorize(incoming)) throw new Error('Background work requires an authenticated authorized owner and chat');
    const entry = this.active.get(id);
    if (!entry || entry.owner !== incoming.senderId || entry.incoming.chatId !== incoming.chatId || entry.incoming.transport !== incoming.transport) throw new Error('Worker not found for this owner');
    return entry;
  }
  status(incoming: IncomingMessage): { workers: WorkerStatus[] } {
    if (!this.authorize(incoming)) throw new Error('Background work requires an authenticated authorized owner and chat');
    const now = Date.now();
    return { workers: this.ownerJobs(incoming.senderId!).filter(entry => entry.incoming.transport === incoming.transport && entry.incoming.chatId === incoming.chatId).map(entry => ({
      // A finished job stays listed while its result is still being delivered; never report it as still working.
      id: entry.id, task: entry.task.slice(0, 200), tier: entry.tier, status: entry.finished ? 'finished, delivering its result' : entry.controller.signal.aborted ? 'stopping' : 'running',
      elapsedSeconds: Math.round((now - entry.startedAt) / 1000), steps: entry.steps, recentTools: entry.recentTools,
      ...(entry.errors.length ? { recentErrors: entry.errors.slice(-2) } : {}), ...(entry.latestNote ? { latestNote: entry.latestNote } : {}), ...(entry.lastUpdate ? { lastUpdate: entry.lastUpdate } : {}), pendingMessages: entry.inbox.length,
    })) };
  }
  message(incoming: IncomingMessage, id: string, text: string): { queued: boolean; reason?: string } {
    const entry = this.owned(incoming, id);
    entry.controller.signal.throwIfAborted();
    // The runner has already returned: the inbox will never be read again, so accepting a follow-up here
    // would silently drop it while its result is still being delivered.
    if (entry.finished) return { queued: false, reason: 'That worker already finished. Start a new worker for anything else.' };
    if (!text.trim() || text.length > 2000 || entry.inbox.length >= 8) throw new Error('Worker inbox limit reached');
    entry.inbox.push(text.trim());
    return { queued: true };
  }
  cancel(incoming: IncomingMessage, id: string): { cancelled: boolean } {
    const entry = this.owned(incoming, id);
    entry.cancelled = true;
    entry.abortReason ??= 'cancelled';
    entry.controller.abort();
    return { cancelled: true };
  }

  async drain(): Promise<void> { await Promise.all([...this.active.values()].map(entry => entry.done)); }
  stop(): void {
    this.stopped = true;
    for (const entry of this.active.values()) { entry.abortReason ??= 'interrupted'; entry.controller.abort(); }
  }
}
