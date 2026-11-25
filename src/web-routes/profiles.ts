import type { RouteContext, RouteHandler } from './types.js';
import { ProfileError, type Profile } from '../profiles.js';

function maskProfile(p: Profile): Profile {
  if (!p.env) return p;
  const env: Record<string, string> = {};
  for (const k of Object.keys(p.env)) env[k] = '***';
  return { ...p, env };
}

function obj(body: unknown): Record<string, any> {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new ProfileError(400, 'VALIDATION_ERROR', 'Body must be a JSON object');
  return body as Record<string, any>;
}

export const routes: RouteHandler = async (ctx: RouteContext) => {
  const { path, method, deps, reply } = ctx;
  if (path !== '/api/profiles' && !path.startsWith('/api/profiles/')) return false;
  const store = deps.profiles;
  const segs = path.split('/').slice(3); // after /api/profiles
  let decoded: string[];
  try { decoded = segs.map((s) => decodeURIComponent(s)); } catch { reply(400, { error: 'Bad path encoding' }); return true; }
  try {
    if (decoded.length === 0) {
      if (method === 'GET') { reply(200, { profiles: store.list().map(maskProfile), active: store.getActiveId() }); return true; }
      if (method === 'POST') { reply(201, maskProfile(store.create(obj(await ctx.readJson()) as any))); return true; }
      return false;
    }
    const [first, second] = decoded as [string, string | undefined];
    if (decoded.length === 1 && first === 'active') {
      if (method === 'GET') { const p = store.getActive(); reply(200, { id: p.id, active: p.id, profile: maskProfile(p) }); return true; }
      if (method === 'POST' || method === 'PUT') {
        const b = obj(await ctx.readJson());
        const p = store.setActive(typeof b.id === 'string' ? b.id : '');
        reply(200, { ok: true, id: p.id, active: p.id, profile: maskProfile(p) });
        return true;
      }
      return false;
    }
    if (decoded.length === 1 && first === 'import') {
      if (method !== 'POST') return false;
      const raw = await ctx.readJson(2 * 1024 * 1024);
      const q = ctx.url.searchParams;
      const opts: any = {};
      if (q.get('id')) opts.id = q.get('id');
      if (q.get('onConflict')) opts.onConflict = q.get('onConflict');
      if (q.get('overwrite') === 'true') opts.overwrite = true;
      reply(201, maskProfile(store.importProfile(raw, opts)));
      return true;
    }
    if (decoded.length === 1) {
      if (method === 'GET') {
        const p = store.get(first);
        if (!p) { reply(404, { error: `Profile "${first}" not found`, code: 'PROFILE_NOT_FOUND' }); return true; }
        reply(200, maskProfile(p));
        return true;
      }
      if (method === 'PATCH' || method === 'PUT') { reply(200, maskProfile(store.update(first, obj(await ctx.readJson()) as any))); return true; }
      if (method === 'DELETE') { store.delete(first); reply(200, { ok: true, id: first }); return true; }
      return false;
    }
    if (decoded.length === 2 && second) {
      if (second === 'soul') {
        if (method === 'GET') { reply(200, { id: first, soul: store.getSoul(first) }); return true; }
        if (method === 'PUT' || method === 'POST') {
          const b = obj(await ctx.readJson(1024 * 1024));
          if (typeof b.soul !== 'string') throw new ProfileError(400, 'VALIDATION_ERROR', 'soul must be a string');
          reply(200, maskProfile(store.setSoul(first, b.soul)));
          return true;
        }
        return false;
      }
      if (second === 'model' && (method === 'PUT' || method === 'POST')) {
        const b = obj(await ctx.readJson());
        const patch: any = {};
        if (b.model !== undefined) patch.model = b.model;
        if (b.provider !== undefined) patch.provider = b.provider;
        if (patch.model !== undefined && patch.model !== null && typeof patch.model !== 'string') throw new ProfileError(400, 'VALIDATION_ERROR', 'model must be a string');
        reply(200, maskProfile(store.update(first, patch)));
        return true;
      }
      if (second === 'description' && (method === 'PUT' || method === 'POST')) {
        const b = obj(await ctx.readJson());
        if (typeof b.description !== 'string') throw new ProfileError(400, 'VALIDATION_ERROR', 'description must be a string');
        reply(200, maskProfile(store.update(first, { description: b.description })));
        return true;
      }
      if (second === 'export' && (method === 'POST' || method === 'GET')) {
        reply(200, store.exportProfile(first));
        return true;
      }
    }
    return false;
  } catch (err) {
    if (err instanceof ProfileError) { reply(err.status, { error: err.message, code: err.code }); return true; }
    throw err;
  }
};
