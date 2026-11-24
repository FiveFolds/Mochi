import type { RouteContext, RouteHandler } from './types.js';
import { SkillError, CAUTION_SKILL_CONTENT_BYTES } from '../skills.js';

export const routes: RouteHandler = async (ctx: RouteContext) => {
  const { path, method, deps, reply } = ctx;
  const store = deps.skills;
  try {
    if (path === '/api/tools/toolsets') {
      if (method !== 'GET') return false;
      reply(200, { toolsets: store.listToolsets() });
      return true;
    }
    if (path !== '/api/skills' && !path.startsWith('/api/skills/')) return false;
    let segs: string[];
    try { segs = path.split('/').slice(3).map((s) => decodeURIComponent(s)); } catch { reply(400, { error: 'Bad path encoding' }); return true; }
    const body = async (): Promise<Record<string, any>> => {
      const b = await ctx.readJson(1024 * 1024);
      if (!b || typeof b !== 'object' || Array.isArray(b)) throw new SkillError('Body must be a JSON object', 400, 'INVALID_INPUT');
      return b;
    };
    const checkSize = (c: unknown) => {
      if (typeof c === 'string' && Buffer.byteLength(c) > CAUTION_SKILL_CONTENT_BYTES) throw new SkillError('Skill content too large', 413, 'PAYLOAD_TOO_LARGE');
    };
    if (segs.length === 0) {
      if (method === 'GET') {
        const q = ctx.url.searchParams;
        const filter: any = {};
        if (q.get('category')) filter.category = q.get('category');
        if (q.get('enabled') === 'true') filter.enabled = true;
        if (q.get('enabled') === 'false') filter.enabled = false;
        if (q.get('provenance')) filter.provenance = q.get('provenance');
        if (q.get('tag')) filter.tag = q.get('tag');
        if (q.get('search')) filter.search = q.get('search');
        reply(200, { skills: store.list(filter) });
        return true;
      }
      if (method === 'POST') {
        const b = await body();
        checkSize(b.content);
        reply(201, store.create(b as any));
        return true;
      }
      return false;
    }
    const id = segs[0] as string;
    if (segs.length === 1) {
      if (method === 'GET') {
        const s = store.get(id);
        if (!s) { reply(404, { error: `Skill "${id}" not found`, code: 'NOT_FOUND' }); return true; }
        reply(200, s);
        return true;
      }
      if (method === 'DELETE') { store.delete(id); reply(200, { ok: true, id }); return true; }
      return false;
    }
    if (segs.length === 2 && (method === 'PUT' || method === 'POST')) {
      const sub = segs[1];
      if (sub === 'content') {
        const b = await body();
        checkSize(b.content);
        const actor = b.actor === undefined ? 'user' : b.actor;
        if (actor !== 'user' && actor !== 'agent') throw new SkillError('actor must be user or agent', 400, 'INVALID_INPUT');
        if (typeof b.content !== 'string') throw new SkillError('content must be a string', 400, 'INVALID_INPUT');
        reply(200, store.updateContent(id, b.content, actor));
        return true;
      }
      if (sub === 'toggle') {
        const b = await body();
        reply(200, store.setEnabled(id, b.enabled));
        return true;
      }
      if (sub === 'lock') {
        const b = await body();
        reply(200, store.setLocked(id, b.locked));
        return true;
      }
    }
    return false;
  } catch (err) {
    if (err instanceof SkillError) { reply(err.status, { error: err.message, code: err.code }); return true; }
    throw err;
  }
};
