import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { preventCredentialStorage } from './credentials.js';
import { MIN_INTERVAL_MINUTES, nextRun, parseAt, type Routine } from './routines.js';

export class CronError extends Error {
  constructor(readonly status: 400 | 404, message: string) { super(message); }
}

export interface CronJob {
  id: string;
  label: string;
  every: 'once' | 'daily' | 'weekly' | 'interval';
  at?: string;
  weekday?: number;
  minutes?: number;
  tz: string;
  transport: string;
  text: string;
  due: number;
  paused: boolean;
  createdAt: number;
  lastRunAt?: number;
}
export interface CronRun { at: number; via: 'manual' | 'schedule'; ok: boolean; error?: string }
interface State { jobs: CronJob[]; runs: Record<string, CronRun[]> }

const MAX_JOBS = 50;
const MAX_RUNS = 50;
const TRANSPORTS = ['web', 'telegram', 'discord', 'whatsapp'];

/** Persistent dashboard scheduler (DATA_DIR/cron-jobs.json, 0600, atomic writes). */
export class CronStore {
  private readonly file: string;
  constructor(private readonly dataDir: string, private readonly now: () => number = Date.now) {
    this.file = join(dataDir, 'cron-jobs.json');
  }
  private read(): State {
    if (!existsSync(this.file)) return { jobs: [], runs: {} };
    try {
      const s = JSON.parse(readFileSync(this.file, 'utf-8')) as State;
      return { jobs: Array.isArray(s.jobs) ? s.jobs : [], runs: s.runs && typeof s.runs === 'object' ? s.runs : {} };
    } catch { return { jobs: [], runs: {} }; }
  }
  private write(s: State): void {
    mkdirSync(this.dataDir, { recursive: true, mode: 0o700 });
    const tmp = `${this.file}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify(s), { mode: 0o600 });
    chmodSync(tmp, 0o600);
    renameSync(tmp, this.file);
  }
  targets(): string[] { return TRANSPORTS; }
  list(): CronJob[] { return this.read().jobs; }
  get(id: string): CronJob | undefined { return this.read().jobs.find(j => j.id === id); }
  runs(id: string): CronRun[] {
    const s = this.read();
    if (!s.jobs.some(j => j.id === id)) throw new CronError(404, 'Job not found');
    return s.runs[id] ?? [];
  }
  create(input: Record<string, any>): CronJob {
    const text = typeof input.text === 'string' ? input.text.trim() : '';
    if (!text) throw new CronError(400, 'text is required');
    if (text.length > 1200) throw new CronError(400, 'text too long');
    try { preventCredentialStorage(text); } catch { throw new CronError(400, 'Credentials cannot be stored in a job'); }
    const transport = typeof input.transport === 'string' ? input.transport : 'web';
    if (!TRANSPORTS.includes(transport)) throw new CronError(400, 'unknown transport');
    const label = (typeof input.label === 'string' ? input.label : text).replace(/\s+/g, ' ').trim().slice(0, 80);
    const tz = typeof input.tz === 'string' && input.tz ? input.tz : 'UTC';
    try { new Intl.DateTimeFormat('en-US', { timeZone: tz }); } catch { throw new CronError(400, 'invalid timezone'); }
    const now = this.now();
    const every = input.every === undefined ? 'once' : input.every;
    if (!['once', 'daily', 'weekly', 'interval'].includes(every)) throw new CronError(400, 'invalid every');
    const job: CronJob = { id: randomUUID().slice(0, 8), label, every, tz, transport, text, due: 0, paused: false, createdAt: now };
    if (every === 'once') {
      const due = Number(input.due);
      if (!Number.isSafeInteger(due) || due < now + 1000 || due > now + 366 * 86400000) throw new CronError(400, 'due must be within the next year');
      job.due = due;
    } else {
      if (every === 'interval') {
        const minutes = Number(input.minutes);
        if (!Number.isFinite(minutes) || minutes < MIN_INTERVAL_MINUTES || minutes > 525600) throw new CronError(400, `interval must be at least ${MIN_INTERVAL_MINUTES} minutes`);
        job.minutes = Math.floor(minutes);
      } else {
        if (typeof input.at !== 'string' || !parseAt(input.at)) throw new CronError(400, 'at must look like 09:00');
        job.at = input.at;
        if (every === 'weekly') {
          const weekday = Number(input.weekday);
          if (!Number.isInteger(weekday) || weekday < 0 || weekday > 6) throw new CronError(400, 'weekday must be 0-6');
          job.weekday = weekday;
        }
      }
      job.due = this.next(job, now);
    }
    const s = this.read();
    if (s.jobs.length >= MAX_JOBS) throw new CronError(400, `at most ${MAX_JOBS} jobs`);
    s.jobs.push(job);
    this.write(s);
    return job;
  }
  private next(job: CronJob, after: number): number {
    const r: Routine = { key: job.id, label: job.label, every: job.every as Routine['every'], tz: job.tz, quiet: false, once: false,
      ...(job.at ? { at: job.at } : {}), ...(job.weekday !== undefined ? { weekday: job.weekday } : {}), ...(job.minutes ? { minutes: job.minutes } : {}) };
    return nextRun(r, after);
  }
  private mutate<T>(id: string, fn: (job: CronJob, s: State) => T): T {
    const s = this.read();
    const job = s.jobs.find(j => j.id === id);
    if (!job) throw new CronError(404, 'Job not found');
    const out = fn(job, s);
    this.write(s);
    return out;
  }
  pause(id: string): CronJob { return this.mutate(id, j => { j.paused = true; return j; }); }
  resume(id: string): CronJob { return this.mutate(id, (j) => { j.paused = false; if (j.every !== 'once') j.due = this.next(j, this.now()); return j; }); }
  delete(id: string): void {
    const s = this.read();
    if (!s.jobs.some(j => j.id === id)) throw new CronError(404, 'Job not found');
    s.jobs = s.jobs.filter(j => j.id !== id);
    delete s.runs[id];
    this.write(s);
  }
  /** Record a run (manual trigger or schedule) and advance the next due time. */
  record(id: string, via: CronRun['via'], ok = true, error?: string): CronRun {
    return this.mutate(id, (j, s) => {
      const run: CronRun = { at: this.now(), via, ok, ...(error ? { error } : {}) };
      s.runs[id] = [run, ...(s.runs[id] ?? [])].slice(0, MAX_RUNS);
      j.lastRunAt = run.at;
      if (via === 'schedule') {
        if (j.every === 'once') j.paused = true; else j.due = this.next(j, run.at);
      }
      return run;
    });
  }
  /** Jobs whose due time has passed and are not paused. */
  dueJobs(): CronJob[] {
    const now = this.now();
    return this.read().jobs.filter(j => !j.paused && j.due <= now);
  }
}
