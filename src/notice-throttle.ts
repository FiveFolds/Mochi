/**
 * One failure notice per chat until something succeeds again.
 *
 * A broken provider or a dead connector can fail many turns in a row; each retry would otherwise
 * deliver its own "it broke" bubble. The first failure is reported, repeats are suppressed, and a
 * successful turn or job clears the record so a later failure speaks again.
 */
const NOTICE_WINDOW_MS = 15 * 60_000;
const lastFailure = new Map<string, number>();

/** True when this failure should be delivered for `key` (transport:chatId). */
export function failureNoticeAllowed(key: string, now = Date.now()): boolean {
  const at = lastFailure.get(key);
  if (at !== undefined && now - at < NOTICE_WINDOW_MS) return false;
  lastFailure.set(key, now);
  while (lastFailure.size > 256) lastFailure.delete(lastFailure.keys().next().value!);
  return true;
}

/** A success re-arms the notice: the next failure is worth reporting. */
export function failureNoticeCleared(key: string): void {
  lastFailure.delete(key);
}

/** Test seam. */
export function resetFailureNotices(): void {
  lastFailure.clear();
}
