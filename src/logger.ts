import {ProviderConfigError} from './provider-settings.js';
import { pino } from 'pino';
import { appendFileSync, existsSync, mkdirSync, renameSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { config } from './config.js';
import { redactStoredCredentials } from './credentials.js';
const scrubText = (text: string): string => redactStoredCredentials(text).replace(/\b[a-f0-9]{64}\b/gi, '[capability redacted]');
const scrub = (value: unknown): unknown => {
  if (typeof value === 'string') return scrubText(value);
  if (Array.isArray(value)) return value.map(scrub);
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, scrub(item)]));
  return value;
};
/** Events worth keeping across deploys (a new container starts a new stdout log). */
const kept = /"level":(?:[4-6]\d)|"latency":|"event":"(?:worker_(?:started|finished|failed|tool_error)|owner_[a-z_]+|local_device_(?:connected|disconnected)|model_text_only|screenshot_sent|turn_queued_behind_hold|routine_[a-z_]+|supervisor_[a-z_]+|self_[a-z_]+|whatsapp_[a-z_]+|agent_session_[a-z_]+|web_search_failed|model_usage|reply_output_limit|prompt_shape|video_grounding_[a-z_]+)"/;
/**
 * Copies warnings, errors, latency and key events (already scrubbed) to DATA_DIR/logs/events.log,
 * rotating at 5 MB and keeping three old files, so a deploy does not erase what went wrong.
 */
export function eventFile(dir: string, maxBytes = 5 * 1024 * 1024, keep = 3): { write(line: string): void } {
  let size = -1;
  const path = join(dir, 'events.log');
  return {
    write(line: string) {
      if (!kept.test(line)) return;
      try {
        if (size < 0) { mkdirSync(dir, { recursive: true, mode: 0o700 }); size = existsSync(path) ? statSync(path).size : 0; }
        if (size + line.length > maxBytes) {
          for (let i = keep - 1; i >= 1; i--) if (existsSync(`${path}.${i}`)) renameSync(`${path}.${i}`, `${path}.${i + 1}`);
          if (existsSync(path)) renameSync(path, `${path}.1`);
          if (existsSync(`${path}.${keep + 1}`)) rmSync(`${path}.${keep + 1}`);
          size = 0;
        }
        appendFileSync(path, line, { mode: 0o600 }); size += Buffer.byteLength(line);
      } catch { /* logging must never break the bot */ }
    },
  };
}
const streams: pino.StreamEntry[] = [{ level: config.logLevel as pino.Level, stream: process.stdout }];
if (process.env.EVENT_LOG !== 'false' && process.env.NODE_ENV !== 'test') streams.push({ level: 'info', stream: eventFile(join(config.dataDir, 'logs')) });
export const logger = pino({ level: config.logLevel, redact: ['apiKey', 'authorization', 'creds', 'text'], formatters: { log: object => scrub(object) as Record<string, unknown> }, hooks: { logMethod(args, method) { method.apply(this, args.map(arg => typeof arg === 'string' ? scrubText(arg) : arg) as typeof args); } } }, pino.multistream(streams));
// Errors can contain provider response bodies, message text, or credentials.
// Log only their type, not the raw object or message.
export function errorType(error: unknown): string {
  return error instanceof ProviderConfigError ? error.name+' '+error.message : error instanceof Error ? error.name : 'UnknownError';
}
/**
 * Why it failed, not just what type: the provider's status and a short message from its response (or the error's
 * own message), redacted and bounded, so a failing background loop can be diagnosed from the log.
 */
export function errorDetail(error: unknown): { err: string; status?: number; detail?: string } {
  const e = error as { statusCode?: unknown; responseBody?: unknown; lastError?: unknown; message?: unknown };
  const inner = (e?.lastError ?? e) as { statusCode?: unknown; responseBody?: unknown; message?: unknown };
  const status = typeof inner?.statusCode === 'number' ? inner.statusCode : undefined;
  const raw = typeof inner?.responseBody === 'string' ? inner.responseBody : typeof inner?.message === 'string' ? inner.message : typeof e?.message === 'string' ? e.message : '';
  const detail = scrubText(raw).replace(/\s+/g, ' ').trim().slice(0, 300);
  return { err: errorType(error), ...(status ? { status } : {}), ...(detail ? { detail } : {}) };
}
