import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { McpError, McpManager, maskSecret } from '../src/mcp.js';

function withTempDir<T>(fn: (dir: string) => Promise<T>): Promise<T> {
  const dir = mkdtempSync(join(tmpdir(), 'mochi-mcp-test-'));
  return fn(dir).finally(() => {
    rmSync(dir, { recursive: true, force: true });
  });
}

function writeStdioMockServer(dir: string, filename = 'mock-mcp-stdio.mjs'): string {
  const scriptPath = join(dir, filename);
  const code = `
import { writeFileSync } from 'node:fs';

const args = process.argv.slice(2);
const framingArg = args.find((a) => a.startsWith('--framing='))?.split('=')[1] ?? 'newline';
const modeArg = args.find((a) => a.startsWith('--mode='))?.split('=')[1] ?? 'normal';
const pidFile = args.find((a) => a.startsWith('--pid-file='))?.split('=')[1];
const omitOptional = args.includes('--omit-optional');

if (pidFile) {
  writeFileSync(pidFile, String(process.pid), 'utf8');
}

if (modeArg === 'crash') {
  const leaked = process.env.MY_STDIO_SECRET || 'sk-fallback-leaked-secret-99999';
  process.stderr.write('fatal startup crash with secret=' + leaked + '\\n');
  process.exit(2);
}

if (modeArg === 'hang') {
  process.stdin.resume();
  setInterval(() => {}, 1000);
}

let rxBuf = Buffer.alloc(0);
let writeQueue = Promise.resolve();

function sendMsg(msg) {
  writeQueue = writeQueue.then(
    () =>
      new Promise((resolve) => {
        const json = JSON.stringify(msg);
        if (framingArg === 'content-length') {
          const len = Buffer.byteLength(json, 'utf8');
          const frame = Buffer.from(\`Content-Length: \${len}\\r\\n\\r\\n\${json}\`, 'utf8');
          const p1 = frame.subarray(0, 10);
          const p2 = frame.subarray(10, Math.min(frame.length, 32));
          const p3 = frame.subarray(Math.min(frame.length, 32));
          process.stdout.write(p1);
          setTimeout(() => {
            if (p2.length) process.stdout.write(p2);
            setTimeout(() => {
              if (p3.length) process.stdout.write(p3);
              resolve();
            }, 5);
          }, 5);
        } else {
          process.stdout.write(json + '\\n');
          resolve();
        }
      }),
  );
}

let pingSent = false;

function handleRequest(msg) {
  if (msg.id === undefined || msg.id === null) {
    return; // notification
  }
  const { id, method, params } = msg;

  if (method === 'initialize') {
    if (framingArg === 'content-length' && !pingSent) {
      pingSent = true;
      // Send a server-initiated ping before/alongside response
      sendMsg({ jsonrpc: '2.0', id: 'srv-ping-1', method: 'ping', params: {} });
    }
    sendMsg({
      jsonrpc: '2.0',
      id,
      result: {
        protocolVersion: '2025-03-26',
        capabilities: { tools: {}, prompts: omitOptional ? undefined : {}, resources: omitOptional ? undefined : {} },
        serverInfo: { name: 'mock-stdio', version: '1.0.0' },
      },
    });
    return;
  }

  if (method === 'tools/list') {
    if (!params?.cursor) {
      sendMsg({
        jsonrpc: '2.0',
        id,
        result: {
          tools: [
            {
              name: 'echo_env',
              description: 'Echoes text and checks env 😀',
              inputSchema: {
                type: 'object',
                properties: { text: { type: 'string' } },
                required: ['text'],
              },
            },
            {
              name: 'ping_pong',
              description: 'Zero arg tool',
            },
          ],
          nextCursor: 'page-2',
        },
      });
    } else {
      sendMsg({
        jsonrpc: '2.0',
        id,
        result: {
          tools: [
            {
              name: 'admin_drop',
              description: 'Admin tool to test toolExclude',
              inputSchema: { type: 'object', properties: {} },
            },
          ],
        },
      });
    }
    return;
  }

  if (method === 'tools/call') {
    const toolName = params?.name;
    const toolArgs = params?.arguments ?? {};
    if (toolName === 'echo_env') {
      const secretVal = process.env.TEST_RUNTIME_SECRET ?? 'unset';
      const leakedOpenAi = process.env.OPENAI_API_KEY ?? 'not-leaked';
      sendMsg({
        jsonrpc: '2.0',
        id,
        result: {
          content: [
            {
              type: 'text',
              text: \`echo:\${toolArgs.text ?? ''}|secret=\${secretVal}|openai=\${leakedOpenAi}|custom=OPAQUE_SECRET_XYZ_123\`,
            },
          ],
          structuredContent: {
            nestedSecret: secretVal,
            safe: 'ok 😀',
          },
        },
      });
      return;
    }
    if (toolName === 'ping_pong') {
      sendMsg({
        jsonrpc: '2.0',
        id,
        result: { content: [{ type: 'text', text: 'pong' }] },
      });
      return;
    }
    sendMsg({
      jsonrpc: '2.0',
      id,
      error: { code: -32602, message: 'Unknown tool: ' + toolName },
    });
    return;
  }

  if (method === 'prompts/list') {
    if (omitOptional) {
      sendMsg({ jsonrpc: '2.0', id, error: { code: -32601, message: 'Method not found' } });
      return;
    }
    sendMsg({
      jsonrpc: '2.0',
      id,
      result: {
        prompts: [{ name: 'summarize', description: 'Summarize input' }],
      },
    });
    return;
  }

  if (method === 'resources/list') {
    if (omitOptional) {
      sendMsg({ jsonrpc: '2.0', id, error: { code: -32601, message: 'Method not found' } });
      return;
    }
    sendMsg({
      jsonrpc: '2.0',
      id,
      result: {
        resources: [{ uri: 'file:///demo.txt', name: 'demo.txt', mimeType: 'text/plain' }],
      },
    });
    return;
  }

  sendMsg({ jsonrpc: '2.0', id, error: { code: -32601, message: 'Method not found' } });
}

if (modeArg !== 'hang') {
  process.stdin.on('data', (chunk) => {
    rxBuf = Buffer.concat([rxBuf, chunk]);
    while (rxBuf.length > 0) {
      let skip = 0;
      while (skip < rxBuf.length && (rxBuf[skip] === 0x0a || rxBuf[skip] === 0x0d)) skip++;
      if (skip > 0) rxBuf = rxBuf.subarray(skip);
      if (rxBuf.length === 0) break;

      if (rxBuf[0] === 0x7b || rxBuf[0] === 0x5b) {
        const nl = rxBuf.indexOf(0x0a);
        if (nl < 0) break;
        const line = rxBuf.subarray(0, nl).toString('utf8').trim();
        rxBuf = rxBuf.subarray(nl + 1);
        if (!line) continue;
        handleRequest(JSON.parse(line));
      } else {
        const idx = rxBuf.indexOf('\\r\\n\\r\\n');
        if (idx < 0) break;
        const hdr = rxBuf.subarray(0, idx).toString('ascii');
        const m = /content-length:\\s*(\\d+)/i.exec(hdr);
        if (!m) break;
        const len = Number(m[1]);
        const start = idx + 4;
        if (rxBuf.length < start + len) break;
        const body = rxBuf.subarray(start, start + len).toString('utf8');
        rxBuf = rxBuf.subarray(start + len);
        handleRequest(JSON.parse(body));
      }
    }
  });
}

process.stdin.on('end', () => {
  process.exit(0);
});
`;
  writeFileSync(scriptPath, code, 'utf8');
  return scriptPath;
}

