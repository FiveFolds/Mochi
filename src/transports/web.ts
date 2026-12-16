import { createServer, type Server, type IncomingMessage as HttpIncomingMessage, type ServerResponse } from 'node:http';
import { spawn, type ChildProcess } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { promises as fs, createReadStream } from 'node:fs';
import { resolve, join, relative, sep, basename, extname, isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';
import { EventEmitter } from 'node:events';
import { WebSocketServer, WebSocket } from 'ws';
import type { IncomingMessage, Transport } from '../types.js';
import { redactCredentials } from '../credentials.js';
import { sessions as defaultSessions, type SessionsStore, type Session } from '../sessions.js';
import type { HistoryStore } from '../history.js';
import { config } from '../config.js';
import { ConfigManager } from '../config-manager.js';
import { EnvManager } from '../env-manager.js';
import { ProfilesStore } from '../profiles.js';
import { SkillsStore } from '../skills.js';
import { McpManager } from '../mcp.js';
import { WebhooksManager } from '../webhooks.js';
import { WebAuthManager, safeEqual } from '../web-auth.js';
import type { LocalDevices } from '../local-devices.js';
import { handleDashboardRoute, HttpError, PUBLIC_PREFIXES, type WebRouteDeps, type RouteContext } from '../web-routes/index.js';

export const webEvents = new EventEmitter();

export interface DebugWebConfig {
  host: string;
  port: number;
  owner: string;
  token: string;
  staticDir?: string;
  workspaceDir?: string;
}

export interface WebTransportOptions {
  tunnelEnabled?: boolean;
  sessions?: SessionsStore;
  history?: HistoryStore;
  workspaceRoot?: string;
  staticDir?: string;
  dataDir?: string;
  envPath?: string;
  advancedEnvPath?: string;
  /** Injectable subsystems (default: created per-transport from dataDir/envPath). */
  env?: EnvManager;
  configManager?: ConfigManager;
  profiles?: ProfilesStore;
  skills?: SkillsStore;
  mcp?: McpManager;
  webhooks?: WebhooksManager;
  localDevices?: LocalDevices | null;
}

export interface SessionSummary extends Session {
  active: boolean;
}

export interface WorkspaceFileEntry {
  name: string;
  path: string;
  isDirectory: boolean;
  size?: number;
}

export function debugWebConfig(env: NodeJS.ProcessEnv = process.env): DebugWebConfig | undefined {
  if (env.DEBUG_WEBCHAT !== '1') return;
  const host = env.DEBUG_WEBCHAT_HOST || '127.0.0.1';
  const port = Number(env.DEBUG_WEBCHAT_PORT ?? 47863);
  const owner = env.DEBUG_WEBCHAT_OWNER_ID || '';
  const explicitToken = env.DEBUG_WEBCHAT_TOKEN?.trim() || '';
  const isLoopback = ['127.0.0.1', '::1'].includes(host);
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error('Invalid DEBUG_WEBCHAT_PORT');
  if (!/^[1-9]\d{0,19}$/.test(owner)) throw new Error('DEBUG_WEBCHAT_OWNER_ID must be numeric');
  if (!isLoopback && explicitToken.length < 32) {
    throw new Error('DEBUG_WEBCHAT_TOKEN (at least 32 characters) required for non-loopback bind');
  }
  const token = explicitToken || randomBytes(32).toString('hex');
  const staticDir = env.DEBUG_WEBCHAT_STATIC_DIR;
  const workspaceDir = env.DEBUG_WEBCHAT_WORKSPACE_DIR;
  return { host, port, owner, token, ...(staticDir ? { staticDir } : {}), ...(workspaceDir ? { workspaceDir } : {}) };
}

interface Entry {
  id: string;
  role: 'user' | 'assistant';
  text: string;
}

interface ClientConnection {
  ws: WebSocket;
  authenticated: boolean;
  isAlive: boolean;
  authTimer?: NodeJS.Timeout;
}

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.webp': 'image/webp',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ttf': 'font/ttf',
  '.txt': 'text/plain; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
};

const CSP_HEADER = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self' ws: wss:; img-src 'self' data: https:; font-src 'self' data:; base-uri 'none'; frame-ancestors 'none'";
const SVG_CSP_HEADER = "default-src 'none'; script-src 'none'; style-src 'unsafe-inline'; sandbox";

async function parseJsonBody(req: HttpIncomingMessage, maxSize: number = 32768): Promise<any> {
  let body = '';
  for await (const chunk of req) {
    body += chunk.toString();
    if (Buffer.byteLength(body) > maxSize) throw new Error('PAYLOAD_TOO_LARGE');
  }
  return body.trim() ? JSON.parse(body) : {};
}

async function readBody(req: HttpIncomingMessage, maxSize: number): Promise<string> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += buf.length;
    if (size > maxSize) throw new Error('PAYLOAD_TOO_LARGE');
    chunks.push(buf);
  }
  return Buffer.concat(chunks).toString('utf-8');
}

export class DebugWebTransport implements Transport {
  readonly name = 'web' as const;
  private server?: Server;
  private wss?: WebSocketServer;
  private tunnel?: ChildProcess;
  private publicOrigin?: string;
  private boundPort?: number;
  private entries: Entry[] = [];
  private sessionEntries: Map<string, Entry[]> = new Map();
  private activeSessionId: string = '';
  private clients = new Set<ClientConnection>();
  private heartbeatInterval?: NodeJS.Timeout;
  private onMessageCallback?: (message: IncomingMessage) => void;
  private readonly tunnelEnabled: boolean;
  private readonly sessions: SessionsStore;
  private readonly history?: HistoryStore;
  private readonly workspaceRoot: string;
  private readonly staticDir: string;
  private readonly deps: WebRouteDeps;
  private readonly webAuth: WebAuthManager;
  private readonly startedAt = Date.now();
  private eventListeners: Array<{ event: string; listener: (...args: any[]) => void }> = [];

  get port(): number {
    return this.boundPort ?? this.config.port;
  }

