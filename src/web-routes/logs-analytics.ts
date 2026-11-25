import { existsSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import type { RouteContext, RouteHandler } from './types.js';
import { HttpError } from './types.js';
import { redactCredentials } from '../credentials.js';

const MAX_LOG_BYTES = 2 * 1024 * 1024;
const LEVELS: Record<string, number> = { trace: 10, debug: 20, info: 30, warn: 40, error: 50, fatal: 60 };

export function scrub(text: string): string {
  return redactCredentials(text)
    .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/g, 'Bearer [credential redacted]')
    .replace(/\bsk-[A-Za-z0-9_-]{8,}/g, '[credential redacted]');
}

function tail(file: string): string[] {
  if (!existsSync(file)) return [];
  const size = statSync(file).size;
  let raw = readFileSync(file, 'utf-8');
  if (size > MAX_LOG_BYTES) raw = raw.slice(raw.length - MAX_LOG_BYTES);
  return raw.split('\n').filter(Boolean);
}

function parseLine(line: string, source: string): { level: number; time: number | null; msg: string; source: string } {
  try {
    const o = JSON.parse(line) as Record<string, unknown>;
    const level = typeof o.level === 'number' ? o.level : LEVELS[String(o.level)] ?? 30;
    const time = typeof o.time === 'number' ? o.time : typeof o.ts === 'string' ? Date.parse(o.ts) || null : null;
    const msg = typeof o.msg === 'string' ? o.msg : line;
    return { level, time, msg: scrub(source === 'audit' ? `${o.action ?? ''} ${o.key ?? ''} ${o.event ?? ''}`.trim() || msg : msg), source };
  } catch {
    return { level: 30, time: null, msg: scrub(line), source };
  }
}

interface UsageEvent { date: string; model?: string; inputTokens?: number; outputTokens?: number; cacheReadTokens?: number; costUsd?: number; turns?: number }
function readEvents(dataDir: string): UsageEvent[] {
  const f = join(dataDir, 'analytics.json');
  if (!existsSync(f)) return [];
  try {
    const j = JSON.parse(readFileSync(f, 'utf-8'));
    return Array.isArray(j?.events) ? j.events.filter((e: any) => e && typeof e.date === 'string') : [];
  } catch { return []; }
}
const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
function parseDays(ctx: RouteContext, def: number): number {
  const raw = ctx.url.searchParams.get('days');
  if (raw === null) return def;
  if (!/^\d+$/.test(raw)) throw new HttpError(400, 'days must be an integer');
  const d = Number(raw);
  if (d < 1 || d > 365) throw new HttpError(400, 'days must be 1-365');
  return d;
}
function windowed(dataDir: string, days: number): UsageEvent[] {
  const cutoff = new Date(Date.now() - (days - 1) * 86400000).toISOString().slice(0, 10);
  return readEvents(dataDir).filter(e => e.date >= cutoff);
}

export const routes: RouteHandler = async (ctx: RouteContext) => {
  const { path, method, deps, reply } = ctx;
  if (method !== 'GET') return false;
  if (path === '/api/logs') {
    const source = ctx.url.searchParams.get('source') ?? 'all';
    if (!['events', 'audit', 'all'].includes(source)) throw new HttpError(400, 'invalid source');
    const limitRaw = ctx.url.searchParams.get('limit');
    let limit = 100;
    if (limitRaw !== null) {
      if (!/^\d+$/.test(limitRaw) || Number(limitRaw) < 1 || Number(limitRaw) > 1000) throw new HttpError(400, 'limit must be 1-1000');
      limit = Number(limitRaw);
    }
    const levelRaw = ctx.url.searchParams.get('level');
    if (levelRaw && !(levelRaw in LEVELS)) throw new HttpError(400, 'invalid level');
    const min = levelRaw ? LEVELS[levelRaw]! : 0;
    const q = (ctx.url.searchParams.get('q') ?? '').toLowerCase();
    let lines = [] as ReturnType<typeof parseLine>[];
    if (source !== 'audit') lines.push(...tail(join(deps.dataDir, 'logs', 'events.log')).map(l => parseLine(l, 'events')));
    if (source !== 'events') lines.push(...tail(deps.env.auditLogPath).map(l => parseLine(l, 'audit')));
    lines = lines.filter(l => l.level >= min && (!q || l.msg.toLowerCase().includes(q)));
    lines.sort((a, b) => (a.time ?? 0) - (b.time ?? 0));
    reply(200, { source, total: lines.length, lines: lines.slice(-limit) });
    return true;
  }
  if (path === '/api/analytics/usage') {
    const days = parseDays(ctx, 7);
    const ev = windowed(deps.dataDir, days);
    const byDay = new Map<string, { date: string; inputTokens: number; outputTokens: number; cacheReadTokens: number; costUsd: number; turns: number }>();
    const sum = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, costUsd: 0, turns: 0 };
    for (const e of ev) {
      const d = byDay.get(e.date) ?? { date: e.date, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, costUsd: 0, turns: 0 };
      for (const k of Object.keys(sum) as (keyof typeof sum)[]) { d[k] += num(e[k]); sum[k] += num(e[k]); }
      byDay.set(e.date, d);
    }
    const denom = sum.inputTokens + sum.cacheReadTokens;
    reply(200, { days, summary: { ...sum, cacheHitRate: denom ? sum.cacheReadTokens / denom : 0 }, daily: [...byDay.values()].sort((a, b) => a.date.localeCompare(b.date)) });
    return true;
  }
  if (path === '/api/analytics/models') {
    const days = parseDays(ctx, 30);
    const byModel = new Map<string, { model: string; inputTokens: number; outputTokens: number; cacheReadTokens: number; costUsd: number; turns: number }>();
    for (const e of windowed(deps.dataDir, days)) {
      const name = e.model || 'unknown';
      const m = byModel.get(name) ?? { model: name, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, costUsd: 0, turns: 0 };
      m.inputTokens += num(e.inputTokens); m.outputTokens += num(e.outputTokens); m.cacheReadTokens += num(e.cacheReadTokens); m.costUsd += num(e.costUsd); m.turns += num(e.turns);
      byModel.set(name, m);
    }
    reply(200, { days, models: [...byModel.values()].sort((a, b) => b.turns - a.turns) });
    return true;
  }
  return false;
};
