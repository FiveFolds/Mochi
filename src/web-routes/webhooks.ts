import type { RouteContext, RouteHandler, WebRouteDeps } from './types.js';
import { HttpError } from './types.js';

const wired = new WeakSet<object>();

function wire(deps: WebRouteDeps): void {
  if (wired.has(deps.webhooks)) return;
  wired.add(deps.webhooks);
  deps.webhooks.setHandlers({
    onDeliver: async (c) => {
      if (c.subscription.deliver === 'web') await deps.sendToWebChat(c.text);
    },
    onTriggerAgent: async (c) => {
      const id = `webhook-${c.deliveryId ?? Date.now()}`;
      deps.dispatchMessage({
        transport: 'web',
        chatId: deps.owner,
        id,
        sender: `webhook:${c.subscription.name}`,
        senderId: deps.owner,
        text: c.renderedPrompt,
        isGroup: false,
        timestamp: Date.now(),
      });
    },
  });
}

function errStatus(e: unknown): { status: number; body: Record<string, unknown> } {
  const any = e as any;
  if (e instanceof HttpError) return { status: e.status, body: { error: e.message } };
  if (typeof any?.status === 'number') {
    const body: Record<string, unknown> = { error: String(any.message ?? 'Error') };
    if (typeof any.code === 'string') body.code = any.code;
    return { status: any.status, body };
  }
  return { status: 500, body: { error: 'Internal error' } };
}

function object(body: unknown): Record<string, any> {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new HttpError(400, 'JSON object required');
  return body as Record<string, any>;
}

export const routes: RouteHandler = async (ctx: RouteContext) => {
  const { path, method, deps, reply } = ctx;
  if (path !== '/api/webhooks' && !path.startsWith('/api/webhooks/')) return false;
  wire(deps);
  const w = deps.webhooks;
  try {
    if (path === '/api/webhooks') {
      if (method === 'GET') {
        const list = w.list();
        reply(200, { subscriptions: list, webhooks: list });
        return true;
      }
      if (method === 'POST') {
        const body = object(await ctx.readJson());
        const { subscription, secret } = w.create(body as any);
        reply(201, { ...subscription, subscription, secret });
        return true;
      }
      return false;
    }
    if (path.startsWith('/api/webhooks/in/')) {
      if (method !== 'POST') return false;
      let name: string;
      try { name = decodeURIComponent(path.slice('/api/webhooks/in/'.length)); } catch { reply(404, { error: 'Not found' }); return true; }
      // Drain up to 4MB so oversize payloads get a clean 413 from the manager.
      const raw = await ctx.readRaw(4 * 1024 * 1024);
      const result = await w.handleInbound(name, ctx.req.headers, raw);
      reply(result.duplicate ? 200 : 202, result);
      return true;
    }
    if (path === '/api/webhooks/enable') return false;
    if (path === '/api/webhooks/deliveries') {
      if (method !== 'GET') return false;
      const limit = Number(ctx.url.searchParams.get('limit') ?? 100);
      reply(200, { deliveries: w.getDeliveries(undefined, Number.isFinite(limit) && limit > 0 ? Math.min(limit, 500) : 100) });
      return true;
    }
    const sm = /^\/api\/webhooks\/([^/]+)(?:\/(enabled|test|deliveries))?$/.exec(path);
    if (!sm) return false;
    let name: string;
    try { name = decodeURIComponent(sm[1]!); } catch { reply(400, { error: 'Invalid webhook name' }); return true; }
    const sub = sm[2];
    if (!sub) {
      if (method === 'GET') {
        const s = w.get(name);
        if (!s) { reply(404, { error: 'Webhook not found' }); return true; }
        reply(200, s);
        return true;
      }
      if (method === 'DELETE') {
        if (!w.delete(name)) { reply(404, { error: 'Webhook not found' }); return true; }
        reply(200, { ok: true, name });
        return true;
      }
      return false;
    }
    if (sub === 'enabled') {
      if (method !== 'PUT' && method !== 'POST' && method !== 'PATCH') return false;
      const body = object(await ctx.readJson());
      if (typeof body.enabled !== 'boolean') throw new HttpError(400, "'enabled' must be a boolean");
      reply(200, w.setEnabled(name, body.enabled));
      return true;
    }
    if (sub === 'test') {
      if (method !== 'POST') return false;
      if (!w.get(name)) { reply(404, { error: 'Webhook not found' }); return true; }
      const delivery = await w.testFire(name);
      reply(200, { ok: delivery.ok, delivery });
      return true;
    }
    if (method !== 'GET') return false;
    if (!w.get(name)) { reply(404, { error: 'Webhook not found' }); return true; }
    const limit = Number(ctx.url.searchParams.get('limit') ?? 100);
    reply(200, { deliveries: w.getDeliveries(name, Number.isFinite(limit) && limit > 0 ? Math.min(limit, 500) : 100) });
    return true;
  } catch (e) {
    const { status, body } = errStatus(e);
    reply(status, body);
    return true;
  }
};
