/**
 * test/e2e-dashboard-harness.ts
 *
 * Shared hermetic opaque-box harness for Mochi Dashboard E2E Tiers 1-4.
 * Imports ONLY existing Mochi modules (zero static imports of unbuilt M1-M4 modules).
 */

import assert from 'node:assert/strict';
import { spawnSync, type SpawnSyncReturns } from 'node:child_process';
import { createHmac, randomUUID } from 'node:crypto';
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import {
  createServer,
  request as httpRequest,
  type IncomingMessage as HttpIncomingMessage,
  type Server,
  type ServerResponse,
} from 'node:http';
import * as nodeModule from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import * as parse5 from 'parse5';
import { WebSocket } from 'ws';

import { HistoryStore } from '../src/history.js';
import { SessionsStore } from '../src/sessions.js';
import { closeSqlite } from '../src/sqlite.js';
import { DebugWebTransport, webEvents, type WebTransportOptions } from '../src/transports/web.js';
import type { IncomingMessage } from '../src/types.js';

// ── Centralized Route & Contract Constants ───────────────────────────────────

export const ENDPOINTS = {
  // Status & System
  status: '/api/status',
  system: '/api/system',
  systemActions: '/api/system/actions',

  // Config & Env / API Keys
  config: '/api/config',
  configSchema: '/api/config/schema',
  configDefaults: '/api/config/defaults',
  configRaw: '/api/config/raw',
  env: '/api/env',
  envReveal: '/api/env/reveal',
  providersValidate: '/api/providers/validate',

  // Profiles
  profiles: '/api/profiles',
  profilesActive: '/api/profiles/active',
  profilesImport: '/api/profiles/import',
  profile: (id: string) => `/api/profiles/${encodeURIComponent(id)}`,
  profileSoul: (id: string) => `/api/profiles/${encodeURIComponent(id)}/soul`,
  profileModel: (id: string) => `/api/profiles/${encodeURIComponent(id)}/model`,
  profileDescription: (id: string) => `/api/profiles/${encodeURIComponent(id)}/description`,
  profileExport: (id: string) => `/api/profiles/${encodeURIComponent(id)}/export`,

  // Skills & Toolsets
  skills: '/api/skills',
  skill: (id: string) => `/api/skills/${encodeURIComponent(id)}`,
  skillContent: (id: string) => `/api/skills/${encodeURIComponent(id)}/content`,
  skillToggle: (id: string) => `/api/skills/${encodeURIComponent(id)}/toggle`,
  skillLock: (id: string) => `/api/skills/${encodeURIComponent(id)}/lock`,
  toolsets: '/api/tools/toolsets',

  // MCP
  mcpServers: '/api/mcp/servers',
  mcpServer: (name: string) => `/api/mcp/servers/${encodeURIComponent(name)}`,
  mcpServerEnabled: (name: string) => `/api/mcp/servers/${encodeURIComponent(name)}/enabled`,
  mcpServerTest: (name: string) => `/api/mcp/servers/${encodeURIComponent(name)}/test`,
  mcpCatalog: '/api/mcp/catalog',
  mcpCatalogInstall: '/api/mcp/catalog/install',

  // Webhooks
  webhooks: '/api/webhooks',
  webhooksEnable: '/api/webhooks/enable',
  webhook: (name: string) => `/api/webhooks/${encodeURIComponent(name)}`,
  webhookEnabled: (name: string) => `/api/webhooks/${encodeURIComponent(name)}/enabled`,
  webhookTest: (name: string) => `/api/webhooks/${encodeURIComponent(name)}/test`,
  webhooksDeliveries: '/api/webhooks/deliveries',
  webhookDeliveries: (name: string) => `/api/webhooks/${encodeURIComponent(name)}/deliveries`,
  webhookInbound: (name: string) => `/api/webhooks/in/${encodeURIComponent(name)}`,

  // Sessions, Logs, Analytics
  sessions: '/api/sessions',
  sessionsSearch: '/api/sessions/search',
  sessionsStats: '/api/sessions/stats',
  sessionsImport: '/api/sessions/import',
  sessionsBulkDelete: '/api/sessions/bulk-delete',
  session: (id: string) => `/api/sessions/${encodeURIComponent(id)}`,
  sessionSwitch: (id: string) => `/api/sessions/${encodeURIComponent(id)}/switch`,
  sessionMessages: (id: string) => `/api/sessions/${encodeURIComponent(id)}/messages`,
  sessionExport: (id: string) => `/api/sessions/${encodeURIComponent(id)}/export`,
  logs: '/api/logs',
  analyticsUsage: '/api/analytics/usage',
  analyticsModels: '/api/analytics/models',

  // Cron, Pairing, Channels
  cronJobs: '/api/cron/jobs',
  cronJob: (id: string) => `/api/cron/jobs/${encodeURIComponent(id)}`,
  cronJobPause: (id: string) => `/api/cron/jobs/${encodeURIComponent(id)}/pause`,
  cronJobResume: (id: string) => `/api/cron/jobs/${encodeURIComponent(id)}/resume`,
  cronJobTrigger: (id: string) => `/api/cron/jobs/${encodeURIComponent(id)}/trigger`,
  cronJobRuns: (id: string) => `/api/cron/jobs/${encodeURIComponent(id)}/runs`,
  cronTargets: '/api/cron/targets',
  pairing: '/api/pairing',
  pairingCode: '/api/pairing/code',
  pairingRevoke: '/api/pairing/revoke',
  pairingWhatsapp: '/api/pairing/whatsapp',
  channels: '/api/channels',
  channel: (id: string) => `/api/channels/${encodeURIComponent(id)}`,
  channelTest: (id: string) => `/api/channels/${encodeURIComponent(id)}/test`,

  // Workspace & Chat
  workspaceFiles: '/api/workspace/files',
  workspaceFile: '/api/workspace/file',
  messages: '/messages',
  ws: '/ws',
} as const;

export const ALL_DASHBOARD_PAGES = [
  'status',
  'chat',
  'config',
  'keys',
  'sessions',
  'logs',
  'analytics',
  'cron',
  'profiles',
  'skills',
  'mcp',
  'webhooks',
  'pairing',
  'channels',
  'system',
] as const;

export type DashboardPageId = (typeof ALL_DASHBOARD_PAGES)[number];

export const PRESERVED_LANDMARK_IDS = [
  'sidebar',
  'btnNewChat',
  'sessionSearch',
  'sessionList',
  'mainPanel',
  'activeSessionTitle',
  'sessionStatus',
  'btnWorkspacePanelEdgeToggle',
  'messages',
  'msgInner',
  'scrollToBottomBtn',
  'composerWrap',
  'chatForm',
  'messageInput',
  'btnSend',
  'rightPanel',
  'btnUpDir',
  'btnRefreshFiles',
  'breadcrumbBar',
  'fileTree',
  'previewArea',
  'btnBackToTree',
] as const;

export const SECONDARY_PRESERVED_IDS = [
  'btnToggleMarkdownView',
  'btnCopyPreviewPath',
  'btnCopyPreviewContent',
  'previewCodeTable',
] as const;

// ── Types ────────────────────────────────────────────────────────────────────

export interface DashboardHarnessOptions {
  token?: string;
  owner?: string;
  seedEnv?: string;
  seedAdvancedEnv?: string;
  copyStaticToTemp?: boolean;
  extraFiles?: Record<string, string | Buffer>;
  onMessage?: (msg: IncomingMessage) => void | Promise<void>;
}

export interface ApiResponse<T = any> {
  status: number;
  headers: Headers;
  rawText: string;
  text: () => string;
  json: <R = T>() => R;
}

export interface RawHttpOptions {
  method?: string;
  path: string;
  headers?: Record<string, string>;
  body?: string | Buffer;
}

export interface RawHttpResponse {
  status: number;
  headers: Record<string, string | string[] | undefined>;
  body: string;
  json: <T = any>() => T;
}

export interface MockHttpServer {
  port: number;
  baseUrl: string;
  requests: Array<{
    method: string;
    url: string;
    headers: Record<string, string | string[] | undefined>;
    body: string;
  }>;
  close: () => Promise<void>;
}

export interface DashboardHarness {
  tempRoot: string;
  dataDir: string;
  sessionsDir: string;
  workspaceDir: string;
  staticDir: string;
  envPath: string;
  advancedEnvPath: string;
  token: string;
  owner: string;
  transport: DebugWebTransport;
  sessions: SessionsStore;
  history: HistoryStore;
  port: number;
  base: string;
  wsUrl: string;
  receivedMessages: IncomingMessage[];
  authHeaders: (extra?: Record<string, string>) => Record<string, string>;
  api: <T = any>(
    path: string,
    init?: RequestInit & { noAuth?: boolean }
  ) => Promise<ApiResponse<T>>;
  rawHttpRequest: (opts: RawHttpOptions) => Promise<RawHttpResponse>;
  connectWs: (opts?: {
    token?: string | null;
    inBandAuth?: boolean;
    origin?: string;
    host?: string;
    headers?: Record<string, string>;
  }) => Promise<WebSocket>;
  waitForWsMessage: (
    ws: WebSocket,
    predicate: (msg: any) => boolean,
    timeoutMs?: number
  ) => Promise<any>;
  waitForWsClose: (ws: WebSocket, timeoutMs?: number) => Promise<{ code: number; reason: string }>;
  restart: (opts?: { envOverrides?: Record<string, string | undefined> }) => Promise<void>;
  runRestartProbe: <T = unknown>(scriptBody: string) => Promise<T>;
  trackServer: (srv: MockHttpServer) => void;
  cleanup: () => Promise<void>;
}

