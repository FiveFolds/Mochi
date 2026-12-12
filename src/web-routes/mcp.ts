import type { RouteContext, RouteHandler } from './types.js';
import { HttpError } from './types.js';

interface CatalogEntry {
  id: string;
  name: string;
  description: string;
  transport: 'stdio' | 'http' | 'sse';
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  url?: string;
  headers?: Record<string, string>;
  authType?: 'none' | 'bearer' | 'oauth';
}

export const MCP_CATALOG: CatalogEntry[] = [
  { id: 'filesystem', name: 'filesystem', description: 'Read and write files in a directory (official reference server)', transport: 'stdio', command: 'npx', args: ['-y', '@modelcontextprotocol/server-filesystem', '.'] },
  { id: 'fetch', name: 'fetch', description: 'Fetch web pages and convert them to markdown', transport: 'stdio', command: 'uvx', args: ['mcp-server-fetch'] },
  { id: 'memory', name: 'memory', description: 'Knowledge-graph based persistent memory', transport: 'stdio', command: 'npx', args: ['-y', '@modelcontextprotocol/server-memory'] },
  { id: 'sequential-thinking', name: 'sequential-thinking', description: 'Dynamic step-by-step problem solving', transport: 'stdio', command: 'npx', args: ['-y', '@modelcontextprotocol/server-sequential-thinking'] },
  { id: 'github', name: 'github', description: 'GitHub repositories, issues and pull requests', transport: 'stdio', command: 'npx', args: ['-y', '@modelcontextprotocol/server-github'], env: { GITHUB_PERSONAL_ACCESS_TOKEN: '${MCP_ENV_GITHUB_PERSONAL_ACCESS_TOKEN}' } },
  { id: 'brave-search', name: 'brave-search', description: 'Web search through the Brave Search API', transport: 'stdio', command: 'npx', args: ['-y', '@modelcontextprotocol/server-brave-search'], env: { BRAVE_API_KEY: '${MCP_ENV_BRAVE_API_KEY}' } },
  { id: 'playwright', name: 'playwright', description: 'Browser automation with Playwright', transport: 'stdio', command: 'npx', args: ['-y', '@playwright/mcp@latest'] },
  { id: 'context7', name: 'context7', description: 'Up-to-date library documentation', transport: 'http', url: 'https://mcp.context7.com/mcp', authType: 'none' },
];

function errStatus(e: unknown): { status: number; body: Record<string, unknown> } {
  const any = e as any;
  if (e instanceof HttpError) return { status: e.status, body: { error: e.message } };
  const status = typeof any?.statusCode === 'number' ? any.statusCode : typeof any?.status === 'number' ? any.status : 500;
  const message = status >= 500 && !(any?.name === 'McpError') ? 'Internal error' : String(any?.message ?? 'Error');
  return { status, body: { error: message } };
}

function object(body: unknown): Record<string, any> {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new HttpError(400, 'JSON object required');
  return body as Record<string, any>;
}

export const routes: RouteHandler = async (ctx: RouteContext) => {
  const { path, method, deps, reply } = ctx;
  if (path !== '/api/mcp' && !path.startsWith('/api/mcp/')) return false;
  const m = deps.mcp;
  try {
    if (path === '/api/mcp/servers') {
      if (method === 'GET') { reply(200, { servers: m.list() }); return true; }
      if (method === 'POST') {
        const body = object(await ctx.readJson());
        reply(201, m.add(body as any));
        return true;
      }
      return false;
    }
    if (path === '/api/mcp/catalog') {
      if (method !== 'GET') return false;
      reply(200, { catalog: MCP_CATALOG });
      return true;
    }
    if (path === '/api/mcp/catalog/install') {
      if (method !== 'POST') return false;
      const body = object(await ctx.readJson());
      const entry = MCP_CATALOG.find((c) => c.id === (body.id ?? body.template ?? body.catalogId));
      if (!entry) throw new HttpError(404, 'Catalog entry not found');
      const name = typeof body.name === 'string' && body.name ? body.name : entry.name;
      const input: Record<string, unknown> = {
        name, transport: entry.transport, enabled: body.enabled !== false,
        ...(entry.command ? { command: entry.command } : {}),
        ...(entry.args ? { args: Array.isArray(body.args) ? body.args : entry.args } : {}),
        ...(entry.url ? { url: entry.url } : {}),
        ...(entry.authType ? { authType: entry.authType } : {}),
      };
      const env = { ...(entry.env ?? {}), ...(body.env && typeof body.env === 'object' ? body.env : {}) };
      if (Object.keys(env).length) input.env = env;
      const headers = { ...(entry.headers ?? {}), ...(body.headers && typeof body.headers === 'object' ? body.headers : {}) };
      if (Object.keys(headers).length) input.headers = headers;
      reply(201, m.add(input as any));
      return true;
    }
    const sm = /^\/api\/mcp\/servers\/([^/]+)(?:\/(enabled|test))?$/.exec(path);
    if (!sm) return false;
    let name: string;
    try { name = decodeURIComponent(sm[1]!); } catch { reply(400, { error: 'Invalid server name' }); return true; }
    const sub = sm[2];
    if (!sub) {
      if (method === 'GET') { reply(200, m.get(name)); return true; }
      if (method === 'PUT' || method === 'PATCH') {
        const body = object(await ctx.readJson());
        const { name: _n, ...patch } = body;
        reply(200, m.update(name, patch));
        return true;
      }
      if (method === 'DELETE') { m.remove(name); reply(200, { ok: true, name }); return true; }
      return false;
    }
    if (sub === 'enabled') {
      if (method !== 'PUT' && method !== 'POST' && method !== 'PATCH') return false;
      const body = object(await ctx.readJson());
      if (typeof body.enabled !== 'boolean') throw new HttpError(400, "'enabled' must be a boolean");
      reply(200, m.setEnabled(name, body.enabled));
      return true;
    }
    if (method !== 'POST') return false;
    m.get(name); // 404 if unknown
    reply(200, await m.testConnection(name));
    return true;
  } catch (e) {
    const { status, body } = errStatus(e);
    reply(status, body);
    return true;
  }
};
