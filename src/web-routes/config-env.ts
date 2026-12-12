import { mkdtempSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { Agent } from 'undici';
import type { RouteContext, RouteHandler } from './types.js';
import { config as runtimeConfig } from '../config.js';
import { ConfigManager, ConfigManagerError } from '../config-manager.js';
import { EnvManagerError, maskSecret } from '../env-manager.js';
import { ProfileError } from '../profiles.js';
import { publicAttachmentAddress } from '../attachment-download.js';
import { PROVIDER_CATALOG, detectCatalogProvider } from '../provider-catalog.js';

const MAX_CONFIG_BODY = 64 * 1024;

function isPublicIp(ip: string): boolean {
  const family = isIP(ip);
  if (family === 4) return publicAttachmentAddress(ip);
  if (family === 6) {
    const lower = ip.toLowerCase();
    if (lower === '::' || lower === '::1') return false;
    if (lower.startsWith('::ffff:')) {
      const v4 = lower.slice(7);
      if (isIP(v4) === 4) return publicAttachmentAddress(v4);
    }
    if (/^(fc|fd|fe[89ab]|ff)/i.test(lower)) return false;
    if (lower.startsWith('64:ff9b:')) return false;
    if (lower.startsWith('2001:db8:')) return false;
    return true;
  }
  return false;
}

async function resolveSafeProviderUrl(rawUrl: string): Promise<{ url: URL; address?: string; family?: 4 | 6 }> {
  const url = new URL(rawUrl);
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
    throw new Error('Invalid baseUrl protocol or format');
  }
  if (process.env.ALLOW_PRIVATE_PROVIDER_URLS === '1') {
    return { url };
  }
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (host.toLowerCase() === 'localhost' || host.toLowerCase().endsWith('.localhost') || host.toLowerCase() === 'metadata.google.internal') {
    throw new Error('Private or loopback provider URLs are blocked (set ALLOW_PRIVATE_PROVIDER_URLS=1 to allow)');
  }
  if (isIP(host)) {
    if (!isPublicIp(host)) {
      throw new Error('Private or non-public provider IP is blocked (set ALLOW_PRIVATE_PROVIDER_URLS=1 to allow)');
    }
    return { url, address: host, family: isIP(host) as 4 | 6 };
  }
  const resolved = await lookup(host, { all: true });
  if (!resolved.length || resolved.some((r) => !isPublicIp(r.address))) {
    throw new Error('Provider host resolves to a private or non-public IP (set ALLOW_PRIVATE_PROVIDER_URLS=1 to allow)');
  }
  return { url, address: resolved[0]!.address, family: resolved[0]!.family as 4 | 6 };
}