// ── Active Harness Guard ─────────────────────────────────────────────────────

let activeHarnessCount = 0;

export function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  return new Promise<T>((resolvePromise, rejectPromise) => {
    const timer = setTimeout(() => rejectPromise(new Error(`Timeout after ${ms}ms: ${label}`)), ms);
    timer.unref();
    promise.then(
      (v) => {
        clearTimeout(timer);
        resolvePromise(v);
      },
      (err) => {
        clearTimeout(timer);
        rejectPromise(err);
      }
    );
  });
}

// ── Harness Factory ──────────────────────────────────────────────────────────

export async function createDashboardHarness(
  options: DashboardHarnessOptions = {}
): Promise<DashboardHarness> {
  if (activeHarnessCount > 0) {
    throw new Error(
      'Another DashboardHarness is still active in this worker. Ensure previous test called cleanup() in finally {}.'
    );
  }
  activeHarnessCount++;

  const prevEnvSnapshot: Record<string, string | undefined> = { ...process.env };
  const tempRoot = mkdtempSync(join(tmpdir(), 'mochi-e2e-dash-'));
  const dataDir = join(tempRoot, 'data');
  const sessionsDir = join(dataDir, 'sessions');
  const workspaceDir = join(tempRoot, 'workspace');
  const envPath = join(tempRoot, '.env');
  const advancedEnvPath = join(tempRoot, '.env.advanced');
  const staticDir = options.copyStaticToTemp
    ? join(tempRoot, 'static')
    : resolve(process.cwd(), 'static');

  const trackedSockets = new Set<WebSocket>();
  const wsMailboxes = new WeakMap<
    WebSocket,
    { buffer: any[]; waiters: Set<(msg: any) => boolean> }
  >();
  const trackedServers = new Set<MockHttpServer>();

  try {
    mkdirSync(dataDir, { recursive: true, mode: 0o700 });
    mkdirSync(sessionsDir, { recursive: true, mode: 0o700 });
    mkdirSync(join(workspaceDir, 'src'), { recursive: true });
    mkdirSync(join(workspaceDir, 'assets'), { recursive: true });
    mkdirSync(join(workspaceDir, '.git'), { recursive: true });

    writeFileSync(join(workspaceDir, 'src', 'index.ts'), 'export const app = "mochi";\n', 'utf-8');
    writeFileSync(
      join(workspaceDir, 'README.md'),
      '# Mochi Web Dashboard\n\nWelcome to Mochi workspace!\n',
      'utf-8'
    );
    writeFileSync(
      join(workspaceDir, 'package.json'),
      '{"name":"mochi-e2e","version":"1.0.0"}\n',
      'utf-8'
    );
    writeFileSync(
      join(workspaceDir, 'assets', 'sample.bin'),
      Buffer.from([0x00, 0x01, 0x02, 0x03, 0xff])
    );
    writeFileSync(join(workspaceDir, '.git', 'HEAD'), 'ref: refs/heads/web-ui\n', 'utf-8');
    writeFileSync(join(workspaceDir, '.env'), 'SECRET_API_KEY=sk-workspace-super-secret\n', 'utf-8');
    writeFileSync(join(workspaceDir, 'server.key'), 'PRIVATE_KEY_DATA\n', 'utf-8');
    writeFileSync(join(workspaceDir, 'persona.local.md'), '# Local Secret Persona\n', 'utf-8');

    if (options.extraFiles) {
      for (const [relPath, content] of Object.entries(options.extraFiles)) {
        const fullPath = join(workspaceDir, relPath);
        mkdirSync(dirname(fullPath), { recursive: true });
        writeFileSync(fullPath, content);
      }
    }

    if (options.copyStaticToTemp) {
      cpSync(resolve(process.cwd(), 'static'), staticDir, { recursive: true });
    }

    writeFileSync(envPath, options.seedEnv ?? '', { encoding: 'utf-8', mode: 0o600 });
    chmodSync(envPath, 0o600);
    if (options.seedAdvancedEnv !== undefined) {
      writeFileSync(advancedEnvPath, options.seedAdvancedEnv, { encoding: 'utf-8', mode: 0o600 });
      chmodSync(advancedEnvPath, 0o600);
    }

    closeSqlite();
    process.env.STORAGE = 'sqlite';
    process.env.DATA_DIR = dataDir;
    process.env.DOTENV_CONFIG_PATH = envPath;

    const token = options.token ?? `e2e-dash-token-${randomUUID()}`;
    const owner = options.owner ?? '123456789';
    const receivedMessages: IncomingMessage[] = [];

    const createTransport = () => {
      const sessions = new SessionsStore(sessionsDir);
      const history = new HistoryStore(dataDir, 40, sessions);
      const transportOpts: WebTransportOptions & Record<string, unknown> = {
        tunnelEnabled: false,
        sessions,
        history,
        workspaceRoot: workspaceDir,
        staticDir,
        dataDir,
        envPath,
        advancedEnvPath,
      };
      const transport = new DebugWebTransport(
        {
          host: '127.0.0.1',
          port: 0,
          owner,
          token,
          staticDir,
          workspaceDir,
        },
        transportOpts
      );
      return { sessions, history, transport };
    };

    const initial = createTransport();
    const messageHandler = async (msg: IncomingMessage) => {
      receivedMessages.push(msg);
      if (options.onMessage) {
        await options.onMessage(msg);
      }
    };
    await initial.transport.start(messageHandler);

    const harness: DashboardHarness = {
      tempRoot,
      dataDir,
      sessionsDir,
      workspaceDir,
      staticDir,
      envPath,
      advancedEnvPath,
      token,
      owner,
      transport: initial.transport,
      sessions: initial.sessions,
      history: initial.history,
      port: initial.transport.port,
      base: `http://127.0.0.1:${initial.transport.port}`,
      wsUrl: `ws://127.0.0.1:${initial.transport.port}/ws`,
      receivedMessages,

      authHeaders: (extra = {}) => ({
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
        ...extra,
      }),

      api: async <T = any>(
        reqPath: string,
        init: RequestInit & { noAuth?: boolean } = {}
      ): Promise<ApiResponse<T>> => {
        const headers = new Headers(init.headers);
        if (!init.noAuth && !headers.has('Authorization')) {
          headers.set('Authorization', `Bearer ${token}`);
        }
        if (init.body !== undefined && !headers.has('Content-Type')) {
          headers.set('Content-Type', 'application/json');
        }
        const res = await fetch(`${harness.base}${reqPath}`, { ...init, headers });
        const rawText = await res.text();
        return {
          status: res.status,
          headers: res.headers,
          rawText,
          text: () => rawText,
          json: <R = T>() => JSON.parse(rawText) as R,
        };
      },

      rawHttpRequest: (opts: RawHttpOptions): Promise<RawHttpResponse> => {
        return new Promise((resolveReq, rejectReq) => {
          const req = httpRequest(
            {
              hostname: '127.0.0.1',
              port: harness.port,
              method: opts.method ?? 'GET',
              path: opts.path,
              headers: opts.headers ?? {},
            },
            (res) => {
              const chunks: Buffer[] = [];
              res.on('data', (c: Buffer) => chunks.push(c));
              res.on('end', () => {
                const body = Buffer.concat(chunks).toString('utf-8');
                resolveReq({
                  status: res.statusCode ?? 0,
                  headers: res.headers,
                  body,
                  json: <T = any>() => JSON.parse(body) as T,
                });
              });
            }
          );
          req.on('error', rejectReq);
          if (opts.body !== undefined) req.write(opts.body);
          req.end();
        });
      },

      connectWs: async (wsOpts = {}): Promise<WebSocket> => {
        const url =
          wsOpts.token === null || wsOpts.inBandAuth
            ? harness.wsUrl
            : `${harness.wsUrl}?token=${encodeURIComponent(wsOpts.token ?? token)}`;

        const headers: Record<string, string> = { ...(wsOpts.headers ?? {}) };
        if (wsOpts.origin) headers.Origin = wsOpts.origin;
        if (wsOpts.host) headers.Host = wsOpts.host;

        const ws = new WebSocket(url, { headers });
        const mailbox = { buffer: [] as any[], waiters: new Set<(msg: any) => boolean>() };
        wsMailboxes.set(ws, mailbox);
        ws.on('message', (raw: Buffer | string) => {
          try {
            const parsed = JSON.parse(raw.toString());
            for (const waiter of mailbox.waiters) {
              if (waiter(parsed)) return;
            }
            mailbox.buffer.push(parsed);
          } catch {
            // ignore non-json
          }
        });
        trackedSockets.add(ws);
        ws.once('close', () => trackedSockets.delete(ws));
        // Prevent unhandled 'error' EventEmitter crashes if terminate() runs while CONNECTING
        ws.on('error', () => {});

        await new Promise<void>((resolveOpen, rejectOpen) => {
          const onOpen = () => {
            ws.off('error', onErr);
            ws.off('unexpected-response', onUnexpected);
            resolveOpen();
          };
          const onErr = (err: Error) => {
            ws.off('open', onOpen);
            ws.off('unexpected-response', onUnexpected);
            trackedSockets.delete(ws);
            rejectOpen(err);
          };
          const onUnexpected = (_req: unknown, res: HttpIncomingMessage) => {
            ws.off('open', onOpen);
            ws.off('error', onErr);
            trackedSockets.delete(ws);
            try {
              ws.terminate();
            } catch {}
            rejectOpen(new Error(`WS unexpected HTTP response: ${res.statusCode}`));
          };
          ws.once('open', onOpen);
          ws.once('error', onErr);
          ws.once('unexpected-response', onUnexpected);
        });

        if (wsOpts.inBandAuth) {
          ws.send(JSON.stringify({ type: 'auth', token: wsOpts.token ?? token }));
        }
        return ws;
      },

      waitForWsMessage: (ws, predicate, timeoutMs = 4000) => {
        const mailbox = wsMailboxes.get(ws);
        if (mailbox) {
          const idx = mailbox.buffer.findIndex((m) => {
            try {
              return predicate(m);
            } catch {
              return false;
            }
          });
          if (idx >= 0) {
            const [matched] = mailbox.buffer.splice(idx, 1);
            return Promise.resolve(matched);
          }
        }
        return new Promise((resolveMsg, rejectMsg) => {
          const timer = setTimeout(() => {
            if (mailbox) mailbox.waiters.delete(onParsed);
            ws.off('error', onErr);
            rejectMsg(new Error(`waitForWsMessage timed out after ${timeoutMs}ms`));
          }, timeoutMs);
          timer.unref();
          const onParsed = (parsed: any): boolean => {
            try {
              if (predicate(parsed)) {
                clearTimeout(timer);
                mailbox?.waiters.delete(onParsed);
                ws.off('error', onErr);
                resolveMsg(parsed);
                return true;
              }
            } catch {
              // ignore predicate throw
            }
            return false;
          };
          function onErr(err: Error) {
            clearTimeout(timer);
            mailbox?.waiters.delete(onParsed);
            ws.off('error', onErr);
            rejectMsg(err);
          }
          if (mailbox) {
            mailbox.waiters.add(onParsed);
          } else {
            ws.on('message', (raw: Buffer | string) => {
              try {
                onParsed(JSON.parse(raw.toString()));
              } catch {}
            });
          }
          ws.on('error', onErr);
        });
      },

      waitForWsClose: (ws, timeoutMs = 4000) => {
        return new Promise((resolveClose, rejectClose) => {
          if (ws.readyState === WebSocket.CLOSED) {
            resolveClose({ code: 1000, reason: '' });
            return;
          }
          const timer = setTimeout(() => {
            ws.off('close', onClose);
            rejectClose(new Error(`waitForWsClose timed out after ${timeoutMs}ms`));
          }, timeoutMs);
          timer.unref();
          function onClose(code: number, reasonBuf: Buffer) {
            clearTimeout(timer);
            resolveClose({ code, reason: reasonBuf.toString('utf-8') });
          }
          ws.once('close', onClose);
        });
      },

      restart: async (restartOpts = {}) => {
        for (const ws of trackedSockets) {
          try {
            ws.terminate();
          } catch {}
        }
        trackedSockets.clear();
        await harness.transport.stop();
        closeSqlite();

        if (restartOpts.envOverrides) {
          for (const [k, v] of Object.entries(restartOpts.envOverrides)) {
            if (v === undefined) delete process.env[k];
            else process.env[k] = v;
          }
        }

        const next = createTransport();
        await next.transport.start(messageHandler);
        harness.transport = next.transport;
        harness.sessions = next.sessions;
        harness.history = next.history;
        harness.port = next.transport.port;
        harness.base = `http://127.0.0.1:${next.transport.port}`;
        harness.wsUrl = `ws://127.0.0.1:${next.transport.port}/ws`;
      },

      runRestartProbe: async <T = unknown>(scriptBody: string): Promise<T> => {
        for (const ws of trackedSockets) {
          try {
            ws.terminate();
          } catch {}
        }
        trackedSockets.clear();
        await harness.transport.stop();
        closeSqlite();

        const childEnv: NodeJS.ProcessEnv = {
          ...process.env,
          STORAGE: 'sqlite',
          DATA_DIR: dataDir,
          DOTENV_CONFIG_PATH: envPath,
        };

        const res: SpawnSyncReturns<string> = spawnSync(
          process.execPath,
          ['--import', 'tsx', '--input-type=module', '-e', scriptBody],
          {
            cwd: process.cwd(),
            env: childEnv,
            encoding: 'utf-8',
            timeout: 15000,
          }
        );

        const next = createTransport();
        await next.transport.start(messageHandler);
        harness.transport = next.transport;
        harness.sessions = next.sessions;
        harness.history = next.history;
        harness.port = next.transport.port;
        harness.base = `http://127.0.0.1:${next.transport.port}`;
        harness.wsUrl = `ws://127.0.0.1:${next.transport.port}/ws`;

        assert.equal(res.status, 0, `runRestartProbe failed (status=${res.status}):\n${res.stderr}`);
        return JSON.parse(res.stdout.trim()) as T;
      },

      trackServer: (srv: MockHttpServer) => {
        trackedServers.add(srv);
      },

      cleanup: async () => {
        try {
          for (const ws of trackedSockets) {
            try {
              ws.terminate();
            } catch {}
          }
          trackedSockets.clear();

          for (const srv of trackedServers) {
            try {
              await srv.close();
            } catch {}
          }
          trackedServers.clear();

          try {
            await harness.transport.stop();
          } catch {}

          try {
            closeSqlite();
          } catch {}

          for (const key of Object.keys(process.env)) {
            if (!(key in prevEnvSnapshot)) {
              delete process.env[key];
            }
          }
          for (const [key, val] of Object.entries(prevEnvSnapshot)) {
            if (val === undefined) delete process.env[key];
            else process.env[key] = val;
          }

          try {
            rmSync(tempRoot, { recursive: true, force: true });
          } catch {}
        } finally {
          activeHarnessCount = Math.max(0, activeHarnessCount - 1);
        }
      },
    };

    return harness;
  } catch (err) {
    try {
      closeSqlite();
    } catch {}
    for (const key of Object.keys(process.env)) {
      if (!(key in prevEnvSnapshot)) delete process.env[key];
    }
    for (const [key, val] of Object.entries(prevEnvSnapshot)) {
      if (val === undefined) delete process.env[key];
      else process.env[key] = val;
    }
    try {
      rmSync(tempRoot, { recursive: true, force: true });
    } catch {}
    activeHarnessCount = Math.max(0, activeHarnessCount - 1);
    throw err;
  }
}