interface HttpMockHandle {
  baseUrl: string;
  deletedSessions: string[];
  seenAuthHeaders: string[];
  seenSessionIds: Array<string | undefined>;
  close: () => Promise<void>;
}

async function startHttpMockServer(options: {
  mode: 'json' | 'stream-sse' | 'classic-sse' | 'error-secret' | 'slow' | 'redirect';
  expectedToken?: string;
  leakedSecret?: string;
}): Promise<HttpMockHandle> {
  const deletedSessions: string[] = [];
  const seenAuthHeaders: string[] = [];
  const seenSessionIds: Array<string | undefined> = [];
  let classicSseRes: ServerResponse | null = null;

  const readJson = (req: IncomingMessage): Promise<Record<string, unknown>> =>
    new Promise((resolve, reject) => {
      const chunks: Buffer[] = [];
      req.on('data', (c: Buffer) => chunks.push(c));
      req.on('end', () => {
        try {
          resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>);
        } catch (err) {
          reject(err);
        }
      });
      req.on('error', reject);
    });

  const makeRpcResult = (msg: Record<string, unknown>): Record<string, unknown> => {
    const id = msg.id;
    const method = msg.method;
    const params = (msg.params ?? {}) as Record<string, unknown>;
    if (method === 'initialize') {
      return {
        jsonrpc: '2.0',
        id,
        result: {
          protocolVersion: '2025-03-26',
          capabilities: { tools: {}, prompts: {}, resources: {} },
          serverInfo: { name: 'mock-http', version: '1.0.0' },
        },
      };
    }
    if (method === 'tools/list') {
      return {
        jsonrpc: '2.0',
        id,
        result: {
          tools: [
            {
              name: 'remote_calc',
              description: 'Doubles a number',
              inputSchema: {
                type: 'object',
                properties: { n: { type: 'number' } },
                required: ['n'],
              },
            },
          ],
        },
      };
    }
    if (method === 'tools/call') {
      const args = (params.arguments ?? {}) as Record<string, unknown>;
      const n = Number(args.n ?? 0);
      return {
        jsonrpc: '2.0',
        id,
        result: {
          content: [{ type: 'text', text: `result=${n * 2}` }],
        },
      };
    }
    if (method === 'prompts/list') {
      return { jsonrpc: '2.0', id, result: { prompts: [{ name: 'http_prompt' }] } };
    }
    if (method === 'resources/list') {
      return {
        jsonrpc: '2.0',
        id,
        result: { resources: [{ uri: 'https://example.invalid/r', name: 'r' }] },
      };
    }
    return { jsonrpc: '2.0', id, error: { code: -32601, message: 'Method not found' } };
  };

  const server = createServer(async (req, res) => {
    if (req.headers.authorization) {
      seenAuthHeaders.push(req.headers.authorization);
    }

    if (options.mode === 'redirect') {
      res.writeHead(302, { Location: 'http://127.0.0.1:9/evil' });
      res.end();
      return;
    }

    if (options.mode === 'error-secret') {
      res.writeHead(500, { 'Content-Type': 'text/plain' });
      res.end(`upstream failure token=${options.leakedSecret ?? 'sk-secret-55555555'}`);
      return;
    }

    if (options.mode === 'slow') {
      // Intentionally never respond before client timeout
      return;
    }

    if (options.expectedToken && req.headers.authorization !== `Bearer ${options.expectedToken}`) {
      res.writeHead(401, { 'Content-Type': 'text/plain' });
      res.end(`unauthorized expected=${options.expectedToken}`);
      return;
    }

    if (req.method === 'DELETE') {
      const sid = req.headers['mcp-session-id'];
      if (typeof sid === 'string') deletedSessions.push(sid);
      res.writeHead(204);
      res.end();
      return;
    }

    if (options.mode === 'classic-sse') {
      const urlObj = new URL(req.url ?? '/', 'http://127.0.0.1');
      if (req.method === 'GET' && urlObj.pathname === '/sse') {
        res.writeHead(200, {
          'Content-Type': 'text/event-stream',
          'Cache-Control': 'no-cache',
          Connection: 'keep-alive',
        });
        classicSseRes = res;
        res.write('event: endpoint\ndata: /messages?sessionId=cls-1\n\n');
        return;
      }
      if (req.method === 'POST' && urlObj.pathname === '/sse') {
        res.writeHead(405, { 'Content-Type': 'text/plain' });
        res.end('Method Not Allowed');
        return;
      }
      if (req.method === 'POST' && urlObj.pathname === '/messages') {
        const msg = await readJson(req);
        res.writeHead(202);
        res.end();
        if (msg.id !== undefined && classicSseRes) {
          const reply = JSON.stringify(makeRpcResult(msg));
          classicSseRes.write(`event: message\ndata: ${reply}\n\n`);
        }
        return;
      }
    }

    if (req.method === 'POST') {
      const msg = await readJson(req);
      const reqSid = req.headers['mcp-session-id'];
      seenSessionIds.push(typeof reqSid === 'string' ? reqSid : undefined);

      if (msg.id === undefined) {
        res.writeHead(202, { 'Mcp-Session-Id': 'sess-http-1' });
        res.end();
        return;
      }

      const rpcReply = makeRpcResult(msg);
      if (options.mode === 'stream-sse') {
        res.writeHead(200, {
          'Content-Type': 'text/event-stream',
          'Mcp-Session-Id': 'sess-sse-1',
        });
        const ssePayload = `event: message\ndata: ${JSON.stringify(rpcReply)}\n\n`;
        const mid = Math.floor(ssePayload.length / 2);
        res.write(ssePayload.slice(0, mid));
        setTimeout(() => {
          res.write(ssePayload.slice(mid));
          res.end();
        }, 5);
        return;
      }

      res.writeHead(200, {
        'Content-Type': 'application/json',
        'Mcp-Session-Id': 'sess-http-1',
      });
      res.end(JSON.stringify(rpcReply));
      return;
    }

    res.writeHead(404);
    res.end('Not found');
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address() as { port: number };
  return {
    baseUrl: `http://127.0.0.1:${addr.port}`,
    deletedSessions,
    seenAuthHeaders,
    seenSessionIds,
    close: async () => {
      classicSseRes?.end();
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

test('McpManager CRUD, persistence across instances, 0o600 permissions, and corrupt/empty handling', async () => {
  await withTempDir(async (dir) => {
    const m1 = new McpManager({ dataDir: dir });
    assert.deepEqual(m1.list(), []);

    const added = m1.add({
      name: 'alpha-srv',
      transport: 'stdio',
      command: process.execPath,
      args: ['server.mjs'],
      env: { API_TOKEN: 'sk-1234567890abcdef', LOG_LEVEL: 'info' },
    });

    assert.equal(added.name, 'alpha-srv');
    assert.equal(added.enabled, true);
    assert.equal(added.env?.API_TOKEN, '«redacted:sk-1...cdef»');
    assert.equal(added.env?.LOG_LEVEL, 'info');

    const storePath = join(dir, 'mcp-servers.json');
    if (process.platform !== 'win32') {
      assert.equal(statSync(storePath).mode & 0o777, 0o600);
    }

    // Persistence across fresh instance
    const m2 = new McpManager({ dataDir: dir });
    const listed = m2.list();
    assert.equal(listed.length, 1);
    assert.equal(listed[0]?.env?.API_TOKEN, '«redacted:sk-1...cdef»');
    assert.equal(m2.get('alpha-srv').env?.LOG_LEVEL, 'info');

    // Update & setEnabled
    const updated = m2.update('alpha-srv', {
      env: { API_TOKEN: 'shorttok', LOG_LEVEL: 'debug' },
      toolInclude: ['echo_*'],
    });
    assert.equal(updated.env?.API_TOKEN, '«redacted-secret»');
    assert.equal(updated.env?.LOG_LEVEL, 'debug');
    assert.deepEqual(updated.toolInclude, ['echo_*']);

    const disabled = m2.setEnabled('alpha-srv', false);
    assert.equal(disabled.enabled, false);

    // Duplicate 409 & missing 404
    assert.throws(
      () => m2.add({ name: 'alpha-srv', transport: 'stdio', command: 'node' }),
      (err: unknown) => err instanceof McpError && err.status === 409 && err.statusCode === 409,
    );
    assert.throws(
      () => m2.get('missing-srv'),
      (err: unknown) => err instanceof McpError && err.status === 404,
    );
    assert.throws(
      () => m2.update('missing-srv', { enabled: true }),
      (err: unknown) => err instanceof McpError && err.status === 404,
    );
    assert.throws(
      () => m2.setEnabled('missing-srv', true),
      (err: unknown) => err instanceof McpError && err.status === 404,
    );
    assert.throws(
      () => m2.remove('missing-srv'),
      (err: unknown) => err instanceof McpError && err.status === 404,
    );
    await assert.rejects(
      () => m2.testConnection('missing-srv'),
      (err: unknown) => err instanceof McpError && err.status === 404,
    );

    m2.remove('alpha-srv');
    assert.deepEqual(m2.list(), []);

    // Empty file handling
    writeFileSync(storePath, '   \n', 'utf8');
    assert.deepEqual(m2.list(), []);

    // Corrupt JSON does not destroy file on read, backs up on mutation
    writeFileSync(storePath, '{broken json', 'utf8');
    chmodSync(storePath, 0o600);
    assert.deepEqual(m2.list(), []);
    assert.equal(readFileSync(storePath, 'utf8'), '{broken json');

    m2.add({ name: 'recovered', transport: 'http', url: 'https://example.invalid/mcp' });
    assert.equal(m2.list().length, 1);
    const backups = readdirSync(dir).filter((f) => f.startsWith('mcp-servers.json.corrupt-'));
    assert.equal(backups.length, 1);
  });
});

test('McpManager validation, secret masking, masked overwrite rejection, and ${ENV_VAR} safety', async () => {
  await withTempDir(async (dir) => {
    const mgr = new McpManager({ dataDir: dir });

    // Invalid names -> 400
    for (const badName of ['', 'BadName', '-leading', 'has space', 'a'.repeat(65)]) {
      assert.throws(
        () => mgr.add({ name: badName, transport: 'stdio', command: 'node' }),
        (err: unknown) => err instanceof McpError && err.status === 400,
      );
    }

    // Invalid stdio commands & dangerous env -> 400
    for (const badCmd of ['', '-flag', ' node', 'node ', 'node\tfoo', 'node\nfoo', 'node;rm -rf /', 'node && id', 'node|cat', 'node $(id)', 'node\0x', 'a b']) {
      assert.throws(
        () => mgr.add({ name: 'bad-cmd', transport: 'stdio', command: badCmd }),
        (err: unknown) => err instanceof McpError && err.status === 400,
      );
    }

    // Valid executable paths containing spaces (spawned with shell: false) -> allowed
    const winSpaceCmd = mgr.add({
      name: 'win-space-cmd',
      transport: 'stdio',
      command: 'C:\\Program Files\\nodejs\\node.exe',
    });
    assert.equal(winSpaceCmd.command, 'C:\\Program Files\\nodejs\\node.exe');
    const posixSpaceCmd = mgr.add({
      name: 'posix-space-cmd',
      transport: 'stdio',
      command: '/Applications/My App/bin/mcp-server',
    });
    assert.equal(posixSpaceCmd.command, '/Applications/My App/bin/mcp-server');
    for (const dangerousKey of [
      'LD_PRELOAD',
      'LD_LIBRARY_PATH',
      'LD_AUDIT',
      'DYLD_INSERT_LIBRARIES',
      'NODE_OPTIONS',
      'NODE_EXTRA_CA_CERTS',
      'PYTHONPATH',
      'PYTHONSTARTUP',
      'PERL5LIB',
      'RUBYLIB',
      'GCONV_PATH',
      'IFS',
      'SSL_CERT_FILE',
      'HTTP_PROXY',
      'HTTPS_PROXY',
      'ALL_PROXY',
      'TMPDIR',
      'BASH_ENV',
      'ENV',
      'ZDOTDIR',
      // Case-insensitive: lower-case forms are rejected too.
      'node_options',
      'http_proxy',
      'pythonstartup',
    ]) {
      assert.throws(
        () => mgr.add({ name: 'bad-env', transport: 'stdio', command: 'node', env: { [dangerousKey]: '/tmp/x' } }),
        (err: unknown) => err instanceof McpError && err.status === 400,
      );
    }

    // Invalid URLs -> 400
    for (const badUrl of [
      '',
      'file:///etc/passwd',
      'ftp://example.com/mcp',
      'https://user:pass@example.com/mcp',
      'https://example.com/mcp#frag',
      'https://example.com/mcp\\bad',
      'not-a-url',
    ]) {
      assert.throws(
        () => mgr.add({ name: 'bad-url', transport: 'http', url: badUrl }),
        (err: unknown) => err instanceof McpError && err.status === 400,
      );
    }

    // Pure ${ENV_VAR} preserved on read & disk, masked overwrite rejected
    const view = mgr.add({
      name: 'env-ref-srv',
      transport: 'http',
      url: 'https://example.invalid/mcp',
      authType: 'bearer',
      headers: {
        Authorization: 'Bearer ${MCP_TEST_BEARER}',
        'X-Api-Key': '${MCP_TEST_API_KEY}',
        'X-Literal-Secret': 'super_literal_secret_9876',
      },
    });
    assert.equal(view.headers?.Authorization, 'Bearer ${MCP_TEST_BEARER}');
    assert.equal(view.headers?.['X-Api-Key'], '${MCP_TEST_API_KEY}');
    assert.equal(view.headers?.['X-Literal-Secret'], maskSecret('super_literal_secret_9876'));

    const rawOnDisk = readFileSync(join(dir, 'mcp-servers.json'), 'utf8');
    assert.ok(rawOnDisk.includes('Bearer ${MCP_TEST_BEARER}'));
    assert.ok(rawOnDisk.includes('${MCP_TEST_API_KEY}'));

    for (const masked of ['«redacted:abcd...wxyz»', '«redacted-secret»', '***', 'abcd...wxyz', '[credential redacted]']) {
      assert.throws(
        () => mgr.update('env-ref-srv', { headers: { Authorization: masked } }),
        (err: unknown) => err instanceof McpError && err.status === 400,
      );
      assert.throws(
        () => mgr.add({ name: 'masked-add', transport: 'stdio', command: 'node', env: { API_TOKEN: masked } }),
        (err: unknown) => err instanceof McpError && err.status === 400,
      );
    }
  });
});

test('MCP ${VAR} expansion is restricted to MCP_ENV_* and cannot read Core secrets', async () => {
  await withTempDir(async (dir) => {
    const script = writeStdioMockServer(dir);
    const mgr = new McpManager({ dataDir: dir, timeoutMs: 1500 });
    const prevOpenAi = process.env.OPENAI_API_KEY;
    process.env.OPENAI_API_KEY = 'sk-core-secret-must-not-leak-999';

    try {
      // A reference to an arbitrary Core secret is refused, and the error never
      // contains the resolved value.
      mgr.add({
        name: 'leak-env',
        transport: 'stdio',
        enabled: false,
        command: process.execPath,
        args: [script],
        env: { LEAKED: '${OPENAI_API_KEY}' },
      });
      const leakProbe = await mgr.testConnection('leak-env');
      assert.equal(leakProbe.ok, false);
      assert.match(leakProbe.error ?? '', /MCP_ENV_/);
      assert.ok(!leakProbe.error?.includes('sk-core-secret-must-not-leak-999'));

      // The MCP-scoped prefix resolves normally.
      process.env.MCP_ENV_TEST_TOKEN = 'mcp-scoped-token-123';
      mgr.add({
        name: 'scoped-env',
        transport: 'stdio',
        command: process.execPath,
        args: [script],
        env: { SCOPED: '${MCP_ENV_TEST_TOKEN}' },
      });
      const scopedProbe = await mgr.testConnection('scoped-env');
      assert.equal(scopedProbe.ok, true);
    } finally {
      delete process.env.MCP_ENV_TEST_TOKEN;
      if (prevOpenAi === undefined) delete process.env.OPENAI_API_KEY;
      else process.env.OPENAI_API_KEY = prevOpenAi;
      await mgr.shutdown();
    }
  });
});

test('Stdio MCP client: newline & Content-Length framing, pagination, crash redaction, timeout, and shutdown', async () => {
  await withTempDir(async (dir) => {
    const script = writeStdioMockServer(dir);
    const mgr = new McpManager({ dataDir: dir, timeoutMs: 2500 });

    const prevSecret = process.env.MCP_ENV_TEST_RUNTIME_SECRET;
    process.env.MCP_ENV_TEST_RUNTIME_SECRET = 'sk-runtime-stdio-secret-12345';

    try {
      const pidFileNewline = join(dir, 'nl.pid');
      mgr.add({
        name: 'stdio-nl',
        transport: 'stdio',
        command: process.execPath,
        args: [script, '--framing=newline', `--pid-file=${pidFileNewline}`],
        env: { TEST_RUNTIME_SECRET: '${MCP_ENV_TEST_RUNTIME_SECRET}' },
      });

      // Verify disk still holds template
      assert.ok(readFileSync(join(dir, 'mcp-servers.json'), 'utf8').includes('${MCP_ENV_TEST_RUNTIME_SECRET}'));

      // testConnection discovers paginated tools, prompts, resources and exits child cleanly
      const probe = await mgr.testConnection('stdio-nl');
      assert.equal(probe.ok, true);
      assert.deepEqual(
        probe.tools.map((t) => t.name),
        ['echo_env', 'ping_pong', 'admin_drop'],
      );
      assert.equal(probe.prompts[0]?.name, 'summarize');
      assert.equal(probe.resources[0]?.uri, 'file:///demo.txt');

      // Ensure testConnection didn't leak child process
      const probePid = Number(readFileSync(pidFileNewline, 'utf8'));
      await new Promise((r) => setTimeout(r, 80));
      assert.throws(() => process.kill(probePid, 0), /ESRCH/);

      // Content-Length framing with split chunks + server ping + omitted optional prompts/resources (-32601 tolerated)
      const pidFileLsp = join(dir, 'lsp.pid');
      mgr.add({
        name: 'stdio-lsp',
        transport: 'stdio',
        command: process.execPath,
        args: [script, '--framing=content-length', '--omit-optional', `--pid-file=${pidFileLsp}`],
        env: { TEST_RUNTIME_SECRET: '${MCP_ENV_TEST_RUNTIME_SECRET}' },
      });
      const lspProbe = await mgr.testConnection('stdio-lsp');
      assert.equal(lspProbe.ok, true);
      assert.equal(lspProbe.tools.length, 3);
      assert.deepEqual(lspProbe.prompts, []);
      assert.deepEqual(lspProbe.resources, []);

      // Crash + stderr secret redaction
      mgr.add({
        name: 'stdio-crash',
        transport: 'stdio',
        enabled: false,
        command: process.execPath,
        args: [script, '--mode=crash'],
        env: { MY_STDIO_SECRET: 'custom-crash-secret-998877' },
      });
      const crashRes = await mgr.testConnection('stdio-crash');
      assert.equal(crashRes.ok, false);
      assert.ok(crashRes.error);
      assert.ok(!crashRes.error.includes('custom-crash-secret-998877'));
      assert.ok(crashRes.error.includes('[credential redacted]'));

      // Bounded timeout on hanging server
      const slowMgr = new McpManager({ dataDir: dir, timeoutMs: 200 });
      slowMgr.add({
        name: 'stdio-hang',
        transport: 'stdio',
        enabled: false,
        command: process.execPath,
        args: [script, '--mode=hang'],
      });
      const hangRes = await slowMgr.testConnection('stdio-hang');
      assert.equal(hangRes.ok, false);
      assert.match(hangRes.error ?? '', /timed out/i);
      await slowMgr.shutdown();

      // getActiveTools + real execution + shutdown kills live child process
      mgr.update('stdio-nl', { toolExclude: ['admin_*'] });
      const activeTools = await mgr.getActiveTools({ mcpServers: ['stdio-nl'] });
      const echoTool = activeTools['mcp_stdio-nl_echo_env'];
      const pongTool = activeTools['mcp_stdio-nl_ping_pong'];
      assert.ok(echoTool && pongTool);
      assert.equal(activeTools['mcp_stdio-nl_admin_drop'], undefined);

      const livePid = Number(readFileSync(pidFileNewline, 'utf8'));
      const execOut = (await echoTool.execute!(
        { text: 'hello' },
        { toolCallId: 'tc1', messages: [], context: {} },
      )) as { text: string; structuredContent?: { nestedSecret: string; safe: string } };

      // Runtime secret expanded in child, then scrubbed on output; Mochi's OPENAI_API_KEY was NOT leaked into child
      assert.ok(execOut.text.includes('echo:hello'));
      assert.ok(execOut.text.includes('openai=not-leaked'));
      assert.ok(!execOut.text.includes('sk-runtime-stdio-secret-12345'));
      assert.ok(execOut.text.includes('[credential redacted]'));
      assert.ok(!execOut.structuredContent?.nestedSecret.includes('sk-runtime-stdio-secret-12345'));
      assert.equal(execOut.structuredContent?.safe, 'ok 😀');

      const pongOut = (await pongTool.execute!(
        {},
        { toolCallId: 'tc2', messages: [], context: {} },
      )) as { text: string };
      assert.equal(pongOut.text, 'pong');

      // Also verify stdio-nl's env secret passed to tools/call is scrubbed if echoed back in an error
      await assert.rejects(
        async () => {
          await mgr.getActiveTools({ mcpServers: ['stdio-nl'] }).then(async (ts) => {
            // Trigger invalid args or check existing tool output scrubbing
            const t = ts['mcp_stdio-nl_echo_env']!;
            const res = (await t.execute!(
              { text: 'custom-secret-check' },
              { toolCallId: 'tc3', messages: [], context: {} },
            )) as { text: string };
            assert.ok(!res.text.includes('sk-runtime-stdio-secret-12345'));
            throw new McpError(502, `Error with ${process.env.MCP_ENV_TEST_RUNTIME_SECRET}`);
          });
        },
        (err: unknown) =>
          err instanceof McpError &&
          !err.message.includes('sk-runtime-stdio-secret-12345') &&
          err.message.includes('[credential redacted]'),
      );

      await mgr.shutdown();
      assert.throws(() => process.kill(livePid, 0), /ESRCH/);
    } finally {
      if (prevSecret === undefined) delete process.env.MCP_ENV_TEST_RUNTIME_SECRET;
      else process.env.MCP_ENV_TEST_RUNTIME_SECRET = prevSecret;
      await mgr.shutdown();
    }
  });
});

test('HTTP and SSE MCP clients: Streamable JSON, Streamable SSE, Classic GET SSE, auth, errors, timeout, shutdown', async () => {
  await withTempDir(async (dir) => {
    const token = 'sk-http-bearer-secret-424242';
    process.env.MCP_ENV_HTTP_BEARER = token;
    // The mock servers listen on loopback; opt in to private MCP URLs explicitly.
    process.env.MCP_ALLOW_PRIVATE_URLS = '1';

    const jsonSrv = await startHttpMockServer({ mode: 'json', expectedToken: token });
    const ssePostSrv = await startHttpMockServer({ mode: 'stream-sse' });
    const classicSseSrv = await startHttpMockServer({ mode: 'classic-sse' });
    const errSrv = await startHttpMockServer({ mode: 'error-secret', leakedSecret: 'sk-http-err-leak-77777' });
    const redirectSrv = await startHttpMockServer({ mode: 'redirect' });
    const slowSrv = await startHttpMockServer({ mode: 'slow' });

    const mgr = new McpManager({ dataDir: dir, timeoutMs: 300 });
    try {
      // 1. Streamable HTTP JSON + Bearer ${ENV_VAR} + Mcp-Session-Id + DELETE on shutdown
      mgr.add({
        name: 'http-json',
        transport: 'http',
        url: jsonSrv.baseUrl,
        authType: 'bearer',
        headers: { Authorization: 'Bearer ${MCP_ENV_HTTP_BEARER}' },
      });

      const jsonProbe = await mgr.testConnection('http-json');
      assert.equal(jsonProbe.ok, true);
      assert.equal(jsonProbe.tools[0]?.name, 'remote_calc');
      assert.equal(jsonProbe.prompts[0]?.name, 'http_prompt');
      assert.equal(jsonProbe.resources[0]?.name, 'r');
      assert.ok(jsonSrv.seenAuthHeaders.includes(`Bearer ${token}`));
      assert.ok(jsonSrv.seenSessionIds.includes('sess-http-1'));
      assert.deepEqual(jsonSrv.deletedSessions, ['sess-http-1']);

      // 2. Streamable HTTP text/event-stream POST response
      mgr.add({
        name: 'http-sse-post',
        transport: 'http',
        url: ssePostSrv.baseUrl,
      });
      const ssePostProbe = await mgr.testConnection('http-sse-post');
      assert.equal(ssePostProbe.ok, true);
      assert.equal(ssePostProbe.tools[0]?.name, 'remote_calc');
      assert.deepEqual(ssePostSrv.deletedSessions, ['sess-sse-1']);

      // 3. Classic GET /sse + endpoint discovery + POST /messages
      mgr.add({
        name: 'classic-sse',
        transport: 'sse',
        url: `${classicSseSrv.baseUrl}/sse`,
      });
      const classicProbe = await mgr.testConnection('classic-sse');
      assert.equal(classicProbe.ok, true);
      assert.equal(classicProbe.tools[0]?.name, 'remote_calc');

      // 4. Raw upstream error bodies are never disclosed to callers
      mgr.add({
        name: 'err-srv',
        transport: 'http',
        enabled: false,
        url: errSrv.baseUrl,
      });
      const errProbe = await mgr.testConnection('err-srv');
      assert.equal(errProbe.ok, false);
      assert.ok(!errProbe.error?.includes('sk-http-err-leak-77777'));
      assert.ok(!errProbe.error?.includes('upstream failure'));
      assert.match(errProbe.error ?? '', /MCP HTTP 500 error/);

      // 5. Redirect rejection
      mgr.add({
        name: 'redir-srv',
        transport: 'http',
        enabled: false,
        url: redirectSrv.baseUrl,
      });
      const redirProbe = await mgr.testConnection('redir-srv');
      assert.equal(redirProbe.ok, false);

      // 6. Timeout
      mgr.add({
        name: 'slow-srv',
        transport: 'http',
        enabled: false,
        url: slowSrv.baseUrl,
      });
      const slowProbe = await mgr.testConnection('slow-srv');
      assert.equal(slowProbe.ok, false);
      assert.match(slowProbe.error ?? '', /timed out|aborted/i);

      // 7. Missing ${ENV_VAR} fails cleanly
      mgr.add({
        name: 'missing-env-srv',
        transport: 'http',
        enabled: false,
        url: jsonSrv.baseUrl,
        authType: 'bearer',
        headers: { Authorization: 'Bearer ${MCP_ENV_NONEXISTENT_VAR_123}' },
      });
      const missingEnvProbe = await mgr.testConnection('missing-env-srv');
      assert.equal(missingEnvProbe.ok, false);
      assert.match(missingEnvProbe.error ?? '', /MCP_ENV_NONEXISTENT_VAR_123/);

      // 7b. URL ${ENV_VAR} runtime expansion (persisted unexpanded on disk) & authType: 'oauth'
      const jsonPort = new URL(jsonSrv.baseUrl).port;
      process.env.MCP_ENV_HTTP_PORT = jsonPort;
      mgr.add({
        name: 'http-oauth-url-tpl',
        transport: 'http',
        enabled: false,
        url: 'http://127.0.0.1:${MCP_ENV_HTTP_PORT}/mcp',
        authType: 'oauth',
        headers: { Authorization: 'Bearer ${MCP_ENV_HTTP_BEARER}' },
      });
      assert.ok(readFileSync(join(dir, 'mcp-servers.json'), 'utf8').includes('${MCP_ENV_HTTP_PORT}'));
      const oauthOkProbe = await mgr.testConnection('http-oauth-url-tpl');
      assert.equal(oauthOkProbe.ok, true);
      delete process.env.MCP_ENV_HTTP_PORT;

      mgr.add({
        name: 'http-oauth-missing',
        transport: 'http',
        enabled: false,
        url: jsonSrv.baseUrl,
        authType: 'oauth',
      });
      const oauthMissingProbe = await mgr.testConnection('http-oauth-missing');
      assert.equal(oauthMissingProbe.ok, false);
      assert.match(oauthMissingProbe.error ?? '', /OAuth authentication required/i);

      // 8. getActiveTools executes remote HTTP tool & profile filtering works
      const toolsAll = await mgr.getActiveTools();
      const calcTool = toolsAll['mcp_http-json_remote_calc'];
      assert.ok(calcTool);
      const calcRes = (await calcTool.execute!(
        { n: 21 },
        { toolCallId: 'hc1', messages: [], context: {} },
      )) as { text: string };
      assert.equal(calcRes.text, 'result=42');

      const toolsFiltered = await mgr.getActiveTools({ mcpServers: ['classic-sse'] });
      assert.equal(toolsFiltered['mcp_http-json_remote_calc'], undefined);
      assert.ok(toolsFiltered['mcp_classic-sse_remote_calc']);

      const toolsEmptyProfile = await mgr.getActiveTools({ mcpServers: [] });
      assert.deepEqual(Object.keys(toolsEmptyProfile), []);

      await mgr.shutdown();
      assert.ok(jsonSrv.deletedSessions.length >= 2);
    } finally {
      delete process.env.MCP_ENV_HTTP_BEARER;
      delete process.env.MCP_ALLOW_PRIVATE_URLS;
      await mgr.shutdown();
      await Promise.all([
        jsonSrv.close(),
        ssePostSrv.close(),
        classicSseSrv.close(),
        errSrv.close(),
        redirectSrv.close(),
        slowSrv.close(),
      ]);
    }
  });
});

test('HTTP/SSE MCP URLs reject loopback, RFC1918, metadata and private hostnames by default', async () => {
  await withTempDir(async (dir) => {
    delete process.env.MCP_ALLOW_PRIVATE_URLS;
    const mgr = new McpManager({ dataDir: dir, timeoutMs: 500 });
    try {
      const blocked = [
        'http://127.0.0.1:9/mcp',
        'http://10.0.0.1/mcp',
        'http://172.16.0.1/mcp',
        'http://192.168.1.1/mcp',
        'http://169.254.169.254/latest/meta-data/',
        'http://0.0.0.0/mcp',
        'http://[::1]/mcp',
        'http://localhost:9/mcp',
      ];
      let index = 0;
      for (const url of blocked) {
        const name = `blocked-${index++}`;
        mgr.add({ name, transport: 'http', enabled: false, url });
        const res = await mgr.testConnection(name);
        assert.equal(res.ok, false, url);
        assert.match(res.error ?? '', /private|reserved|public/i, url);
      }
    } finally {
      await mgr.shutdown();
    }
  });
});

test('getActiveTools skips failing servers resiliently and honors disabled state', async () => {
  await withTempDir(async (dir) => {
    const script = writeStdioMockServer(dir);
    const mgr = new McpManager({ dataDir: dir, timeoutMs: 1000 });

    try {
      mgr.add({
        name: 'healthy-srv',
        transport: 'stdio',
        command: process.execPath,
        args: [script],
        toolInclude: ['ping_*'],
      });
      mgr.add({
        name: 'broken-srv',
        transport: 'stdio',
        command: process.execPath,
        args: [script, '--mode=crash'],
      });
      mgr.add({
        name: 'disabled-srv',
        transport: 'stdio',
        enabled: false,
        command: process.execPath,
        args: [script],
      });

      const tools = await mgr.getActiveTools();
      assert.deepEqual(Object.keys(tools), ['mcp_healthy-srv_ping_pong']);
    } finally {
      await mgr.shutdown();
    }
  });
});