function sameOriginUrl(a: string, b: string): boolean {
  try {
    return new URL(a).origin === new URL(b).origin;
  } catch {
    return false;
  }
}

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
  if (!(path === '/api/config' || path.startsWith('/api/config/') || path === '/api/env' || path === '/api/env/reveal' || path === '/api/providers/catalog' || path === '/api/providers/validate' || path === '/api/providers/models' || path === '/api/providers/model')) {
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
      const profile = profileParam(ctx);
      if (profile === null) return true;
      if (method === 'GET') {
        const r = profile
          ? withProfileManager(ctx, profile, (m) => m.getRaw(), false)
          : deps.configManager.getRaw();
        reply(200, { content: r.raw, format: r.format, path: r.path, exists: r.exists, writable: true, ...(profile ? { profile } : {}) });
        return true;
      }
      if (method === 'PUT') {
        const body = obj(await ctx.readJson(MAX_CONFIG_BODY));
        if (!body || typeof body.content !== 'string') {
          return reply(400, { error: 'Body must be {content: string}', code: 'CONFIG_VALIDATION_ERROR', field: 'content' }), true;
        }
        const res = profile
          ? withProfileManager(ctx, profile, (m) => m.updateRaw(body.content), true)
          : deps.configManager.updateRaw(body.content);
        reply(200, { ...res, ...(profile ? { profile } : {}) });
        return true;
      }
      return notAllowed();
    }
    if (path === '/api/config/reset') {
      if (method !== 'POST') return notAllowed();
      const profile = profileParam(ctx);
      if (profile === null) return true;
      const body = obj(await ctx.readJson(MAX_CONFIG_BODY)) ?? {};
      const { preview, ...scope } = body;
      const res = profile
        ? withProfileManager(ctx, profile, (m) => (preview ? m.previewReset(scope) : m.resetConfig(scope)), !preview)
        : preview
          ? deps.configManager.previewReset(scope)
          : deps.configManager.resetConfig(scope);
      reply(200, { ...res, ...(profile ? { profile } : {}) });
      return true;
    }
    if (path === '/api/config') {
      const profile = profileParam(ctx);
      if (profile === null) return true;
      if (method === 'GET') {
        const resolved = profile
          ? withProfileManager(ctx, profile, (m) => m.getConfigWithSources(), false)
          : deps.configManager.getConfigWithSources();
        reply(200, {
          config: resolved.config,
          sources: resolved.sources,
          envVars: resolved.envVars,
          ...(profile ? { profile } : {}),
        });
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
      // FIND-015: Restrict reveal to managed/configured keys, never arbitrary ambient process.env vars
      const managedKeys = deps.env.listEnv({ includeAdvanced: true }).keys;
      if (!managedKeys.some((k) => k.key === body.key)) {
        return reply(403, { error: `Key ${body.key} is not a managed environment variable`, code: 'ENV_KEY_NOT_MANAGED', field: 'key' }), true;
      }
      reply(200, deps.env.revealEnv(body.key, 'web'));
      return true;
    }
    if (path === '/api/env') {
      const profile = profileParam(ctx);
      if (profile === null) return true;
      if (method === 'GET') {
        const opts: { includeAdvanced?: boolean; category?: string } = {};
        const adv = ctx.url.searchParams.get('advanced');
        if (adv === 'true' || adv === '1') opts.includeAdvanced = true;
        const category = ctx.url.searchParams.get('category');
        if (category) opts.category = category;
        const base = deps.env.listEnv(opts);
        if (profile) {
          const profEnv = deps.profiles.get(profile)?.env ?? {};
          const keys = base.keys.map((entry) => {
            if (!(entry.key in profEnv)) return entry;
            const val = profEnv[entry.key]!;
            return {
              ...entry,
              isSet: true,
              value: entry.isPassword ? null : val,
              maskedPreview: entry.isPassword ? maskSecret(val) : null,
              source: 'profile' as const,
            };
          });
          reply(200, { ...base, keys, profile });
          return true;
        }
        reply(200, base);
        return true;
      }
      if (method === 'PUT' || method === 'POST') {
        const body = obj(await ctx.readJson());
        if (!body || typeof body.key !== 'string' || typeof body.value !== 'string') {
          return reply(400, { error: 'Body must be {key: string, value: string}', code: 'ENV_INVALID_KEY', field: 'key' }), true;
        }
        if (profile) {
          const existing = { ...(deps.profiles.get(profile)?.env ?? {}) };
          existing[body.key] = body.value;
          deps.profiles.update(profile, { env: existing });
          reply(200, { ok: true, key: body.key, profile, restartRequired: true });
          return true;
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
        if (profile) {
          const existing = { ...(deps.profiles.get(profile)?.env ?? {}) };
          delete existing[key];
          deps.profiles.update(profile, { env: existing });
          reply(200, { ok: true, key, profile, isSet: false, restartRequired: true });
          return true;
        }
        const r = deps.env.deleteEnv(key);
        reply(200, { ...r, isSet: false });
        return true;
      }
      return notAllowed();
    }

    // ---- provider catalog ----
    if (path === '/api/providers/catalog') {
      if (method !== 'GET') return notAllowed();
      const baseUrl = String(
        deps.configManager.resolveField('providers', 'chatBaseUrl').value ||
          process.env.OPENAI_BASE_URL ||
          runtimeConfig.provider?.baseUrl ||
          '',
      ).trim();
      const apiStyle = String(
        deps.configManager.resolveField('providers', 'chatApiStyle').value ||
          process.env.OPENAI_API_STYLE ||
          '',
      ).trim();
      const envEntries = deps.env.listEnv({ includeAdvanced: true }).keys;
      const hasApiKey = Boolean(envEntries.find((k) => k.key === 'OPENAI_API_KEY')?.isSet);
      const detected = detectCatalogProvider(baseUrl, apiStyle);
      const configured = Boolean(hasApiKey || (detected?.isLocal && baseUrl));
      reply(200, {
        providers: PROVIDER_CATALOG,
        detectedProviderId: detected?.id ?? null,
        configured,
        currentBaseUrl: baseUrl,
        currentApiStyle: apiStyle,
        hasApiKey,
      });
      return true;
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
          if (u.protocol === 'http:' || u.protocol === 'https:') {
            await resolveSafeProviderUrl(opts.baseUrl);
          }
        } catch (err: any) {
          return reply(400, { error: err?.message || 'Invalid baseUrl', code: 'ENV_VALIDATION_ERROR', field: 'baseUrl' }), true;
        }
        // FIND-005: Never send a stored provider API key to a caller-overridden baseUrl
        const configuredBase = String(
          deps.configManager.resolveField('providers', 'chatBaseUrl').value ||
            process.env.OPENAI_BASE_URL ||
            runtimeConfig.provider?.baseUrl ||
            '',
        ).trim();
        const isCustomOrigin = !configuredBase || !sameOriginUrl(opts.baseUrl, configuredBase);
        if (isCustomOrigin && !(typeof opts.apiKey === 'string' && opts.apiKey.trim())) {
          return reply(400, {
            error: 'Explicit apiKey is required when validating a custom baseUrl',
            code: 'ENV_VALIDATION_ERROR',
            field: 'apiKey',
          }), true;
        }
      }
      if (typeof body.probe === 'boolean') opts.probe = body.probe;
      const result = await deps.env.validateProviderKey(body.provider, opts as any);
      reply(200, result);
      return true;
    }

    // ---- provider model listing & hot-swap ----
    if (path === '/api/providers/models') {
      if (method !== 'GET') return notAllowed();
      const profile = profileParam(ctx);
      if (profile === null) return true;
      const snapshot = profile
        ? withProfileManager(
            ctx,
            profile,
            (m) => ({
              cfg: m.getConfig() as Record<string, any>,
              providerRes: m.resolveField('providers', 'chatSelector'),
              baseUrlRes: m.resolveField('providers', 'chatBaseUrl'),
              modelRes: m.resolveField('models', 'chatModel'),
            }),
            false,
          )
        : {
            cfg: deps.configManager.getConfig() as Record<string, any>,
            providerRes: deps.configManager.resolveField('providers', 'chatSelector'),
            baseUrlRes: deps.configManager.resolveField('providers', 'chatBaseUrl'),
            modelRes: deps.configManager.resolveField('models', 'chatModel'),
          };
      const { cfg, providerRes, baseUrlRes, modelRes } = snapshot;
      const activeProf = profile ? deps.profiles.get(profile) : deps.profiles.get(deps.profiles.getActiveId());

      const providerStr = String(providerRes.value ?? '').trim();
      const provider = providerStr;
      const providerSource: 'override' | 'env' | 'default' | 'unset' = providerStr
        ? providerRes.source
        : 'unset';

      const rawBaseUrl = String(baseUrlRes.value ?? '').trim();
      const baseUrl = rawBaseUrl.replace(/\/+$/, '');
      const baseUrlSource: 'override' | 'env' | 'default' | 'unset' = rawBaseUrl
        ? baseUrlRes.source
        : 'unset';

      const resolvedModelStr = typeof modelRes.value === 'string' ? modelRes.value.trim() : '';
      const profileModelStr = profile && typeof activeProf?.model === 'string' ? activeProf.model.trim() : '';
      const activeModel = resolvedModelStr || profileModelStr;
      const activeModelSource: 'override' | 'env' | 'default' | 'unset' = resolvedModelStr
        ? modelRes.source
        : profileModelStr
          ? 'override'
          : 'unset';

      const apiKey = String(process.env.OPENAI_API_KEY || runtimeConfig.provider?.apiKey || '').trim();

      const seen = new Map<string, { id: string; ownedBy?: string; source: 'provider' | 'configured' }>();
      let fetchedLive = false;
      let note = '';

      // Query upstream OpenAI-compatible /models endpoint when baseUrl is valid HTTP(S)
      if (/^https?:\/\//i.test(baseUrl)) {
        const modelsUrl = baseUrl.endsWith('/models') ? baseUrl : `${baseUrl}/models`;
        const configuredBase = String(process.env.OPENAI_BASE_URL || runtimeConfig.provider?.baseUrl || '').trim();
        const headers: Record<string, string> = { Accept: 'application/json' };
        // FIND-005: Only attach stored OPENAI_API_KEY when querying the configured provider origin
        if (apiKey && !apiKey.startsWith('«redacted:') && (!profile || (configuredBase && sameOriginUrl(baseUrl, configuredBase)))) {
          headers.Authorization = `Bearer ${apiKey}`;
        }
        let dispatcher: Agent | undefined;
        try {
          const safe = await resolveSafeProviderUrl(modelsUrl);
          if (safe.address && safe.family) {
            const pinnedAddr = safe.address;
            const pinnedFamily = safe.family;
            dispatcher = new Agent({
              connect: {
                lookup: (_h, _opts, cb) => cb(null, pinnedAddr, pinnedFamily),
              },
            });
          }
          const res = await fetch(modelsUrl, {
            method: 'GET',
            headers,
            redirect: 'manual',
            signal: AbortSignal.timeout(4500),
            ...(dispatcher ? { dispatcher } : {}),
          } as RequestInit);
          if (res.ok) {
            const payload = await res.json().catch(() => null) as any;
            const rows: any[] = Array.isArray(payload?.data)
              ? payload.data
              : Array.isArray(payload?.models)
                ? payload.models
                : Array.isArray(payload)
                  ? payload
                  : [];
            for (const item of rows) {
              const id = typeof item === 'string' ? item : String(item?.id || item?.name || '').trim();
              if (!id) continue;
              const cleanId = id.startsWith('models/') ? id.slice('models/'.length) : id;
              if (!seen.has(cleanId)) {
                seen.set(cleanId, {
                  id: cleanId,
                  ownedBy: typeof item?.owned_by === 'string' ? item.owned_by : undefined,
                  source: 'provider',
                });
              }
            }
            fetchedLive = seen.size > 0;
            if (!fetchedLive) note = 'Provider responded but returned no model entries';
          } else {
            note = `Provider /models returned HTTP ${res.status}`;
          }
        } catch (err: any) {
          note = err?.name === 'TimeoutError'
            ? 'Provider /models timed out; showing configured models'
            : /blocked|Invalid baseUrl/i.test(String(err?.message ?? ''))
              ? String(err.message)
              : 'Provider /models unreachable; showing configured models';
        } finally {
          await dispatcher?.close().catch(() => undefined);
        }
      }

      // Always include active, configured, env, and profile models so switcher is useful
      const configuredCandidates = [
        activeModel,
        cfg?.models?.chatModel,
        cfg?.models?.fastModel,
        cfg?.models?.workerModel,
        cfg?.models?.workerQuickModel,
        cfg?.models?.summaryModel,
        process.env.OPENAI_MODEL,
        ...deps.profiles.list().map((p) => p.model),
      ];
      for (const candidate of configuredCandidates) {
        const id = typeof candidate === 'string' ? candidate.trim() : '';
        if (!id || seen.has(id)) continue;
        seen.set(id, { id, source: 'configured' });
      }

      const models = Array.from(seen.values()).sort((a, b) => {
        if (a.id === activeModel) return -1;
        if (b.id === activeModel) return 1;
        if (a.source !== b.source) return a.source === 'provider' ? -1 : 1;
        return a.id.localeCompare(b.id);
      });

      reply(200, {
        provider,
        providerSource,
        baseUrl,
        baseUrlSource,
        activeModel,
        activeModelSource,
        fetchedLive,
        note: note || undefined,
        models,
      });
      return true;
    }

    if (path === '/api/providers/model') {
      if (method !== 'PUT' && method !== 'POST') return notAllowed();
      const profile = profileParam(ctx);
      if (profile === null) return true;
      const body = obj(await ctx.readJson());
      const model = typeof body?.model === 'string' ? body.model.trim() : '';
      if (!model || model.length > 200 || /[\x00-\x1f\x7f]/.test(model)) {
        return reply(400, { error: 'Valid model ID is required (1..200 chars)', code: 'CONFIG_VALIDATION_ERROR', field: 'model' }), true;
      }
      if (profile) {
        withProfileManager(ctx, profile, (m) => m.updateConfig({ models: { chatModel: model } }), true);
        deps.profiles.update(profile, { model });
        reply(200, {
          ok: true,
          activeModel: model,
          activeModelSource: 'override',
          reloadRequired: true,
          hotReloaded: false,
        });
        return true;
      }
      const updateRes = deps.configManager.updateConfig({ models: { chatModel: model } });
      const activeId = deps.profiles.getActiveId();
      if (activeId && deps.profiles.get(activeId)) {
        try {
          deps.profiles.update(activeId, { model });
        } catch {
          /* built-in or immutable profile metadata is optional */
        }
      }
      const resolved = deps.configManager.resolveField('models', 'chatModel');
      const resolvedModel = typeof resolved.value === 'string' ? resolved.value : model;
      const providerRes = deps.configManager.resolveField('providers', 'chatSelector');
      const usesBuilderChat =
        providerRes.value === 'builder' || runtimeConfig.generation?.chat?.provider === 'builder';
      const hotReloaded =
        deps.configManager.hasRuntimeConfig() &&
        !updateRes.restartRequired.includes('models.chatModel') &&
        !usesBuilderChat &&
        runtimeConfig.model === resolvedModel;
      reply(200, {
        ok: true,
        activeModel: resolvedModel,
        activeModelSource: resolved.source,
        reloadRequired: !hotReloaded,
        hotReloaded,
      });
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