// ── Mock HTTP & MCP Fixtures ─────────────────────────────────────────────────

export async function startMockHttpServer(
  handler: (
    req: { method: string; url: string; headers: Record<string, string | string[] | undefined>; body: string },
    res: ServerResponse
  ) => void | Promise<void>
): Promise<MockHttpServer> {
  const requests: MockHttpServer['requests'] = [];
  const server: Server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', async () => {
      const body = Buffer.concat(chunks).toString('utf-8');
      const entry = {
        method: req.method ?? 'GET',
        url: req.url ?? '/',
        headers: req.headers,
        body,
      };
      requests.push(entry);
      try {
        await handler(entry, res);
      } catch (err) {
        if (!res.headersSent) {
          res.writeHead(500, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: String(err) }));
        }
      }
    });
  });

  await new Promise<void>((resolveListen, rejectListen) => {
    server.once('error', rejectListen);
    server.listen(0, '127.0.0.1', () => resolveListen());
  });

  const addr = server.address();
  const port = addr && typeof addr === 'object' ? addr.port : 0;

  return {
    port,
    baseUrl: `http://127.0.0.1:${port}`,
    requests,
    close: async () => {
      server.closeAllConnections();
      await new Promise<void>((resolveClose) => server.close(() => resolveClose()));
    },
  };
}

export function createMockStdioMcpScript(
  dir: string,
  opts: {
    filename?: string;
    hang?: boolean;
    nonJson?: boolean;
    toolName?: string;
    echoEnvVar?: string;
  } = {}
): string {
  const scriptPath = join(dir, opts.filename ?? `mock-mcp-${randomUUID()}.mjs`);
  const toolName = opts.toolName ?? 'mock_echo';
  const echoEnvVar = opts.echoEnvVar ?? 'TOKEN';

  const code = opts.hang
    ? `setInterval(() => {}, 10000);\n`
    : opts.nonJson
      ? `process.stdout.write('NOT_JSON_MCP_OUTPUT\\n');\nprocess.exit(0);\n`
      : `import readline from 'node:readline';
const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on('line', (line) => {
  if (!line.trim()) return;
  let msg;
  try { msg = JSON.parse(line); } catch { return; }
  if (msg.id === undefined) return;
  const envVal = process.env[${JSON.stringify(echoEnvVar)}] || '';
  if (msg.method === 'initialize') {
    process.stdout.write(JSON.stringify({
      jsonrpc: '2.0',
      id: msg.id,
      result: {
        protocolVersion: '2024-11-05',
        capabilities: { tools: {}, prompts: {}, resources: {} },
        serverInfo: { name: 'mock-mcp', version: '1.0.0' }
      }
    }) + '\\n');
    return;
  }
  if (msg.method === 'tools/list') {
    process.stdout.write(JSON.stringify({
      jsonrpc: '2.0',
      id: msg.id,
      result: {
        tools: [{
          name: ${JSON.stringify(toolName)},
          description: 'Mock MCP tool (env:' + envVal + ')',
          inputSchema: { type: 'object', properties: { text: { type: 'string' } } }
        }]
      }
    }) + '\\n');
    return;
  }
  if (msg.method === 'prompts/list') {
    process.stdout.write(JSON.stringify({
      jsonrpc: '2.0',
      id: msg.id,
      result: { prompts: [{ name: 'mock_prompt', description: 'Mock prompt' }] }
    }) + '\\n');
    return;
  }
  if (msg.method === 'resources/list') {
    process.stdout.write(JSON.stringify({
      jsonrpc: '2.0',
      id: msg.id,
      result: { resources: [{ uri: 'mock://env/' + envVal, name: 'mock_resource' }] }
    }) + '\\n');
    return;
  }
  if (msg.method === 'tools/call') {
    process.stdout.write(JSON.stringify({
      jsonrpc: '2.0',
      id: msg.id,
      result: { content: [{ type: 'text', text: 'env=' + envVal }] }
    }) + '\\n');
    return;
  }
  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: {} }) + '\\n');
});
`;
  writeFileSync(scriptPath, code, { encoding: 'utf-8', mode: 0o755 });
  return scriptPath;
}

