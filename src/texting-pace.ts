// Human-like reading and typing pacing for casual group chat replies. Measured across her Discord groups (Nov 20):
// humans reply in a median of 9.9s (50% <= 10s), while she replied in 4.8s (89% <= 10s) with no typing indicator.
// Only casual group bubbles use this; DMs, owner tasks, progress updates and answers stay immediate.

export interface CasualDelay {
  readMs: number;
  typeMs: number;
}

const LABELS = /^(?:\s*\[[^\]\n]{0,80}\]\s*)+/;

/**
 * How long a person would spend reading their message and thumb-typing this reply, minus time already spent
 * generating it. Bounded so casual banter feels natural (~7-12s total) without ever feeling laggy.
 */
export function casualGroupDelay(
  incomingText: string,
  replyText: string,
  elapsedMs: number,
  jitterRoll = Math.random(),
  beatRoll = Math.random(),
): CasualDelay {
  const incomingWords = incomingText.replace(LABELS, '').trim().split(/\s+/).filter(Boolean).length;
  const replyChars = replyText.trim().length;
  const jitter = 0.75 + jitterRoll * 0.6; // 0.75x .. 1.35x
  // ~10% of casual replies have a brief "glanced away" beat before typing.
  const extraBeat = beatRoll < 0.1 ? Math.round(2500 + (beatRoll / 0.1) * 3500) : 0;
  const rawRead = Math.round((500 + Math.min(2500, incomingWords * 120)) * jitter) + extraBeat;
  const rawType = Math.round((650 + Math.min(4200, replyChars * 48)) * jitter);
  const spent = Math.max(0, Number.isFinite(elapsedMs) ? elapsedMs : 0);
  // Model generation time overlaps with "reading", not typing: people still show a short typing beat before sending.
  const readMs = Math.min(7000, Math.max(0, rawRead - spent));
  const typeMs = Math.min(5000, Math.max(450, rawType - Math.max(0, spent - rawRead) * 0.5));
  return { readMs: Math.round(readMs), typeMs: Math.round(typeMs) };
}

/** Sleep that resolves early on abort or when the turn is superseded, never leaking timers. */
export function abortablePause(ms: number, current: () => boolean, signal?: AbortSignal): Promise<boolean> {
  if (ms <= 0) return Promise.resolve(current() && !signal?.aborted);
  if (!current() || signal?.aborted) return Promise.resolve(false);
  return new Promise(resolve => {
    const finish = (ok: boolean) => {
      clearTimeout(timer);
      clearInterval(poll);
      signal?.removeEventListener('abort', onAbort);
      resolve(ok);
    };
    const onAbort = () => finish(false);
    signal?.addEventListener('abort', onAbort, { once: true });
    // Poll `current()` lightly so a superseding message cancels the wait promptly without waiting out the timer.
    const poll = setInterval(() => { if (!current()) finish(false); }, 150);
    poll.unref?.();
    const timer = setTimeout(() => finish(current() && !signal?.aborted), ms);
    timer.unref?.();
  });
}
