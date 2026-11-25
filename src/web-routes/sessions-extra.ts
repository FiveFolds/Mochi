import { randomUUID } from 'node:crypto';
import type { RouteContext, RouteHandler, WebRouteDeps } from './types.js';
import { HttpError } from './types.js';
import { redactCredentials } from '../credentials.js';

interface Msg { id: string; role: 'user' | 'assistant'; text: string }

async function transcript(deps: WebRouteDeps, id: string): Promise<Msg[]> {
  const live = deps.getEntries(id);
  if (live.length) return live.map(m => ({ id: m.id, role: m.role, text: redactCredentials(m.text) }));
  if (deps.history) {
    try {
      const r = await deps.history.lookup('web:' + deps.owner, deps.owner, { session: id, limit: 200, order: 'earliest' });
      return r.messages.map(m => ({ id: m.id || randomUUID(), role: m.role as Msg['role'], text: redactCredentials(m.text) }));
    } catch { /* fall through */ }
  }
  return [];
}

async function known(deps: WebRouteDeps, id: string) {
  return (await deps.sessions.list(deps.scope())).find(s => s.id === id);
}

export const routes: RouteHandler = async (ctx: RouteContext) => {
  const { path, method, deps, reply } = ctx;
  if (path !== '/api/sessions' && !path.startsWith('/api/sessions/')) return false;
  const sc = deps.scope();
  if (path === '/api/sessions/search') {
    if (method !== 'GET') return false;
    const q = (ctx.url.searchParams.get('q') ?? '').trim().toLowerCase();
    if (!q) throw new HttpError(400, 'q is required');
    if (q.length > 200) throw new HttpError(400, 'q too long');
    const results: unknown[] = [];
    for (const s of await deps.sessions.list(sc)) {
      const msgs = await transcript(deps, s.id);
      const hit = msgs.find(m => m.text.toLowerCase().includes(q));
      if (s.title.toLowerCase().includes(q) || hit) results.push({ ...s, snippet: hit ? hit.text.slice(0, 160) : '' });
    }
    reply(200, { query: q, results, sessions: results });
    return true;
  }
  if (path === '/api/sessions/stats') {
    if (method !== 'GET') return false;
    const list = await deps.sessions.list(sc);
    let totalMessages = 0;
    for (const s of list) totalMessages += Math.max(s.count, (await transcript(deps, s.id)).length);
    reply(200, { totalSessions: list.length, totalMessages, activeSessionId: await deps.sessions.active(sc), lastActivityAt: list.reduce((a, s) => Math.max(a, s.lastAt), 0) });
    return true;
  }
  if (path === '/api/sessions/import') {
    if (method !== 'POST') return false;
    const body = await ctx.readJson(4 * 1024 * 1024);
    if (!body || typeof body !== 'object' || !Array.isArray(body.messages)) throw new HttpError(400, 'messages array required');
    if (body.messages.length > 500) throw new HttpError(413, 'too many messages');
    const msgs: Msg[] = [];
    for (const m of body.messages) {
      if (!m || (m.role !== 'user' && m.role !== 'assistant') || typeof m.text !== 'string') throw new HttpError(400, 'invalid message');
      msgs.push({ id: randomUUID(), role: m.role, text: redactCredentials(m.text).slice(0, 8000) });
    }
    const title = typeof body.title === 'string' ? body.title : 'Imported';
    const id = await deps.sessions.add(sc, Date.now(), title, msgs.length);
    deps.seedSession(id, msgs);
    reply(201, { id, title, count: msgs.length });
    return true;
  }
  if (path === '/api/sessions/bulk-delete') {
    if (method !== 'POST') return false;
    const body = await ctx.readJson();
    if (!Array.isArray(body?.ids) || body.ids.length > 100 || body.ids.some((i: unknown) => typeof i !== 'string')) throw new HttpError(400, 'ids array required');
    let deleted = 0;
    for (const id of body.ids as string[]) if (await deps.sessions.delete(sc, id)) deleted++;
    await deps.resyncSessions();
    reply(200, { deleted });
    return true;
  }
  const m = /^\/api\/sessions\/([^/]+)(?:\/(messages|export))?$/.exec(path);
  if (!m) return false;
  const sub = m[2];
  if (!sub && method !== 'PATCH') return false;
  if (sub && method !== 'GET') return false;
  let id: string;
  try { id = decodeURIComponent(m[1]!); } catch { throw new HttpError(400, 'Invalid session id'); }
  const session = await known(deps, id);
  if (!session) { reply(404, { error: 'Session not found' }); return true; }
  if (!sub) {
    const body = await ctx.readJson();
    if (typeof body?.title !== 'string' || !body.title.trim()) throw new HttpError(400, 'title required');
    await deps.sessions.rename(sc, id, body.title);
    reply(200, { ...(await known(deps, id)) });
    return true;
  }
  const messages = await transcript(deps, id);
  if (sub === 'messages') { reply(200, { id, messages }); return true; }
  reply(200, { version: 1, id, title: session.title, createdAt: session.createdAt, exportedAt: Date.now(), messages: messages.map(({ role, text }) => ({ role, text })) });
  return true;
};
