import { statfsSync, existsSync } from 'node:fs';
import { arch, cpus, hostname, loadavg, platform, release, totalmem, freemem } from 'node:os';
import { createRequire } from 'node:module';
import type { RouteContext, RouteHandler } from './types.js';
import { storageBackend, sqlite } from '../sqlite.js';
import { config } from '../config.js';

const require_ = createRequire(import.meta.url);
let cachedVersion: string | undefined;
function version(): string {
  if (cachedVersion) return cachedVersion;
  try {
    cachedVersion = String((require_('../../package.json') as { version?: string }).version ?? '0.0.0');
  } catch {
    cachedVersion = '0.0.0';
  }
  return cachedVersion;
}

function storageHealth(ctx: RouteContext): { backend: string; healthy: boolean; dataDir: string; error?: string } {
  let backend = 'unknown';
  try {
    backend = storageBackend();
  } catch (e) {
    return { backend, healthy: false, dataDir: ctx.deps.dataDir, error: (e as Error).message };
  }
  if (backend !== 'sqlite') return { backend, healthy: true, dataDir: ctx.deps.dataDir };
  try {
    sqlite().prepare('SELECT 1').get();
    return { backend, healthy: true, dataDir: ctx.deps.dataDir };
  } catch (e) {
    return { backend, healthy: false, dataDir: ctx.deps.dataDir, error: (e as Error).message };
  }
}

function disk(dir: string): { path: string; freeBytes: number; totalBytes: number } {
  try {
    const target = existsSync(dir) ? dir : '.';
    const s = statfsSync(target);
    return { path: dir, freeBytes: s.bavail * s.bsize, totalBytes: s.blocks * s.bsize };
  } catch {
    return { path: dir, freeBytes: 0, totalBytes: 0 };
  }
}

async function sessionCount(ctx: RouteContext): Promise<number> {
  try {
    return (await ctx.deps.sessions.list(ctx.deps.scope())).length;
  } catch {
    return 0;
  }
}

async function localDeviceCount(ctx: RouteContext): Promise<number> {
  try {
    if (storageBackend() !== 'sqlite') return 0;
    const { SqliteLocalDeviceStore } = await import('../local-device-storage.js');
    return (await new SqliteLocalDeviceStore(ctx.deps.dataDir).list(ctx.deps.owner)).length;
  } catch {
    return 0;
  }
}

const ACTIONS = new Set(['storage-check', 'disk-check', 'runtime-check']);

export const routes: RouteHandler = async (ctx) => {
  const { path, method, reply, deps } = ctx;
  if (path === '/api/status') {
    if (method !== 'GET') return reply(405, { error: 'Method not allowed' }), true;
    const mem = process.memoryUsage();
    reply(200, {
      version: version(),
      uptimeSeconds: Math.max(0, Math.floor((Date.now() - deps.startedAt) / 1000)),
      processUptimeSeconds: Math.floor(process.uptime()),
      startedAt: deps.startedAt,
      storage: storageHealth(ctx),
      transports: Object.fromEntries(deps.transportNames().map((n) => [n, { active: true }])),
      activeSessions: await sessionCount(ctx),
      activeSessionId: deps.getActiveSessionId(),
      memory: { rss: mem.rss, heapUsed: mem.heapUsed, heapTotal: mem.heapTotal, external: mem.external },
    });
    return true;
  }
  if (path === '/api/system') {
    if (method !== 'GET') return reply(405, { error: 'Method not allowed' }), true;
    reply(200, {
      host: {
        hostname: hostname(),
        platform: platform(),
        release: release(),
        arch: arch(),
        cpus: Math.max(1, cpus().length),
        totalMemory: totalmem(),
        freeMemory: freemem(),
        loadAverage: loadavg(),
      },
      runtime: {
        version: version(),
        nodeVersion: process.version,
        pid: process.pid,
        uptimeSeconds: Math.floor(process.uptime()),
      },
      storage: storageHealth(ctx),
      disk: disk(deps.dataDir),
      sandboxes: { image: config.sandbox.image, instance: config.sandbox.instance, root: config.sandbox.root },
      localDevices: { count: await localDeviceCount(ctx) },
      backgroundJobs: { running: 0 },
    });
    return true;
  }
  if (path === '/api/system/actions') {
    if (method !== 'POST') return reply(405, { error: 'Method not allowed' }), true;
    const body = await ctx.readJson();
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      return reply(400, { error: 'Body must be a JSON object' }), true;
    }
    const action = (body as { action?: unknown }).action;
    if (typeof action !== 'string' || !ACTIONS.has(action)) {
      return reply(400, { error: 'Unknown action', actions: [...ACTIONS] }), true;
    }
    if (action === 'storage-check') {
      const s = storageHealth(ctx);
      reply(200, { ok: s.healthy, action, storage: s });
    } else if (action === 'disk-check') {
      const d = disk(deps.dataDir);
      reply(200, { ok: d.freeBytes > 0, action, disk: d });
    } else {
      reply(200, { ok: true, action, nodeVersion: process.version, pid: process.pid });
    }
    return true;
  }
  return false;
};