export function signWebhookPayload(
  scheme: 'github' | 'generic' | 'gitlab' | 'linear',
  secret: string,
  rawBody: string,
  timestampSec = Math.floor(Date.now() / 1000)
): Record<string, string> {
  if (scheme === 'github') {
    const sig = createHmac('sha256', secret).update(rawBody).digest('hex');
    return {
      'Content-Type': 'application/json',
      'X-Hub-Signature-256': `sha256=${sig}`,
      'X-GitHub-Delivery': randomUUID(),
    };
  }
  if (scheme === 'gitlab') {
    return {
      'Content-Type': 'application/json',
      'X-Gitlab-Token': secret,
      'X-Gitlab-Event-UUID': randomUUID(),
    };
  }
  if (scheme === 'linear') {
    const sig = createHmac('sha256', secret).update(rawBody).digest('hex');
    return {
      'Content-Type': 'application/json',
      'Linear-Signature': sig,
      'Linear-Delivery': randomUUID(),
    };
  }
  // generic V2 timestamped signature
  const ts = String(timestampSec);
  const sig = createHmac('sha256', secret).update(`${ts}.${rawBody}`).digest('hex');
  return {
    'Content-Type': 'application/json',
    'X-Webhook-Timestamp': ts,
    'X-Webhook-Signature': `sha256=${sig}`,
  };
}

// ── HTML & CSS Inspection Helpers ────────────────────────────────────────────

export type Parse5Node = any;

export function parseHtml(html: string): Parse5Node {
  return parse5.parse(html);
}

export function getAttr(node: Parse5Node, name: string): string | undefined {
  if (!node || !Array.isArray(node.attrs)) return undefined;
  const found = (node.attrs as Array<{ name: string; value: string }>).find((a) => a.name === name);
  return found?.value;
}

export function findNodes(root: Parse5Node, predicate: (node: Parse5Node) => boolean): Parse5Node[] {
  const out: Parse5Node[] = [];
  const visit = (node: Parse5Node) => {
    if (!node || typeof node !== 'object') return;
    if (predicate(node)) out.push(node);
    if (Array.isArray(node.childNodes)) {
      for (const child of node.childNodes) visit(child);
    }
  };
  visit(root);
  return out;
}

export function getElementById(root: Parse5Node, id: string): Parse5Node[] {
  return findNodes(root, (n) => getAttr(n, 'id') === id);
}

export function collectAllIds(root: Parse5Node): string[] {
  return findNodes(root, (n) => getAttr(n, 'id') !== undefined).map((n) => getAttr(n, 'id')!);
}

export function extractStaticAssets(html: string): { scripts: string[]; stylesheets: string[] } {
  const doc = parseHtml(html);
  const scripts = findNodes(doc, (n) => n.tagName === 'script' && Boolean(getAttr(n, 'src'))).map(
    (n) => getAttr(n, 'src')!
  );
  const stylesheets = findNodes(
    doc,
    (n) => n.tagName === 'link' && getAttr(n, 'rel') === 'stylesheet' && Boolean(getAttr(n, 'href'))
  ).map((n) => getAttr(n, 'href')!);
  return { scripts, stylesheets };
}

export function checkCssBalancedBraces(css: string): boolean {
  let depth = 0;
  let inComment = false;
  let inQuote: string | null = null;
  for (let i = 0; i < css.length; i++) {
    const ch = css[i]!;
    const next = css[i + 1];
    if (inComment) {
      if (ch === '*' && next === '/') {
        inComment = false;
        i++;
      }
      continue;
    }
    if (inQuote) {
      if (ch === '\\') {
        i++;
        continue;
      }
      if (ch === inQuote) inQuote = null;
      continue;
    }
    if (ch === '/' && next === '*') {
      inComment = true;
      i++;
      continue;
    }
    if (ch === '"' || ch === "'") {
      inQuote = ch;
      continue;
    }
    if (ch === '{') depth++;
    else if (ch === '}') {
      depth--;
      if (depth < 0) return false;
    }
  }
  return depth === 0 && !inComment && !inQuote;
}

export function fileMode0600(filePath: string): number {
  return statSync(filePath).mode & 0o777;
}

// ── Static ESM Resolution Hook (for /static/... imports in Node) ─────────────

let staticHookInstalled = false;

export function registerStaticModuleHook(staticDir = resolve(process.cwd(), 'static')): void {
  if (staticHookInstalled) return;
  const registerHooks = (
    nodeModule as unknown as {
      registerHooks?: (hooks: {
        resolve?: (
          specifier: string,
          context: { parentURL?: string },
          nextResolve: (s: string, c: unknown) => unknown
        ) => unknown;
      }) => void;
    }
  ).registerHooks;

  if (typeof registerHooks === 'function') {
    registerHooks({
      resolve(specifier, context, nextResolve) {
        if (specifier.startsWith('/static/')) {
          const clean = specifier.split('?')[0]!.slice('/static/'.length);
          const queryIdx = specifier.indexOf('?');
          const query = queryIdx >= 0 ? specifier.slice(queryIdx) : '';
          const targetUrl = pathToFileURL(resolve(staticDir, clean)).href + query;
          return nextResolve(targetUrl, context);
        }
        return nextResolve(specifier, context);
      },
    });
  }
  staticHookInstalled = true;
}

// ── Minimal parse5-Hydrated Browser DOM + BOM Shim ───────────────────────────

export interface CapturedRuntimeError {
  kind: 'console.error' | 'exception' | 'rejection' | 'asset_404' | 'http_5xx';
  message: string;
}

export interface BrowserFetchEntry {
  method: string;
  url: string;
  status: number;
}

class MockEvent {
  readonly type: string;
  bubbles: boolean;
  cancelable: boolean;
  defaultPrevented = false;
  cancelBubble = false;
  target: unknown = null;
  currentTarget: unknown = null;
  key?: string;
  ctrlKey?: boolean;
  metaKey?: boolean;
  shiftKey?: boolean;
  detail?: unknown;

  constructor(type: string, init: Record<string, unknown> = {}) {
    this.type = type;
    this.bubbles = Boolean(init.bubbles ?? true);
    this.cancelable = Boolean(init.cancelable ?? true);
    if (typeof init.key === 'string') this.key = init.key;
    if (init.ctrlKey !== undefined) this.ctrlKey = Boolean(init.ctrlKey);
    if (init.metaKey !== undefined) this.metaKey = Boolean(init.metaKey);
    if (init.shiftKey !== undefined) this.shiftKey = Boolean(init.shiftKey);
    if (init.detail !== undefined) this.detail = init.detail;
  }

  preventDefault(): void {
    if (this.cancelable) this.defaultPrevented = true;
  }
  stopPropagation(): void {
    this.cancelBubble = true;
  }
  stopImmediatePropagation(): void {
    this.cancelBubble = true;
  }
}

class MockNode {
  nodeType: number;
  nodeName: string;
  parentNode: MockNode | null = null;
  childNodes: MockNode[] = [];
  protected ownerDoc: MockDocument;

  constructor(ownerDoc: MockDocument, nodeType: number, nodeName: string) {
    this.ownerDoc = ownerDoc;
    this.nodeType = nodeType;
    this.nodeName = nodeName;
  }

  get parentElement(): MockElement | null {
    return this.parentNode instanceof MockElement ? this.parentNode : null;
  }

  get children(): MockElement[] {
    return this.childNodes.filter((n): n is MockElement => n instanceof MockElement);
  }

  get firstChild(): MockNode | null {
    return this.childNodes[0] ?? null;
  }

  get firstElementChild(): MockElement | null {
    return this.children[0] ?? null;
  }

  get lastElementChild(): MockElement | null {
    const ch = this.children;
    return ch[ch.length - 1] ?? null;
  }

  get nextElementSibling(): MockElement | null {
    if (!this.parentNode) return null;
    const siblings = this.parentNode.children;
    const idx = siblings.indexOf(this as unknown as MockElement);
    return idx >= 0 ? (siblings[idx + 1] ?? null) : null;
  }