  constructor(
    readonly config: DebugWebConfig,
    tunnelOrOptions?: boolean | WebTransportOptions,
    sessionsStore?: SessionsStore,
    historyStore?: HistoryStore
  ) {
    let opts: WebTransportOptions = {};
    if (typeof tunnelOrOptions === 'boolean') {
      opts = { tunnelEnabled: tunnelOrOptions, sessions: sessionsStore, history: historyStore };
    } else if (tunnelOrOptions) {
      opts = tunnelOrOptions;
    }
    this.tunnelEnabled = opts.tunnelEnabled ?? false;
    this.sessions = opts.sessions ?? defaultSessions;
    this.history = opts.history;
    this.workspaceRoot = resolve(opts.workspaceRoot ?? config.workspaceDir ?? process.cwd());
    this.staticDir = resolve(opts.staticDir ?? config.staticDir ?? fileURLToPath(new URL('../../static', import.meta.url)));
    this.deps = this.createDeps(opts);
    this.webAuth = new WebAuthManager(this.deps.dataDir);
  }

  /** Services shared by the dashboard route handlers (src/web-routes). */
  getDeps(): WebRouteDeps {
    return this.deps;
  }

  private createDeps(opts: WebTransportOptions): WebRouteDeps {
    const dataDir = resolve(opts.dataDir ?? process.env.DATA_DIR ?? config.dataDir);
    const envPath = resolve(opts.envPath ?? process.env.DOTENV_CONFIG_PATH ?? '.env');
    const advancedEnvPath = resolve(opts.advancedEnvPath ?? join(envPath, '..', '.env.advanced'));
    const env = opts.env ?? new EnvManager({ envPath, advancedPath: advancedEnvPath, dataDir });
    const configManager = opts.configManager ?? new ConfigManager({ dataDir, envManager: env });
    const profiles = opts.profiles ?? new ProfilesStore(dataDir);
    const mcp = opts.mcp ?? new McpManager({ dataDir });
    const skills = opts.skills ?? new SkillsStore({
      dataDir,
      getMcpServers: () => mcp.list().map(s => ({ name: s.name, enabled: s.enabled, transport: s.transport } as any)),
    });
    const webhooks = opts.webhooks ?? new WebhooksManager({ dataDir });
    return {
      dataDir, envPath, advancedEnvPath,
      startedAt: this.startedAt,
      owner: this.config.owner,
      host: this.config.host,
      port: () => this.port,
      env, configManager, profiles, skills, mcp, webhooks,
      sessions: this.sessions,
      ...(this.history ? { history: this.history } : {}),
      ...(opts.localDevices !== undefined ? { localDevices: opts.localDevices } : {}),
      scope: () => this.getScope(),
      getActiveSessionId: () => this.activeSessionId,
      switchSession: async (id: string) => {
        const ok = await this.sessions.switch(this.getScope(), id);
        if (!ok) return false;
        this.activeSessionId = id;
        await this.loadEntriesForSession(id);
        return true;
      },
      resyncSessions: async () => {
        const active = await this.sessions.active(this.getScope());
        this.activeSessionId = active;
        this.sessionEntries.delete(active);
        await this.loadEntriesForSession(active);
      },
      getEntries: (sessionId?: string) => (sessionId && sessionId !== this.activeSessionId ? this.sessionEntries.get(sessionId) ?? [] : this.entries),
      seedSession: (id, entries) => { this.sessionEntries.set(id, entries.slice(-500)); },
      broadcast: m => this.broadcast(m),
      dispatchMessage: m => this.onMessageCallback?.(m),
      sendToWebChat: text => this.send(this.config.owner, text),
      transportNames: () => ['web'],
    };
  }

  private append(role: Entry['role'], text: string, id: string = randomUUID()): void {
    const entry: Entry = { id, role, text };
    this.entries.push(entry);
    if (this.entries.length > 500) this.entries.shift();
    if (this.activeSessionId !== undefined) {
      let list = this.sessionEntries.get(this.activeSessionId);
      if (!list) {
        list = [...this.entries];
        this.sessionEntries.set(this.activeSessionId, list);
      } else if (list !== this.entries) {
        list.push(entry);
        if (list.length > 500) list.shift();
      }
    }
  }

  private getScope(): string {
    const isAllowed = Boolean(this.config.owner && config.sandbox?.allowed?.has(this.config.owner));
    return isAllowed ? 'owner:' + this.config.owner : 'web:' + this.config.owner;
  }

  private async loadEntriesForSession(sessionId: string): Promise<void> {
    if (this.history) {
      try {
        const chatKey = 'web:' + this.config.owner;
        const historyResult = await this.history.lookup(chatKey, this.config.owner, {
          session: sessionId,
          limit: 100,
          order: 'earliest',
        });
        this.entries = historyResult.messages.map(m => ({
          id: m.id || randomUUID(),
          role: m.role,
          text: m.text,
        }));
        this.sessionEntries.set(sessionId, this.entries);
        return;
      } catch {
        // fallback to in-memory entries if history lookup fails
      }
    }
    const existing = this.sessionEntries.get(sessionId);
    if (existing) {
      this.entries = existing;
    } else {
      this.entries = [];
      this.sessionEntries.set(sessionId, this.entries);
    }
  }

  private checkAuth(req: HttpIncomingMessage, url: URL): boolean {
    if (!this.config.token) return true;
    const authHeader = req.headers.authorization;
    if (authHeader?.startsWith('Bearer ') && safeEqual(authHeader.slice(7), this.config.token)) return true;
    const qToken = url.searchParams.get('token');
    if (qToken && safeEqual(qToken, this.config.token)) return true;
    if (this.webAuth.verifyCookieHeader(req.headers.cookie)) return true;
    return false;
  }

  private isSensitive(name: string, relPath: string): boolean {
    const parts = relPath.split(/[/\\]/);
    for (const part of parts) {
      const lowerPart = part.toLowerCase();
      if (['.git', 'node_modules', '.agents', '.gemini', '.ssh', '.update-state', 'sandboxes', 'data'].includes(lowerPart)) {
        return true;
      }
    }
    const lower = name.toLowerCase();
    if (lower.startsWith('.env')) return true;
    if (['.key', '.pem', '.pfx', '.p12', '.sqlite', '.sqlite-wal', '.sqlite-shm', '.db'].some(ext => lower.endsWith(ext))) return true;
    if (lower === 'persona.local.md' || lower === 'web-auth.json') return true;
    return false;
  }

