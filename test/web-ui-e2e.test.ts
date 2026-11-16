/**
 * test/web-ui-e2e.test.ts
 * 
 * Comprehensive 4-Tier Opaque-Box E2E Automated Integration Suite for Mochi 3-Panel Web UI.
 * 
 * Coverage Architecture:
 * - Tier 1: Feature Coverage (F1 to F12, ≥5 isolated tests per feature = 60 tests)
 * - Tier 2: Boundary & Corner Cases (F1 to F12, ≥5 boundary tests per feature = 60 tests)
 * - Tier 3: Cross-Feature Combinations (Pairwise combinatorial interactions = 12 tests)
 * - Tier 4: Real-World Application Scenarios (5 complete end-to-end user workflows = 5 tests)
 * Total: 137 tests
 * 
 * Design Principles:
 * - Opaque-box requirement-driven verification
 * - Zero mocking of transport internals: real HTTP requests, real WebSockets, real file I/O
 * - Hermetic environment: ephemeral ports, isolated SQLite stores in tmpdir, full cleanup
 */

import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, connect as netConnect } from 'node:net';
import { promises as fs, readFileSync, existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';
import { execSync } from 'node:child_process';
import { WebSocket } from 'ws';
import * as parse5 from 'parse5';

import { DebugWebTransport, debugWebConfig, webEvents } from '../src/transports/web.js';
import { SessionsStore } from '../src/sessions.js';
import type { IncomingMessage } from '../src/types.js';

// Setup minimal browser global polyfill for dynamic importing of client helpers
if (typeof (globalThis as any).window === 'undefined') {
  (globalThis as any).window = globalThis;
}
const chatModule = await import('../static/chat.js');
const sessionsModule = await import('../static/sessions.js');
const workspaceModule = await import('../static/workspace.js');

const renderMarkdown = chatModule.renderMarkdown;
const escapeHtml = chatModule.escapeHtml;

const formatRelativeTime = sessionsModule.formatRelativeTime;
const filterSessions = sessionsModule.filterSessions;
const updateActiveSessionTitle = sessionsModule.updateActiveSessionTitle;

const formatBytes = workspaceModule.formatBytes;
const getFileExtension = workspaceModule.getFileExtension;
const parseBreadcrumbs = workspaceModule.parseBreadcrumbs;
const cleanPath = workspaceModule.cleanPath;

// ── Test Harness & Helpers ───────────────────────────────────────────────────

interface TestHarness {
  transport: DebugWebTransport;
  base: string;
  wsUrl: string;
  token: string;
  port: number;
  sessions: SessionsStore;
  sessionsDir: string;
  workspaceDir: string;
  staticDir: string;
  receivedMessages: IncomingMessage[];
  cleanup: () => Promise<void>;
}

async function createHarness(options: { token?: string; extraFiles?: Record<string, string | Buffer> } = {}): Promise<TestHarness> {
  const sessionsDir = join(tmpdir(), 'mochi-e2e-sessions-' + randomUUID());
  await fs.mkdir(sessionsDir, { recursive: true });
  const sessions = new SessionsStore(sessionsDir);

  const workspaceDir = join(tmpdir(), 'mochi-e2e-ws-' + randomUUID());
  await fs.mkdir(workspaceDir, { recursive: true });
  await fs.mkdir(join(workspaceDir, 'src'), { recursive: true });
  await fs.mkdir(join(workspaceDir, 'assets'), { recursive: true });

  await fs.writeFile(join(workspaceDir, 'src', 'index.ts'), 'export const app = "mochi";\n', 'utf-8');
  await fs.writeFile(join(workspaceDir, 'README.md'), '# Mochi Web UI\n\nWelcome to Mochi 3-panel workspace!\n', 'utf-8');
  await fs.writeFile(join(workspaceDir, 'package.json'), '{"name":"mochi-e2e","version":"1.0.0"}\n', 'utf-8');
  await fs.writeFile(join(workspaceDir, 'assets', 'sample.bin'), Buffer.from([0x00, 0x01, 0x02, 0x03, 0xff]));

  // Sensitive files that should be blocked
  await fs.mkdir(join(workspaceDir, '.git'), { recursive: true });
  await fs.writeFile(join(workspaceDir, '.git', 'HEAD'), 'ref: refs/heads/main\n', 'utf-8');
  await fs.writeFile(join(workspaceDir, '.env'), 'SECRET_API_KEY=sk-test-super-secret\n', 'utf-8');
  await fs.writeFile(join(workspaceDir, 'server.key'), 'PRIVATE_KEY_DATA\n', 'utf-8');
  await fs.writeFile(join(workspaceDir, 'persona.local.md'), '# Local Secret Persona\n', 'utf-8');

  if (options.extraFiles) {
    for (const [relPath, content] of Object.entries(options.extraFiles)) {
      const fullPath = join(workspaceDir, relPath);
      await fs.mkdir(resolve(fullPath, '..'), { recursive: true });
      await fs.writeFile(fullPath, content);
    }
  }

  const staticDir = resolve(process.cwd(), 'static');
  const token = options.token || 'e2e-token-' + randomUUID();
  const receivedMessages: IncomingMessage[] = [];

  const transport = new DebugWebTransport(
    {
      host: '127.0.0.1',
      port: 0,
      owner: '123',
      token,
      staticDir,
      workspaceDir,
    },
    {
      tunnelEnabled: false,
      sessions,
      workspaceRoot: workspaceDir,
      staticDir,
    }
  );

  await transport.start((msg) => {
    receivedMessages.push(msg);
  });

  const port = transport.port;
  const base = `http://127.0.0.1:${port}`;
  const wsUrl = `ws://127.0.0.1:${port}/ws`;

  const cleanup = async () => {
    try {
      await transport.stop();
    } catch {}
    try {
      await fs.rm(sessionsDir, { recursive: true, force: true });
    } catch {}
    try {
      await fs.rm(workspaceDir, { recursive: true, force: true });
    } catch {}
  };

  return {
    transport,
    base,
    wsUrl,
    token,
    port,
    sessions,
    sessionsDir,
    workspaceDir,
    staticDir,
    receivedMessages,
    cleanup,
  };
}

function waitForWsMessage(ws: WebSocket, predicate: (msg: any) => boolean, timeoutMs = 4000): Promise<any> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      ws.off('message', onMessage);
      ws.off('error', onError);
      reject(new Error(`waitForWsMessage timed out after ${timeoutMs}ms`));
    }, timeoutMs);

    function onMessage(data: any) {
      try {
        const parsed = JSON.parse(data.toString());
        if (predicate(parsed)) {
          clearTimeout(timer);
          ws.off('message', onMessage);
          ws.off('error', onError);
          resolve(parsed);
        }
      } catch {}
    }

    function onError(err: any) {
      clearTimeout(timer);
      ws.off('message', onMessage);
      ws.off('error', onError);
      reject(err);
    }

    ws.on('message', onMessage);
    ws.on('error', onError);
  });
}

function collectWsMessages(ws: WebSocket, count: number, timeoutMs = 4000): Promise<any[]> {
  return new Promise((resolve, reject) => {
    const messages: any[] = [];
    const timer = setTimeout(() => {
      ws.off('message', onMessage);
      ws.off('error', onError);
      resolve(messages);
    }, timeoutMs);

    function onMessage(data: any) {
      try {
        const parsed = JSON.parse(data.toString());
        messages.push(parsed);
        if (messages.length >= count) {
          clearTimeout(timer);
          ws.off('message', onMessage);
          ws.off('error', onError);
          resolve(messages);
        }
      } catch {}
    }

    function onError(err: any) {
      clearTimeout(timer);
      ws.off('message', onMessage);
      ws.off('error', onError);
      reject(err);
    }

    ws.on('message', onMessage);
    ws.on('error', onError);
  });
}

function findNodes(node: any, predicate: (node: any) => boolean, acc: any[] = []): any[] {
  if (predicate(node)) acc.push(node);
  if (node.childNodes) {
    for (const child of node.childNodes) {
      findNodes(child, predicate, acc);
    }
  }
  return acc;
}

// ─────────────────────────────────────────────────────────────────────────────
// TIER 1: FEATURE COVERAGE (Features 1 - 12, 5 tests each = 60 tests)
// ─────────────────────────────────────────────────────────────────────────────

