import type { ToolSet } from 'ai';

// How she actually says it: "ok opening it on your computer", "one sec while i read it", "fine trying the host directly". Each
// went out with nothing done after it (Nov 19), then "still going" three times while nothing ran on the computer.
const SAID_ON_IT = /^(?:ok(?:ay)?|fine|sure|bet|alr|alright|yeah|yep|k)?[\s,.!]*(?:on it|one sec|1 sec|gimme a sec|give me a sec|hold on|lemme (?:check|look|see|open|grab|try|pull|get|find|read)|opening|checking|downloading|fetching|searching|looking (?:into|at it|now)|trying (?:it|again|now|the|that)|(?:getting|grabbing|pulling|sending|running|reading) (?:it|that|the|them|up))\b/i;
/** "still going", "it's loading", "almost done": a status that says nothing about what is happening. */
export const stillGoing = (text: string) => STILL_GOING.test(text.trim());
const STILL_GOING = /^(?:ok(?:ay)?|yeah|yep)?[\s,.!]*(?:still (?:going|on it|working|loading)|it'?s (?:still going|loading)|almost (?:done|there)|nearly (?:done|there)|working on it)\b/i;

/**
 * A delivered progress promise is not a completed answer. No task inference or dispatch. `canWork`: the short ways of
 * saying "on it" count as a promise only when she has tools to keep it; `running`: "still going" counts only when no
 * worker is actually running.
 */
export function turnWork(canWork = false, running = false) {
  let pending = false;
  let attempted = false;
  let delegated = false;
  const progressText = (text: string) => /\b(?:i['’]ll|i will|let me|going to)\s+(?:check|open|look|search|fetch|inspect|run|test|build|fix|install|start|work)\b/i.test(text)
    || (canWork && text.split(/\s+/).length <= 10 && (SAID_ON_IT.test(text.trim()) || (!running && STILL_GOING.test(text.trim()))));
  return {
    get pending() { return pending; },
    get needsWork() { return pending && !attempted; },
    progress() { pending = true; attempted = false; },
    /** A started worker owns the task; a following "on it" note is the handoff, not a new promise. */
    handedOff() { delegated = true; pending = false; },
    sent(text: string, purpose?: string) {
      if (delegated) return;
      if (purpose === 'progress' || (!attempted && progressText(text))) { pending = true; attempted = false; }
      else if (pending && attempted) pending = false;
    },
    attempted() { if (pending) attempted = true; },
    canEnd() { return !pending; },
    guard<T extends ToolSet>(tools: T): T {
      return Object.fromEntries(Object.entries(tools).map(([name, entry]) => [name, entry.execute ? {
        ...entry, execute: async (...args: Parameters<NonNullable<typeof entry.execute>>) => {
          try { return await entry.execute!(...args); }
          finally { if (pending) attempted = true; }
        },
      } : entry])) as T;
    },
  };
}