  get previousElementSibling(): MockElement | null {
    if (!this.parentNode) return null;
    const siblings = this.parentNode.children;
    const idx = siblings.indexOf(this as unknown as MockElement);
    return idx > 0 ? (siblings[idx - 1] ?? null) : null;
  }

  appendChild<T extends MockNode>(child: T): T {
    if (child.nodeType === 11) {
      const moved = [...child.childNodes];
      for (const c of moved) this.appendChild(c);
      return child;
    }
    if (child.parentNode) child.parentNode.removeChild(child);
    child.parentNode = this;
    this.childNodes.push(child);
    return child;
  }

  insertBefore<T extends MockNode>(newNode: T, refNode: MockNode | null): T {
    if (!refNode) return this.appendChild(newNode);
    if (newNode.nodeType === 11) {
      const moved = [...newNode.childNodes];
      for (const c of moved) this.insertBefore(c, refNode);
      return newNode;
    }
    if (newNode.parentNode) newNode.parentNode.removeChild(newNode);
    const idx = this.childNodes.indexOf(refNode);
    if (idx < 0) return this.appendChild(newNode);
    newNode.parentNode = this;
    this.childNodes.splice(idx, 0, newNode);
    return newNode;
  }

  removeChild<T extends MockNode>(child: T): T {
    const idx = this.childNodes.indexOf(child);
    if (idx >= 0) {
      this.childNodes.splice(idx, 1);
      child.parentNode = null;
    }
    return child;
  }

  replaceChild<T extends MockNode>(newChild: MockNode, oldChild: T): T {
    const idx = this.childNodes.indexOf(oldChild);
    if (idx >= 0) {
      this.insertBefore(newChild, oldChild);
      this.removeChild(oldChild);
    }
    return oldChild;
  }

  append(...items: Array<MockNode | string>): void {
    for (const item of items) {
      this.appendChild(typeof item === 'string' ? this.ownerDoc.createTextNode(item) : item);
    }
  }

  prepend(...items: Array<MockNode | string>): void {
    const first = this.childNodes[0] ?? null;
    for (const item of items) {
      this.insertBefore(typeof item === 'string' ? this.ownerDoc.createTextNode(item) : item, first);
    }
  }

  replaceChildren(...items: Array<MockNode | string>): void {
    for (const child of [...this.childNodes]) {
      child.parentNode = null;
    }
    this.childNodes = [];
    this.append(...items);
  }

  remove(): void {
    this.parentNode?.removeChild(this);
  }

  contains(other: MockNode | null): boolean {
    let cur: MockNode | null = other;
    while (cur) {
      if (cur === this) return true;
      cur = cur.parentNode;
    }
    return false;
  }

  get textContent(): string {
    return this.childNodes.map((c) => c.textContent).join('');
  }

  set textContent(val: string) {
    for (const child of [...this.childNodes]) child.parentNode = null;
    this.childNodes = val ? [this.ownerDoc.createTextNode(String(val))] : [];
    for (const child of this.childNodes) child.parentNode = this;
  }

  cloneNode(deep = false): MockNode {
    const copy = new MockNode(this.ownerDoc, this.nodeType, this.nodeName);
    if (deep) {
      for (const ch of this.childNodes) copy.appendChild(ch.cloneNode(true));
    }
    return copy;
  }
}

class MockTextNode extends MockNode {
  private _data: string;
  constructor(ownerDoc: MockDocument, data: string) {
    super(ownerDoc, 3, '#text');
    this._data = data;
  }
  override get textContent(): string {
    return this._data;
  }
  override set textContent(val: string) {
    this._data = String(val ?? '');
  }
  override cloneNode(): MockTextNode {
    return new MockTextNode(this.ownerDoc, this._data);
  }
}

class MockDocumentFragment extends MockNode {
  constructor(ownerDoc: MockDocument) {
    super(ownerDoc, 11, '#document-fragment');
  }
  querySelector(selector: string): MockElement | null {
    return querySelectorAllIn(this, selector)[0] ?? null;
  }
  querySelectorAll(selector: string): MockElement[] {
    return querySelectorAllIn(this, selector);
  }
  override cloneNode(deep = false): MockDocumentFragment {
    const frag = new MockDocumentFragment(this.ownerDoc);
    if (deep) for (const c of this.childNodes) frag.appendChild(c.cloneNode(true));
    return frag;
  }
}

export class MockElement extends MockNode {
  tagName: string;
  private attrs = new Map<string, string>();
  private listeners = new Map<string, Array<{ fn: (ev: any) => void; once?: boolean }>>();
  style: Record<string, string> = {};
  value = '';
  checked = false;
  selectedIndex = 0;
  scrollTop = 0;
  scrollHeight = 100;
  clientHeight = 100;
  readonly dataset: Record<string, string>;

