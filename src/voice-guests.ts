import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { config } from './config.js';

/**
 * Extra Discord voice guest callers added by the owner through the add_voice_caller tool.
 * Kept separate from .env so additions apply without a restart; the sidecar reads the same
 * private file on each call. Entries are validated again by voiceConfig and by the sidecar.
 */
export const VOICE_GUESTS_FILE = join(config.dataDir, 'voice-guests.json');
const MAX_GUESTS = 256;
const snowflake = (value: unknown): value is string => typeof value === 'string' && /^[1-9][0-9]{16,19}$/.test(value);
const listeners = new Set<() => void>();

export function extraVoiceGuests(path = VOICE_GUESTS_FILE): string[] {
  try {
    const raw = JSON.parse(readFileSync(path, 'utf8')) as unknown;
    const list = Array.isArray(raw) ? raw : raw && typeof raw === 'object' ? (raw as { guests?: unknown }).guests : undefined;
    if (!Array.isArray(list)) return [];
    return [...new Set(list.filter(snowflake))].slice(0, MAX_GUESTS);
  } catch {
    return [];
  }
}

export function saveExtraVoiceGuests(guests: readonly string[], path = VOICE_GUESTS_FILE): void {
  const clean = [...new Set(guests.filter(snowflake))].slice(0, MAX_GUESTS);
  const tmp = path + '.tmp';
  writeFileSync(tmp, JSON.stringify({ version: 1, guests: clean }, null, 2) + '\n', { mode: 0o600 });
  renameSync(tmp, path);
}

export function addVoiceGuest(id: string, path = VOICE_GUESTS_FILE): { added: boolean; guests: string[] } {
  const clean = id.trim();
  if (!snowflake(clean)) throw new Error('A valid Discord user ID is required');
  const guests = extraVoiceGuests(path);
  if (guests.includes(clean)) return { added: false, guests };
  const next = [...guests, clean].slice(-MAX_GUESTS);
  saveExtraVoiceGuests(next, path);
  for (const notify of listeners) {
    try { notify(); } catch { /* one listener failing must not stop others */ }
  }
  return { added: true, guests: next };
}

export function onVoiceGuestsChanged(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
