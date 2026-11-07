import { closeSync, openSync, readSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { config } from './config.js';
import { usageToday } from './model-usage.js';
import { healingState } from './self-healing.js';

// Her own live state in one read: what she is doing, what is scheduled, what is connected, what is failing, what it
// costs and what she has done about it. Read-only; she answers from it in her own voice when the owner asks.

/** Warnings and errors in the persistent event log over the last day, grouped by kind, with the latest detail. */
export function recentProblems(path = join(config.dataDir, 'logs', 'events.log'), now = Date.now(), maxBytes = 2 * 1024 * 1024): { kind: string; count: number; lastMinutesAgo: number; lastDetail?: string }[] {
  let text = '';
  try {
    const size = statSync(path).size, start = Math.max(0, size - maxBytes), fd = openSync(path, 'r');
    try { const buffer = Buffer.alloc(size - start); readSync(fd, buffer, 0, buffer.length, start); text = buffer.toString('utf8'); } finally { closeSync(fd); }
  } catch { return []; }
  const kinds = new Map<string, { count: number; last: number; detail?: string }>();
  for (const line of text.split('\n')) {
    if (!line.includes('"level":4') && !line.includes('"level":5')) continue;
    let entry: { level?: number; time?: number; event?: string; msg?: string; detail?: string; err?: string; status?: number };
    try { entry = JSON.parse(line); } catch { continue; }
    if ((entry.level ?? 0) < 40 || !entry.time || now - entry.time > 86400000) continue;
    const kind = entry.event ?? entry.msg ?? 'unknown', k = kinds.get(kind) ?? { count: 0, last: 0 };
    k.count++;
    if (entry.time >= k.last) { k.last = entry.time; k.detail = entry.detail ?? (entry.status ? `HTTP ${entry.status}` : entry.err); }
    kinds.set(kind, k);
  }
  return [...kinds].sort((a, b) => b[1].count - a[1].count).slice(0, 12).map(([kind, k]) => ({ kind, count: k.count, lastMinutesAgo: Math.round((now - k.last) / 60000), ...(k.detail ? { lastDetail: k.detail.slice(0, 200) } : {}) }));
}

/** Today's model use per role, with how much of the input the provider served from cache. */
export function usageSummary() {
  const roles = Object.entries(usageToday()).map(([key, t]) => ({ role: key, calls: t.calls, inputTokens: t.input, cachedPercent: t.input ? Math.round(100 * t.cached / t.input) : 0, outputTokens: t.output, reasoningTokens: t.reasoning, failed: t.failed, cutOff: t.cutOff }));
  const total = roles.reduce((sum, r) => ({ calls: sum.calls + r.calls, input: sum.input + r.inputTokens, cached: sum.cached + Math.round(r.inputTokens * r.cachedPercent / 100), output: sum.output + r.outputTokens }), { calls: 0, input: 0, cached: 0, output: 0 });
  return { sinceProcessStartToday: true, total: { ...total, cachedPercent: total.input ? Math.round(100 * total.cached / total.input) : 0 }, byRole: roles.sort((a, b) => b.inputTokens - a.inputTokens) };
}

export function modelsInUse() {
  return {
    chat: config.model, deepWorker: config.workerModel, quickWorker: config.workerQuickModel || config.workerModel,
    supervisor: config.workerSupervisorModel || config.workerModel, summary: config.summaryModel, review: config.reviewModel, learning: config.learningModel,
    claimCheck: config.claimCheck.model || config.reviewModel, ownerProfile: config.profile.model || config.reviewModel,
  };
}

export function selfHealth(now = Date.now()) {
  return { uptimeMinutes: Math.round(process.uptime() / 60), problemsLast24h: recentProblems(undefined, now), healing: healingState(now) };
}
