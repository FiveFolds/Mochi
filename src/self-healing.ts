import { logger } from './logger.js';
import { roleOutcomes, type Outcome } from './model-usage.js';

// Known failures she can recover from on her own, without touching code or settings on disk. Everything here lives in
// memory: a restart starts clean. Each fix is undone automatically once the cause is gone.
//
// 1. A background model role that keeps being refused (a 4xx that is not about credits: a removed model, a parameter it
//    rejects) runs on the chat model until an hourly probe shows the original works again.
// 2. Web search that keeps failing is skipped for an hour instead of costing a call per question, then tried again.
// 3. An empty provider balance cannot be fixed from here: the owner hears about it once a day.

/** Roles that may borrow the chat model. Chat is the fallback itself; the deep worker is too different a job. */
export const mayFallBack = (role: string) => ['summary', 'learning', 'review', 'supervisor', 'worker-quick'].includes(role) || role.startsWith('review:');
const WINDOW_MS = 30 * 60000, MIN_FAILURES = 4, PROBE_EVERY_MS = 3600000, SEARCH_PAUSE_MS = 3600000, SEARCH_FAILURES = 3;

// Anthropic says "credit balance is too low ... Plans & Billing"; OpenAI says quota/billing; both are the same outage.
export const outOfCreditsText = (detail = '') => /insufficient credits|purchase more credits|balance is empty|payment required|\b402\b|credit balance|insufficient (?:funds|balance|quota)|out of credits|quota (?:exceeded|exhausted)|exceeded your current quota|plans?\s*&\s*billing|billing (?:hard limit|issue)/i.test(detail);

type Fallback = { since: number; reason: string; nextProbe: number; probing?: boolean };
const fallbacks = new Map<string, Fallback>();
let searchPausedUntil = 0, searchFailures: number[] = [];
let creditsShortSince: number | undefined;

/** The role whose model should be used instead, if this one is on its fallback. */
export function fallbackFor(role: string): string | undefined { return fallbacks.has(role) ? 'chat' : undefined; }
export function searchPaused(now = Date.now()): boolean { return now < searchPausedUntil; }
export function noteSearch(ok: boolean, now = Date.now()): void {
  if (ok) { searchFailures = []; if (searchPausedUntil) { searchPausedUntil = 0; logger.info({ event: 'self_heal_search_restored' }, 'Web search works again'); } return; }
  searchFailures = [...searchFailures.filter(at => now - at < SEARCH_PAUSE_MS), now];
  if (searchFailures.length >= SEARCH_FAILURES && !searchPaused(now)) {
    searchPausedUntil = now + SEARCH_PAUSE_MS; searchFailures = [];
    logger.warn({ event: 'self_heal_search_paused', minutes: SEARCH_PAUSE_MS / 60000 }, 'Web search keeps failing; skipping it for an hour');
  }
}

/** A role is refused by its provider: several recent calls all failed with a non-credit 4xx and none succeeded. */
export function refusedRole(list: Outcome[], now: number): string | undefined {
  const window = list.filter(o => now - o.at < WINDOW_MS);
  const failures = window.filter(o => !o.ok);
  if (failures.length < MIN_FAILURES || window.some(o => o.ok)) return undefined;
  const refusals = failures.filter(o => o.status && o.status >= 400 && o.status < 500 && o.status !== 429 && !outOfCreditsText(o.detail));
  return refusals.length === failures.length ? (refusals.at(-1)!.detail ?? `HTTP ${refusals.at(-1)!.status}`) : undefined;
}

export interface HealingDeps {
  /** One tiny call on the role's own model (not its fallback); resolves when it answers. */
  probe: (role: string) => Promise<void>;
  /** A short heads-up to the owner, already throttled to once a day per kind here. */
  tell: (kind: string, text: string) => Promise<void>;
  now?: () => number;
}
const told = new Map<string, number>();
async function tellOnce(deps: HealingDeps, kind: string, text: string, now: number): Promise<void> {
  if (now - (told.get(kind) ?? -Infinity) < 24 * 3600000) return;
  told.set(kind, now);
  await deps.tell(kind, text).catch(error => logger.warn({ event: 'self_heal_notice_failed', kind, err: String((error as Error)?.message ?? error).slice(0, 200) }, 'Could not tell the owner'));
}

