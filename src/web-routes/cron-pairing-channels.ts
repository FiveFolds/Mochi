import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import type { RouteContext, RouteHandler, WebRouteDeps } from './types.js';
import { HttpError } from './types.js';
import { CronError, CronStore } from '../cron.js';
import { LocalDevices } from '../local-devices.js';
import { isRedactedPreview } from '../env-manager.js';

const crons = new WeakMap<object, CronStore>();
export function cronFor(deps: WebRouteDeps): CronStore {
  let c = crons.get(deps);
  if (!c) { c = new CronStore(deps.dataDir); crons.set(deps, c); }
  return c;
}

/** Dispatch a job's text to the runtime as a synthetic owner message. */
export function fireJob(deps: WebRouteDeps, id: string, via: 'manual' | 'schedule'): void {
  const store = cronFor(deps);
  const job = store.get(id);
  if (!job) throw new CronError(404, 'Job not found');
  try {
    deps.dispatchMessage({
      transport: 'web', chatId: deps.owner, id: `cron-${id}-${Date.now()}`, sender: `cron:${job.label}`, senderId: deps.owner,
      text: job.text, isGroup: false, timestamp: Date.now(),
    });
    store.record(id, via, true);
  } catch (e) {
    store.record(id, via, false, (e as Error).message);
  }
}
/** Called by the transport on a timer. */
export function runDueJobs(deps: WebRouteDeps): void {
  const store = cronFor(deps);
  for (const job of store.dueJobs()) fireJob(deps, job.id, 'schedule');
}

const CHANNELS: Record<string, { name: string; keys: string[]; required: string; transport: string }> = {
  telegram: { name: 'Telegram', keys: ['TELEGRAM_BOT_TOKEN', 'TELEGRAM_ALLOWED_CHATS', 'TELEGRAM_GROUP_MODE'], required: 'TELEGRAM_BOT_TOKEN', transport: 'telegram' },
  discord: { name: 'Discord', keys: ['DISCORD_ENABLED', 'DISCORD_BOT_TOKEN', 'DISCORD_ALLOWED_USERS', 'DISCORD_OWNER_IDS'], required: 'DISCORD_BOT_TOKEN', transport: 'discord' },
  whatsapp: { name: 'WhatsApp', keys: ['WHATSAPP_ENABLED', 'WHATSAPP_ALLOWED_NUMBERS', 'WHATSAPP_OWNER_NUMBERS'], required: 'WHATSAPP_ALLOWED_NUMBERS', transport: 'whatsapp' },
};

function channelView(deps: WebRouteDeps, id: string) {
  const def = CHANNELS[id]!;
  const all = deps.env.listEnv({ includeAdvanced: true }).keys;
  const fields = def.keys.map(k => {
    const e = all.find(x => x.key === k);
    return { key: k, isSet: Boolean(e?.isSet), isPassword: Boolean(e?.isPassword), maskedPreview: e?.maskedPreview ?? null,
      value: e && !e.isPassword ? e.value : null, description: e?.description ?? '' };
  });
  const configured = fields.find(f => f.key === def.required)?.isSet ?? false;
  return { id, name: def.name, configured, active: deps.transportNames().includes(def.transport), fields };
}

function whatsappState(deps: WebRouteDeps) {
  const dir = deps.env.listEnv({ includeAdvanced: true }).keys.find(k => k.key === 'WHATSAPP_AUTH_DIR')?.value || join(deps.dataDir, 'whatsapp-auth');
  let linked = false;
  try { linked = existsSync(dir) && readdirSync(dir).some(f => /creds/.test(f)); } catch { /* ignore */ }
  return { linked, enabled: deps.env.listEnv({ includeAdvanced: true }).keys.find(k => k.key === 'WHATSAPP_ENABLED')?.value === 'true' };
}

const devicesFor = new WeakMap<object, LocalDevices>();
function devices(deps: WebRouteDeps): LocalDevices | null {
  if (deps.localDevices !== undefined) return deps.localDevices;
  let d = devicesFor.get(deps);
  if (!d) { d = new LocalDevices({ dataDir: deps.dataDir, authorized: o => o === deps.owner }); devicesFor.set(deps, d); }
  return d;
}