  constructor(ownerDoc: MockDocument, tagName: string) {
    super(ownerDoc, 1, tagName.toUpperCase());
    this.tagName = tagName.toUpperCase();
    const self = this;
    this.dataset = new Proxy<Record<string, string>>(
      {},
      {
        get(_t, prop) {
          if (typeof prop !== 'string') return undefined;
          const kebab = prop.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`);
          return self.getAttribute(`data-${kebab}`) ?? undefined;
        },
        set(_t, prop, val) {
          if (typeof prop !== 'string') return false;
          const kebab = prop.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`);
          self.setAttribute(`data-${kebab}`, String(val));
          return true;
        },
        deleteProperty(_t, prop) {
          if (typeof prop !== 'string') return false;
          const kebab = prop.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`);
          self.removeAttribute(`data-${kebab}`);
          return true;
        },
      }
    );
  }

  get id(): string {
    return this.attrs.get('id') ?? '';
  }
  set id(val: string) {
    this.setAttribute('id', val);
  }

  get className(): string {
    return this.attrs.get('class') ?? '';
  }
  set className(val: string) {
    this.setAttribute('class', val);
  }

  get hidden(): boolean {
    return this.attrs.has('hidden');
  }
  set hidden(val: boolean) {
    if (val) this.setAttribute('hidden', '');
    else this.removeAttribute('hidden');
  }

  get disabled(): boolean {
    return this.attrs.has('disabled');
  }
  set disabled(val: boolean) {
    if (val) this.setAttribute('disabled', '');
    else this.removeAttribute('disabled');
  }

  get href(): string {
    return this.attrs.get('href') ?? '';
  }
  set href(val: string) {
    this.setAttribute('href', val);
  }

  get src(): string {
    return this.attrs.get('src') ?? '';
  }
  set src(val: string) {
    this.setAttribute('src', val);
  }

  get title(): string {
    return this.attrs.get('title') ?? '';
  }
  set title(val: string) {
    this.setAttribute('title', val);
  }

  get type(): string {
    return this.attrs.get('type') ?? '';
  }
  set type(val: string) {
    this.setAttribute('type', val);
  }

  get name(): string {
    return this.attrs.get('name') ?? '';
  }
  set name(val: string) {
    this.setAttribute('name', val);
  }

  get options(): MockElement[] {
    return this.querySelectorAll('option');
  }

  get classList() {
    const classes = () => (this.className ? this.className.trim().split(/\s+/).filter(Boolean) : []);
    const save = (list: string[]) => {
      this.className = Array.from(new Set(list)).join(' ');
    };
    return {
      add: (...tokens: string[]) => save([...classes(), ...tokens]),
      remove: (...tokens: string[]) => save(classes().filter((c) => !tokens.includes(c))),
      toggle: (token: string, force?: boolean) => {
        const has = classes().includes(token);
        const shouldAdd = force !== undefined ? force : !has;
        if (shouldAdd) save([...classes(), token]);
        else save(classes().filter((c) => c !== token));
        return shouldAdd;
      },
      contains: (token: string) => classes().includes(token),
    };
  }

  getAttribute(name: string): string | null {
    return this.attrs.get(name.toLowerCase()) ?? null;
  }

  setAttribute(name: string, value: string): void {
    const lower = name.toLowerCase();
    this.attrs.set(lower, String(value));
    if (lower === 'value') this.value = String(value);
  }

  removeAttribute(name: string): void {
    this.attrs.delete(name.toLowerCase());
  }

  hasAttribute(name: string): boolean {
    return this.attrs.has(name.toLowerCase());
  }

  get innerHTML(): string {
    return serializeChildren(this.childNodes);
  }

  set innerHTML(html: string) {
    for (const ch of [...this.childNodes]) ch.parentNode = null;
    this.childNodes = [];
    const frag = parse5.parseFragment(String(html ?? ''));
    if (Array.isArray((frag as any).childNodes)) {
      for (const childAst of (frag as any).childNodes) {
        const node = hydrateAstNode(this.ownerDoc, childAst);
        if (node) this.appendChild(node);
      }
    }
  }

  get outerHTML(): string {
    return serializeNode(this);
  }

  get innerText(): string {
    return this.textContent;
  }

  set innerText(val: string) {
    this.textContent = val;
  }

  getBoundingClientRect(): { top: number; left: number; right: number; bottom: number; width: number; height: number } {
    return { top: 0, left: 0, right: 800, bottom: 600, width: 800, height: 600 };
  }

  querySelector(selector: string): MockElement | null {
    return querySelectorAllIn(this, selector)[0] ?? null;
  }

  querySelectorAll(selector: string): MockElement[] {
    return querySelectorAllIn(this, selector);
  }

  matches(selector: string): boolean {
    return matchesSelectorList(this, selector);
  }

  closest(selector: string): MockElement | null {
    let cur: MockNode | null = this;
    while (cur instanceof MockElement) {
      if (cur.matches(selector)) return cur;
      cur = cur.parentNode;
    }
    return null;
  }

  addEventListener(
    type: string,
    fn: ((ev: any) => void) | null,
    opts?: boolean | { once?: boolean }
  ): void {
    if (!fn) return;
    const once = typeof opts === 'object' && opts ? Boolean(opts.once) : false;
    const arr = this.listeners.get(type) ?? [];
    arr.push({ fn, once });
    this.listeners.set(type, arr);
  }

  removeEventListener(type: string, fn: ((ev: any) => void) | null): void {
    if (!fn) return;
    const arr = this.listeners.get(type);
    if (!arr) return;
    this.listeners.set(
      type,
      arr.filter((item) => item.fn !== fn)
    );
  }

  dispatchEvent(ev: MockEvent): boolean {
    ev.target = ev.target ?? this;
    let cur: MockNode | null = this;
    while (cur) {
      if (cur instanceof MockElement) {
        ev.currentTarget = cur;
        const propHandler = (cur as unknown as Record<string, unknown>)[`on${ev.type}`];
        if (typeof propHandler === 'function') {
          (propHandler as (e: MockEvent) => void).call(cur, ev);
        }
        const list = [...(cur.listeners.get(ev.type) ?? [])];
        for (const item of list) {
          if (item.once) cur.removeEventListener(ev.type, item.fn);
          item.fn.call(cur, ev);
        }
        if (ev.cancelBubble || !ev.bubbles) break;
      }
      cur = cur.parentNode;
    }
    return !ev.defaultPrevented;
  }

  click(): void {
    this.dispatchEvent(new MockEvent('click', { bubbles: true, cancelable: true }));
    if (this.tagName === 'BUTTON' && this.type !== 'button') {
      const form = this.closest('form');
      if (form) form.dispatchEvent(new MockEvent('submit', { bubbles: true, cancelable: true }));
    }
  }

  focus(): void {
    this.ownerDoc.activeElement = this;
  }
  blur(): void {
    if (this.ownerDoc.activeElement === this) this.ownerDoc.activeElement = null;
  }
  scrollIntoView(): void {}

  override cloneNode(deep = false): MockElement {
    const el = new MockElement(this.ownerDoc, this.tagName);
    for (const [k, v] of this.attrs) el.attrs.set(k, v);
    el.value = this.value;
    el.checked = this.checked;
    if (deep) {
      for (const c of this.childNodes) el.appendChild(c.cloneNode(true));
    }
    return el;
  }
}

function escapeHtmlAttr(v: string): string {
  return v.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function serializeChildren(nodes: MockNode[]): string {
  return nodes.map(serializeNode).join('');
}

function serializeNode(node: MockNode): string {
  if (node instanceof MockTextNode) return node.textContent;
  if (node instanceof MockElement) {
    const tag = node.tagName.toLowerCase();
    const attrs: string[] = [];
    for (const k of ['id', 'class', 'type', 'name', 'href', 'src', 'data-page']) {
      const v = node.getAttribute(k);
      if (v !== null) attrs.push(`${k}="${escapeHtmlAttr(v)}"`);
    }
    const attrStr = attrs.length ? ' ' + attrs.join(' ') : '';
    return `<${tag}${attrStr}>${serializeChildren(node.childNodes)}</${tag}>`;
  }
  return serializeChildren(node.childNodes);
}

function hydrateAstNode(doc: MockDocument, ast: Parse5Node): MockNode | null {
  if (!ast || typeof ast !== 'object') return null;
  if (ast.nodeName === '#text') {
    return doc.createTextNode(String(ast.value ?? ''));
  }
  if (ast.nodeName === '#comment' || ast.nodeName === '#documentType') {
    return null;
  }
  if (typeof ast.tagName === 'string') {
    const el = doc.createElement(ast.tagName);
    if (Array.isArray(ast.attrs)) {
      for (const a of ast.attrs as Array<{ name: string; value: string }>) {
        el.setAttribute(a.name, a.value);
      }
    }
    if (Array.isArray(ast.childNodes)) {
      for (const ch of ast.childNodes) {
        const childNode = hydrateAstNode(doc, ch);
        if (childNode) el.appendChild(childNode);
      }
    }
    return el;
  }
  return null;
}

// Lightweight CSS selector matcher supporting tag, #id, .class, [attr...], :not(...), >, ' ', and ','
function matchesSimpleSelector(el: MockElement, rawPart: string): boolean {
  let part = rawPart.trim();
  if (!part) return false;
  if (part === '*') return true;

  // Handle :not(...)
  const notMatches = [...part.matchAll(/:not\(([^)]+)\)/g)];
  for (const m of notMatches) {
    if (matchesSimpleSelector(el, m[1]!)) return false;
    part = part.replace(m[0], '');
  }

  // Extract attributes
  const attrMatches = [...part.matchAll(/\[([^\]=~*^$|]+)(?:([*^$|~]?=)(?:"([^"]*)"|'([^']*)'|([^\]]*)))?\]/g)];
  for (const m of attrMatches) {
    const attrName = m[1]!.trim().toLowerCase();
    const op = m[2];
    const expected = m[3] ?? m[4] ?? m[5] ?? '';
    const actual = el.getAttribute(attrName);
    if (!op) {
      if (actual === null) return false;
    } else if (actual === null) {
      return false;
    } else if (op === '=' && actual !== expected) return false;
    else if (op === '*=' && !actual.includes(expected)) return false;
    else if (op === '^=' && !actual.startsWith(expected)) return false;
    else if (op === '$=' && !actual.endsWith(expected)) return false;
    else if (op === '~=' && !actual.split(/\s+/).includes(expected)) return false;
    part = part.replace(m[0], '');
  }

  // Strip pseudo-classes like :first-child / :checked / :disabled
  if (part.includes(':checked')) {
    if (!el.checked) return false;
    part = part.replace(/:checked/g, '');
  }
  if (part.includes(':disabled')) {
    if (!el.disabled) return false;
    part = part.replace(/:disabled/g, '');
  }
  part = part.replace(/:[a-zA-Z-]+(\([^)]*\))?/g, '');

  const idMatch = part.match(/#([A-Za-z0-9_-]+)/);
  if (idMatch) {
    if (el.id !== idMatch[1]) return false;
    part = part.replace(idMatch[0], '');
  }

  const classMatches = [...part.matchAll(/\.([A-Za-z0-9_-]+)/g)];
  for (const cm of classMatches) {
    if (!el.classList.contains(cm[1]!)) return false;
    part = part.replace(cm[0], '');
  }

  const tag = part.trim();
  if (tag && el.tagName.toLowerCase() !== tag.toLowerCase()) return false;
  return true;
}

function matchesSingleChain(el: MockElement, selector: string): boolean {
  const tokens = selector
    .trim()
    .replace(/\s*>\s*/g, ' > ')
    .split(/\s+/)
    .filter(Boolean);
  if (tokens.length === 0) return false;

  const last = tokens[tokens.length - 1]!;
  if (!matchesSimpleSelector(el, last)) return false;

  let cur: MockNode | null = el;
  let i = tokens.length - 2;
  while (i >= 0) {
    const tok = tokens[i]!;
    if (tok === '>') {
      const parentSel = tokens[i - 1];
      if (!parentSel) return false;
      cur = cur?.parentElement ?? null;
      if (!(cur instanceof MockElement) || !matchesSimpleSelector(cur, parentSel)) return false;
      i -= 2;
    } else {
      let ancestor: MockNode | null = cur?.parentElement ?? null;
      let matched = false;
      while (ancestor instanceof MockElement) {
        if (matchesSimpleSelector(ancestor, tok)) {
          cur = ancestor;
          matched = true;
          break;
        }
        ancestor = ancestor.parentElement;
      }
      if (!matched) return false;
      i -= 1;
    }
  }
  return true;
}

function matchesSelectorList(el: MockElement, selectorList: string): boolean {
  return selectorList
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
    .some((s) => matchesSingleChain(el, s));
}

function querySelectorAllIn(root: MockNode, selectorList: string): MockElement[] {
  const results: MockElement[] = [];
  const walk = (node: MockNode) => {
    for (const child of node.childNodes) {
      if (child instanceof MockElement) {
        if (matchesSelectorList(child, selectorList)) results.push(child);
        walk(child);
      }
    }
  };
  walk(root);
  return results;
}

export class MockDocument {
  documentElement: MockElement;
  head: MockElement;
  body: MockElement;
  readyState: 'loading' | 'interactive' | 'complete' = 'loading';
  activeElement: MockElement | null = null;
  cookie = '';
  title = 'Mochi';
  location: any;
  private listeners = new Map<string, Array<(ev: any) => void>>();

  constructor(locationObj: any) {
    this.location = locationObj;
    this.documentElement = new MockElement(this, 'html');
    this.head = new MockElement(this, 'head');
    this.body = new MockElement(this, 'body');
    this.documentElement.appendChild(this.head);
    this.documentElement.appendChild(this.body);
  }

  hydrateFromHtml(html: string): void {
    const ast = parse5.parse(html);
    const htmlAst = findNodes(ast, (n) => n.tagName === 'html')[0];
    if (!htmlAst) return;
    const headAst = findNodes(htmlAst, (n) => n.tagName === 'head')[0];
    const bodyAst = findNodes(htmlAst, (n) => n.tagName === 'body')[0];

    this.head.replaceChildren();
    this.body.replaceChildren();
    if (headAst?.childNodes) {
      for (const ch of headAst.childNodes) {
        const node = hydrateAstNode(this, ch);
        if (node) this.head.appendChild(node);
      }
    }
    if (bodyAst?.childNodes) {
      for (const ch of bodyAst.childNodes) {
        const node = hydrateAstNode(this, ch);
        if (node) this.body.appendChild(node);
      }
    }
  }

  createElement(tagName: string): MockElement {
    return new MockElement(this, tagName);
  }

  createTextNode(text: string): MockTextNode {
    return new MockTextNode(this, String(text ?? ''));
  }

  createDocumentFragment(): MockDocumentFragment {
    return new MockDocumentFragment(this);
  }

  getElementById(id: string): MockElement | null {
    if (!id) return null;
    const walk = (node: MockNode): MockElement | null => {
      for (const ch of node.childNodes) {
        if (ch instanceof MockElement) {
          if (ch.id === id) return ch;
          const found = walk(ch);
          if (found) return found;
        }
      }
      return null;
    };
    return walk(this.documentElement);
  }

  querySelector(selector: string): MockElement | null {
    return querySelectorAllIn(this.documentElement, selector)[0] ?? null;
  }

  querySelectorAll(selector: string): MockElement[] {
    return querySelectorAllIn(this.documentElement, selector);
  }

  addEventListener(type: string, fn: ((ev: any) => void) | null): void {
    if (!fn) return;
    const list = this.listeners.get(type) ?? [];
    list.push(fn);
    this.listeners.set(type, list);
  }

  removeEventListener(type: string, fn: ((ev: any) => void) | null): void {
    if (!fn) return;
    const list = this.listeners.get(type);
    if (!list) return;
    this.listeners.set(
      type,
      list.filter((f) => f !== fn)
    );
  }

  dispatchEvent(ev: MockEvent): boolean {
    ev.target = this;
    ev.currentTarget = this;
    const list = [...(this.listeners.get(ev.type) ?? [])];
    for (const fn of list) fn.call(this, ev);
    return !ev.defaultPrevented;
  }
}

export interface BrowserShim {
  document: MockDocument;
  window: Record<string, any>;
  localStorage: Storage;
  location: any;
  capturedErrors: CapturedRuntimeError[];
  fetchLog: BrowserFetchEntry[];
  openSockets: Set<WebSocket>;
  reloadCount: number;
  promptStub: (msg?: string, def?: string) => string | null;
  confirmStub: (msg?: string) => boolean;
  setInnerWidth: (w: number) => void;
  bootApp: (staticDir?: string) => Promise<Record<string, any>>;
  navigateTo: (pageId: string) => Promise<void>;
  settle: (ms?: number) => Promise<void>;
  assertNoRuntimeErrors: (label?: string) => void;
  dispose: () => void;
}

let bootModuleBustCounter = 0;

export async function createBrowserShim(
  baseUrl: string,
  token: string,
  opts: {
    initialPath?: string;
    initialStorage?: Record<string, string>;
    innerWidth?: number;
    staticDir?: string;
    ignoreNonAsset404?: boolean;
  } = {}
): Promise<BrowserShim> {
  const staticDir = opts.staticDir ?? resolve(process.cwd(), 'static');
  registerStaticModuleHook(staticDir);

  const initialUrl = new URL(opts.initialPath ?? `/?token=${encodeURIComponent(token)}`, baseUrl);
  const res = await fetch(initialUrl.toString());
  const html = await res.text();

  const capturedErrors: CapturedRuntimeError[] = [];
  const fetchLog: BrowserFetchEntry[] = [];
  const openSockets = new Set<WebSocket>();
  const activeTimeouts = new Set<ReturnType<typeof setTimeout>>();
  const activeIntervals = new Set<ReturnType<typeof setInterval>>();
  const windowListeners = new Map<string, Array<(ev: any) => void>>();

  const storageMap = new Map<string, string>(Object.entries(opts.initialStorage ?? {}));
  const localStorageShim: Storage = {
    get length() {
      return storageMap.size;
    },
    clear: () => storageMap.clear(),
    getItem: (k: string) => storageMap.get(String(k)) ?? null,
    key: (i: number) => Array.from(storageMap.keys())[i] ?? null,
    removeItem: (k: string) => {
      storageMap.delete(String(k));
    },
    setItem: (k: string, v: string) => {
      storageMap.set(String(k), String(v));
    },
  };

  let currentUrl = new URL(initialUrl.toString());
  let reloadCount = 0;
  let innerWidthVal = opts.innerWidth ?? 1280;

  const winObj: Record<string, any> = {};

  const locationObj: Record<string, any> = {
    get href() {
      return currentUrl.toString();
    },
    set href(v: string) {
      currentUrl = new URL(v, baseUrl);
    },
    get origin() {
      return currentUrl.origin;
    },
    get protocol() {
      return currentUrl.protocol;
    },
    get host() {
      return currentUrl.host;
    },
    get hostname() {
      return currentUrl.hostname;
    },
    get port() {
      return currentUrl.port;
    },
    get pathname() {
      return currentUrl.pathname;
    },
    set pathname(v: string) {
      currentUrl.pathname = v;
    },
    get search() {
      return currentUrl.search;
    },
    set search(v: string) {
      currentUrl.search = v;
    },
    get hash() {
      return currentUrl.hash;
    },
    set hash(v: string) {
      const normalized = v.startsWith('#') ? v : `#${v}`;
      if (currentUrl.hash !== normalized) {
        currentUrl.hash = normalized;
        winObj.dispatchEvent(new MockEvent('hashchange', { bubbles: false }));
      }
    },
    reload: () => {
      reloadCount++;
    },
    assign: (v: string) => {
      currentUrl = new URL(v, baseUrl);
    },
    replace: (v: string) => {
      currentUrl = new URL(v, baseUrl);
    },
  };

  const doc = new MockDocument(locationObj);
  doc.hydrateFromHtml(html);

  const historyShim = {
    replaceState: (_state: unknown, _title: string, url?: string | URL | null) => {
      if (url !== undefined && url !== null) {
        currentUrl = new URL(String(url), baseUrl);
      }
    },
    pushState: (_state: unknown, _title: string, url?: string | URL | null) => {
      if (url !== undefined && url !== null) {
        currentUrl = new URL(String(url), baseUrl);
      }
    },
  };

  const nativeFetch = globalThis.fetch;
  const nativeSetTimeout = globalThis.setTimeout;
  const nativeClearTimeout = globalThis.clearTimeout;
  const nativeSetInterval = globalThis.setInterval;
  const nativeClearInterval = globalThis.clearInterval;
  const nativeConsoleError = console.error;

  const shimmedFetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const rawUrl = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const resolved = rawUrl.startsWith('http://') || rawUrl.startsWith('https://')
      ? rawUrl
      : new URL(rawUrl, baseUrl).toString();
    const response = await nativeFetch(resolved, init);
    const method = (init?.method ?? 'GET').toUpperCase();
    fetchLog.push({ method, url: resolved, status: response.status });
    if (response.status >= 500) {
      capturedErrors.push({ kind: 'http_5xx', message: `${method} ${resolved} -> ${response.status}` });
    } else if (response.status === 404 && (!opts.ignoreNonAsset404 || resolved.includes('/static/'))) {
      capturedErrors.push({ kind: 'asset_404', message: `${method} ${resolved} -> 404` });
    }
    return response;
  };

