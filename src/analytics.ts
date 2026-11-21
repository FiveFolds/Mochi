import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { randomBytes } from 'node:crypto';

/** One aggregated usage event (a turn or a batch of turns) persisted in DATA_DIR/analytics.json. */
export interface AnalyticsEvent {
  /** UTC day, YYYY-MM-DD. */
  date: string;
  model: string;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens?: number;
  costUsd?: number;
  turns?: number;
  /** Total latency in ms across `turns` (or a single turn's latency). */
  latencyMs?: number;
  /** Optional activity bucket (e.g. 'chat', 'cron', 'webhook'). */
  activity?: string;
}

export interface UsageTotals {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  totalTokens: number;
  /** cacheRead / (input + cacheRead), 0 when there is no input. */
  cacheHitRate: number;
  costUsd: number;
  turns: number;
  avgLatencyMs: number;
}

export interface DailyUsage extends UsageTotals { date: string }
export interface ModelUsage extends UsageTotals { model: string; share: number }

const MAX_EVENTS = 50_000;
const DAY_MS = 86_400_000;
const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : 0);
const isDay = (v: unknown): v is string => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v);

function emptyTotals(): UsageTotals & { latencySum: number } {
  return { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, totalTokens: 0, cacheHitRate: 0, costUsd: 0, turns: 0, avgLatencyMs: 0, latencySum: 0 };
}

function add(t: ReturnType<typeof emptyTotals>, e: AnalyticsEvent): void {
  t.inputTokens += num(e.inputTokens);
  t.outputTokens += num(e.outputTokens);
  t.cacheReadTokens += num(e.cacheReadTokens);
  t.cacheWriteTokens += num(e.cacheWriteTokens);
  t.costUsd += num(e.costUsd);
  t.turns += e.turns === undefined ? 1 : num(e.turns);
  t.latencySum += num(e.latencyMs);
}

function finish(t: ReturnType<typeof emptyTotals>): UsageTotals {
  const { latencySum, ...rest } = t;
  const denom = rest.inputTokens + rest.cacheReadTokens;
  return {
    ...rest,
    totalTokens: rest.inputTokens + rest.outputTokens + rest.cacheReadTokens + rest.cacheWriteTokens,
    cacheHitRate: denom > 0 ? rest.cacheReadTokens / denom : 0,
    costUsd: Math.round(rest.costUsd * 1e6) / 1e6,
    avgLatencyMs: rest.turns > 0 ? Math.round(latencySum / rest.turns) : 0,
  };
}

/** Token / cache / latency / cost / activity aggregator persisted under dataDir. */
export class Analytics {
  readonly path: string;
  constructor(dataDir: string) {
    this.path = join(dataDir, 'analytics.json');
  }

  events(): AnalyticsEvent[] {
    try {
      if (!existsSync(this.path)) return [];
      const parsed = JSON.parse(readFileSync(this.path, 'utf-8'));
      const list = Array.isArray(parsed) ? parsed : parsed?.events;
      if (!Array.isArray(list)) return [];
      return list.filter((e: any) => e && typeof e === 'object' && isDay(e.date)).map((e: any) => ({
        ...e,
        model: typeof e.model === 'string' && e.model ? e.model.slice(0, 120) : 'unknown',
      }));
    } catch {
      return [];
    }
  }

  record(event: Partial<AnalyticsEvent> & { model: string }): void {
    const list = this.events();
    list.push({
      date: isDay(event.date) ? event.date : new Date().toISOString().slice(0, 10),
      model: event.model,
      inputTokens: num(event.inputTokens),
      outputTokens: num(event.outputTokens),
      cacheReadTokens: num(event.cacheReadTokens),
      ...(event.cacheWriteTokens !== undefined ? { cacheWriteTokens: num(event.cacheWriteTokens) } : {}),
      ...(event.costUsd !== undefined ? { costUsd: num(event.costUsd) } : {}),
      turns: event.turns === undefined ? 1 : num(event.turns),
      ...(event.latencyMs !== undefined ? { latencyMs: num(event.latencyMs) } : {}),
      ...(event.activity ? { activity: event.activity } : {}),
    });
    const kept = list.slice(-MAX_EVENTS);
    mkdirSync(dirname(this.path), { recursive: true, mode: 0o700 });
    const tmp = `${this.path}.${randomBytes(4).toString('hex')}.tmp`;
    writeFileSync(tmp, JSON.stringify({ events: kept }), { mode: 0o600 });
    renameSync(tmp, this.path);
    try { chmodSync(this.path, 0o600); } catch { /* ignore */ }
  }

  private window(days: number, now: number): { dates: string[]; events: AnalyticsEvent[] } {
    const dates: string[] = [];
    for (let i = days - 1; i >= 0; i--) dates.push(new Date(now - i * DAY_MS).toISOString().slice(0, 10));
    const set = new Set(dates);
    return { dates, events: this.events().filter(e => set.has(e.date)) };
  }

  usage(days: number, now = Date.now()): { days: number; summary: UsageTotals; daily: DailyUsage[]; activity: Record<string, number> } {
    const { dates, events } = this.window(days, now);
    const total = emptyTotals();
    const byDay = new Map<string, ReturnType<typeof emptyTotals>>(dates.map(d => [d, emptyTotals()]));
    const activity: Record<string, number> = {};
    for (const e of events) {
      add(total, e);
      add(byDay.get(e.date)!, e);
      if (e.activity) activity[e.activity] = (activity[e.activity] ?? 0) + (e.turns === undefined ? 1 : num(e.turns));
    }
    return { days, summary: finish(total), daily: dates.map(date => ({ date, ...finish(byDay.get(date)!) })), activity };
  }

  models(days: number, now = Date.now()): { days: number; models: ModelUsage[] } {
    const { events } = this.window(days, now);
    const by = new Map<string, ReturnType<typeof emptyTotals>>();
    for (const e of events) {
      let t = by.get(e.model);
      if (!t) by.set(e.model, (t = emptyTotals()));
      add(t, e);
    }
    const rows = [...by.entries()].map(([model, t]) => ({ model, ...finish(t) }));
    const all = rows.reduce((s, r) => s + r.totalTokens, 0);
    return {
      days,
      models: rows
        .map(r => ({ ...r, share: all > 0 ? r.totalTokens / all : 0 }))
        .sort((a, b) => b.totalTokens - a.totalTokens || a.model.localeCompare(b.model)),
    };
  }
}