  private isBinaryBuffer(buf: Buffer): boolean {
    const len = Math.min(buf.length, 1024);
    for (let i = 0; i < len; i++) {
      if (buf[i] === 0) return true;
    }
    return false;
  }

  private isKnownBinary(file: string): boolean {
    const ext = extname(file).toLowerCase();
    return ['.png', '.jpg', '.jpeg', '.gif', '.webp', '.ico', '.pdf', '.zip', '.tar', '.gz', '.wasm', '.pyc', '.exe', '.so', '.dylib', '.woff', '.woff2', '.ttf'].includes(ext);
  }

  private async serveStatic(
    req: HttpIncomingMessage,
    res: ServerResponse,
    url: URL,
    reply: (status: number, value: unknown) => void
  ): Promise<boolean> {
    let decoded: string;
    try {
      decoded = decodeURIComponent(url.pathname);
    } catch {
      reply(400, { error: 'Invalid URL encoding' });
      return true;
    }
    if (decoded.includes('\0')) {
      reply(400, { error: 'Invalid path' });
      return true;
    }
    const rawPathname = req.url?.split('?')[0] ?? url.pathname;
    if (rawPathname.startsWith('/static/') && !decoded.startsWith('/static/')) {
      reply(403, { error: 'Forbidden' });
      return true;
    }
    if (/(?:^|\/)(?:\.\.|%2e%2e)(?:\/|$)/i.test(rawPathname)) {
      reply(403, { error: 'Forbidden' });
      return true;
    }

    let rel: string;
    if (decoded === '/' || decoded === '/index.html') {
      rel = 'index.html';
    } else if (decoded === '/favicon.ico') {
      rel = 'favicon.ico';
    } else if (decoded.startsWith('/static/')) {
      rel = decoded.slice('/static/'.length);
    } else {
      return false; // Not a static route
    }

    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405, { 'Content-Type': 'application/json', 'Allow': 'GET, HEAD' });
      res.end(JSON.stringify({ error: 'Method not allowed' }));
      return true;
    }

    if (!rel || rel.endsWith('/')) {
      rel = join(rel, 'index.html');
    }

    const target = resolve(this.staticDir, rel);
    const relCheck = relative(this.staticDir, target);
    if (relCheck.startsWith('..') || isAbsolute(relCheck) || (target !== this.staticDir && !target.startsWith(this.staticDir + sep))) {
      reply(403, { error: 'Forbidden' });
      return true;
    }

    let st;
    try {
      st = await fs.stat(target);
    } catch (err: any) {
      if (err?.code === 'ENOENT' || err?.code === 'ENOTDIR') {
        if ((decoded === '/' || decoded === '/index.html') && page) {
          res.writeHead(200, {
            'Content-Type': 'text/html; charset=utf-8',
            'Content-Security-Policy': CSP_HEADER,
            'X-Content-Type-Options': 'nosniff',
            'Referrer-Policy': 'no-referrer',
          });
          res.end(page);
          return true;
        }
        reply(404, { error: 'Not found' });
        return true;
      }
      reply(403, { error: 'Forbidden' });
      return true;
    }

    if (!st.isFile()) {
      reply(403, { error: 'Forbidden' });
      return true;
    }

    try {
      const realTarget = await fs.realpath(target);
      const realStatic = await fs.realpath(this.staticDir);
      if (!realTarget.startsWith(realStatic + sep) && realTarget !== realStatic) {
        reply(403, { error: 'Forbidden' });
        return true;
      }
    } catch {
      reply(403, { error: 'Forbidden' });
      return true;
    }

    const ext = extname(target).toLowerCase();
    const contentType = MIME_TYPES[ext] || 'application/octet-stream';
    const headers: Record<string, string | number> = {
      'Content-Type': contentType,
      'Content-Length': st.size,
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
      'Cache-Control': ext === '.html' ? 'no-cache' : 'public, max-age=3600, must-revalidate',
    };
    if (ext === '.html') {
      headers['Content-Security-Policy'] = CSP_HEADER;
    } else if (ext === '.svg') {
      headers['Content-Security-Policy'] = SVG_CSP_HEADER;
    }

    if (req.method === 'HEAD') {
      res.writeHead(200, headers);
      res.end();
      return true;
    }

    res.writeHead(200, headers);
    const stream = createReadStream(target);
    stream.on('error', () => {
      if (!res.headersSent) reply(500, { error: 'Read error' });
      else res.destroy();
    });
    req.on('close', () => stream.destroy());
    stream.pipe(res);
    return true;
  }

  private broadcast(message: Record<string, unknown>): void {
    const data = JSON.stringify(message);
    for (const client of this.clients) {
      if (client.authenticated && client.ws.readyState === WebSocket.OPEN) {
        try {
          client.ws.send(data);
        } catch {
          // ignore send error
        }
      }
    }
  }

  async start(onMessage: (message: IncomingMessage) => void): Promise<void> {
    this.onMessageCallback = onMessage;
    const cfg = this.config;
    const scope = this.getScope();
    this.activeSessionId = await this.sessions.active(scope);
    await this.loadEntriesForSession(this.activeSessionId);

    this.server = createServer(async (req, res) => {
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('Referrer-Policy', 'no-referrer');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      const reply = (status: number, value: unknown) => {
        if (res.headersSent) { res.end(); return; }
        res.writeHead(status, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(value));
      };
      try {
      const url = new URL(req.url || '/', 'http://localhost');

      const currentPort = this.boundPort ?? cfg.port;
      const host = req.headers.host;
      const expected = (cfg.host.includes(':') ? '[' + cfg.host + ']' : cfg.host) + ':' + currentPort;
      const remote = Boolean(this.publicOrigin && host === new URL(this.publicOrigin).host);
      const wildcard = cfg.host === '0.0.0.0' || cfg.host === '::';
      const isLoopbackMatch = (cfg.host === '127.0.0.1' && host === 'localhost:' + currentPort);
      const hostOk = remote || wildcard || host === expected || isLoopbackMatch;
      const originExpected = remote ? this.publicOrigin : 'http://' + host;
      const originOk = !req.headers.origin || req.headers.origin === originExpected || (isLoopbackMatch && (req.headers.origin === 'http://localhost:' + currentPort || req.headers.origin === 'http://127.0.0.1:' + currentPort));
      if (!hostOk || !originOk) {
        reply(403, { error: 'Invalid host or origin' });
        return;
      }

      // 1. Static file serving (bypasses token auth)
      const rawUrlPath = (req.url || '').split('?')[0] ?? '';
      if (!url.pathname.startsWith('/api/') && url.pathname !== '/messages' && (rawUrlPath.includes('..') || /%2e%2e/i.test(rawUrlPath) || /^\/(?:src|test|cli|config|data|deploy|docs|dist|node_modules|package\.json|tsconfig\.json|\.env)(?:\/|$)/i.test(url.pathname))) {
        reply(403, { error: 'Forbidden' });
        return;
      }
      if (await this.serveStatic(req, res, url, reply)) return;

      const dashCtx: RouteContext = {
        req, res, url, method: req.method || 'GET', path: url.pathname, deps: this.deps, reply,
        readJson: async (max = 262144) => {
          const ct = req.headers['content-type'];
          if (ct && !ct.includes('application/json')) throw new HttpError(415, 'JSON required');
          let raw: string;
          try { raw = await readBody(req, max); } catch (e: any) { throw new HttpError(e?.message === 'PAYLOAD_TOO_LARGE' ? 413 : 400, e?.message === 'PAYLOAD_TOO_LARGE' ? 'Payload too large' : 'Invalid body'); }
          if (!raw.trim()) return {};
          try { return JSON.parse(raw); } catch { throw new HttpError(400, 'Invalid JSON'); }
        },
        readRaw: async (max = 262144) => {
          try { return await readBody(req, max); } catch (e: any) { throw new HttpError(e?.message === 'PAYLOAD_TOO_LARGE' ? 413 : 400, e?.message === 'PAYLOAD_TOO_LARGE' ? 'Payload too large' : 'Invalid body'); }
        },
      };
      const runDashboard = async (): Promise<boolean> => {
        try {
          return await handleDashboardRoute(dashCtx);
        } catch (err: any) {
          if (res.headersSent) { res.end(); return true; }
          if (err instanceof HttpError) reply(err.status, { error: err.message });
          else if (typeof err?.statusCode === 'number' && err.statusCode >= 400 && err.statusCode < 600 && typeof err.toJSON === 'function') reply(err.statusCode, err.toJSON());
          else if (typeof err?.statusCode === 'number' && err.statusCode >= 400 && err.statusCode < 600) reply(err.statusCode, { error: redactCredentials(String(err.message ?? 'Error')) });
          else if (typeof err?.status === 'number' && err.status >= 400 && err.status < 600) reply(err.status, { error: redactCredentials(String(err.message ?? 'Error')) });
          else reply(500, { error: 'Internal error' });
          return true;
        }
      };

      // 1b. Self-authenticated public routes (e.g. signed inbound webhooks + auth status/login/logout)
      if (PUBLIC_PREFIXES.some(p => url.pathname.startsWith(p))) {
        if (await runDashboard()) return;
      }

      if (url.pathname === '/api/auth/status' && req.method === 'GET') {
        reply(200, this.webAuth.getStatus(req.headers.cookie));
        return;
      }
      if (url.pathname === '/api/auth/login' && req.method === 'POST') {
        const clientIp = req.socket?.remoteAddress || 'unknown';
        const rl = this.webAuth.checkRateLimit(clientIp);
        if (!rl.allowed) {
          reply(429, { error: `Too many login attempts. Try again in ${rl.retryAfterSec}s.` });
          return;
        }
        const body = await dashCtx.readJson(8192);
        const credential = String(body?.passwordOrToken ?? body?.token ?? body?.password ?? '').trim();
        const operatorId = typeof body?.operatorId === 'string' ? body.operatorId.trim() : '';
        const keepPaired = body?.keepPaired !== false;
        const tokenMatch = !this.config.token || (credential && safeEqual(credential, this.config.token));
        const passwordMatch = Boolean(credential && this.webAuth.verifyPassword(credential));
        if (!tokenMatch && !passwordMatch) {
          this.webAuth.recordFailure(clientIp);
          reply(401, { error: 'Invalid access token or password.' });
          return;
        }
        this.webAuth.clearFailures(clientIp);
        if (operatorId) this.webAuth.setOperatorName(operatorId);
        const isSecure = Boolean(this.publicOrigin?.startsWith('https://') || req.headers['x-forwarded-proto'] === 'https');
        const label = operatorId || (req.headers['user-agent'] ? String(req.headers['user-agent']).slice(0, 48) : 'Browser');
        const { session, setCookie } = this.webAuth.createSessionCookie(label, keepPaired, isSecure);
        res.writeHead(200, {
          'Content-Type': 'application/json',
          'Set-Cookie': setCookie,
        });
        res.end(JSON.stringify({ ok: true, sessionId: session.id, operatorName: operatorId || undefined }));
        return;
      }
      if (url.pathname === '/api/auth/logout' && req.method === 'POST') {
        const clearCookie = this.webAuth.revokeCookieHeader(req.headers.cookie);
        res.writeHead(200, {
          'Content-Type': 'application/json',
          'Set-Cookie': clearCookie,
        });
        res.end(JSON.stringify({ ok: true }));
        return;
      }

      // 2. Token or session-cookie authentication for all API endpoints
      const hasBearerOrQueryToken =
        !this.config.token ||
        Boolean(req.headers.authorization?.startsWith('Bearer ') && safeEqual(req.headers.authorization.slice(7), this.config.token)) ||
        Boolean(url.searchParams.get('token') && safeEqual(url.searchParams.get('token')!, this.config.token));
      const hasCookieAuth = !hasBearerOrQueryToken && Boolean(this.webAuth.verifyCookieHeader(req.headers.cookie));
      if (!hasBearerOrQueryToken && !hasCookieAuth) {
        reply(401, { error: 'Token required' });
        return;
      }
      // FIND-013: Enforce strict Origin/Sec-Fetch-Site CSRF protection on cookie-authenticated state-changing requests
      const isStateChanging = req.method !== 'GET' && req.method !== 'HEAD' && req.method !== 'OPTIONS';
      if (hasCookieAuth && isStateChanging) {
        const fetchSite = String(req.headers['sec-fetch-site'] || '').toLowerCase();
        const hasValidOrigin = Boolean(req.headers.origin && originOk);
        const refererOrigin = (() => {
          const ref = req.headers.referer;
          if (!ref) return '';
          try { return new URL(ref).origin; } catch { return ''; }
        })();
        const hasValidReferer = Boolean(
          refererOrigin &&
          (refererOrigin === originExpected ||
            (isLoopbackMatch && (refererOrigin === 'http://localhost:' + currentPort || refererOrigin === 'http://127.0.0.1:' + currentPort))),
        );
        if (!hasValidOrigin && !hasValidReferer && fetchSite !== 'same-origin') {
          reply(403, { error: 'CSRF check failed: Origin header required for cookie-authenticated mutations' });
          return;
        }
      }

      // Authenticated Auth Management endpoints
      if (url.pathname === '/api/auth/sessions' && req.method === 'GET') {
        reply(200, { sessions: this.webAuth.listSessions() });
        return;
      }
      if (url.pathname.startsWith('/api/auth/sessions/') && req.method === 'DELETE') {
        const id = decodeURIComponent(url.pathname.slice('/api/auth/sessions/'.length));
        reply(200, { ok: this.webAuth.revokeSession(id) });
        return;
      }
      if (url.pathname === '/api/auth/password' && (req.method === 'PUT' || req.method === 'POST')) {
        const body = await dashCtx.readJson(8192);
        const newPassword = typeof body?.newPassword === 'string' ? body.newPassword : '';
        if (typeof body?.operatorName === 'string') {
          this.webAuth.setOperatorName(body.operatorName);
        }
        if (body?.clear === true) {
          this.webAuth.clearPassword();
          reply(200, { ok: true, passwordConfigured: false });
          return;
        }
        if (newPassword) {
          try {
            this.webAuth.setPassword(newPassword);
          } catch (err: any) {
            reply(400, { error: err?.message || 'Invalid password' });
            return;
          }
        }
        reply(200, { ok: true, passwordConfigured: Boolean(this.webAuth.getStatus(undefined).passwordConfigured) });
        return;
      }
      if (url.pathname === '/api/auth/rotate-token' && req.method === 'POST') {
        const nextToken = randomBytes(32).toString('hex');
        (this.config as { token: string }).token = nextToken;
        this.webAuth.revokeAllSessions();
        try {
          this.deps.env.setEnv('DEBUG_WEBCHAT_TOKEN', nextToken);
        } catch {
          /* ephemeral test dir without writable .env */
        }
        reply(200, { ok: true, token: nextToken });
        return;
      }

      // 3. Dashboard REST endpoints (src/web-routes), then legacy session/workspace/chat endpoints
      if (await runDashboard()) return;

      // GET /api/sessions
      if (url.pathname === '/api/sessions' && req.method === 'GET') {
        const sc = this.getScope();
        const [list, activeId] = await Promise.all([
          this.sessions.list(sc),
          this.sessions.active(sc),
        ]);
        reply(200, list.map(s => ({ ...s, active: s.id === activeId })));
        return;
      }

      // POST /api/sessions
      if (url.pathname === '/api/sessions' && req.method === 'POST') {
        if (req.headers['content-type'] && !req.headers['content-type'].includes('application/json')) {
          reply(415, { error: 'JSON required' });
          return;
        }
        let body: any = {};
        try {
          body = await parseJsonBody(req);
        } catch (err: any) {
          if (err?.message === 'PAYLOAD_TOO_LARGE') {
            reply(413, { error: 'Payload too large' });
          } else {
            reply(400, { error: 'Invalid JSON' });
          }
          return;
        }
        if (!body || typeof body !== 'object' || Array.isArray(body)) {
          reply(400, { error: 'Invalid JSON object' });
          return;
        }
        const title = typeof body.title === 'string' ? body.title : undefined;
        const sc = this.getScope();
        const now = Date.now();
        const id = await this.sessions.start(sc, now, title);
        this.activeSessionId = id;
        this.entries = [];
        this.sessionEntries.set(id, this.entries);
        reply(201, { id, title: title || '', createdAt: now });
        return;
      }

      // POST /api/sessions/:id/switch
      const switchMatch = url.pathname.match(/^\/api\/sessions\/([^/]+)\/switch$/);
      if (switchMatch && req.method === 'POST') {
        const id = decodeURIComponent(switchMatch[1]!);
        const sc = this.getScope();
        const ok = await this.sessions.switch(sc, id);
        if (!ok) {
          reply(404, { success: false, error: 'Session not found' });
          return;
        }
        this.activeSessionId = id;
        await this.loadEntriesForSession(id);
        reply(200, { success: true, active: id });
        return;
      }

      // DELETE /api/sessions/:id
      const deleteMatch = url.pathname.match(/^\/api\/sessions\/([^/]+)$/);
      if (deleteMatch && req.method === 'DELETE') {
        const id = decodeURIComponent(deleteMatch[1]!);
        const sc = this.getScope();
        const ok = await this.sessions.delete(sc, id);
        if (!ok) {
          reply(404, { success: false, error: 'Session not found' });
          return;
        }
        const newActive = await this.sessions.active(sc);
        this.activeSessionId = newActive;
        this.sessionEntries.delete(id);
        await this.loadEntriesForSession(newActive);
        reply(200, { success: true });
        return;
      }

      // GET /api/workspace/files?path=...
      if (url.pathname === '/api/workspace/files' && req.method === 'GET') {
        const reqPath = (url.searchParams.get('path') || '').replace(/^\/+/, '');
        if (reqPath.includes('\0')) {
          reply(400, { error: 'Invalid path' });
          return;
        }
        const targetPath = resolve(this.workspaceRoot, reqPath);
        const relCheck = relative(this.workspaceRoot, targetPath);
        if (relCheck.startsWith('..') || isAbsolute(relCheck) || (relCheck && this.isSensitive(basename(targetPath), relCheck))) {
          reply(403, { error: 'Access denied' });
          return;
        }
        try {
          const realWorkspace = await fs.realpath(this.workspaceRoot);
          const realTarget = await fs.realpath(targetPath);
          if (realTarget !== realWorkspace && !realTarget.startsWith(realWorkspace + sep)) {
            reply(403, { error: 'Access denied' });
            return;
          }
          const relTarget = relative(realWorkspace, realTarget);
          if (relTarget && this.isSensitive(basename(realTarget), relTarget)) {
            reply(403, { error: 'Access denied' });
            return;
          }
          const st = await fs.stat(realTarget);
          if (!st.isDirectory()) {
            reply(400, { error: 'Path is not a directory' });
            return;
          }
          const rawEntries = await fs.readdir(realTarget, { withFileTypes: true });
          const entries: WorkspaceFileEntry[] = [];
          for (const entry of rawEntries) {
            const entryRel = join(relTarget, entry.name);
            if (this.isSensitive(entry.name, entryRel)) continue;
            const fullEntry = join(realTarget, entry.name);
            try {
              const s = await fs.stat(fullEntry);
              entries.push({
                name: entry.name,
                path: entryRel,
                isDirectory: s.isDirectory(),
                size: s.isDirectory() ? undefined : s.size,
              });
            } catch {
              // skip inaccessible entries
            }
          }
          entries.sort((a, b) => (Number(b.isDirectory) - Number(a.isDirectory)) || a.name.localeCompare(b.name));
          reply(200, { path: relTarget, entries });
        } catch (err: any) {
          if (err?.code === 'ENOENT') reply(404, { error: 'Path not found' });
          else reply(500, { error: 'Failed to read directory' });
        }
        return;
      }

      // GET /api/workspace/file?path=...
      if (url.pathname === '/api/workspace/file' && req.method === 'GET') {
        const reqPath = url.searchParams.get('path');
        if (!reqPath) {
          reply(400, { error: 'Path parameter required' });
          return;
        }
        if (reqPath.includes('\0')) {
          reply(400, { error: 'Invalid path' });
          return;
        }
        const cleanPath = reqPath.replace(/^\/+/, '');
        const targetPath = resolve(this.workspaceRoot, cleanPath);
        const relCheck = relative(this.workspaceRoot, targetPath);
        if (relCheck.startsWith('..') || isAbsolute(relCheck) || this.isSensitive(basename(targetPath), relCheck)) {
          reply(403, { error: 'Access denied' });
          return;
        }
        try {
          const realWorkspace = await fs.realpath(this.workspaceRoot);
          const realTarget = await fs.realpath(targetPath);
          if (realTarget !== realWorkspace && !realTarget.startsWith(realWorkspace + sep)) {
            reply(403, { error: 'Access denied' });
            return;
          }
          const relTarget = relative(realWorkspace, realTarget);
          if (this.isSensitive(basename(realTarget), relTarget)) {
            reply(403, { error: 'Access denied' });
            return;
          }
          const st = await fs.stat(realTarget);
          if (st.isDirectory()) {
            reply(400, { error: 'Path is a directory' });
            return;
          }
          if (st.size > 2 * 1024 * 1024) {
            reply(413, { error: 'File exceeds maximum size limit (2MB)', size: st.size });
            return;
          }
          const buf = await fs.readFile(realTarget);
          const isBin = this.isKnownBinary(realTarget) || this.isBinaryBuffer(buf);
          const content = isBin ? '(Binary file)' : redactCredentials(buf.toString('utf-8'));
          reply(200, { path: relTarget, content, size: st.size, isBinary: isBin });
        } catch (err: any) {
          if (err?.code === 'ENOENT') reply(404, { error: 'File not found' });
          else reply(500, { error: 'Failed to read file' });
        }
        return;
      }

      // GET /messages
      if (url.pathname === '/messages' && req.method === 'GET') {
        reply(200, this.entries);
        return;
      }

      // POST /messages
      if (url.pathname === '/messages' && req.method === 'POST') {
        if (req.headers['content-type'] !== 'application/json') {
          reply(415, { error: 'JSON required' });
          return;
        }
        try {
          let body = '';
          for await (const chunk of req) {
            body += chunk.toString();
            if (Buffer.byteLength(body) > 32768) {
              reply(413, { error: 'Message too large' });
              return;
            }
          }
          const data = JSON.parse(body) as { text?: unknown };
          if (!data || typeof data !== 'object' || Array.isArray(data)) {
            reply(400, { error: 'Invalid JSON object' });
            return;
          }
          if (typeof data.text !== 'string' || !data.text.trim() || data.text.length > 8000) {
            reply(400, { error: 'Text required, maximum 8000 characters' });
            return;
          }
          const id = randomUUID();
          onMessage({
            transport: 'web',
            chatId: cfg.owner,
            senderId: cfg.owner,
            sender: 'Debug owner',
            authenticatedOwner: true,
            credentialEligible: false,
            learningEligible: false,
            isGroup: false,
            addressed: true,
            text: data.text,
            id,
            timestamp: Date.now(),
          });
          this.append('user', data.text, id);
          this.broadcast({ type: 'message', sessionId: this.activeSessionId, id, role: 'user', text: data.text });
          reply(202, { id });
        } catch {
          reply(400, { error: 'Message rejected' });
        }
        return;
      }

      reply(404, { error: 'Not found' });
      } catch (err: any) {
        if (res.headersSent) { res.end(); return; }
        if (err instanceof HttpError) reply(err.status, { error: err.message });
        else if (typeof err?.statusCode === 'number' && err.statusCode >= 400 && err.statusCode < 600 && typeof err.toJSON === 'function') reply(err.statusCode, err.toJSON());
        else if (typeof err?.statusCode === 'number' && err.statusCode >= 400 && err.statusCode < 600) reply(err.statusCode, { error: redactCredentials(String(err.message ?? 'Error')) });
        else if (typeof err?.status === 'number' && err.status >= 400 && err.status < 600) reply(err.status, { error: redactCredentials(String(err.message ?? 'Error')) });
        else reply(500, { error: 'Internal error' });
      }
    });

    // Attach WebSocketServer with strict maxPayload to prevent unauthenticated memory exhaustion (FIND-038)
    this.wss = new WebSocketServer({ noServer: true, maxPayload: 1024 * 1024 });
    this.server.on('upgrade', (req, socket, head) => {
      const url = new URL(req.url || '/', 'http://localhost');
      if (url.pathname !== '/ws') {
        socket.write('HTTP/1.1 404 Not Found\r\n\r\n');
        socket.destroy();
        return;
      }
      const currentPort = this.boundPort ?? cfg.port;
      const host = req.headers.host;
      const expected = (cfg.host.includes(':') ? '[' + cfg.host + ']' : cfg.host) + ':' + currentPort;
      const remote = Boolean(this.publicOrigin && host === new URL(this.publicOrigin).host);
      const wildcard = cfg.host === '0.0.0.0' || cfg.host === '::';
      const isLoopbackMatch = (cfg.host === '127.0.0.1' && host === 'localhost:' + currentPort);
      const hostOk = remote || wildcard || host === expected || isLoopbackMatch;
      const originExpected = remote ? this.publicOrigin : 'http://' + host;
      const originOk = !req.headers.origin || req.headers.origin === originExpected || (isLoopbackMatch && (req.headers.origin === 'http://localhost:' + currentPort || req.headers.origin === 'http://127.0.0.1:' + currentPort));
      if (!hostOk || !originOk) {
        socket.write('HTTP/1.1 403 Forbidden\r\n\r\n');
        socket.destroy();
        return;
      }

      this.wss!.handleUpgrade(req, socket, head, (ws) => {
        this.wss!.emit('connection', ws, req);
      });
    });

    this.wss.on('connection', (ws: WebSocket, req: HttpIncomingMessage) => {
      const url = new URL(req.url || '/', 'http://localhost');
      const token = url.searchParams.get('token') || (req.headers.authorization?.startsWith('Bearer ') ? req.headers.authorization.slice(7) : undefined);
      const hasValidToken = !this.config.token || Boolean(token && safeEqual(token, this.config.token)) || Boolean(this.webAuth.verifyCookieHeader(req.headers.cookie));

      const client: ClientConnection = {
        ws,
        authenticated: hasValidToken,
        isAlive: true,
      };
      this.clients.add(client);

      if (hasValidToken) {
        ws.send(JSON.stringify({ type: 'auth_ok' }));
      } else {
        client.authTimer = setTimeout(() => {
          if (!client.authenticated) {
            ws.send(JSON.stringify({ type: 'error', error: 'Authentication timeout' }));
            ws.close(4401);
          }
        }, 10000);
      }

      ws.on('error', () => {
        if (client.authTimer) clearTimeout(client.authTimer);
        this.clients.delete(client);
      });

      ws.on('pong', () => {
        client.isAlive = true;
      });

      ws.on('message', async (raw: Buffer | string) => {
        let msg: any;
        try {
          msg = JSON.parse(raw.toString());
        } catch {
          ws.send(JSON.stringify({ type: 'error', error: 'Invalid JSON' }));
          return;
        }

        if (!msg || typeof msg !== 'object' || Array.isArray(msg)) {
          ws.send(JSON.stringify({ type: 'error', error: 'Invalid message format' }));
          return;
        }

        if (msg.type === 'auth') {
          if (client.authenticated) {
            ws.send(JSON.stringify({ type: 'auth_ok' }));
            return;
          }
          if (!this.config.token || (typeof msg.token === 'string' && safeEqual(msg.token, this.config.token))) {
            client.authenticated = true;
            if (client.authTimer) {
              clearTimeout(client.authTimer);
              client.authTimer = undefined;
            }
            ws.send(JSON.stringify({ type: 'auth_ok' }));
          } else {
            ws.send(JSON.stringify({ type: 'error', error: 'Invalid token' }));
            ws.close(4401);
          }
          return;
        }

        if (!client.authenticated) {
          ws.send(JSON.stringify({ type: 'error', error: 'Unauthorized' }));
          return;
        }

        if (msg.type === 'chat') {
          const text = typeof msg.text === 'string' ? msg.text : '';
          if (!text.trim() || text.length > 8000) {
            ws.send(JSON.stringify({ type: 'error', error: 'Text required, maximum 8000 characters' }));
            return;
          }
          const targetSession = typeof msg.sessionId === 'string' && msg.sessionId.trim() ? msg.sessionId.trim() : this.activeSessionId;
          if (targetSession !== this.activeSessionId) {
            await this.sessions.switch(this.getScope(), targetSession);
            this.activeSessionId = targetSession;
            await this.loadEntriesForSession(targetSession);
          }
          const id = randomUUID();
          this.append('user', text, id);
          this.broadcast({ type: 'message', sessionId: this.activeSessionId, id, role: 'user', text });
          this.onMessageCallback?.({
            transport: 'web',
            chatId: cfg.owner,
            senderId: cfg.owner,
            sender: 'Debug owner',
            authenticatedOwner: true,
            credentialEligible: false,
            learningEligible: false,
            isGroup: false,
            addressed: true,
            text,
            id,
            timestamp: Date.now(),
          });
          return;
        }

        if (msg.type === 'switch_session') {
          const sessionId = typeof msg.sessionId === 'string' ? msg.sessionId : '';
          const ok = await this.sessions.switch(this.getScope(), sessionId);
          if (!ok) {
            ws.send(JSON.stringify({ type: 'error', sessionId, error: 'Session not found' }));
            return;
          }
          this.activeSessionId = sessionId;
          await this.loadEntriesForSession(sessionId);
          ws.send(JSON.stringify({ type: 'switch_ok', sessionId }));
          return;
        }
      });

      ws.on('close', () => {
        if (client.authTimer) clearTimeout(client.authTimer);
        this.clients.delete(client);
      });
    });

    // Heartbeat: 30s
    this.heartbeatInterval = setInterval(() => {
      for (const client of this.clients) {
        if (!client.isAlive) {
          client.ws.terminate();
          this.clients.delete(client);
          continue;
        }
        client.isAlive = false;
        client.ws.ping();
      }
    }, 30000);
    this.heartbeatInterval.unref();

    // Listen to webEvents
    const onToolCall = (event: any) => {
      this.broadcast({
        type: 'tool_call',
        sessionId: event.sessionId || this.activeSessionId,
        id: event.id,
        name: event.name,
        args: event.args ?? {},
        status: 'running',
      });
    };
    const onToolResult = (event: any) => {
      this.broadcast({
        type: 'tool_result',
        sessionId: event.sessionId || this.activeSessionId,
        id: event.id,
        name: event.name,
        output: event.output,
        status: event.status ?? 'completed',
      });
    };
    const onToken = (event: any) => {
      this.broadcast({
        type: 'token',
        sessionId: event.sessionId || this.activeSessionId,
        delta: event.delta,
      });
    };

    webEvents.on('tool_call', onToolCall);
    webEvents.on('tool_result', onToolResult);
    webEvents.on('token', onToken);
    this.eventListeners = [
      { event: 'tool_call', listener: onToolCall },
      { event: 'tool_result', listener: onToolResult },
      { event: 'token', listener: onToken },
    ];

    await new Promise<void>((resolve, reject) => {
      this.server!.once('error', reject);
      this.server!.listen(cfg.port, cfg.host, () => {
        const addr = this.server!.address();
        if (addr && typeof addr === 'object') {
          this.boundPort = addr.port;
        }
        resolve();
      });
    });

    const displayPort = this.boundPort ?? cfg.port;
    const tokenParam = encodeURIComponent(cfg.token);
    const localUrl = `http://127.0.0.1:${displayPort}/?token=${tokenParam}`;
    console.log('Debug web chat ' + localUrl);

    const hostLabel = cfg.host === '0.0.0.0' || cfg.host === '::' ? 'localhost' : cfg.host;
    const accessUrl = `http://${hostLabel}:${displayPort}/?token=${tokenParam}`;
    console.log('');
    console.log('============================================================');
    console.log('  Mochi Web UI is ready!');
    console.log('  Local URL : ' + accessUrl);
    console.log('  Bind      : ' + cfg.host + ':' + displayPort);
    console.log('============================================================');
    console.log('');

    if (!this.tunnelEnabled) return;
    this.tunnel = spawn('cloudflared', ['tunnel', '--url', 'http://127.0.0.1:' + displayPort, '--no-autoupdate'], { stdio: ['ignore', 'ignore', 'pipe'] });
    let output = '';
    this.tunnel.stderr?.on('data', (chunk: Buffer) => {
      output = (output + chunk.toString()).slice(-8192);
      const match = output.match(new RegExp('https://[a-z0-9-]+[.]trycloudflare[.]com'));
      if (match && !this.publicOrigin) {
        this.publicOrigin = match[0];
        console.log('Debug web chat public ' + this.publicOrigin + '/?token=' + encodeURIComponent(cfg.token));
      }
    });
    this.tunnel.on('error', () => console.error('Debug web chat tunnel failed; install cloudflared'));
  }

  async send(chatId: string, text: string): Promise<void> {
    if (chatId !== this.config.owner) throw new Error('Unknown debug chat');
    const id = randomUUID();
    this.append('assistant', text, id);
    this.broadcast({
      type: 'message',
      sessionId: this.activeSessionId,
      id,
      role: 'assistant',
      text,
    });
  }

  async react(message: IncomingMessage, emoji: string): Promise<void> {
    await this.send(message.chatId, emoji);
  }

  async stop(): Promise<void> {
    if (this.heartbeatInterval) {
      clearInterval(this.heartbeatInterval);
      this.heartbeatInterval = undefined;
    }
    for (const { event, listener } of this.eventListeners) {
      webEvents.off(event, listener);
    }
    this.eventListeners = [];

    for (const client of this.clients) {
      if (client.authTimer) clearTimeout(client.authTimer);
      try { client.ws.terminate(); } catch {}
    }
    this.clients.clear();

    if (this.wss) {
      await new Promise<void>((resolve) => {
        this.wss!.close(() => resolve());
      });
      this.wss = undefined;
    }

    this.tunnel?.kill('SIGTERM');
    this.tunnel = undefined;
    await this.deps.mcp.shutdown().catch(() => undefined);

    if (this.server) {
      this.server.closeAllConnections();
      await new Promise<void>((resolve, reject) => this.server!.close(error => error ? reject(error) : resolve()));
      this.server = undefined;
    }
  }
}