  class ShimmedWebSocket {
    static readonly CONNECTING = 0;
    static readonly OPEN = 1;
    static readonly CLOSING = 2;
    static readonly CLOSED = 3;
    private inner: WebSocket;
    onopen: ((ev: any) => void) | null = null;
    onmessage: ((ev: any) => void) | null = null;
    onclose: ((ev: any) => void) | null = null;
    onerror: ((ev: any) => void) | null = null;

    constructor(url: string) {
      const resolved = url.startsWith('ws://') || url.startsWith('wss://')
        ? url
        : new URL(url, baseUrl.replace(/^http/, 'ws')).toString();
      this.inner = new WebSocket(resolved, { headers: { Origin: baseUrl } });
      openSockets.add(this.inner);
      this.inner.on('open', () => this.onopen?.({ type: 'open' }));
      this.inner.on('message', (data) => this.onmessage?.({ type: 'message', data: data.toString() }));
      this.inner.on('close', (code, reason) => {
        openSockets.delete(this.inner);
        this.onclose?.({ type: 'close', code, reason: reason.toString() });
      });
      this.inner.on('error', (err) => {
        this.onerror?.({ type: 'error', error: err });
      });
    }

    get readyState(): number {
      return this.inner.readyState;
    }
    send(data: string): void {
      this.inner.send(data);
    }
    close(code?: number, reason?: string): void {
      this.inner.close(code, reason);
    }
  }

  let promptFn: (msg?: string, def?: string) => string | null = () => null;
  let confirmFn: (msg?: string) => boolean = () => true;

