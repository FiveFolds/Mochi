import { logger, errorType } from './logger.js';

/**
 * How far into the future a just-received message may be dated before it is dropped. Live messages are never really from
 * the future; they only look it when this machine's clock is behind. After the Mac slept, the OrbStack VM's clock was
 * 16 minutes behind, every message looked future-dated, and she silently ignored all of them for 50 minutes (Nov 14).
 * Old messages (replays) are still refused by each transport's age limit.
 */
export const FUTURE_SKEW_MS = 6 * 3600000;

/** This clock minus real time, from a server's Date header (seconds precision), or undefined when unreachable. */
export async function measureSkew(url: string, fetcher: typeof fetch = fetch): Promise<number | undefined> {
  try {
    const before = Date.now();
    const response = await fetcher(url, { method: 'HEAD', signal: AbortSignal.timeout(10000) });
    const server = Date.parse(response.headers.get('date') ?? '');
    if (!Number.isFinite(server)) return undefined;
    return Math.round((before + Date.now()) / 2) - server;
  } catch (error) { logger.debug?.({ err: errorType(error) }, 'Clock check unavailable'); return undefined; }
}

/** Every ten minutes: say in the log when this clock is more than a minute off, and when it is right again. */
export function startClockSkewWatch(url: string, everyMs = 600000, fetcher: typeof fetch = fetch): () => void {
  let off = false;
  const check = async () => {
    const skew = await measureSkew(url, fetcher);
    if (skew === undefined) return;
    if (Math.abs(skew) > 60000) { logger.warn({ event: 'clock_skew', skewSeconds: Math.round(skew / 1000) }, 'This machine\'s clock is off; message age checks may drop live messages'); off = true; }
    else if (off) { logger.info({ event: 'clock_skew_cleared', skewSeconds: Math.round(skew / 1000) }, 'Clock is right again'); off = false; }
  };
  void check();
  const timer = setInterval(() => void check(), everyMs); timer.unref();
  return () => clearInterval(timer);
}