export const routes: RouteHandler = async (ctx: RouteContext) => {
  const { path, method, deps, reply } = ctx;
  const isCron = path === '/api/cron/jobs' || path === '/api/cron/targets' || path.startsWith('/api/cron/jobs/');
  const isPairing = path === '/api/pairing' || path.startsWith('/api/pairing/');
  const isChannels = path === '/api/channels' || path.startsWith('/api/channels/');
  if (!isCron && !isPairing && !isChannels) return false;
  try {
    if (isCron) {
      const store = cronFor(deps);
      if (path === '/api/cron/targets') { if (method !== 'GET') return false; reply(200, { targets: store.targets() }); return true; }
      if (path === '/api/cron/jobs') {
        if (method === 'GET') { const jobs = store.list(); reply(200, { jobs }); return true; }
        if (method === 'POST') {
          const body = await ctx.readJson();
          if (!body || typeof body !== 'object' || Array.isArray(body)) throw new HttpError(400, 'JSON object required');
          reply(201, store.create(body)); return true;
        }
        return false;
      }
      const m = /^\/api\/cron\/jobs\/([^/]+)(?:\/(pause|resume|trigger|runs))?$/.exec(path);
      if (!m) return false;
      const id = decodeURIComponent(m[1]!);
      const sub = m[2];
      if (!sub) {
        if (method === 'GET') { const j = store.get(id); if (!j) throw new CronError(404, 'Job not found'); reply(200, j); return true; }
        if (method === 'DELETE') { store.delete(id); reply(200, { ok: true, id }); return true; }
        return false;
      }
      if (sub === 'runs') { if (method !== 'GET') return false; reply(200, { runs: store.runs(id) }); return true; }
      if (method !== 'POST') return false;
      if (sub === 'pause') { reply(200, store.pause(id)); return true; }
      if (sub === 'resume') { reply(200, store.resume(id)); return true; }
      fireJob(deps, id, 'manual');
      reply(200, { ok: true, runs: store.runs(id) });
      return true;
    }

    if (isPairing) {
      const ld = devices(deps);
      if (path === '/api/pairing/whatsapp' && method === 'GET') { reply(200, whatsappState(deps)); return true; }
      if (!ld) {
        if (path === '/api/pairing' && method === 'GET') {
          reply(200, { devices: [], enabled: false, whatsapp: whatsappState(deps) }); return true;
        }
        reply(503, { error: 'Local devices are disabled' }); return true;
      }
      if (path === '/api/pairing' && method === 'GET') {
        reply(200, { devices: await ld.list(deps.owner), whatsapp: whatsappState(deps) }); return true;
      }
      if (path === '/api/pairing/code' && method === 'POST') {
        try { reply(201, await ld.issuePairCode(deps.owner)); } catch (e) {
          if (/Rate limit/i.test((e as Error).message)) { reply(429, { error: 'Too many pairing codes; wait a minute' }); return true; }
          throw e;
        }
        return true;
      }
      if (path === '/api/pairing/revoke' && method === 'POST') {
        const body = await ctx.readJson();
        if (typeof body?.deviceId !== 'string' || !body.deviceId) throw new HttpError(400, 'deviceId required');
        if (!(await ld.revoke(deps.owner, body.deviceId))) { reply(404, { error: 'Device not found' }); return true; }
        reply(200, { ok: true }); return true;
      }
      return false;
    }

    // channels
    if (path === '/api/channels' && method === 'GET') { reply(200, { channels: Object.keys(CHANNELS).map(id => channelView(deps, id)), active: deps.transportNames() }); return true; }
    const cm = /^\/api\/channels\/([^/]+)(?:\/(test))?$/.exec(path);
    if (!cm) return false;
    const id = decodeURIComponent(cm[1]!);
    const def = CHANNELS[id];
    if (!def) { reply(404, { error: 'Channel not found' }); return true; }
    if (cm[2] === 'test') {
      if (method !== 'POST') return false;
      const v = channelView(deps, id);
      reply(200, { ok: v.configured, active: v.active, message: v.configured ? 'configured' : 'missing required settings' }); return true;
    }
    if (method === 'GET') { reply(200, channelView(deps, id)); return true; }
    if (method !== 'PUT') return false;
    const body = await ctx.readJson();
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new HttpError(400, 'JSON object required');
    const known = deps.env.listEnv({ includeAdvanced: true }).keys;
    for (const [k, v] of Object.entries(body)) {
      if (!def.keys.includes(k)) throw new HttpError(400, `Unknown field ${k}`);
      if (typeof v !== 'string') throw new HttpError(400, `${k} must be a string`);
      if (isRedactedPreview(v)) throw new HttpError(400, `${k} is a masked preview; send the real value or leave blank`);
    }
    let restartRequired = false;
    for (const [k, v] of Object.entries(body as Record<string, string>)) {
      const entry = known.find(x => x.key === k);
      if (v === '' && entry?.isPassword) continue; // blank secret preserves the stored value
      if (v === '') { deps.env.deleteEnv(k); continue; }
      restartRequired = deps.env.setEnv(k, v).restartRequired || restartRequired;
    }
    reply(200, { ...channelView(deps, id), restartRequired });
    return true;
  } catch (e) {
    if (e instanceof CronError || e instanceof HttpError) { reply(e.status, { error: e.message }); return true; }
    const any = e as any;
    if (typeof any?.status === 'number') { reply(any.status, { error: String(any.message ?? 'Error') }); return true; }
    throw e;
  }
};
