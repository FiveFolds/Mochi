/** Safe fixed notice text. After a worker handoff a retry would duplicate the task, so never invite one. */
/** The model provider refused for billing (out of credits or balance): the one failure the owner can fix, so say so. */
export function outOfCredits(error: unknown): boolean {
  const parts: string[] = [];
  for (let e: unknown = error, depth = 0; e && depth < 4; depth++) {
    const x = e as { message?: unknown; responseBody?: unknown; lastError?: unknown; errors?: unknown[]; cause?: unknown };
    if (typeof x.message === 'string') parts.push(x.message);
    if (typeof x.responseBody === 'string') parts.push(x.responseBody);
    if (Array.isArray(x.errors)) for (const inner of x.errors.slice(-2)) { const m = (inner as { message?: unknown; responseBody?: unknown }); if (typeof m?.message === 'string') parts.push(m.message); if (typeof m?.responseBody === 'string') parts.push(m.responseBody); }
    e = x.lastError ?? x.cause;
  }
  return /insufficient (?:credits?|balance|funds)|purchase more credits|out of credits|credit balance is too low|quota (?:exceeded|exhausted)/i.test(parts.join(' '));
}
export const CREDITS_NOTICE = "my model provider is out of credits, so i can't think right now. top up your provider balance and i'm back.";
export function failureNotice(kind: 'timeout' | 'failure', handedOff: boolean, credits = false): string {
  if (credits) return handedOff ? "i started that, but my model provider just ran out of credits, so the worker can't run. top up your provider balance and tell me to continue." : CREDITS_NOTICE;
  if (handedOff) return "i started that in the background, but my reply failed. it'll message you here when it's done.";
  return kind === 'timeout' ? 'that timed out before i could reply. could you try again?' : 'something broke on my end before i could reply. could you try again?';
}

/** Never repeat uncertain delivery, replay work or let a cancelled tool deliver late. */
export function replyFailureGate(current: () => boolean) {
  let attempted = false;
  let open = true;
  // Deliveries started, refused outright by the platform, and whether any was confirmed. Only when every attempt was
  // refused and none confirmed is the turn still undelivered for certain, so a notice cannot duplicate anything.
  let started = 0, refused = 0, confirmed = false;
  return {
    current() { return open && current(); },
    close() { open = false; },
    deliveryStarted() {
      if (!open || !current()) throw new Error('Turn unavailable before delivery');
      attempted = true; started++;
    },
    deliveryRefused() { refused++; if (!confirmed && refused >= started) attempted = false; },
    deliveryConfirmed() { confirmed = true; attempted = true; },
    noticeStarted() {
      if (attempted || !current()) throw new Error('Failure notice unavailable');
      attempted = true;
    },
    shouldNotify(error: unknown) {
      if (attempted || !current()) return false;
      return error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError');
    },
    /** A current turn that delivered nothing is never left silent. Error bodies are never shown. */
    noticeKind(error: unknown): 'timeout' | 'failure' | undefined {
      if (attempted || !current()) return undefined;
      return this.shouldNotify(error) ? 'timeout' : 'failure';
    },
  };
}