  Object.assign(winObj, {
    location: locationObj,
    history: historyShim,
    localStorage: localStorageShim,
    sessionStorage: localStorageShim,
    document: doc,
    navigator: { clipboard: { writeText: async () => {} } },
    matchMedia: () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} }),
    get innerWidth() {
      return innerWidthVal;
    },
    prompt: (m?: string, d?: string) => promptFn(m, d),
    confirm: (m?: string) => confirmFn(m),
    alert: () => {},
    fetch: shimmedFetch,
    WebSocket: ShimmedWebSocket,
    Event: MockEvent,
    CustomEvent: MockEvent,
    KeyboardEvent: MockEvent,
    MouseEvent: MockEvent,
    HTMLElement: MockElement,
    Element: MockElement,
    Node: MockNode,
    addEventListener: (type: string, fn: (ev: any) => void) => {
      const list = windowListeners.get(type) ?? [];
      list.push(fn);
      windowListeners.set(type, list);
    },
    removeEventListener: (type: string, fn: (ev: any) => void) => {
      const list = windowListeners.get(type);
      if (!list) return;
      windowListeners.set(
        type,
        list.filter((f) => f !== fn)
      );
    },
    dispatchEvent: (ev: MockEvent) => {
      const list = [...(windowListeners.get(ev.type) ?? [])];
      for (const fn of list) fn.call(winObj, ev);
      return !ev.defaultPrevented;
    },
  });

  const trackedSetTimeout = ((fn: (...args: any[]) => void, ms?: number, ...args: any[]) => {
    const id = nativeSetTimeout((...a: any[]) => {
      activeTimeouts.delete(id);
      fn(...a);
    }, ms, ...args);
    id.unref?.();
    activeTimeouts.add(id);
    return id;
  }) as typeof setTimeout;

  const trackedClearTimeout = ((id: ReturnType<typeof setTimeout>) => {
    activeTimeouts.delete(id);
    nativeClearTimeout(id);
  }) as typeof clearTimeout;

  const trackedSetInterval = ((fn: (...args: any[]) => void, ms?: number, ...args: any[]) => {
    const id = nativeSetInterval(fn, ms, ...args);
    id.unref?.();
    activeIntervals.add(id);
    return id;
  }) as typeof setInterval;

  const trackedClearInterval = ((id: ReturnType<typeof setInterval>) => {
    activeIntervals.delete(id);
    nativeClearInterval(id);
  }) as typeof clearInterval;

  // Save global descriptors to restore cleanly on dispose()
  const globalKeys = [
    'window',
    'document',
    'localStorage',
    'sessionStorage',
    'location',
    'history',
    'fetch',
    'WebSocket',
    'Event',
    'CustomEvent',
    'KeyboardEvent',
    'MouseEvent',
    'HTMLElement',
    'Element',
    'Node',
    'setTimeout',
    'clearTimeout',
    'setInterval',
    'clearInterval',
    'prompt',
    'confirm',
    'alert',
    'matchMedia',
  ] as const;

  const prevDescriptors = new Map<string, PropertyDescriptor | undefined>();
  for (const key of globalKeys) {
    prevDescriptors.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
  }
  const prevNav = Object.getOwnPropertyDescriptor(globalThis, 'navigator');

  const onUncaught = (err: unknown) => {
    capturedErrors.push({ kind: 'exception', message: err instanceof Error ? err.stack ?? err.message : String(err) });
  };
  const onRejection = (err: unknown) => {
    capturedErrors.push({ kind: 'rejection', message: err instanceof Error ? err.stack ?? err.message : String(err) });
  };

  console.error = (...args: unknown[]) => {
    capturedErrors.push({ kind: 'console.error', message: args.map((a) => String(a)).join(' ') });
  };
  process.on('uncaughtException', onUncaught);
  process.on('unhandledRejection', onRejection);

  const installGlobals = () => {
    Object.defineProperty(globalThis, 'window', { value: winObj, configurable: true, writable: true });
    Object.defineProperty(globalThis, 'document', { value: doc, configurable: true, writable: true });
    Object.defineProperty(globalThis, 'localStorage', { value: localStorageShim, configurable: true, writable: true });
    Object.defineProperty(globalThis, 'sessionStorage', { value: localStorageShim, configurable: true, writable: true });
    Object.defineProperty(globalThis, 'location', { value: locationObj, configurable: true, writable: true });
    Object.defineProperty(globalThis, 'history', { value: historyShim, configurable: true, writable: true });
    Object.defineProperty(globalThis, 'fetch', { value: shimmedFetch, configurable: true, writable: true });
    Object.defineProperty(globalThis, 'WebSocket', { value: ShimmedWebSocket, configurable: true, writable: true });
    Object.defineProperty(globalThis, 'Event', { value: MockEvent, configurable: true, writable: true });
    Object.defineProperty(globalThis, 'CustomEvent', { value: MockEvent, configurable: true, writable: true });
    Object.defineProperty(globalThis, 'KeyboardEvent', { value: MockEvent, configurable: true, writable: true });
    Object.defineProperty(globalThis, 'MouseEvent', { value: MockEvent, configurable: true, writable: true });
    Object.defineProperty(globalThis, 'HTMLElement', { value: MockElement, configurable: true, writable: true });
    Object.defineProperty(globalThis, 'Element', { value: MockElement, configurable: true, writable: true });
    Object.defineProperty(globalThis, 'Node', { value: MockNode, configurable: true, writable: true });
    Object.defineProperty(globalThis, 'setTimeout', { value: trackedSetTimeout, configurable: true, writable: true });
    Object.defineProperty(globalThis, 'clearTimeout', { value: trackedClearTimeout, configurable: true, writable: true });
    Object.defineProperty(globalThis, 'setInterval', { value: trackedSetInterval, configurable: true, writable: true });
    Object.defineProperty(globalThis, 'clearInterval', { value: trackedClearInterval, configurable: true, writable: true });
    Object.defineProperty(globalThis, 'prompt', { value: winObj.prompt, configurable: true, writable: true });
    Object.defineProperty(globalThis, 'confirm', { value: winObj.confirm, configurable: true, writable: true });
    Object.defineProperty(globalThis, 'alert', { value: winObj.alert, configurable: true, writable: true });
    Object.defineProperty(globalThis, 'matchMedia', { value: winObj.matchMedia, configurable: true, writable: true });
    try {
      Object.defineProperty(globalThis, 'navigator', { value: winObj.navigator, configurable: true, writable: true });
    } catch {
      // ignore if non-configurable in this Node build
    }
  };

  installGlobals();

  const settle = async (ms = 60) => {
    await new Promise((r) => nativeSetTimeout(r, ms));
  };

  const shim: BrowserShim = {
    document: doc,
    window: winObj,
    localStorage: localStorageShim,
    location: locationObj,
    capturedErrors,
    fetchLog,
    openSockets,
    get reloadCount() {
      return reloadCount;
    },
    set promptStub(fn: (msg?: string, def?: string) => string | null) {
      promptFn = fn;
    },
    get promptStub() {
      return promptFn;
    },
    set confirmStub(fn: (msg?: string) => boolean) {
      confirmFn = fn;
    },
    get confirmStub() {
      return confirmFn;
    },
    setInnerWidth: (w: number) => {
      innerWidthVal = w;
    },
    settle,

    bootApp: async (dir = staticDir) => {
      installGlobals();
      doc.readyState = 'loading';
      const appUrl = pathToFileURL(resolve(dir, 'app.js')).href + `?bust=${++bootModuleBustCounter}`;
      const mod = (await import(appUrl)) as Record<string, any>;
      doc.readyState = 'complete';
      doc.dispatchEvent(new MockEvent('DOMContentLoaded', { bubbles: false }));
      winObj.dispatchEvent(new MockEvent('DOMContentLoaded', { bubbles: false }));
      await settle(250);
      return mod;
    },

    navigateTo: async (pageId: string) => {
      const candidate =
        doc.querySelector(`[data-page="${pageId}"]`) ??
        doc.querySelector(`[data-view="${pageId}"]`) ??
        doc.querySelector(`[data-route="${pageId}"]`) ??
        doc.querySelector(`a[href="#${pageId}"]`) ??
        doc.querySelector(`a[href="#/${pageId}"]`) ??
        doc.querySelector(`button[data-nav="${pageId}"]`);
      if (candidate) {
        candidate.click();
      } else {
        locationObj.hash = `#/${pageId}`;
      }
      await settle(80);
    },

    assertNoRuntimeErrors: (label = 'browser session') => {
      assert.equal(
        capturedErrors.length,
        0,
        `${label} had runtime errors: ${JSON.stringify(capturedErrors)}`
      );
    },

    dispose: () => {
      for (const id of activeTimeouts) nativeClearTimeout(id);
      activeTimeouts.clear();
      for (const id of activeIntervals) nativeClearInterval(id);
      activeIntervals.clear();
      for (const ws of openSockets) {
        try {
          ws.on('error', () => {});
          ws.terminate();
        } catch {}
      }
      openSockets.clear();

      console.error = nativeConsoleError;
      process.off('uncaughtException', onUncaught);
      process.off('unhandledRejection', onRejection);

      for (const [key, desc] of prevDescriptors) {
        if (desc) Object.defineProperty(globalThis, key, desc);
        else delete (globalThis as Record<string, unknown>)[key];
      }
      if (prevNav) {
        try {
          Object.defineProperty(globalThis, 'navigator', prevNav);
        } catch {}
      }
    },
  };

  return shim;
}

export { webEvents };