const page = "<!doctype html><html><head><meta charset=\"utf-8\"><title>Kamakura debug chat</title></head><body><h1>Debug chat</h1><label>Token <input id=\"token\" type=\"password\" autocomplete=\"off\"></label><div id=\"messages\" aria-live=\"polite\"></div><form id=\"chat\"><label>Message <input id=\"text\" required maxlength=\"8000\"></label><button>Send</button></form><p id=\"status\" role=\"status\"></p><script>\nconst token=document.querySelector('#token'),text=document.querySelector('#text'),status=document.querySelector('#status');\ntoken.value=new URLSearchParams(location.search).get('token')||'';history.replaceState(null,'',location.pathname);\nfunction headers(){return {'Content-Type':'application/json',...(token.value?{Authorization:'Bearer '+token.value}:{})};}\nasync function poll(){try{const r=await fetch('/messages',{headers:headers()});if(!r.ok)throw Error('HTTP '+r.status);const entries=await r.json();const list=document.querySelector('#messages');list.replaceChildren();for(const entry of entries){const p=document.createElement('p');p.textContent=entry.role+': ';for(const part of entry.text.split(/(https?:\\/\\/[^\\s<>]+)/g)){if(/^https?:\\/\\//.test(part)){const a=document.createElement('a');a.href=part;a.textContent=part;a.target='_blank';a.rel='noopener noreferrer';p.append(a);}else p.append(document.createTextNode(part));}list.append(p);}status.textContent='';}catch(e){status.textContent=e.message;}}\ndocument.querySelector('#chat').onsubmit=async e=>{e.preventDefault();try{const r=await fetch('/messages',{method:'POST',headers:headers(),body:JSON.stringify({text:text.value})});if(!r.ok)throw Error('HTTP '+r.status);text.value='';await poll();}catch(e){status.textContent=e.message;}};setInterval(poll,1000);poll();\n</script></body></html>";
