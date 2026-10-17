/** Safe fixed notice text. After a worker handoff a retry would duplicate the task, so never invite one. */
export function failureNotice(kind: 'timeout' | 'failure', handedOff: boolean): string {
  if (handedOff) return "i started that in the background, but my reply failed. it'll message you here when it's done.";
  return kind === 'timeout' ? 'that timed out before i could reply. could you try again?' : 'something broke on my end before i could reply. could you try again?';
}

/** Never repeat uncertain delivery, replay work or let a cancelled tool deliver late. */
export function replyFailureGate(current: () => boolean) {
  let attempted = false;
  let open = true;
  return {
    current() { return open && current(); },
    close() { open = false; },
    deliveryStarted() {
      if (!open || !current()) throw new Error('Turn unavailable before delivery');
      attempted = true;
    },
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
