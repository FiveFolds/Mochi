import {readFileSync} from 'node:fs';
import {isAbsolute, resolve} from 'node:path';

/** A service the operator declared in services.json. Nothing outside this list is ever probed or restarted. */
export interface ServiceEntry {
  /** Stable id used in tool calls: /^[a-z][a-z0-9-]{1,31}$/. */
  id: string;
  /** What a person calls it ("Forgejo"). */
  label: string;
  /** Public or internal URL to probe. Only configured URLs are ever fetched. */
  url?: string;
  /** Exact Docker container name, used for state and restart. Never a shell command. */
  container?: string;
  /** Allow anyone who talks to her to restart it when it is actually down. Default false: owner only. */
  restart?: boolean;
  /**
   * Specific people, besides the owner, allowed to restart this service when it is down. Matched against the
   * transport-qualified sender id she stores ("discord-guest:123456789012345678"). Named people only, never a
   * role or a display name, which proves nothing.
   */
  trustedGuests?: string[];
  /** What it does, so she can explain it to somebody who asked. */
  about?: string;
}

export interface ServicesConfig {
  services: ServiceEntry[];
  /** Default probe timeout. */
  timeoutMs: number;
  /** Minimum gap between restarts of the same service. */
  cooldownMs: number;
}

const ID = /^[a-z][a-z0-9-]{1,31}$/;
// A container name Docker actually accepts; anything else is a config error, not a quieter fallback.
const CONTAINER = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/;
const MAX_SERVICES = 32;

export class ServicesConfigError extends Error {}

function bounded(value: unknown, min: number, max: number, fallback: number, field: string): number {
  if (value === undefined) return fallback;
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max)
    throw new ServicesConfigError(`${field} must be a number between ${min} and ${max}`);
  return Math.floor(value);
}

/**
 * Validate a declared service list. This is the security boundary for the whole plugin: only these ids, these exact
 * container names and these exact URLs are ever used, so a model cannot steer it at another container or another host.
 */
export function parseServices(raw: unknown): ServicesConfig {
  if (!raw || typeof raw !== 'object') throw new ServicesConfigError('services.json must be an object');
  const value = raw as {services?: unknown; timeoutMs?: unknown; cooldownMs?: unknown};
  if (!Array.isArray(value.services)) throw new ServicesConfigError('services must be an array');
  if (value.services.length > MAX_SERVICES) throw new ServicesConfigError(`at most ${MAX_SERVICES} services`);
  const seen = new Set<string>();
  const services = value.services.map((item, index): ServiceEntry => {
    const where = `services[${index}]`;
    if (!item || typeof item !== 'object') throw new ServicesConfigError(`${where} must be an object`);
    const entry = item as Record<string, unknown>;
    const id = typeof entry.id === 'string' ? entry.id.trim() : '';
    if (!ID.test(id)) throw new ServicesConfigError(`${where}.id must match ${ID}`);
    if (seen.has(id)) throw new ServicesConfigError(`duplicate service id "${id}"`);
    seen.add(id);
    const label = typeof entry.label === 'string' ? entry.label.trim() : '';
    if (!label || label.length > 60) throw new ServicesConfigError(`${where}.label is required (1-60 characters)`);
    const container = typeof entry.container === 'string' ? entry.container.trim() : undefined;
    if (container !== undefined && !CONTAINER.test(container)) throw new ServicesConfigError(`${where}.container must be a plain container name`);
    let url: string | undefined;
    if (entry.url !== undefined) {
      if (typeof entry.url !== 'string' || entry.url.length > 500) throw new ServicesConfigError(`${where}.url must be a string`);
      let parsed: URL;
      try { parsed = new URL(entry.url); } catch { throw new ServicesConfigError(`${where}.url is not a valid URL`); }
      if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password)
        throw new ServicesConfigError(`${where}.url must be plain http(s) with no credentials`);
      url = parsed.href;
    }
    if (!container && !url) throw new ServicesConfigError(`${where} needs a container, a url, or both`);
    const about = typeof entry.about === 'string' ? entry.about.trim().slice(0, 240) : undefined;
    if (entry.restart !== undefined && typeof entry.restart !== 'boolean') throw new ServicesConfigError(`${where}.restart must be true or false`);
    let trustedGuests: string[] | undefined;
    if (entry.trustedGuests !== undefined) {
      if (!Array.isArray(entry.trustedGuests) || entry.trustedGuests.length > 20) throw new ServicesConfigError(`${where}.trustedGuests must be an array of at most 20 ids`);
      trustedGuests = entry.trustedGuests.map((person, at) => {
        const raw = typeof person === 'string' ? person.trim() : '';
        // A bare Discord id is the friendly form; store the transport-qualified id she actually has.
        const id = /^\d{15,25}$/.test(raw) ? `discord-guest:${raw}` : raw;
        if (!/^(?:discord-guest:\d{15,25}|telegram:\d{5,}|whatsapp:\d{8,}(?:@[a-z.]+)?)$/i.test(id))
          throw new ServicesConfigError(`${where}.trustedGuests[${at}] must be a Discord id, telegram id or whatsapp jid`);
        return id;
      });
      if (new Set(trustedGuests).size !== trustedGuests.length) throw new ServicesConfigError(`${where}.trustedGuests has a duplicate`);
      if (!entry.restart) throw new ServicesConfigError(`${where}.trustedGuests only matters with restart: true`);
    }
    return {id, label, ...(url ? {url} : {}), ...(container ? {container} : {}), ...(about ? {about} : {}), ...(entry.restart === true ? {restart: true} : {}), ...(trustedGuests ? {trustedGuests} : {})};
  });
  return {
    services,
    timeoutMs: bounded(value.timeoutMs, 500, 15000, 4000, 'timeoutMs'),
    cooldownMs: bounded(value.cooldownMs, 30000, 3600000, 600000, 'cooldownMs'),
  };
}

/** Read and validate services.json. A missing file means the feature is simply off. */
export function loadServices(path = process.env.SERVICES_FILE ?? './data/services.json'): ServicesConfig | undefined {
  const file = isAbsolute(path) ? path : resolve(process.cwd(), path);
  let text: string;
  try { text = readFileSync(file, 'utf8'); }
  catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') return undefined;
    throw new ServicesConfigError(`services.json could not be read: ${(error as Error).message}`);
  }
  let raw: unknown;
  try { raw = JSON.parse(text); } catch { throw new ServicesConfigError('services.json is not valid JSON'); }
  return parseServices(raw);
}
