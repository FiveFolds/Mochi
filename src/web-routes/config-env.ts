import { mkdtempSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { RouteContext, RouteHandler } from './types.js';
import { ConfigManager, ConfigManagerError } from '../config-manager.js';
import { EnvManagerError } from '../env-manager.js';
import { ProfileError } from '../profiles.js';

const MAX_CONFIG_BODY = 64 * 1024;

function obj(v: unknown): Record<string, any> | undefined {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, any>) : undefined;
}

/** Returns the profile id when a non-default profile is selected; replies 404 and returns null if unknown. */
function profileParam(ctx: RouteContext): string | undefined | null {
  const id = ctx.url.searchParams.get('profile');
  if (!id || id === 'default') {
    if (id === 'default' && !ctx.deps.profiles.get('default')) return undefined;
    return undefined;
  }
  if (!ctx.deps.profiles.get(id)) {
    ctx.reply(404, { error: `Profile not found: ${id}`, code: 'PROFILE_NOT_FOUND' });
    return null;
  }
  return id;
}

/** Run a ConfigManager operation against a profile's stored config via a throwaway manager. */
function withProfileManager<T>(
  ctx: RouteContext,
  profileId: string,
  fn: (m: ConfigManager) => T,
  persist: boolean,
): T {
  const dir = mkdtempSync(join(tmpdir(), 'mochi-profile-cfg-'));
  try {
    const file = join(dir, 'dashboard-config.json');
    const existing = ctx.deps.profiles.get(profileId)?.config ?? {};
    writeFileSync(file, JSON.stringify(existing), { mode: 0o600 });
    const m = new ConfigManager({ dataDir: dir, filePath: file, runtimeConfig: undefined, loggerLevelSetter: () => {} });
    const result = fn(m);
    if (persist) {
      const next = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;
      ctx.deps.profiles.update(profileId, { config: next });
    }
    return result;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

export const routes: RouteHandler = async (ctx) => {
  const { path, method, reply, deps } = ctx;
  if (!(path === '/api/config' || path.startsWith('/api/config/') || path === '/api/env' || path === '/api/env/reveal' || path === '/api/providers/validate')) {
    return false;
  }
  const notAllowed = (): true => (reply(405, { error: 'Method not allowed' }), true);
  try {
    // ---- config ----
    if (path === '/api/config/schema') {
      if (method !== 'GET') return notAllowed();
      const s = deps.configManager.getSchema();
      reply(200, {
        categories: s.categories.map((c) => c.id),
        categoryMeta: s.categories,
        fields: s.fields.map((f) => ({
          ...f,
          type: f.type === 'enum' ? 'select' : f.type === 'integer' ? 'number' : f.type === 'string[]' || f.type === 'record' ? 'list' : f.type,
          valueType: f.type,
        })),
      });
      return true;
    }
    if (path === '/api/config/defaults') {
      if (method !== 'GET') return notAllowed();
      const defaults = deps.configManager.getDefaults();
      const category = ctx.url.searchParams.get('category');
      if (category !== null) {
        const ids = deps.configManager.getSchema().categories.map((c) => c.id as string);
        if (!ids.includes(category)) {
          return reply(400, { error: `Unknown category: ${category}`, code: 'CONFIG_VALIDATION_ERROR', field: 'category' }), true;
        }
        reply(200, { category, defaults: { [category]: defaults[category] ?? {} } });
      } else {
        reply(200, { defaults });
      }
      return true;
    }
    if (path === '/api/config/raw') {
      if (method === 'GET') {
        const r = deps.configManager.getRaw();
        reply(200, { content: r.raw, format: r.format, path: r.path, exists: r.exists, writable: true });
        return true;
      }
      if (method === 'PUT') {
        const body = obj(await ctx.readJson(MAX_CONFIG_BODY));
        if (!body || typeof body.content !== 'string') {
          return reply(400, { error: 'Body must be {content: string}', code: 'CONFIG_VALIDATION_ERROR', field: 'content' }), true;
        }
        reply(200, deps.configManager.updateRaw(body.content));
        return true;
      }
      return notAllowed();
    }
    if (path === '/api/config/reset') {
      if (method !== 'POST') return notAllowed();
      const body = obj(await ctx.readJson(MAX_CONFIG_BODY)) ?? {};
      const { preview, ...scope } = body;
      reply(200, preview ? deps.configManager.previewReset(scope) : deps.configManager.resetConfig(scope));
      return true;
    }
    if (path === '/api/config') {
      const profile = profileParam(ctx);
      if (profile === null) return true;
      if (method === 'GET') {
        reply(200, { config: profile ? withProfileManager(ctx, profile, (m) => m.getConfig(), false) : deps.configManager.getConfig(), ...(profile ? { profile } : {}) });
        return true;
      }
      if (method === 'PUT' || method === 'PATCH') {
        const patch = await ctx.readJson(MAX_CONFIG_BODY);
        if (profile) {
          const res = withProfileManager(ctx, profile, (m) => m.updateConfig(patch), true);
          reply(200, { ...res, profile });
        } else {
          reply(200, deps.configManager.updateConfig(patch));
        }
        return true;
      }
      return notAllowed();
    }
    if (path.startsWith('/api/config/')) return false;

    // ---- env ----
    if (path === '/api/env/reveal') {
      if (method !== 'POST') return notAllowed();
      const body = obj(await ctx.readJson());
      if (!body || typeof body.key !== 'string' || !body.key) {
        return reply(400, { error: 'key is required', code: 'ENV_INVALID_KEY', field: 'key' }), true;
      }
      reply(200, deps.env.revealEnv(body.key, 'web'));
      return true;
    }
    if (path === '/api/env') {
      if (profileParam(ctx) === null) return true;
      if (method === 'GET') {
        const opts: { includeAdvanced?: boolean; category?: string } = {};
        const adv = ctx.url.searchParams.get('advanced');
        if (adv === 'true' || adv === '1') opts.includeAdvanced = true;
        const category = ctx.url.searchParams.get('category');
        if (category) opts.category = category;
        reply(200, deps.env.listEnv(opts));
        return true;
      }
      if (method === 'PUT' || method === 'POST') {
        const body = obj(await ctx.readJson());
        if (!body || typeof body.key !== 'string' || typeof body.value !== 'string') {
          return reply(400, { error: 'Body must be {key: string, value: string}', code: 'ENV_INVALID_KEY', field: 'key' }), true;
        }
        reply(200, deps.env.setEnv(body.key, body.value, body.advanced === true ? { target: 'advanced' } : undefined));
        return true;
      }
      if (method === 'DELETE') {
        const body = obj(await ctx.readJson());
        const key = body?.key ?? ctx.url.searchParams.get('key');
        if (typeof key !== 'string' || !key) {
          return reply(400, { error: 'key is required', code: 'ENV_INVALID_KEY', field: 'key' }), true;
        }
        const r = deps.env.deleteEnv(key);
        reply(200, { ...r, isSet: false });
        return true;
      }
      return notAllowed();
    }

    // ---- provider validation ----
    if (path === '/api/providers/validate') {
      if (method !== 'POST') return notAllowed();
      const body = obj(await ctx.readJson());
      if (!body || typeof body.provider !== 'string' || !body.provider.trim()) {
        return reply(400, { error: 'provider is required', code: 'ENV_INVALID_PROVIDER', field: 'provider' }), true;
      }
      const str = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined);
      const opts: Record<string, unknown> = {};
      for (const k of ['apiKey', 'baseUrl', 'model', 'apiStyle', 'userId', 'privateKey', 'part']) {
        const v = str(body[k]);
        if (v !== undefined) opts[k] = v;
      }
      if (typeof opts.baseUrl === 'string' && opts.baseUrl.trim()) {
        try {
          const u = new URL(opts.baseUrl);
          if (!['http:', 'https:', 'ws:', 'wss:'].includes(u.protocol) || u.username || u.password || u.search || u.hash) {
            return reply(400, { error: 'Invalid baseUrl protocol or format', code: 'ENV_VALIDATION_ERROR', field: 'baseUrl' }), true;
          }
        } catch {
          return reply(400, { error: 'Invalid baseUrl', code: 'ENV_VALIDATION_ERROR', field: 'baseUrl' }), true;
        }
      }
      if (typeof body.probe === 'boolean') opts.probe = body.probe;
      const result = await deps.env.validateProviderKey(body.provider, opts as any);
      reply(200, result);
      return true;
    }
  } catch (e) {
    if (e instanceof ConfigManagerError || e instanceof EnvManagerError || e instanceof ProfileError) {
      const status = (e as { statusCode?: number; status?: number }).statusCode ?? (e as { status?: number }).status ?? 400;
      const json = typeof (e as any).toJSON === 'function' ? (e as any).toJSON() : { error: e.message };
      reply(status, json);
      return true;
    }
    throw e;
  }
  return false;
};