describe('Tier 1: Feature Coverage', () => {

  // Feature 1: Repository Clean Reset
  describe('Feature 1: Repository Clean Reset', () => {
    test('F1-1: current branch is main', () => {
      const branch = execSync('git branch --show-current', { encoding: 'utf-8' }).trim();
      assert.equal(branch, 'main', 'Repository must be checked out on branch main');
    });

    test('F1-2: working tree contains no mobile-app directory', () => {
      assert.equal(existsSync('mobile-app'), false, 'mobile-app directory must not exist');
    });

    test('F1-3: working tree is clean of untracked mobile or multi-agent scrap files', () => {
      const status = execSync('git status --porcelain', { encoding: 'utf-8' });
      const scrapMatch = status.split('\n').filter(line => /mobile|flutter|react-native|scrap|temp-agent/i.test(line));
      assert.equal(scrapMatch.length, 0, `Scrap files found in working tree: ${scrapMatch.join(', ')}`);
    });

    test('F1-4: essential project configuration and layout files exist', () => {
      assert.ok(existsSync('package.json'), 'package.json must exist');
      assert.ok(existsSync('tsconfig.json'), 'tsconfig.json must exist');
      assert.ok(existsSync('src/index.ts'), 'src/index.ts must exist');
      assert.ok(existsSync('static/index.html'), 'static/index.html must exist');
    });

    test('F1-5: repository commit history is valid and HEAD resolves', () => {
      const head = execSync('git rev-parse HEAD', { encoding: 'utf-8' }).trim();
      assert.match(head, /^[0-9a-f]{40}$/, 'HEAD must be a valid 40-character commit hash');
    });
  });

  // Feature 2: Stop Background Daemon
  describe('Feature 2: Stop Background Daemon', () => {
    test('F2-1: port 47944 is not occupied and rejects incoming TCP connections', async () => {
      const connectPromise = new Promise<string>((resolve) => {
        const client = netConnect({ port: 47944, host: '127.0.0.1' });
        client.on('connect', () => {
          client.destroy();
          resolve('connected');
        });
        client.on('error', (err: any) => {
          resolve(err.code || 'error');
        });
      });
      const result = await connectPromise;
      assert.equal(result, 'ECONNREFUSED', 'Port 47944 must not be listening and should reject connections with ECONNREFUSED');
    });

    test('F2-2: ephemeral TCP server can bind port 47944 and close immediately without conflict', async () => {
      const probe = createServer();
      await new Promise<void>((resolve, reject) => {
        probe.once('error', reject);
        probe.listen(47944, '127.0.0.1', () => resolve());
      });
      await new Promise<void>((resolve) => probe.close(() => resolve()));
      assert.ok(true, 'Successfully bound and released port 47944 without EADDRINUSE conflict');
    });

    test('F2-3: no process is listening on legacy daemon port', () => {
      let output = '';
      try {
        output = execSync('ss -tuln | grep 47944 || true', { encoding: 'utf-8' }).trim();
      } catch {
        output = '';
      }
      assert.equal(output, '', 'Port 47944 should not appear in open listening sockets');
    });

    test('F2-4: debugWebConfig defaults to port 47863 independent of port 47944', () => {
      const cfg = debugWebConfig({ DEBUG_WEBCHAT: '1', DEBUG_WEBCHAT_OWNER_ID: '123' });
      assert.ok(cfg, 'Config must be defined');
      assert.equal(cfg.port, 47863, 'Default port must be 47863');
      assert.notEqual(cfg.port, 47944, 'Default port must not be 47944');
    });

    test('F2-5: DebugWebTransport starts and stops on ephemeral port without port collision', async () => {
      const transport = new DebugWebTransport(
        { host: '127.0.0.1', port: 0, owner: '123', token: 'ephemeral-token' },
        false
      );
      await transport.start(() => {});
      assert.ok(transport.port > 0, 'Transport should bind to a valid dynamic port');
      assert.notEqual(transport.port, 47944, 'Dynamic port must not collide with 47944');
      await transport.stop();
    });
  });

  // Feature 3: Cherry-Pick debug-webchat
  describe('Feature 3: Cherry-Pick debug-webchat', () => {
    test('F3-1: commit excluding web transport from habit capture is applied', () => {
      const log = execSync('git log --grep="exclude web transport from habit capture" --oneline', { encoding: 'utf-8' });
      assert.ok(log.trim().length > 0, 'Commit for excluding web transport from habit capture must be present in git log');
    });

    test('F3-2: commit for browser chat tunnel with token is applied', () => {
      const log = execSync('git log --grep="tunnel browser chat with generated access token" --oneline', { encoding: 'utf-8' });
      assert.ok(log.trim().length > 0, 'Commit for tunnel browser chat must be present in git log');
    });

    test('F3-3: commit for opt-in browser chat transport is applied', () => {
      const log = execSync('git log --grep="add opt-in browser chat transport" --oneline', { encoding: 'utf-8' });
      assert.ok(log.trim().length > 0, 'Commit for opt-in browser chat transport must be present in git log');
    });

    test('F3-4: transport registry in src/index.ts registers web transport', async () => {
      const indexSrc = await fs.readFile('src/index.ts', 'utf-8');
      assert.match(indexSrc, /transports\.set\('web',\s*new DebugWebTransport/);
    });

    test('F3-5: DebugWebTransport and webEvents are exported and functional', () => {
      assert.equal(typeof DebugWebTransport, 'function');
      assert.equal(typeof webEvents.emit, 'function');
      assert.equal(typeof debugWebConfig, 'function');
    });
  });

  // Feature 4: Static Asset Serving
  describe('Feature 4: Static Asset Serving', () => {
    let h: TestHarness;
    before(async () => { h = await createHarness(); });
    after(async () => { await h.cleanup(); });

    test('F4-1: GET / serves HTML5 document with 200 OK and text/html charset', async () => {
      const res = await fetch(h.base + '/');
      assert.equal(res.status, 200);
      assert.equal(res.headers.get('content-type'), 'text/html; charset=utf-8');
      const text = await res.text();
      assert.match(text, /<!doctype html>/i);
      assert.match(text, /<title>Mochi<\/title>/);
    });

    test('F4-2: GET /static/style.css delivers CSS with correct content-type and caching', async () => {
      const res = await fetch(h.base + '/static/style.css');
      assert.equal(res.status, 200);
      assert.equal(res.headers.get('content-type'), 'text/css; charset=utf-8');
      assert.equal(res.headers.get('cache-control'), 'public, max-age=3600, must-revalidate');
      const text = await res.text();
      assert.match(text, /--bg:/);
    });

    test('F4-3: GET /static/app.js delivers JavaScript module with correct content-type', async () => {
      const res = await fetch(h.base + '/static/app.js');
      assert.equal(res.status, 200);
      assert.equal(res.headers.get('content-type'), 'application/javascript; charset=utf-8');
      const text = await res.text();
      assert.match(text, /connectWebSocket/);
    });

    test('F4-4: GET /static/nonexistent.xyz returns 404 Not Found', async () => {
      const res = await fetch(h.base + '/static/nonexistent.xyz');
      assert.equal(res.status, 404);
    });

    test('F4-5: static asset responses include security headers (nosniff, no-referrer, CSP)', async () => {
      const res = await fetch(h.base + '/');
      assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
      assert.equal(res.headers.get('referrer-policy'), 'no-referrer');
      const csp = res.headers.get('content-security-policy') || '';
      assert.match(csp, /connect-src 'self' ws: wss:/);
      assert.match(csp, /default-src 'self'/);
    });
  });

  // Feature 5: Session Management REST API
  describe('Feature 5: Session Management REST API', () => {
    let h: TestHarness;
    before(async () => { h = await createHarness(); });
    after(async () => { await h.cleanup(); });

    test('F5-1: GET /api/sessions returns session summaries', async () => {
      const res = await fetch(h.base + '/api/sessions', {
        headers: { Authorization: 'Bearer ' + h.token },
      });
      assert.equal(res.status, 200);
      const data = await res.json() as any[];
      assert.ok(Array.isArray(data));
    });

    test('F5-2: POST /api/sessions creates a session with title and returns 201', async () => {
      const res = await fetch(h.base + '/api/sessions', {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + h.token, 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: 'Feature 5 Session' }),
      });
      assert.equal(res.status, 201);
      const data = await res.json() as { id: string; title: string; createdAt: number };
      assert.ok(data.id);
      assert.equal(data.title, 'Feature 5 Session');
      assert.ok(data.createdAt > 0);
    });

    test('F5-3: POST /api/sessions updates active session tracking', async () => {
      const createRes = await fetch(h.base + '/api/sessions', {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + h.token, 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: 'Active Tracker' }),
      });
      const created = await createRes.json() as { id: string };

      const listRes = await fetch(h.base + '/api/sessions', {
        headers: { Authorization: 'Bearer ' + h.token },
      });
      const list = await listRes.json() as Array<{ id: string; active: boolean }>;
      const active = list.find(s => s.active);
      assert.equal(active?.id, created.id);
    });

    test('F5-4: POST /api/sessions/:id/switch switches active session', async () => {
      const c1 = await (await fetch(h.base + '/api/sessions', {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + h.token, 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: 'Switch Target 1' }),
      })).json() as { id: string };

      const c2 = await (await fetch(h.base + '/api/sessions', {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + h.token, 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: 'Switch Target 2' }),
      })).json() as { id: string };

      const switchRes = await fetch(h.base + `/api/sessions/${c1.id}/switch`, {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + h.token },
      });
      assert.equal(switchRes.status, 200);
      const switchData = await switchRes.json() as { success: boolean; active: string };
      assert.equal(switchData.success, true);
      assert.equal(switchData.active, c1.id);
    });

    test('F5-5: DELETE /api/sessions/:id deletes session and falls back to remaining', async () => {
      const c = await (await fetch(h.base + '/api/sessions', {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + h.token, 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: 'To Delete' }),
      })).json() as { id: string };

      const delRes = await fetch(h.base + `/api/sessions/${c.id}`, {
        method: 'DELETE',
        headers: { Authorization: 'Bearer ' + h.token },
      });
      assert.equal(delRes.status, 200);
      const delData = await delRes.json() as { success: boolean };
      assert.equal(delData.success, true);

      const listRes = await fetch(h.base + '/api/sessions', {
        headers: { Authorization: 'Bearer ' + h.token },
      });
      const list = await listRes.json() as Array<{ id: string }>;
      assert.ok(!list.some(s => s.id === c.id));
    });
  });

  // Feature 6: Workspace File Browser REST API
  describe('Feature 6: Workspace File Browser REST API', () => {
    let h: TestHarness;
    before(async () => { h = await createHarness(); });
    after(async () => { await h.cleanup(); });

    test('F6-1: GET /api/workspace/files lists root workspace entries with dirs first', async () => {
      const res = await fetch(h.base + '/api/workspace/files', {
        headers: { Authorization: 'Bearer ' + h.token },
      });
      assert.equal(res.status, 200);
      const data = await res.json() as { path: string; entries: Array<{ name: string; isDirectory: boolean }> };
      assert.equal(data.path, '');
      const firstDir = data.entries.findIndex(e => e.isDirectory);
      const firstFile = data.entries.findIndex(e => !e.isDirectory);
      if (firstDir !== -1 && firstFile !== -1) {
        assert.ok(firstDir < firstFile, 'Directories must be sorted before regular files');
      }
    });

    test('F6-2: GET /api/workspace/files?path=... lists subdirectory contents', async () => {
      const res = await fetch(h.base + '/api/workspace/files?path=src', {
        headers: { Authorization: 'Bearer ' + h.token },
      });
      assert.equal(res.status, 200);
      const data = await res.json() as { path: string; entries: Array<{ name: string; isDirectory: boolean }> };
      assert.equal(data.path, 'src');
      assert.ok(data.entries.some(e => e.name === 'index.ts'));
    });

    test('F6-3: GET /api/workspace/file?path=... reads text file with content and size', async () => {
      const res = await fetch(h.base + '/api/workspace/file?path=package.json', {
        headers: { Authorization: 'Bearer ' + h.token },
      });
      assert.equal(res.status, 200);
      const data = await res.json() as { path: string; content: string; size: number; isBinary: boolean };
      assert.equal(data.path, 'package.json');
      assert.equal(data.isBinary, false);
      assert.match(data.content, /mochi-e2e/);
      assert.ok(data.size > 0);
    });

    test('F6-4: GET /api/workspace/file detects binary file and returns binary indicator', async () => {
      const res = await fetch(h.base + '/api/workspace/file?path=assets/sample.bin', {
        headers: { Authorization: 'Bearer ' + h.token },
      });
      assert.equal(res.status, 200);
      const data = await res.json() as { path: string; content: string; isBinary: boolean };
      assert.equal(data.isBinary, true);
      assert.equal(data.content, '(Binary file)');
    });

    test('F6-5: sensitive files and directories are hidden from listing and blocked from access', async () => {
      const listRes = await fetch(h.base + '/api/workspace/files', {
        headers: { Authorization: 'Bearer ' + h.token },
      });
      const listData = await listRes.json() as { entries: Array<{ name: string }> };
      const names = listData.entries.map(e => e.name);
      assert.ok(!names.includes('.env'));
      assert.ok(!names.includes('server.key'));
      assert.ok(!names.includes('.git'));
      assert.ok(!names.includes('persona.local.md'));

      const directRes = await fetch(h.base + '/api/workspace/file?path=.env', {
        headers: { Authorization: 'Bearer ' + h.token },
      });
      assert.equal(directRes.status, 403);
    });
  });

  // Feature 7: WebSocket Transport & Protocol
  describe('Feature 7: WebSocket Transport & Protocol', () => {
    let h: TestHarness;
    before(async () => { h = await createHarness(); });
    after(async () => { await h.cleanup(); });

    test('F7-1: WebSocket handshake with query token receives auth_ok', async () => {
      const ws = new WebSocket(h.wsUrl + '?token=' + encodeURIComponent(h.token));
      const msg = await waitForWsMessage(ws, m => m.type === 'auth_ok');
      assert.deepEqual(msg, { type: 'auth_ok' });
      ws.close();
    });

    test('F7-2: in-band { type: "auth", token } receives auth_ok', async () => {
      const ws = new WebSocket(h.wsUrl);
      await new Promise(r => ws.once('open', r));
      ws.send(JSON.stringify({ type: 'auth', token: h.token }));
      const msg = await waitForWsMessage(ws, m => m.type === 'auth_ok');
      assert.deepEqual(msg, { type: 'auth_ok' });
      ws.close();
    });

    test('F7-3: chat message exchange broadcasts user message and forwards to onMessage', async () => {
      const ws = new WebSocket(h.wsUrl + '?token=' + encodeURIComponent(h.token));
      await waitForWsMessage(ws, m => m.type === 'auth_ok');

      const waitMsg = waitForWsMessage(ws, m => m.type === 'message' && m.role === 'user');
      ws.send(JSON.stringify({ type: 'chat', text: 'Hello WebSocket chat' }));
      const broadcast = await waitMsg;

      assert.equal(broadcast.type, 'message');
      assert.equal(broadcast.role, 'user');
      assert.equal(broadcast.text, 'Hello WebSocket chat');
      assert.ok(h.receivedMessages.some(m => m.text === 'Hello WebSocket chat'));
      ws.close();
    });

    test('F7-4: webEvents token deltas are broadcast to authenticated WebSocket clients', async () => {
      const ws = new WebSocket(h.wsUrl + '?token=' + encodeURIComponent(h.token));
      await waitForWsMessage(ws, m => m.type === 'auth_ok');

      const tokenPromise = waitForWsMessage(ws, m => m.type === 'token');
      webEvents.emit('token', { sessionId: 's1', delta: ' streaming token delta' });
      const tokenMsg = await tokenPromise;

      assert.equal(tokenMsg.type, 'token');
      assert.equal(tokenMsg.delta, ' streaming token delta');
      ws.close();
    });

    test('F7-5: tool_call and tool_result events are broadcast with running and completed status', async () => {
      const ws = new WebSocket(h.wsUrl + '?token=' + encodeURIComponent(h.token));
      await waitForWsMessage(ws, m => m.type === 'auth_ok');

      const callPromise = waitForWsMessage(ws, m => m.type === 'tool_call');
      webEvents.emit('tool_call', {
        sessionId: 's1',
        id: 'tc-123',
        name: 'read_workspace_file',
        args: { path: 'src/index.ts' },
      });
      const callMsg = await callPromise;
      assert.equal(callMsg.type, 'tool_call');
      assert.equal(callMsg.id, 'tc-123');
      assert.equal(callMsg.status, 'running');

      const resPromise = waitForWsMessage(ws, m => m.type === 'tool_result');
      webEvents.emit('tool_result', {
        sessionId: 's1',
        id: 'tc-123',
        name: 'read_workspace_file',
        output: 'file contents',
        status: 'completed',
      });
      const resMsg = await resPromise;
      assert.equal(resMsg.type, 'tool_result');
      assert.equal(resMsg.id, 'tc-123');
      assert.equal(resMsg.status, 'completed');
      ws.close();
    });
  });

  // Feature 8: DOM Landmarks & Layout Integrity
  describe('Feature 8: DOM Landmarks & Layout Integrity', () => {
    let htmlContent: string;
    let cssContent: string;
    let ast: any;

    before(() => {
      htmlContent = readFileSync('static/index.html', 'utf-8');
      cssContent = readFileSync('static/style.css', 'utf-8');
      ast = parse5.parse(htmlContent);
    });

    test('F8-1: static/index.html contains all 22 required landmark element IDs', () => {
      const requiredIds = [
        'sidebar', 'btnNewChat', 'sessionSearch', 'sessionList',
        'mainPanel', 'activeSessionTitle', 'sessionStatus', 'btnWorkspacePanelEdgeToggle',
        'messages', 'msgInner', 'scrollToBottomBtn', 'composerWrap', 'chatForm', 'messageInput', 'btnSend',
        'rightPanel', 'btnUpDir', 'btnRefreshFiles', 'breadcrumbBar', 'fileTree', 'previewArea', 'btnBackToTree'
      ];
      assert.equal(requiredIds.length, 22);

      const elementsWithId = findNodes(ast, n => n.attrs && n.attrs.some((a: any) => a.name === 'id'));
      const idMap = new Set(elementsWithId.map(n => n.attrs.find((a: any) => a.name === 'id').value));

      for (const id of requiredIds) {
        assert.ok(idMap.has(id), `Required landmark element ID missing: #${id}`);
      }
    });

    test('F8-2: all 22 required landmark element IDs are strictly unique in DOM', () => {
      const requiredIds = [
        'sidebar', 'btnNewChat', 'sessionSearch', 'sessionList',
        'mainPanel', 'activeSessionTitle', 'sessionStatus', 'btnWorkspacePanelEdgeToggle',
        'messages', 'msgInner', 'scrollToBottomBtn', 'composerWrap', 'chatForm', 'messageInput', 'btnSend',
        'rightPanel', 'btnUpDir', 'btnRefreshFiles', 'breadcrumbBar', 'fileTree', 'previewArea', 'btnBackToTree'
      ];

      for (const id of requiredIds) {
        const matches = findNodes(ast, n => n.attrs && n.attrs.some((a: any) => a.name === 'id' && a.value === id));
        assert.equal(matches.length, 1, `Element ID #${id} must appear exactly once in DOM, found ${matches.length}`);
      }
    });

    test('F8-3: CSS stylesheet defines root color and typography design tokens', () => {
      assert.match(cssContent, /:root\s*\{/);
      assert.match(cssContent, /--bg:/);
      assert.match(cssContent, /--text:/);
      assert.match(cssContent, /--border:/);
      assert.match(cssContent, /--accent:/);
    });

    test('F8-4: CSS stylesheet defines dark theme design token overrides', () => {
      assert.match(cssContent, /:root\.dark\s*\{/);
      assert.match(cssContent, /--bg:\s*#0[fF]1117/);
      assert.match(cssContent, /--user-bubble-bg:/);
    });

    test('F8-5: CSS stylesheet defines responsive media query breakpoints', () => {
      assert.match(cssContent, /@media\s*\(max-width:\s*900px\)/);
      assert.match(cssContent, /@media\s*\(max-width:\s*640px\)/);
    });
  });

  // Feature 9: Client Component Functionality - Sessions
  describe('Feature 9: Client Component Functionality - Sessions', () => {
    test('F9-1: formatRelativeTime handles sub-minute timestamps as Just now', () => {
      const now = Date.now();
      assert.equal(formatRelativeTime(now), 'Just now');
      assert.equal(formatRelativeTime(now - 30 * 1000), 'Just now');
    });

    test('F9-2: formatRelativeTime handles minutes, hours, and days relative formats', () => {
      const now = Date.now();
      assert.equal(formatRelativeTime(now - 5 * 60 * 1000), '5m ago');
      assert.equal(formatRelativeTime(now - 3 * 3600 * 1000), '3h ago');
      assert.equal(formatRelativeTime(now - 2 * 86400 * 1000), '2d ago');
    });

    test('F9-3: session search filters session lists case-insensitively', () => {
      const sessions = [
        { id: '1', title: 'Rust Systems Programming' },
        { id: '2', title: 'TypeScript Web UI' },
        { id: '3', title: 'Python Machine Learning' },
      ];
      assert.equal(filterSessions(sessions, 'rust').length, 1);
      assert.equal(filterSessions(sessions, 'WEB').length, 1);
      assert.equal(filterSessions(sessions, 'system').length, 1);
      assert.equal(filterSessions(sessions, '').length, 3);
    });

    test('F9-4: active session title updates correctly in header landmark', () => {
      const el = { textContent: '', title: '' };
      const origDoc = (globalThis as any).document;
      (globalThis as any).document = {
        getElementById: (id: string) => (id === 'activeSessionTitle' ? el : null),
      };
      try {
        const res1 = updateActiveSessionTitle('Project Refactor');
        assert.equal(res1, 'Project Refactor');
        assert.equal(el.textContent, 'Project Refactor');
        assert.equal(el.title, 'Project Refactor');

        const res2 = updateActiveSessionTitle('');
        assert.equal(res2, 'New Chat');
        assert.equal(el.textContent, 'New Chat');
        assert.equal(el.title, 'New Chat');
      } finally {
        (globalThis as any).document = origDoc;
      }
    });

    test('F9-5: new chat button and session action bar landmarks are accessible buttons', () => {
      const html = readFileSync('static/index.html', 'utf-8');
      const ast = parse5.parse(html);
      const btnNewChat = findNodes(ast, n => n.attrs && n.attrs.some((a: any) => a.name === 'id' && a.value === 'btnNewChat'))[0];
      assert.ok(btnNewChat);
      assert.equal(btnNewChat.tagName, 'button');
    });
  });

  // Feature 10: Client Component Functionality - Chat & Tools
  describe('Feature 10: Client Component Functionality - Chat & Tools', () => {
    test('F10-1: renderMarkdown renders headings, emphasis, and markdown links', () => {
      const md = '# Title\n\n**bold** and _italic_ with [link](https://example.com)';
      const html = renderMarkdown(md);
      assert.ok(html.includes('<h1>Title</h1>'));
      assert.ok(html.includes('<strong>bold</strong>'));
      assert.ok(html.includes('<em>italic</em>'));
      assert.ok(html.includes('href="https://example.com/'));
    });

    test('F10-2: renderMarkdown renders fenced code blocks with language badge', () => {
      const md = '```typescript\nconst x: number = 42;\n```';
      const html = renderMarkdown(md);
      assert.ok(html.includes('code-block-wrap'));
      assert.ok(html.includes('language-typescript'));
      assert.ok(html.includes('const x: number = 42;'));
    });

    test('F10-3: renderMarkdown preserves underscores in inline code and link URLs', () => {
      const md = 'Here is `user_session_id` and [Profile](https://example.com/user_account_id)';
      const html = renderMarkdown(md);
      assert.ok(html.includes('user_session_id'));
      assert.ok(html.includes('https://example.com/user_account_id'));
      assert.ok(!html.includes('user<em>session</em>id'));
    });

    test('F10-4: escapeHtml sanitizes HTML meta-characters to prevent XSS', () => {
      const evil = '<script>alert("xss") & \'foo\'</script>';
      const safe = escapeHtml(evil);
      assert.ok(!safe.includes('<script>'));
      assert.ok(safe.includes('&lt;script&gt;'));
      assert.ok(safe.includes('&amp;'));
      assert.ok(safe.includes('&quot;'));
      assert.ok(safe.includes('&#39;'));
    });

    test('F10-5: tool-call card CSS classes and styling rules exist in stylesheet', () => {
      const css = readFileSync('static/style.css', 'utf-8');
      assert.match(css, /\.tool-card/);
      assert.match(css, /\.tool-card-header/);
      assert.match(css, /\.tool-card-detail/);
      assert.match(css, /\.tool-status-dot/);
    });
  });

  // Feature 11: Client Component Functionality - Workspace
  describe('Feature 11: Client Component Functionality - Workspace', () => {
    test('F11-1: workspace breadcrumb splitting resolves directory path segments', () => {
      assert.deepEqual(parseBreadcrumbs('.'), ['~']);
      assert.deepEqual(parseBreadcrumbs('src'), ['~', 'src']);
      assert.deepEqual(parseBreadcrumbs('src/transports/web.ts'), ['~', 'src', 'transports', 'web.ts']);
    });

    test('F11-2: workspace file size formatting formats B, KB, and MB scales', () => {
      assert.equal(formatBytes(120), '120 B');
      assert.equal(formatBytes(1024 * 2.5), '2.5 KB');
      assert.equal(formatBytes(1024 * 1024 * 5.2), '5.2 MB');
    });

    test('F11-3: file extension detection correctly maps source and document file types', () => {
      assert.equal(getFileExtension('index.ts'), 'ts');
      assert.equal(getFileExtension('style.css'), 'css');
      assert.equal(getFileExtension('README.MD'), 'md');
      assert.equal(getFileExtension('Dockerfile'), '');
    });

    test('F11-4: preview area includes markdown preview toggle and action buttons', () => {
      const html = readFileSync('static/index.html', 'utf-8');
      assert.match(html, /id="btnToggleMarkdownView"/);
      assert.match(html, /id="btnCopyPreviewPath"/);
      assert.match(html, /id="btnCopyPreviewContent"/);
    });

    test('F11-5: preview code wrap table structure exists for line numbers display', () => {
      const html = readFileSync('static/index.html', 'utf-8');
      assert.match(html, /id="previewCodeTable"/);
      assert.match(html, /class="preview-code-wrap"/);
    });
  });

  // Feature 12: Opaque-Box E2E Testing Suite
  describe('Feature 12: Opaque-Box E2E Testing Suite', () => {
    test('F12-1: test harness operates without requiring external running server', async () => {
      const h = await createHarness();
      assert.ok(h.port > 0);
      await h.cleanup();
    });

    test('F12-2: test harness allocates ephemeral ports to prevent port clashes', async () => {
      const h1 = await createHarness();
      const h2 = await createHarness();
      assert.notEqual(h1.port, h2.port);
      await h1.cleanup();
      await h2.cleanup();
    });

    test('F12-3: test harness isolates storage state using dedicated temp directories', async () => {
      const h1 = await createHarness();
      const h2 = await createHarness();
      assert.notEqual(h1.sessionsDir, h2.sessionsDir);
      assert.notEqual(h1.workspaceDir, h2.workspaceDir);
      await h1.cleanup();
      await h2.cleanup();
    });

    test('F12-4: test harness guarantees resource cleanup on completion', async () => {
      const h = await createHarness();
      const sDir = h.sessionsDir;
      const wDir = h.workspaceDir;
      assert.ok(existsSync(sDir));
      assert.ok(existsSync(wDir));
      await h.cleanup();
      assert.ok(!existsSync(sDir));
      assert.ok(!existsSync(wDir));
    });

    test('F12-5: test suite executes client-side protocol requests over real network sockets', async () => {
      const h = await createHarness();
      const res = await fetch(h.base + '/');
      assert.equal(res.status, 200);
      await h.cleanup();
    });
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// TIER 2: BOUNDARY & CORNER CASES (Features 1 - 12, 5 tests each = 60 tests)
// ─────────────────────────────────────────────────────────────────────────────

describe('Tier 2: Boundary & Corner Cases', () => {

  // Feature 1 Boundaries (Repo State)
  describe('Feature 1 Boundaries (Repo State)', () => {
    test('F1-B1: git status porcelain check confirms no unstaged deletions or corrupt refs', () => {
      const status = execSync('git status --porcelain', { encoding: 'utf-8' });
      const deletions = status.split('\n').filter(l => l.startsWith(' D') || l.startsWith('D '));
      assert.equal(deletions.length, 0, 'No files should be in deleted state');
    });

    test('F1-B2: repository is not in detached HEAD state', () => {
      const symbolic = execSync('git symbolic-ref -q HEAD', { encoding: 'utf-8' }).trim();
      assert.equal(symbolic, 'refs/heads/main');
    });

    test('F1-B3: no unresolved merge conflict markers in source files', () => {
      const diff = execSync('git diff -S"<<<<<<<" --name-only || true', { encoding: 'utf-8' }).trim();
      assert.equal(diff, '', 'No merge conflict markers should exist in diff');
    });

    test('F1-B4: .git/HEAD file exists and references refs/heads/main', () => {
      const headContent = readFileSync('.git/HEAD', 'utf-8').trim();
      assert.equal(headContent, 'ref: refs/heads/main');
    });

    test('F1-B5: git branch resolution confirms main is checked out', () => {
      const branch = execSync('git rev-parse --abbrev-ref HEAD', { encoding: 'utf-8' }).trim();
      assert.equal(branch, 'main');
    });
  });

  // Feature 2 Boundaries (Daemon Port)
  describe('Feature 2 Boundaries (Daemon Port)', () => {
    test('F2-B1: TCP connect to port 47944 with 50ms timeout fails immediately with ECONNREFUSED', async () => {
      const connectPromise = new Promise<string>((resolve) => {
        const client = netConnect({ port: 47944, host: '127.0.0.1', timeout: 50 });
        client.on('connect', () => { client.destroy(); resolve('connected'); });
        client.on('error', (err: any) => resolve(err.code || 'error'));
        client.on('timeout', () => { client.destroy(); resolve('timeout'); });
      });
      assert.equal(await connectPromise, 'ECONNREFUSED');
    });

    test('F2-B2: sequential connect attempts to port 47944 all consistently fail', async () => {
      for (let i = 0; i < 3; i++) {
        const code = await new Promise<string>((resolve) => {
          const client = netConnect({ port: 47944, host: '127.0.0.1' });
          client.on('connect', () => { client.destroy(); resolve('connected'); });
          client.on('error', (err: any) => resolve(err.code || 'error'));
        });
        assert.equal(code, 'ECONNREFUSED');
      }
    });

    test('F2-B3: two ephemeral test transports can run concurrently on different ports', async () => {
      const h1 = await createHarness();
      const h2 = await createHarness();
      assert.notEqual(h1.port, h2.port);
      const [r1, r2] = await Promise.all([fetch(h1.base + '/'), fetch(h2.base + '/')]);
      assert.equal(r1.status, 200);
      assert.equal(r2.status, 200);
      await h1.cleanup();
      await h2.cleanup();
    });

    test('F2-B4: rapid sequential start and stop cycles do not leak sockets', async () => {
      for (let i = 0; i < 3; i++) {
        const t = new DebugWebTransport({ host: '127.0.0.1', port: 0, owner: '123', token: 'tok' }, false);
        await t.start(() => {});
        assert.ok(t.port > 0);
        await t.stop();
      }
    });

    test('F2-B5: binding to loopback 127.0.0.1 does not listen on external interfaces', () => {
      const cfg = debugWebConfig({ DEBUG_WEBCHAT: '1', DEBUG_WEBCHAT_OWNER_ID: '123', DEBUG_WEBCHAT_HOST: '127.0.0.1' });
      assert.equal(cfg?.host, '127.0.0.1');
    });
  });

  // Feature 3 Boundaries (Cherry-Pick)
  describe('Feature 3 Boundaries (Cherry-Pick)', () => {
    test('F3-B1: cherry-picked commit messages match standard conventional commit format', () => {
      const commits = execSync('git log -n 3 --format="%s"', { encoding: 'utf-8' }).trim().split('\n');
      assert.ok(commits.some(c => c.startsWith('fix(habits):')));
      assert.ok(commits.some(c => c.startsWith('feat(debug):')));
    });

    test('F3-B2: git cherry-pick verification log matches origin/debug-webchat commit subjects', () => {
      const localCommits = execSync('git log -n 5 --format="%s"', { encoding: 'utf-8' });
      assert.ok(localCommits.includes('feat(debug): tunnel browser chat with generated access token'));
      assert.ok(localCommits.includes('feat(debug): add opt-in browser chat transport'));
    });

    test('F3-B3: web transport source contains valid imports and no unresolved modules', async () => {
      const webTs = await fs.readFile('src/transports/web.ts', 'utf-8');
      assert.ok(!webTs.includes('from "nonexistent"'));
      assert.ok(webTs.includes('from "ws"') || webTs.includes("from 'ws'"));
    });

    test('F3-B4: DebugWebTransport accepts zero-config options without crashing', () => {
      const transport = new DebugWebTransport({ host: '127.0.0.1', port: 0, owner: '123', token: 'x' });
      assert.equal(transport.name, 'web');
    });

    test('F3-B5: debugWebConfig throws descriptive errors on invalid port or owner', () => {
      assert.throws(() => debugWebConfig({ DEBUG_WEBCHAT: '1', DEBUG_WEBCHAT_PORT: '-1', DEBUG_WEBCHAT_OWNER_ID: '123' }), /Invalid DEBUG_WEBCHAT_PORT/);
      assert.throws(() => debugWebConfig({ DEBUG_WEBCHAT: '1', DEBUG_WEBCHAT_PORT: '70000', DEBUG_WEBCHAT_OWNER_ID: '123' }), /Invalid DEBUG_WEBCHAT_PORT/);
      assert.throws(() => debugWebConfig({ DEBUG_WEBCHAT: '1', DEBUG_WEBCHAT_OWNER_ID: 'abc' }), /DEBUG_WEBCHAT_OWNER_ID must be numeric/);
    });
  });

  // Feature 4 Boundaries (Static Delivery)
  describe('Feature 4 Boundaries (Static Delivery)', () => {
    let h: TestHarness;
    before(async () => { h = await createHarness(); });
    after(async () => { await h.cleanup(); });

    test('F4-B1: path traversal with %2e%2e%2f returns 403 Forbidden', async () => {
      const res = await fetch(h.base + '/static/%2e%2e%2fpackage.json');
      assert.equal(res.status, 403);
    });

    test('F4-B2: path traversal with dot-dot slash returns 403 Forbidden', async () => {
      const res = await fetch(h.base + '/static/..%2fpackage.json');
      assert.equal(res.status, 403);
    });

    test('F4-B3: null byte in static path (%00) returns 400 Bad Request', async () => {
      const res = await fetch(h.base + '/static/style%00.css');
      assert.equal(res.status, 400);
    });

    test('F4-B4: non-GET/HEAD methods (POST, PUT, DELETE) on static files return 405', async () => {
      const postRes = await fetch(h.base + '/static/style.css', { method: 'POST' });
      assert.equal(postRes.status, 405);
      assert.equal(postRes.headers.get('allow'), 'GET, HEAD');

      const putRes = await fetch(h.base + '/static/style.css', { method: 'PUT' });
      assert.equal(putRes.status, 405);
    });

    test('F4-B5: symlink escaping static directory returns 403 Forbidden', async () => {
      const outsideDir = join(tmpdir(), 'mochi-outside-static-' + randomUUID());
      await fs.mkdir(outsideDir, { recursive: true });
      const outsideFile = join(outsideDir, 'outside.txt');
      await fs.writeFile(outsideFile, 'secret outside');

      const symlinkPath = join(h.staticDir, 'test-escape-symlink.txt');
      try {
        await fs.symlink(outsideFile, symlinkPath);
        const res = await fetch(h.base + '/static/test-escape-symlink.txt');
        assert.equal(res.status, 403);
      } finally {
        try { await fs.unlink(symlinkPath); } catch {}
        try { await fs.rm(outsideDir, { recursive: true, force: true }); } catch {}
      }
    });
  });

  // Feature 5 Boundaries (Session API)
  describe('Feature 5 Boundaries (Session API)', () => {
    let h: TestHarness;
    before(async () => { h = await createHarness(); });
    after(async () => { await h.cleanup(); });

    test('F5-B1: unauthenticated GET /api/sessions without token returns 401', async () => {
      const res = await fetch(h.base + '/api/sessions');
      assert.equal(res.status, 401);
    });

    test('F5-B2: GET /api/sessions with invalid Bearer token returns 401', async () => {
      const res = await fetch(h.base + '/api/sessions', {
        headers: { Authorization: 'Bearer invalid-token-xyz' },
      });
      assert.equal(res.status, 401);
    });

    test('F5-B3: POST /api/sessions with malformed JSON body returns 400', async () => {
      const res = await fetch(h.base + '/api/sessions', {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + h.token, 'Content-Type': 'application/json' },
        body: '{"title": broken json',
      });
      assert.equal(res.status, 400);
    });

    test('F5-B4: POST /api/sessions with non-object JSON body (null, array, number) returns 400', async () => {
      for (const payload of ['null', '[1, 2]', '123', '"string"']) {
        const res = await fetch(h.base + '/api/sessions', {
          method: 'POST',
          headers: { Authorization: 'Bearer ' + h.token, 'Content-Type': 'application/json' },
          body: payload,
        });
        assert.equal(res.status, 400);
      }
    });

    test('F5-B5: switching or deleting non-existent session ID returns 404 Not Found', async () => {
      const switchRes = await fetch(h.base + '/api/sessions/nonexistent-id-999/switch', {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + h.token },
      });
      assert.equal(switchRes.status, 404);

      const delRes = await fetch(h.base + '/api/sessions/nonexistent-id-999', {
        method: 'DELETE',
        headers: { Authorization: 'Bearer ' + h.token },
      });
      assert.equal(delRes.status, 404);
    });
  });

  // Feature 6 Boundaries (Workspace API)
  describe('Feature 6 Boundaries (Workspace API)', () => {
    let h: TestHarness;
    before(async () => { h = await createHarness(); });
    after(async () => { await h.cleanup(); });

    test('F6-B1: GET /api/workspace/file without path param returns 400', async () => {
      const res = await fetch(h.base + '/api/workspace/file', {
        headers: { Authorization: 'Bearer ' + h.token },
      });
      assert.equal(res.status, 400);
    });

    test('F6-B2: GET /api/workspace/file on directory returns 400', async () => {
      const res = await fetch(h.base + '/api/workspace/file?path=src', {
        headers: { Authorization: 'Bearer ' + h.token },
      });
      assert.equal(res.status, 400);
    });

    test('F6-B3: GET /api/workspace/file on non-existent file returns 404', async () => {
      const res = await fetch(h.base + '/api/workspace/file?path=nonexistent.txt', {
        headers: { Authorization: 'Bearer ' + h.token },
      });
      assert.equal(res.status, 404);
    });

    test('F6-B4: directory traversal attempts on workspace file/files return 403', async () => {
      const t1 = await fetch(h.base + '/api/workspace/file?path=../../etc/passwd', {
        headers: { Authorization: 'Bearer ' + h.token },
      });
      assert.equal(t1.status, 403);

      const t2 = await fetch(h.base + '/api/workspace/files?path=../..', {
        headers: { Authorization: 'Bearer ' + h.token },
      });
      assert.equal(t2.status, 403);
    });

    test('F6-B5: reading file exceeding 2MB returns 413 Payload Too Large', async () => {
      const largePath = join(h.workspaceDir, 'large.bin');
      await fs.writeFile(largePath, Buffer.alloc(2.5 * 1024 * 1024));
      const res = await fetch(h.base + '/api/workspace/file?path=large.bin', {
        headers: { Authorization: 'Bearer ' + h.token },
      });
      assert.equal(res.status, 413);
    });
  });

  // Feature 7 Boundaries (WebSocket Protocol)
  describe('Feature 7 Boundaries (WebSocket Protocol)', () => {
    let h: TestHarness;
    before(async () => { h = await createHarness(); });
    after(async () => { await h.cleanup(); });

    test('F7-B1: WebSocket connection with invalid query token rejects unauthorized chat actions', async () => {
      const ws = new WebSocket(h.wsUrl + '?token=bad-token');
      await new Promise(r => ws.once('open', r));
      ws.send(JSON.stringify({ type: 'chat', text: 'unauthorized prompt' }));
      const err = await waitForWsMessage(ws, m => m.type === 'error');
      assert.equal(err.type, 'error');
      assert.equal(err.error, 'Unauthorized');
      ws.close();
    });

    test('F7-B2: in-band auth with invalid token receives error and closes', async () => {
      const ws = new WebSocket(h.wsUrl);
      await new Promise(r => ws.once('open', r));
      ws.send(JSON.stringify({ type: 'auth', token: 'wrong-token' }));
      const msg = await waitForWsMessage(ws, m => m.type === 'error');
      assert.equal(msg.type, 'error');
      assert.equal(msg.error, 'Invalid token');
      ws.close();
    });

    test('F7-B3: sending malformed non-JSON string over WebSocket receives error: Invalid JSON', async () => {
      const ws = new WebSocket(h.wsUrl + '?token=' + encodeURIComponent(h.token));
      await waitForWsMessage(ws, m => m.type === 'auth_ok');
      ws.send('{ bad json: ');
      const msg = await waitForWsMessage(ws, m => m.type === 'error');
      assert.equal(msg.type, 'error');
      assert.equal(msg.error, 'Invalid JSON');
      ws.close();
    });

    test('F7-B4: sending non-object JSON (null, array, number) receives error: Invalid message format', async () => {
      const ws = new WebSocket(h.wsUrl + '?token=' + encodeURIComponent(h.token));
      await waitForWsMessage(ws, m => m.type === 'auth_ok');
      ws.send('null');
      const msg = await waitForWsMessage(ws, m => m.type === 'error');
      assert.equal(msg.type, 'error');
      assert.equal(msg.error, 'Invalid message format');
      ws.close();
    });

    test('F7-B5: chat message with empty or whitespace-only text returns validation error', async () => {
      const ws = new WebSocket(h.wsUrl + '?token=' + encodeURIComponent(h.token));
      await waitForWsMessage(ws, m => m.type === 'auth_ok');
      ws.send(JSON.stringify({ type: 'chat', text: '   ' }));
      const msg = await waitForWsMessage(ws, m => m.type === 'error');
      assert.equal(msg.type, 'error');
      assert.match(msg.error, /Text required/);
      ws.close();
    });
  });

  // Feature 8 Boundaries (DOM & CSS)
  describe('Feature 8 Boundaries (DOM & CSS)', () => {
    let htmlContent: string;
    let cssContent: string;
    let ast: any;

    before(() => {
      htmlContent = readFileSync('static/index.html', 'utf-8');
      cssContent = readFileSync('static/style.css', 'utf-8');
      ast = parse5.parse(htmlContent);
    });

    test('F8-B1: static/index.html includes valid DOCTYPE, html lang, and charset', () => {
      assert.match(htmlContent, /<!doctype html>/i);
      assert.match(htmlContent, /<html\s+lang="en">/i);
      assert.match(htmlContent, /<meta\s+charset="utf-8">/i);
    });

    test('F8-B2: all landmark element IDs contain no whitespace or invalid characters', () => {
      const elementsWithId = findNodes(ast, n => n.attrs && n.attrs.some((a: any) => a.name === 'id'));
      for (const el of elementsWithId) {
        const id = el.attrs.find((a: any) => a.name === 'id').value;
        assert.ok(!/\s/.test(id), `ID "${id}" must not contain whitespace`);
        assert.match(id, /^[A-Za-z0-9_-]+$/, `ID "${id}" contains invalid characters`);
      }
    });

    test('F8-B3: CSS stylesheet rules have balanced curly braces and parse cleanly', () => {
      let depth = 0;
      for (let i = 0; i < cssContent.length; i++) {
        if (cssContent[i] === '{') depth++;
        if (cssContent[i] === '}') depth--;
        assert.ok(depth >= 0, `Unmatched closing brace in CSS at index ${i}`);
      }
      assert.equal(depth, 0, 'Unmatched opening braces in CSS stylesheet');
    });

    test('F8-B4: dark mode tokens properly define background and text contrast pairs', () => {
      assert.match(cssContent, /:root\.dark\s*\{[^}]*--bg:[^}]*--text:/s);
    });

    test('F8-B5: CSS class selectors used in HTML landmarks exist in stylesheet', () => {
      const classes = ['sidebar', 'main', 'rightpanel', 'topbar', 'composer-wrap', 'file-tree'];
      for (const cls of classes) {
        assert.ok(cssContent.includes(`.${cls}`), `Class .${cls} missing in stylesheet`);
      }
    });
  });

  // Feature 9 Boundaries (Session Client)
  describe('Feature 9 Boundaries (Session Client)', () => {
    test('F9-B1: formatRelativeTime handles 0, negative, or undefined timestamp gracefully', () => {
      assert.equal(formatRelativeTime(0), 'Just now');
      assert.equal(typeof formatRelativeTime(-1000), 'string');
      assert.equal(formatRelativeTime(undefined as any), 'Just now');
      assert.equal(formatRelativeTime(null as any), 'Just now');
    });

    test('F9-B2: formatRelativeTime handles timestamps far in future or NaN', () => {
      assert.equal(formatRelativeTime(Date.now() + 100000), 'Just now');
      assert.equal(formatRelativeTime(NaN), 'Just now');
    });

    test('F9-B3: session search with regex special characters does not crash', () => {
      const list = [{ id: '1', title: 'Special (Regex) [Test] *+?^' }];
      assert.equal(filterSessions(list, '(Regex)').length, 1);
      assert.equal(filterSessions(list, '[Test]').length, 1);
      assert.equal(filterSessions(list, '*+?^').length, 1);
    });

    test('F9-B4: session search with empty query matches all sessions', () => {
      const list = [{ id: '1', title: 'A' }, { id: '2', title: 'B' }, { id: '3', title: 'C' }];
      assert.equal(filterSessions(list, '').length, 3);
      assert.equal(filterSessions(list, '  ').length, 3);
    });

    test('F9-B5: session title with Unicode emojis and special characters persists safely', async () => {
      const h = await createHarness();
      try {
        const emojiTitle = '🚀 Rocket Session 🌸 測試';
        const res = await fetch(h.base + '/api/sessions', {
          method: 'POST',
          headers: { Authorization: 'Bearer ' + h.token, 'Content-Type': 'application/json' },
          body: JSON.stringify({ title: emojiTitle }),
        });
        assert.equal(res.status, 201);
        const data = await res.json() as { id: string; title: string };
        assert.equal(data.title, emojiTitle);
      } finally {
        await h.cleanup();
      }
    });
  });

  // Feature 10 Boundaries (Chat UI)
  describe('Feature 10 Boundaries (Chat UI)', () => {
    test('F10-B1: renderMarkdown handles empty string, null, or undefined without throwing', () => {
      assert.equal(renderMarkdown(''), '');
      assert.equal(renderMarkdown(null as any), '');
      assert.equal(renderMarkdown(undefined as any), '');
    });

    test('F10-B2: renderMarkdown handles unclosed code fence blocks safely', () => {
      const out = renderMarkdown('```python\nprint(123)');
      assert.ok(typeof out === 'string');
      assert.ok(out.includes('print(123)'));
      assert.ok(!out.includes('<script>'));
    });

    test('F10-B3: renderMarkdown sanitizes embedded script and iframe tags', () => {
      const out = renderMarkdown('<script>alert("xss")</script><iframe src="//evil.com"></iframe>');
      assert.ok(!out.includes('<script>'));
      assert.ok(!out.includes('<iframe'));
    });

    test('F10-B4: chat message exceeding 8000 characters is rejected with 400', async () => {
      const h = await createHarness();
      try {
        const oversized = 'A'.repeat(8001);
        const res = await fetch(h.base + '/messages', {
          method: 'POST',
          headers: { Authorization: 'Bearer ' + h.token, 'Content-Type': 'application/json' },
          body: JSON.stringify({ text: oversized }),
        });
        assert.equal(res.status, 400);
      } finally {
        await h.cleanup();
      }
    });

    test('F10-B5: chat message with Unicode emojis, multi-byte characters, and RTL text is handled cleanly', async () => {
      const h = await createHarness();
      try {
        const unicodeText = '✨ Hello Mochi! 🌍 مرحباً بالعالم 🌟 こんにち Mochi';
        const res = await fetch(h.base + '/messages', {
          method: 'POST',
          headers: { Authorization: 'Bearer ' + h.token, 'Content-Type': 'application/json' },
          body: JSON.stringify({ text: unicodeText }),
        });
        assert.equal(res.status, 202);
        assert.ok(h.receivedMessages.some(m => m.text === unicodeText));
      } finally {
        await h.cleanup();
      }
    });
  });

  // Feature 11 Boundaries (Workspace UI)
  describe('Feature 11 Boundaries (Workspace UI)', () => {
    test('F11-B1: file size formatter with 0 bytes returns 0 B', () => {
      assert.equal(formatBytes(0), '0 B');
    });

    test('F11-B2: file size formatter with negative or non-number input returns empty string', () => {
      assert.equal(formatBytes(-10), '');
      assert.equal(formatBytes('abc' as any), '');
      assert.equal(formatBytes(null as any), '');
    });

    test('F11-B3: file extension extractor on extensionless files returns empty string', () => {
      assert.equal(getFileExtension('Makefile'), '');
      assert.equal(getFileExtension('LICENSE'), '');
    });

    test('F11-B4: breadcrumb path builder for root directory returns root marker', () => {
      assert.deepEqual(parseBreadcrumbs('.'), ['~']);
      assert.deepEqual(parseBreadcrumbs(''), ['~']);
    });

    test('F11-B5: breadcrumb path builder handles paths with redundant slashes and dots', () => {
      assert.deepEqual(cleanPath('/a//b/./c/'), ['a', 'b', 'c']);
    });
  });

  // Feature 12 Boundaries (Test Harness)
  describe('Feature 12 Boundaries (Test Harness)', () => {
    test('F12-B1: concurrent test transports operate without interfering with each other', async () => {
      const h1 = await createHarness();
      const h2 = await createHarness();
      await fetch(h1.base + '/api/sessions', {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + h1.token, 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: 'H1 Session' }),
      });
      const list2 = await (await fetch(h2.base + '/api/sessions', {
        headers: { Authorization: 'Bearer ' + h2.token },
      })).json() as any[];
      assert.ok(!list2.some(s => s.title === 'H1 Session'));
      await h1.cleanup();
      await h2.cleanup();
    });

    test('F12-B2: stopping transport cleans up active WebSocket connections cleanly', async () => {
      const h = await createHarness();
      const ws = new WebSocket(h.wsUrl + '?token=' + encodeURIComponent(h.token));
      await waitForWsMessage(ws, m => m.type === 'auth_ok');
      await h.transport.stop();
      await new Promise(r => ws.once('close', r));
      assert.equal(ws.readyState, WebSocket.CLOSED);
      await h.cleanup();
    });

    test('F12-B3: temporary session store directories can be deleted without locking', async () => {
      const h = await createHarness();
      const dir = h.sessionsDir;
      await h.cleanup();
      assert.ok(!existsSync(dir));
    });

    test('F12-B4: WebSocket client handles server shutdown event cleanly', async () => {
      const h = await createHarness();
      const ws = new WebSocket(h.wsUrl + '?token=' + encodeURIComponent(h.token));
      await waitForWsMessage(ws, m => m.type === 'auth_ok');
      const closePromise = new Promise(r => ws.once('close', r));
      await h.transport.stop();
      await closePromise;
      assert.equal(ws.readyState, WebSocket.CLOSED);
      await h.cleanup();
    });

    test('F12-B5: starting transport with invalid port number throws descriptive error', () => {
      assert.throws(
        () => debugWebConfig({ DEBUG_WEBCHAT: '1', DEBUG_WEBCHAT_PORT: 'invalid' }),
        /Invalid DEBUG_WEBCHAT_PORT/
      );
    });
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// TIER 3: CROSS-FEATURE COMBINATIONS (12 Tests)
// ─────────────────────────────────────────────────────────────────────────────

describe('Tier 3: Cross-Feature Combinations', () => {
  let h: TestHarness;
  before(async () => { h = await createHarness(); });
  after(async () => { await h.cleanup(); });

  test('F-C1: Multi-session chat switching while a token stream is active', async () => {
    // 1. Create session A and session B
    const sA = await (await fetch(h.base + '/api/sessions', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + h.token, 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'Stream Session A' }),
    })).json() as { id: string };

    const sB = await (await fetch(h.base + '/api/sessions', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + h.token, 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'Stream Session B' }),
    })).json() as { id: string };

    const ws = new WebSocket(h.wsUrl + '?token=' + encodeURIComponent(h.token));
    await waitForWsMessage(ws, m => m.type === 'auth_ok');

    // Switch to session A
    await fetch(h.base + `/api/sessions/${sA.id}/switch`, {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + h.token },
    });

    // Start emitting tokens for session A
    const tokenPromise = waitForWsMessage(ws, m => m.type === 'token' && m.sessionId === sA.id);
    webEvents.emit('token', { sessionId: sA.id, delta: 'Stream A chunk' });
    const receivedA = await tokenPromise;
    assert.equal(receivedA.delta, 'Stream A chunk');

    // Switch to session B while stream is active
    await fetch(h.base + `/api/sessions/${sB.id}/switch`, {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + h.token },
    });

    // Post message to session B
    ws.send(JSON.stringify({ type: 'chat', sessionId: sB.id, text: 'Hello Session B' }));
    const msgB = await waitForWsMessage(ws, m => m.type === 'message' && m.sessionId === sB.id);
    assert.equal(msgB.text, 'Hello Session B');

    ws.close();
  });

  test('F-C2: Workspace file inspection while tool calls are executing', async () => {
    const ws = new WebSocket(h.wsUrl + '?token=' + encodeURIComponent(h.token));
    await waitForWsMessage(ws, m => m.type === 'auth_ok');

    // Trigger tool call
    const callPromise = waitForWsMessage(ws, m => m.type === 'tool_call');
    webEvents.emit('tool_call', {
      sessionId: 'session-c2',
      id: 'call-c2',
      name: 'inspect_repo',
      args: { target: 'src/index.ts' },
    });
    const toolCall = await callPromise;
    assert.equal(toolCall.status, 'running');

    // Simultaneously fetch workspace files via REST
    const filesRes = await fetch(h.base + '/api/workspace/files', {
      headers: { Authorization: 'Bearer ' + h.token },
    });
    assert.equal(filesRes.status, 200);
    const fileData = await filesRes.json() as { entries: any[] };
    assert.ok(fileData.entries.length > 0);

    // Complete tool call
    const resPromise = waitForWsMessage(ws, m => m.type === 'tool_result');
    webEvents.emit('tool_result', {
      sessionId: 'session-c2',
      id: 'call-c2',
      name: 'inspect_repo',
      output: 'inspection completed',
      status: 'completed',
    });
    const toolRes = await resPromise;
    assert.equal(toolRes.status, 'completed');

    ws.close();
  });

  test('F-C3: Session deletion of active session switches context and preserves WebSocket integrity', async () => {
    const s1 = await (await fetch(h.base + '/api/sessions', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + h.token, 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'Active to Delete' }),
    })).json() as { id: string };

    const s2 = await (await fetch(h.base + '/api/sessions', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + h.token, 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'Remaining Target' }),
    })).json() as { id: string };

    const ws = new WebSocket(h.wsUrl + '?token=' + encodeURIComponent(h.token));
    await waitForWsMessage(ws, m => m.type === 'auth_ok');

    // Delete active session s2
    const delRes = await fetch(h.base + `/api/sessions/${s2.id}`, {
      method: 'DELETE',
      headers: { Authorization: 'Bearer ' + h.token },
    });
    assert.equal(delRes.status, 200);

    // WebSocket remains functional and can chat in the newly active session
    ws.send(JSON.stringify({ type: 'chat', text: 'Chatting after delete' }));
    const broadcast = await waitForWsMessage(ws, m => m.type === 'message');
    assert.equal(broadcast.text, 'Chatting after delete');

    ws.close();
  });

  test('F-C4: Session deletion of non-active background session preserves active session messages', async () => {
    const bgSession = await (await fetch(h.base + '/api/sessions', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + h.token, 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'Background Session' }),
    })).json() as { id: string };

    const activeSession = await (await fetch(h.base + '/api/sessions', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + h.token, 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'Foreground Session' }),
    })).json() as { id: string };

    // Post message to active session
    await fetch(h.base + '/messages', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + h.token, 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: 'Active Session Message' }),
    });

    // Delete background session
    const delRes = await fetch(h.base + `/api/sessions/${bgSession.id}`, {
      method: 'DELETE',
      headers: { Authorization: 'Bearer ' + h.token },
    });
    assert.equal(delRes.status, 200);

    // Active session messages must still be intact
    const msgsRes = await fetch(h.base + '/messages', {
      headers: { Authorization: 'Bearer ' + h.token },
    });
    const msgs = await msgsRes.json() as Array<{ text: string }>;
    assert.ok(msgs.some(m => m.text === 'Active Session Message'));
  });

  test('F-C5: Static file delivery concurrency during streaming chat messages', async () => {
    const ws = new WebSocket(h.wsUrl + '?token=' + encodeURIComponent(h.token));
    await waitForWsMessage(ws, m => m.type === 'auth_ok');

    // Start streaming tokens
    const streamCount = 10;
    const receivedTokens: string[] = [];
    ws.on('message', (data) => {
      try {
        const msg = JSON.parse(data.toString());
        if (msg.type === 'token') receivedTokens.push(msg.delta);
      } catch {}
    });

    const interval = setInterval(() => {
      webEvents.emit('token', { sessionId: 'stream-c5', delta: ' tok' });
    }, 10);

    // Concurrently fetch static assets
    const [cssRes, jsRes, htmlRes] = await Promise.all([
      fetch(h.base + '/static/style.css'),
      fetch(h.base + '/static/app.js'),
      fetch(h.base + '/'),
    ]);

    clearInterval(interval);

    assert.equal(cssRes.status, 200);
    assert.equal(jsRes.status, 200);
    assert.equal(htmlRes.status, 200);
    ws.close();
  });

  test('F-C6: REST session creation followed immediately by WebSocket chat targeting new session', async () => {
    const newSession = await (await fetch(h.base + '/api/sessions', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + h.token, 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'REST to WS Transition' }),
    })).json() as { id: string };

    const ws = new WebSocket(h.wsUrl + '?token=' + encodeURIComponent(h.token));
    await waitForWsMessage(ws, m => m.type === 'auth_ok');

    const waitMsg = waitForWsMessage(ws, m => m.type === 'message' && m.sessionId === newSession.id);
    ws.send(JSON.stringify({ type: 'chat', sessionId: newSession.id, text: 'First prompt in new session' }));
    const received = await waitMsg;
    assert.equal(received.text, 'First prompt in new session');
    assert.equal(received.sessionId, newSession.id);

    ws.close();
  });

  test('F-C7: Tool call and result execution followed by inspecting generated workspace file', async () => {
    const ws = new WebSocket(h.wsUrl + '?token=' + encodeURIComponent(h.token));
    await waitForWsMessage(ws, m => m.type === 'auth_ok');

    // Simulate tool generating a file
    const generatedPath = join(h.workspaceDir, 'generated-artifact.txt');
    await fs.writeFile(generatedPath, 'Generated tool output data', 'utf-8');

    webEvents.emit('tool_call', {
      sessionId: 'tool-session',
      id: 'tool-gen',
      name: 'generate_file',
      args: { path: 'generated-artifact.txt' },
    });

    webEvents.emit('tool_result', {
      sessionId: 'tool-session',
      id: 'tool-gen',
      name: 'generate_file',
      output: 'File created successfully',
      status: 'completed',
    });

    // Inspect the generated file via REST
    const readRes = await fetch(h.base + '/api/workspace/file?path=generated-artifact.txt', {
      headers: { Authorization: 'Bearer ' + h.token },
    });
    assert.equal(readRes.status, 200);
    const readData = await readRes.json() as { content: string };
    assert.equal(readData.content, 'Generated tool output data');

    ws.close();
  });

  test('F-C8: Concurrent WebSocket connections sharing the same session receive identical broadcasts', async () => {
    const ws1 = new WebSocket(h.wsUrl + '?token=' + encodeURIComponent(h.token));
    const ws2 = new WebSocket(h.wsUrl + '?token=' + encodeURIComponent(h.token));

    await Promise.all([
      waitForWsMessage(ws1, m => m.type === 'auth_ok'),
      waitForWsMessage(ws2, m => m.type === 'auth_ok'),
    ]);

    const p1 = waitForWsMessage(ws1, m => m.type === 'message' && m.role === 'user');
    const p2 = waitForWsMessage(ws2, m => m.type === 'message' && m.role === 'user');

    ws1.send(JSON.stringify({ type: 'chat', text: 'Broadcast message across clients' }));

    const [m1, m2] = await Promise.all([p1, p2]);
    assert.equal(m1.text, 'Broadcast message across clients');
    assert.equal(m2.text, 'Broadcast message across clients');

    ws1.close();
    ws2.close();
  });

  test('F-C9: Rapid sequential session switching preserves message isolation across all sessions', async () => {
    const s1 = await (await fetch(h.base + '/api/sessions', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + h.token, 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'Multi 1' }),
    })).json() as { id: string };

    const s2 = await (await fetch(h.base + '/api/sessions', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + h.token, 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'Multi 2' }),
    })).json() as { id: string };

    const s3 = await (await fetch(h.base + '/api/sessions', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + h.token, 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'Multi 3' }),
    })).json() as { id: string };

    // Post distinct message in each session
    for (const [s, text] of [[s1, 'Msg 1'], [s2, 'Msg 2'], [s3, 'Msg 3']] as const) {
      await fetch(h.base + `/api/sessions/${s.id}/switch`, {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + h.token },
      });
      await fetch(h.base + '/messages', {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + h.token, 'Content-Type': 'application/json' },
        body: JSON.stringify({ text }),
      });
    }

    // Verify isolation in each
    await fetch(h.base + `/api/sessions/${s1.id}/switch`, { method: 'POST', headers: { Authorization: 'Bearer ' + h.token } });
    const list1 = await (await fetch(h.base + '/messages', { headers: { Authorization: 'Bearer ' + h.token } })).json() as any[];
    assert.equal(list1.length, 1);
    assert.equal(list1[0].text, 'Msg 1');

    await fetch(h.base + `/api/sessions/${s2.id}/switch`, { method: 'POST', headers: { Authorization: 'Bearer ' + h.token } });
    const list2 = await (await fetch(h.base + '/messages', { headers: { Authorization: 'Bearer ' + h.token } })).json() as any[];
    assert.equal(list2.length, 1);
    assert.equal(list2[0].text, 'Msg 2');
  });

  test('F-C10: REST /messages submission broadcasts to active WebSocket subscribers', async () => {
    const ws = new WebSocket(h.wsUrl + '?token=' + encodeURIComponent(h.token));
    await waitForWsMessage(ws, m => m.type === 'auth_ok');

    const waitBroadcast = waitForWsMessage(ws, m => m.type === 'message' && m.role === 'user');
    await fetch(h.base + '/messages', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + h.token, 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: 'REST sent message' }),
    });

    const msg = await waitBroadcast;
    assert.equal(msg.text, 'REST sent message');
    ws.close();
  });

  test('F-C11: Concurrent workspace directory listing and session creation under load', async () => {
    const promises: Promise<any>[] = [];
    for (let i = 0; i < 5; i++) {
      promises.push(fetch(h.base + '/api/workspace/files', {
        headers: { Authorization: 'Bearer ' + h.token },
      }));
      promises.push(fetch(h.base + '/api/sessions', {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + h.token, 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: `Load Session ${i}` }),
      }));
    }

    const results = await Promise.all(promises);
    for (const res of results) {
      assert.ok(res.status === 200 || res.status === 201);
    }
  });

  test('F-C12: WebSocket connection termination and re-authentication with session continuity', async () => {
    const ws1 = new WebSocket(h.wsUrl + '?token=' + encodeURIComponent(h.token));
    await waitForWsMessage(ws1, m => m.type === 'auth_ok');
    ws1.terminate();

    // Reconnect with new socket
    const ws2 = new WebSocket(h.wsUrl + '?token=' + encodeURIComponent(h.token));
    const authOk = await waitForWsMessage(ws2, m => m.type === 'auth_ok');
    assert.deepEqual(authOk, { type: 'auth_ok' });

    ws2.send(JSON.stringify({ type: 'chat', text: 'Resumed chat' }));
    const broadcast = await waitForWsMessage(ws2, m => m.type === 'message');
    assert.equal(broadcast.text, 'Resumed chat');
    ws2.close();
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// TIER 4: REAL-WORLD APPLICATION SCENARIOS (5 Scenarios)
// ─────────────────────────────────────────────────────────────────────────────

describe('Tier 4: Real-World Application Scenarios', () => {
  let h: TestHarness;
  before(async () => { h = await createHarness(); });
  after(async () => { await h.cleanup(); });

  test('Scenario 1: First-run user onboarding (token auth, index load, session creation, chat turn)', async () => {
    // 1. User opens root URL with generated token
    const indexRes = await fetch(h.base + '/?token=' + encodeURIComponent(h.token));
    assert.equal(indexRes.status, 200);
    const html = await indexRes.text();
    assert.match(html, /<title>Mochi<\/title>/);

    // 2. Browser fetches CSS and JS assets
    const [cssRes, jsRes] = await Promise.all([
      fetch(h.base + '/static/style.css'),
      fetch(h.base + '/static/app.js'),
    ]);
    assert.equal(cssRes.status, 200);
    assert.equal(jsRes.status, 200);

    // 3. Client establishes WebSocket connection with token
    const ws = new WebSocket(h.wsUrl + '?token=' + encodeURIComponent(h.token));
    const authOk = await waitForWsMessage(ws, m => m.type === 'auth_ok');
    assert.deepEqual(authOk, { type: 'auth_ok' });

    // 4. Initial session creation
    const sessionRes = await fetch(h.base + '/api/sessions', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + h.token, 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'Welcome to Mochi' }),
    });
    assert.equal(sessionRes.status, 201);
    const session = await sessionRes.json() as { id: string; title: string };
    assert.equal(session.title, 'Welcome to Mochi');

    // 5. User sends first chat message
    const userPromptPromise = waitForWsMessage(ws, m => m.type === 'message' && m.role === 'user');
    ws.send(JSON.stringify({ type: 'chat', sessionId: session.id, text: 'Hello Mochi, how are you?' }));
    const userPrompt = await userPromptPromise;
    assert.equal(userPrompt.text, 'Hello Mochi, how are you?');

    // 6. Assistant replies
    const assistantReplyPromise = waitForWsMessage(ws, m => m.type === 'message' && m.role === 'assistant');
    await h.transport.send('123', 'I am doing well! Welcome to your personal 3-panel workspace.');
    const assistantReply = await assistantReplyPromise;
    assert.equal(assistantReply.text, 'I am doing well! Welcome to your personal 3-panel workspace.');

    ws.close();
  });

  test('Scenario 2: Multi-session project workflow (create research session, create coding session, switch back and forth, verify isolation)', async () => {
    // 1. Create Research session
    const research = await (await fetch(h.base + '/api/sessions', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + h.token, 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'Architectural Research' }),
    })).json() as { id: string };

    // 2. Create Coding session
    const coding = await (await fetch(h.base + '/api/sessions', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + h.token, 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'Transport Implementation' }),
    })).json() as { id: string };

    // 3. Post note in Coding session
    await fetch(h.base + '/messages', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + h.token, 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: 'Implement Web transport using Node native http' }),
    });

    // 4. Switch to Research session
    const switchRes = await fetch(h.base + `/api/sessions/${research.id}/switch`, {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + h.token },
    });
    assert.equal(switchRes.status, 200);

    // Verify Research session message list is currently empty
    const researchMsgs1 = await (await fetch(h.base + '/messages', {
      headers: { Authorization: 'Bearer ' + h.token },
    })).json() as any[];
    assert.equal(researchMsgs1.length, 0);

    // Post note in Research session
    await fetch(h.base + '/messages', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + h.token, 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: 'Compare WebSocket libraries: ws is lightweight' }),
    });

    // 5. Switch back to Coding session
    await fetch(h.base + `/api/sessions/${coding.id}/switch`, {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + h.token },
    });

    // Verify Coding session messages preserved
    const codingMsgs = await (await fetch(h.base + '/messages', {
      headers: { Authorization: 'Bearer ' + h.token },
    })).json() as any[];
    assert.equal(codingMsgs.length, 1);
    assert.equal(codingMsgs[0].text, 'Implement Web transport using Node native http');

    // 6. Delete Research session
    const delRes = await fetch(h.base + `/api/sessions/${research.id}`, {
      method: 'DELETE',
      headers: { Authorization: 'Bearer ' + h.token },
    });
    assert.equal(delRes.status, 200);

    // Remaining sessions list confirms deletion
    const finalSessions = await (await fetch(h.base + '/api/sessions', {
      headers: { Authorization: 'Bearer ' + h.token },
    })).json() as Array<{ id: string }>;
    assert.ok(!finalSessions.some(s => s.id === research.id));
  });

  test('Scenario 3: AI Assistant tool execution journey (user prompts agent, agent calls tool, card shows running, tool returns output, card updates to completed, assistant summarizes)', async () => {
    const ws = new WebSocket(h.wsUrl + '?token=' + encodeURIComponent(h.token));
    await waitForWsMessage(ws, m => m.type === 'auth_ok');

    // 1. User sends prompt asking agent to inspect a file
    const userMsgPromise = waitForWsMessage(ws, m => m.type === 'message' && m.role === 'user');
    ws.send(JSON.stringify({ type: 'chat', text: 'Can you inspect package.json?' }));
    await userMsgPromise;

    // 2. Agent triggers tool call
    const toolCallPromise = waitForWsMessage(ws, m => m.type === 'tool_call');
    webEvents.emit('tool_call', {
      sessionId: 'tool-journey',
      id: 'tool-call-99',
      name: 'read_workspace_file',
      args: { path: 'package.json' },
    });
    const toolCall = await toolCallPromise;
    assert.equal(toolCall.name, 'read_workspace_file');
    assert.equal(toolCall.status, 'running');

    // 3. Tool executes and returns output
    const toolResultPromise = waitForWsMessage(ws, m => m.type === 'tool_result');
    webEvents.emit('tool_result', {
      sessionId: 'tool-journey',
      id: 'tool-call-99',
      name: 'read_workspace_file',
      output: '{"name":"mochi-e2e","version":"1.0.0"}',
      status: 'completed',
    });
    const toolResult = await toolResultPromise;
    assert.equal(toolResult.status, 'completed');
    assert.match(toolResult.output, /mochi-e2e/);

    // 4. Assistant streams final summary
    const tokenPromise = waitForWsMessage(ws, m => m.type === 'token');
    webEvents.emit('token', { sessionId: 'tool-journey', delta: 'The package name is mochi-e2e.' });
    const tokenMsg = await tokenPromise;
    assert.equal(tokenMsg.delta, 'The package name is mochi-e2e.');

    ws.close();
  });

  test('Scenario 4: Workspace code review journey (browse repository tree, open typescript source file, verify line numbers, toggle markdown preview on README)', async () => {
    // 1. List workspace root directory
    const rootRes = await fetch(h.base + '/api/workspace/files', {
      headers: { Authorization: 'Bearer ' + h.token },
    });
    assert.equal(rootRes.status, 200);
    const rootData = await rootRes.json() as { entries: Array<{ name: string; isDirectory: boolean }> };
    assert.ok(rootData.entries.some(e => e.name === 'src' && e.isDirectory));
    assert.ok(rootData.entries.some(e => e.name === 'README.md' && !e.isDirectory));

    // 2. Navigate into src directory
    const srcRes = await fetch(h.base + '/api/workspace/files?path=src', {
      headers: { Authorization: 'Bearer ' + h.token },
    });
    assert.equal(srcRes.status, 200);
    const srcData = await srcRes.json() as { entries: Array<{ name: string }> };
    assert.ok(srcData.entries.some(e => e.name === 'index.ts'));

    // 3. Inspect index.ts
    const fileRes = await fetch(h.base + '/api/workspace/file?path=src/index.ts', {
      headers: { Authorization: 'Bearer ' + h.token },
    });
    assert.equal(fileRes.status, 200);
    const fileData = await fileRes.json() as { content: string; isBinary: boolean };
    assert.equal(fileData.isBinary, false);
    assert.match(fileData.content, /export const app/);

    // 4. Read README.md and render rich markdown preview
    const readmeRes = await fetch(h.base + '/api/workspace/file?path=README.md', {
      headers: { Authorization: 'Bearer ' + h.token },
    });
    assert.equal(readmeRes.status, 200);
    const readmeData = await readmeRes.json() as { content: string };
    const rendered = renderMarkdown(readmeData.content);
    assert.ok(rendered.includes('<h1>Mochi Web UI</h1>'));
    assert.ok(rendered.includes('Welcome to Mochi 3-panel workspace!'));

    // 5. Attempt to inspect binary asset
    const binRes = await fetch(h.base + '/api/workspace/file?path=assets/sample.bin', {
      headers: { Authorization: 'Bearer ' + h.token },
    });
    assert.equal(binRes.status, 200);
    const binData = await binRes.json() as { isBinary: boolean; content: string };
    assert.equal(binData.isBinary, true);
    assert.equal(binData.content, '(Binary file)');
  });

  test('Scenario 5: Network disconnect and reconnection recovery (simulate connection drop, verify reconnect and re-auth)', async () => {
    // 1. Initial connection
    const ws1 = new WebSocket(h.wsUrl + '?token=' + encodeURIComponent(h.token));
    await waitForWsMessage(ws1, m => m.type === 'auth_ok');

    // 2. Send message
    ws1.send(JSON.stringify({ type: 'chat', text: 'Message before connection loss' }));
    await waitForWsMessage(ws1, m => m.type === 'message');

    // 3. Simulate sudden network drop
    ws1.terminate();
    await new Promise(r => setTimeout(r, 50));

    // 4. Reconnect with new socket and re-authenticate
    const ws2 = new WebSocket(h.wsUrl);
    await new Promise(r => ws2.once('open', r));
    ws2.send(JSON.stringify({ type: 'auth', token: h.token }));
    const authOk = await waitForWsMessage(ws2, m => m.type === 'auth_ok');
    assert.deepEqual(authOk, { type: 'auth_ok' });

    // 5. Send message over recovered connection
    const userMsgPromise = waitForWsMessage(ws2, m => m.type === 'message' && m.role === 'user');
    ws2.send(JSON.stringify({ type: 'chat', text: 'Message after recovery' }));
    const userMsg = await userMsgPromise;
    assert.equal(userMsg.text, 'Message after recovery');

    // 6. Receive assistant reply over recovered connection
    const replyPromise = waitForWsMessage(ws2, m => m.type === 'message' && m.role === 'assistant');
    await h.transport.send('123', 'Glad you are back online!');
    const reply = await replyPromise;
    assert.equal(reply.text, 'Glad you are back online!');

    ws2.close();
  });
});