export async function healOnce(deps: HealingDeps): Promise<void> {
  const now = deps.now?.() ?? Date.now(), outcomes = roleOutcomes();
  for (const role of new Set([...Object.keys(outcomes), ...fallbacks.keys()].filter(mayFallBack))) {
    const current = fallbacks.get(role);
    if (current) {
      // Keep the fallback live while the probe runs: concurrent calls must not hit the model that is being refused.
      if (current.probing || now < current.nextProbe) continue;
      current.probing = true;
      try { await deps.probe(role); fallbacks.delete(role); logger.info({ event: 'self_heal_role_restored', role }, 'Original model works again'); }
      catch { fallbacks.set(role, { ...current, probing: false, nextProbe: now + PROBE_EVERY_MS }); }
      continue;
    }
    const reason = refusedRole(outcomes[role] ?? [], now);
    if (!reason) continue;
    fallbacks.set(role, { since: now, reason, nextProbe: now + PROBE_EVERY_MS });
    logger.warn({ event: 'self_heal_role_fallback', role, reason: reason.slice(0, 200) }, 'Role keeps being refused; using the chat model for it');
  }
  // Credits: any role's latest failure says the balance is empty, and nothing has succeeded since.
  const latest = Object.values(outcomes).map(list => list.at(-1)).filter((o): o is Outcome => Boolean(o && now - o.at < WINDOW_MS));
  const short = latest.some(o => !o.ok && outOfCreditsText(o.detail)) && !latest.some(o => o.ok);
  if (short && creditsShortSince === undefined) { creditsShortSince = now; logger.warn({ event: 'self_heal_out_of_credits' }, 'Model provider is out of credits'); }
  if (!short && creditsShortSince !== undefined && latest.some(o => o.ok)) creditsShortSince = undefined;
  // Alert only while a credit failure is still current evidence: once things go idle, the last-known status stays but
  // the daily notice stops instead of repeating an outage nobody has seen for a day.
  if (short && creditsShortSince !== undefined) await tellOnce(deps, 'credits', "heads up: my model provider is out of credits, so my background work and checks are failing. top up your provider credits and i'll pick back up on my own.", now);
}

export function startSelfHealing(deps: HealingDeps, everyMs = 5 * 60000): { tick: () => Promise<void>; stop: () => void } {
  let running = false;
  const tick = async () => { if (running) return; running = true; try { await healOnce(deps); } catch (error) { logger.warn({ event: 'self_heal_failed', err: String((error as Error)?.message ?? error).slice(0, 200) }, 'Self-healing pass failed'); } finally { running = false; } };
  const timer = setInterval(() => void tick(), everyMs); timer.unref();
  return { tick, stop: () => clearInterval(timer) };
}

/** What is degraded right now and what she did about it, for self_status. */
export function healingState(now = Date.now()) {
  return {
    fallbacks: [...fallbacks].map(([role, f]) => ({ role, usingChatModelSinceMinutes: Math.round((now - f.since) / 60000), reason: f.reason.slice(0, 160) })),
    webSearch: searchPaused(now) ? `paused after repeated failures, retrying in ${Math.ceil((searchPausedUntil - now) / 60000)} min` : 'normal',
    providerCredits: creditsShortSince === undefined ? 'ok' : `empty since ${Math.round((now - creditsShortSince) / 60000)} min ago`,
  };
}

/** Test seam. */
export function resetHealing(): void { fallbacks.clear(); told.clear(); searchPausedUntil = 0; searchFailures = []; creditsShortSince = undefined; }
