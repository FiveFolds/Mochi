import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { lookup as dnsLookupCallback } from 'node:dns';
import { lookup as dnsLookupAll } from 'node:dns/promises';
import { isIP } from 'node:net';
import {
  closeSync,
  constants,
  existsSync,
  fchmodSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { join, resolve } from 'node:path';
import {
  jsonSchema,
  tool,
  type JSONSchema7,
  type ToolExecutionOptions,
  type ToolSet,
} from 'ai';
import { createParser, type EventSourceMessage } from 'eventsource-parser';
import { Agent } from 'undici';
import { publicAttachmentAddress } from './attachment-download.js';
import { config } from './config.js';
import { credentialValues, hasCredentials, redactCredentials } from './credentials.js';
import { errorType, logger } from './logger.js';

export type McpTransportType = 'stdio' | 'http' | 'sse';
export type McpAuthType = 'none' | 'bearer' | 'oauth';

export interface McpServerConfig {
  name: string;
  transport: McpTransportType;
  enabled: boolean;
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  url?: string;
  headers?: Record<string, string>;
  authType?: McpAuthType;
  toolInclude?: string[];
  toolExclude?: string[];
  createdAt: string;
  updatedAt: string;
}

export interface McpServerInput {
  name: string;
  transport: McpTransportType;
  enabled?: boolean;
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  url?: string;
  headers?: Record<string, string>;
  authType?: McpAuthType;
  toolInclude?: string[];
  toolExclude?: string[];
}

export interface McpServerPatch {
  transport?: McpTransportType;
  enabled?: boolean;
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  url?: string;
  headers?: Record<string, string>;
  authType?: McpAuthType;
  toolInclude?: string[];
  toolExclude?: string[];
}

export type McpServerView = McpServerConfig;

export interface McpToolInfo {
  name: string;
  description?: string;
  inputSchema?: Record<string, unknown>;
}

export interface McpPromptInfo {
  name: string;
  description?: string;
  arguments?: Array<{
    name: string;
    description?: string;
    required?: boolean;
  }>;
}

export interface McpResourceInfo {
  uri: string;
  name: string;
  description?: string;
  mimeType?: string;
}

export interface McpTestResult {
  ok: boolean;
  tools: McpToolInfo[];
  prompts: McpPromptInfo[];
  resources: McpResourceInfo[];
  error?: string;
}

export interface McpProfileFilter {
  mcpServers?: string[];
}

export interface McpManagerOptions {
  dataDir?: string;
  timeoutMs?: number;
}

export class McpError extends Error {
  readonly status: number;

  constructor(status: number, message: string, alreadyScrubbed = false) {
    super(alreadyScrubbed ? message : redactCredentials(message));
    this.name = 'McpError';
    this.status = status;
  }

  get statusCode(): number {
    return this.status;
  }
}

const SERVER_NAME_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const ENV_KEY_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;
const ENV_VAR_REF_RE = /\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g;
// Interpolation is restricted to an explicit MCP-owned prefix so a configured
// server can never pull arbitrary Core secrets (OPENAI_API_KEY, TELEGRAM_BOT_TOKEN, ...).
const MCP_ENV_PREFIX = 'MCP_ENV_';
const MCP_ALLOW_PRIVATE_URLS_ENV = 'MCP_ALLOW_PRIVATE_URLS';
const ENV_REF_ONLY_RE = /^(?:(?:Bearer|Basic|Token)\s+)?(?:\$\{[A-Za-z_][A-Za-z0-9_]*\})+$/i;
const HEADER_NAME_RE = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;
const SECRET_KEY_RE = /(?:secret|token|key|password|passwd|credential|auth|authorization|cookie|signature|bearer|private)/i;
const DANGEROUS_ENV_KEYS = new Set([
  'LD_PRELOAD',
  'LD_LIBRARY_PATH',
  'LD_AUDIT',
  'DYLD_INSERT_LIBRARIES',
  'DYLD_LIBRARY_PATH',
  'DYLD_FRAMEWORK_PATH',
  'NODE_OPTIONS',
  'NODE_EXTRA_CA_CERTS',
  'PYTHONPATH',
  'PYTHONSTARTUP',
  'PERL5OPT',
  'PERL5LIB',
  'RUBYOPT',
  'RUBYLIB',
  'BASH_ENV',
  'ENV',
  'ZDOTDIR',
  'GCONV_PATH',
  'IFS',
  'SSL_CERT_FILE',
  'HTTP_PROXY',
  'HTTPS_PROXY',
  'ALL_PROXY',
  'TMPDIR',
]);
const SAFE_BASE_ENV_KEYS = [
  'PATH',
  'HOME',
  'USER',
  'LOGNAME',
  'SHELL',
  'LANG',
  'LC_ALL',
  'LC_CTYPE',
  'TMPDIR',
  'TEMP',
  'TMP',
  'TERM',
  'COLORTERM',
  'NODE_ENV',
  'SSL_CERT_FILE',
  'SSL_CERT_DIR',
  'NODE_EXTRA_CA_CERTS',
  'XDG_RUNTIME_DIR',
  'XDG_CONFIG_HOME',
  'XDG_DATA_HOME',
  'XDG_CACHE_HOME',
  'SYSTEMROOT',
  'COMSPEC',
  'PATHEXT',
] as const;

const DEFAULT_TIMEOUT_MS = 15_000;
const MAX_MESSAGE_BYTES = 16 * 1024 * 1024;
const MAX_HEADER_BYTES = 8 * 1024;
const MAX_STDERR_BYTES = 8 * 1024;
const MCP_PROTOCOL_VERSION = '2025-03-26';

export function maskSecret(value: string): string {
  if (value.length < 12) return '«redacted-secret»';
  return `«redacted:${value.slice(0, 4)}...${value.slice(-4)}»`;
}

export function isMaskedSecret(value: string): boolean {
  const trimmed = value.trim();
  return (
    /^«redacted/i.test(trimmed) ||
    /^\*{3,}$/.test(trimmed) ||
    /^.{4}\.\.\..{4}$/.test(trimmed) ||
    trimmed === '[credential redacted]'
  );
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function isSecretShapedEntry(key: string, value: string): boolean {
  if (!value) return false;
  if (SECRET_KEY_RE.test(key)) return true;
  if (/^(?:Bearer|Basic|Token)\s+\S+/i.test(value)) return true;
  return hasCredentials(value);
}

function isPureEnvReference(value: string): boolean {
  return ENV_REF_ONLY_RE.test(value.trim());
}

function maskRecordSecrets(record: Record<string, string> | undefined): Record<string, string> | undefined {
  if (!record) return undefined;
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(record)) {
    if (isSecretShapedEntry(k, v) && !isPureEnvReference(v)) {
      out[k] = maskSecret(v);
    } else {
      out[k] = v;
    }
  }
  return out;
}

function maskServerConfig(server: McpServerConfig): McpServerView {
  return {
    ...server,
    ...(server.args ? { args: [...server.args] } : {}),
    ...(server.env ? { env: maskRecordSecrets(server.env) } : {}),
    ...(server.headers ? { headers: maskRecordSecrets(server.headers) } : {}),
    ...(server.toolInclude ? { toolInclude: [...server.toolInclude] } : {}),
    ...(server.toolExclude ? { toolExclude: [...server.toolExclude] } : {}),
  };
}

function validateServerName(name: unknown): string {
  if (typeof name !== 'string' || !SERVER_NAME_RE.test(name)) {
    throw new McpError(
      400,
      'Invalid MCP server name; must match ^[a-z0-9][a-z0-9_-]{0,63}$',
    );
  }
  return name;
}

function validateTransport(transport: unknown): McpTransportType {
  if (transport === 'stdio' || transport === 'http' || transport === 'sse') {
    return transport;
  }
  throw new McpError(400, 'Invalid MCP transport; expected stdio, http, or sse');
}

function validateAuthType(authType: unknown): McpAuthType {
  if (authType === undefined) return 'none';
  if (authType === 'none' || authType === 'bearer' || authType === 'oauth') {
    return authType;
  }
  throw new McpError(400, 'Invalid MCP authType; expected none, bearer, or oauth');
}

function validateStdioCommand(command: unknown): string {
  if (typeof command !== 'string' || command.length === 0) {
    throw new McpError(400, 'stdio MCP server requires a non-empty command');
  }
  if (command.startsWith('-')) {
    throw new McpError(400, 'MCP stdio command cannot start with "-"');
  }
  if (command !== command.trim()) {
    throw new McpError(400, 'Invalid MCP stdio command: leading or trailing whitespace is not allowed');
  }
  if (/[^\S ]|[\x00-\x1f\x7f;&|`$<>(){}!*?~\[\]]/.test(command)) {
    throw new McpError(
      400,
      'Invalid MCP stdio command: control characters and shell metacharacters are not allowed',
    );
  }
  if (command.includes(' ') && !command.includes('/') && !command.includes('\\')) {
    throw new McpError(
      400,
      'Invalid MCP stdio command: spaces are only allowed in executable paths, not bare command names',
    );
  }
  return command;
}

function validateStdioArgs(args: unknown): string[] | undefined {
  if (args === undefined) return undefined;
  if (!Array.isArray(args)) {
    throw new McpError(400, 'MCP stdio args must be an array of strings');
  }
  const out: string[] = [];
  for (const item of args) {
    if (typeof item !== 'string' || item.includes('\0')) {
      throw new McpError(400, 'MCP stdio args must be strings without null bytes');
    }
    out.push(item);
  }
  return out;
}

function validateEnvMap(env: unknown): Record<string, string> | undefined {
  if (env === undefined) return undefined;
  if (!isPlainRecord(env)) {
    throw new McpError(400, 'MCP env must be a string key-value map');
  }
  const out: Record<string, string> = {};
  for (const [key, val] of Object.entries(env)) {
    if (!ENV_KEY_RE.test(key)) {
      throw new McpError(400, `Invalid MCP env variable name: ${key}`);
    }
    if (DANGEROUS_ENV_KEYS.has(key.toUpperCase())) {
      throw new McpError(400, `Disallowed MCP env variable name: ${key}`);
    }
    if (typeof val !== 'string' || val.includes('\0')) {
      throw new McpError(400, `Invalid MCP env value for ${key}`);
    }
    if (isMaskedSecret(val)) {
      throw new McpError(
        400,
        'Refusing to save a redacted credential preview; re-enter the full secret value',
      );
    }
    out[key] = val;
  }
  return out;
}

function validateHeadersMap(headers: unknown): Record<string, string> | undefined {
  if (headers === undefined) return undefined;
  if (!isPlainRecord(headers)) {
    throw new McpError(400, 'MCP headers must be a string key-value map');
  }
  const out: Record<string, string> = {};
  for (const [key, val] of Object.entries(headers)) {
    if (!HEADER_NAME_RE.test(key)) {
      throw new McpError(400, `Invalid HTTP header name: ${key}`);
    }
    if (typeof val !== 'string' || /[\r\n\0]/.test(val)) {
      throw new McpError(400, `Invalid HTTP header value for ${key}`);
    }
    if (isMaskedSecret(val)) {
      throw new McpError(
        400,
        'Refusing to save a redacted credential preview; re-enter the full secret value',
      );
    }
    out[key] = val;
  }
  return out;
}

function validateUrlSyntax(rawUrl: string, allowTemplates: boolean): URL {
  if (/[\x00-\x20\x7f\\]/.test(rawUrl)) {
    throw new McpError(400, 'Invalid MCP URL: whitespace, control characters, and backslashes are not allowed');
  }
  const testTarget = allowTemplates
    ? rawUrl
        .replace(/:\$\{[A-Za-z_][A-Za-z0-9_]*\}/g, ':8080')
        .replace(ENV_VAR_REF_RE, 'placeholder')
    : rawUrl;
  let parsed: URL;
  try {
    parsed = new URL(testTarget);
  } catch {
    throw new McpError(400, 'Invalid MCP URL');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new McpError(400, 'Invalid MCP URL scheme: only http and https are allowed');
  }
  if (!parsed.hostname) {
    throw new McpError(400, 'Invalid MCP URL: missing hostname');
  }
  if (parsed.username || parsed.password) {
    throw new McpError(400, 'Invalid MCP URL: embedded credentials are not allowed');
  }
  if (parsed.hash) {
    throw new McpError(400, 'Invalid MCP URL: URL fragments are not allowed');
  }
  return parsed;
}

function validateHttpUrlTemplate(url: unknown): string {
  if (typeof url !== 'string' || url.length === 0) {
    throw new McpError(400, 'HTTP/SSE MCP server requires a non-empty url');
  }
  validateUrlSyntax(url, true);
  return url;
}

function validateToolPatterns(patterns: unknown, field: string): string[] | undefined {
  if (patterns === undefined) return undefined;
  if (!Array.isArray(patterns)) {
    throw new McpError(400, `MCP ${field} must be an array of strings`);
  }
  const out: string[] = [];
  for (const p of patterns) {
    if (typeof p !== 'string' || p.length === 0 || p.includes('\0')) {
      throw new McpError(400, `Invalid pattern in MCP ${field}`);
    }
    out.push(p);
  }
  return out;
}

function expandEnvVars(template: string, env: NodeJS.ProcessEnv = process.env): string {
  return template.replace(ENV_VAR_REF_RE, (_match, varName: string) => {
    if (!varName.startsWith(MCP_ENV_PREFIX)) {
      throw new McpError(
        400,
        `MCP environment variable references must start with ${MCP_ENV_PREFIX}: ${varName}`,
      );
    }
    const resolved = env[varName];
    if (resolved === undefined) {
      throw new McpError(400, `Missing environment variable for MCP server: ${varName}`);
    }
    return resolved;
  });
}

function mcpAllowPrivateUrls(): boolean {
  return (process.env[MCP_ALLOW_PRIVATE_URLS_ENV] ?? '').trim().toLowerCase() === '1';
}

function isPublicMcpAddress(address: string): boolean {
  // Reuse the pinned, IPv4-only public-address guard used by attachment downloads.
  return isIP(address) === 4 && publicAttachmentAddress(address);
}

/** Fail closed when an HTTP/SSE MCP endpoint targets loopback, RFC1918, link-local,
 * metadata or otherwise reserved space. Opt-in via MCP_ALLOW_PRIVATE_URLS=1. */
async function assertSafeMcpHttpUrl(rawUrl: string): Promise<void> {
  if (mcpAllowPrivateUrls()) return;
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new McpError(400, 'Invalid MCP URL');
  }
  const hostname = url.hostname.replace(/^\[/, '').replace(/\]$/, '');
  if (!hostname) {
    throw new McpError(400, 'Invalid MCP URL: missing hostname');
  }
  if (isIP(hostname) !== 0) {
    if (!isPublicMcpAddress(hostname)) {
      throw new McpError(400, 'MCP URL host is a private or reserved address');
    }
    return;
  }
  let resolved: { address: string }[];
  try {
    resolved = await dnsLookupAll(hostname, { all: true, family: 4 });
  } catch {
    throw new McpError(400, 'MCP URL hostname could not be resolved');
  }
  if (resolved.length === 0) {
    throw new McpError(400, 'MCP URL hostname did not resolve');
  }
  for (const entry of resolved) {
    if (!isPublicMcpAddress(entry.address)) {
      throw new McpError(400, 'MCP URL resolves to a private or reserved address');
    }
  }
}

// Pinned DNS for every outbound MCP HTTP/SSE connection: the address checked here
// is the same one the socket connects to, so a rebinding answer cannot redirect it.
const guardedMcpDispatcher = new Agent({
  connect: {
    lookup(hostname, _options, callback) {
      dnsLookupCallback(hostname, { family: 4, all: true }, (error, addresses) => {
        if (error) {
          callback(error, [], 4);
          return;
        }
        const entries = Array.isArray(addresses) ? addresses : [];
        if (entries.length === 0) {
          callback(new Error('MCP URL hostname did not resolve'), [], 4);
          return;
        }
        for (const entry of entries) {
          if (!isPublicMcpAddress(entry.address)) {
            callback(new Error('MCP URL resolves to a private or reserved address'), [], 4);
            return;
          }
        }
        callback(null, entries, 4);
      });
    },
  },
});

function collectServerSecrets(server: McpServerConfig, extra: Iterable<string> = []): string[] {
  const secrets = new Set<string>();
  const addSecret = (key: string, val: string) => {
    if (!val) return;
    if (isSecretShapedEntry(key, val)) {
      if (!isPureEnvReference(val)) {
        secrets.add(val);
      }
      const strippedBearer = val.replace(/^(?:Bearer|Basic|Token)\s+/i, '');
      if (strippedBearer !== val && strippedBearer.length >= 4 && !isPureEnvReference(strippedBearer)) {
        secrets.add(strippedBearer);
      }
    }
    for (const extracted of credentialValues(val)) {
      secrets.add(extracted);
    }
  };

  if (server.env) {
    for (const [k, v] of Object.entries(server.env)) {
      addSecret(k, v);
      if (v.includes('${')) {
        try {
          const expanded = expandEnvVars(v);
          addSecret(k, expanded);
        } catch {
          // ignore unset env during secret collection
        }
      }
    }
  }

  if (server.headers) {
    for (const [k, v] of Object.entries(server.headers)) {
      addSecret(k, v);
      if (v.includes('${')) {
        try {
          const expanded = expandEnvVars(v);
          addSecret(k, expanded);
        } catch {
          // ignore unset env during secret collection
        }
      }
    }
  }

  if (server.url) {
    for (const extracted of credentialValues(server.url)) {
      secrets.add(extracted);
    }
    if (server.url.includes('${')) {
      try {
        const expandedUrl = expandEnvVars(server.url);
        for (const extracted of credentialValues(expandedUrl)) {
          secrets.add(extracted);
        }
      } catch {
        // ignore
      }
    }
  }

  for (const s of extra) {
    if (s && s.length >= 4) secrets.add(s);
  }

  return [...secrets].filter((s) => s.length >= 4).sort((a, b) => b.length - a.length);
}

function scrubMcpText(text: string, extraSecrets: string[] = []): string {
  let out = text;
  for (const secret of extraSecrets) {
    if (secret.length >= 4) {
      out = out.split(secret).join('[credential redacted]');
    }
  }
  return redactCredentials(out);
}

function scrubUnknown(value: unknown, extraSecrets: string[]): unknown {
  if (typeof value === 'string') {
    return scrubMcpText(value, extraSecrets);
  }
  if (Array.isArray(value)) {
    return value.map((item) => scrubUnknown(item, extraSecrets));
  }
  if (isPlainRecord(value)) {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      out[k] = scrubUnknown(v, extraSecrets);
    }
    return out;
  }
  return value;
}

function matchGlob(pattern: string, value: string): boolean {
  const escaped = pattern
    .replace(/[.+^${}()|[\]\\]/g, '\\$&')
    .replace(/\*/g, '.*')
    .replace(/\?/g, '.');
  return new RegExp(`^${escaped}$`).test(value);
}

function matchesToolFilter(
  toolName: string,
  include?: string[],
  exclude?: string[],
): boolean {
  if (exclude && exclude.length > 0 && exclude.some((p) => matchGlob(p, toolName))) {
    return false;
  }
  if (include && include.length > 0) {
    return include.some((p) => matchGlob(p, toolName));
  }
  return true;
}

function normalizeToolInputSchema(raw?: Record<string, unknown>): JSONSchema7 {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { type: 'object', properties: {}, additionalProperties: false } as JSONSchema7;
  }
  return {
    type: 'object',
    properties: {},
    ...raw,
  } as JSONSchema7;
}

function formatSdkToolName(
  serverName: string,
  toolName: string,
  existing: ToolSet,
): string {
  const sanitize = (s: string) => s.replace(/[^a-zA-Z0-9_-]/g, '_');
  let base = `mcp_${sanitize(serverName)}_${sanitize(toolName)}`;
  if (base.length > 64) {
    const hash = createHash('sha256').update(`${serverName}:${toolName}`).digest('hex').slice(0, 8);
    base = `${base.slice(0, 55)}_${hash}`;
  }
  let candidate = base;
  let counter = 2;
  while (Object.prototype.hasOwnProperty.call(existing, candidate)) {
    const suffix = `_${counter++}`;
    candidate = `${base.slice(0, 64 - suffix.length)}${suffix}`;
  }
  return candidate;
}

interface JsonRpcErrorPayload {
  code?: number;
  message?: string;
  data?: unknown;
}

interface JsonRpcMessage {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: unknown;
  result?: unknown;
  error?: JsonRpcErrorPayload;
}

class JsonRpcMethodNotFoundError extends Error {
  readonly code = -32601;
  constructor(message: string) {
    super(message);
    this.name = 'JsonRpcMethodNotFoundError';
  }
}

interface McpClientSession {
  isAlive(): boolean;
  request(method: string, params?: Record<string, unknown>, signal?: AbortSignal): Promise<unknown>;
  notify(method: string, params?: Record<string, unknown>, signal?: AbortSignal): Promise<void>;
  close(): Promise<void>;
}

interface PendingRpc {
  resolve: (value: unknown) => void;
  reject: (err: Error) => void;
  timer: NodeJS.Timeout;
  cleanupAbort?: () => void;
}

class StdioMcpClient implements McpClientSession {
  private child: ChildProcessWithoutNullStreams | null = null;
  private rxBuf: Buffer = Buffer.alloc(0);
  private stderrTail = '';
  private nextId = 1;
  private pending = new Map<string | number, PendingRpc>();
  private outboundFraming: 'newline' | 'content-length' = 'newline';
  private closed = false;
  private closingPromise: Promise<void> | null = null;
  private exited = false;
  private readonly secrets: string[];

  constructor(
    private readonly server: McpServerConfig,
    private readonly timeoutMs: number,
  ) {
    this.secrets = collectServerSecrets(server);
  }

  isAlive(): boolean {
    return !this.closed && !this.exited && this.child !== null && this.child.exitCode === null;
  }

  async connect(): Promise<void> {
    const command = validateStdioCommand(this.server.command);
    const args = validateStdioArgs(this.server.args) ?? [];

    const childEnv: NodeJS.ProcessEnv = {};
    for (const key of SAFE_BASE_ENV_KEYS) {
      const val = process.env[key];
      if (val !== undefined) childEnv[key] = val;
    }

    const extraSecrets: string[] = [];
    if (this.server.env) {
      for (const [k, rawVal] of Object.entries(this.server.env)) {
        if (DANGEROUS_ENV_KEYS.has(k.toUpperCase())) {
          throw new McpError(400, `Disallowed MCP env variable name: ${k}`);
        }
        const expanded = expandEnvVars(rawVal);
        if (expanded.includes('\0')) {
          throw new McpError(400, `Invalid MCP env value for ${k}`);
        }
        childEnv[k] = expanded;
        if (isSecretShapedEntry(k, expanded) && expanded.length >= 4) {
          extraSecrets.push(expanded);
        }
      }
    }
    this.secrets.splice(0, this.secrets.length, ...collectServerSecrets(this.server, extraSecrets));

    const child = spawn(command, args, {
      shell: false,
      stdio: ['pipe', 'pipe', 'pipe'],
      env: childEnv,
    });
    this.child = child;

    child.stdin.on('error', (err) => {
      if (!this.closed) {
        this.failAllPending(
          new McpError(502, scrubMcpText(`MCP stdio stdin error: ${err.message}`, this.secrets), true),
        );
      }
    });

    child.stderr.on('data', (chunk: Buffer) => {
      const text = chunk.toString('utf8');
      this.stderrTail += text;
      if (Buffer.byteLength(this.stderrTail, 'utf8') > MAX_STDERR_BYTES) {
        this.stderrTail = this.stderrTail.slice(-MAX_STDERR_BYTES);
      }
    });

    child.stdout.on('data', (chunk: Buffer) => {
      this.onStdoutChunk(chunk);
    });

    child.on('error', (err) => {
      this.exited = true;
      this.failAllPending(
        new McpError(502, scrubMcpText(`MCP stdio spawn failed: ${err.message}`, this.secrets), true),
      );
    });

    child.on('exit', (code, signal) => {
      this.exited = true;
      if (!this.closed) {
        const tail = this.stderrTail.trim();
        const detail = tail ? `: ${tail}` : '';
        this.failAllPending(
          new McpError(
            502,
            scrubMcpText(
              `MCP stdio process exited (${code ?? signal ?? 'unknown'})${detail}`,
              this.secrets,
            ),
            true,
          ),
        );
      }
    });
  }

  private writeFrame(payload: Record<string, unknown>): void {
    if (!this.child || !this.isAlive()) {
      throw new McpError(502, 'MCP stdio transport is not connected');
    }
    const json = JSON.stringify(payload);
    if (this.outboundFraming === 'content-length') {
      const byteLen = Buffer.byteLength(json, 'utf8');
      this.child.stdin.write(`Content-Length: ${byteLen}\r\n\r\n${json}`, 'utf8');
    } else {
      this.child.stdin.write(`${json}\n`, 'utf8');
    }
  }

  private onStdoutChunk(chunk: Buffer): void {
    this.rxBuf = this.rxBuf.length === 0 ? chunk : Buffer.concat([this.rxBuf, chunk]);
    if (this.rxBuf.length > MAX_MESSAGE_BYTES + MAX_HEADER_BYTES) {
      this.failAllPending(new McpError(502, 'MCP stdio message exceeded 16 MiB limit'));
      void this.close();
      return;
    }

    try {
      while (this.rxBuf.length > 0) {
        // Strip inter-frame CR/LF only
        let skip = 0;
        while (
          skip < this.rxBuf.length &&
          (this.rxBuf[skip] === 0x0a || this.rxBuf[skip] === 0x0d)
        ) {
          skip++;
        }
        if (skip > 0) {
          this.rxBuf = this.rxBuf.subarray(skip);
        }
        if (this.rxBuf.length === 0) break;

        // Check if first non-CR/LF byte starts a JSON object/array (newline-delimited)
        const firstByte = this.rxBuf[0];
        if (firstByte === 0x7b || firstByte === 0x5b) {
          const nl = this.rxBuf.indexOf(0x0a);
          if (nl < 0) break;
          const line = this.rxBuf.subarray(0, nl).toString('utf8').replace(/\r$/, '').trim();
          this.rxBuf = this.rxBuf.subarray(nl + 1);
          if (!line) continue;
          const parsed = JSON.parse(line) as JsonRpcMessage | JsonRpcMessage[];
          this.handleParsedMessage(parsed);
          continue;
        }

        // Check for LSP Content-Length header framing
        const crlfcrlf = this.rxBuf.indexOf('\r\n\r\n');
        const lflf = this.rxBuf.indexOf('\n\n');
        let headerEnd = -1;
        let sepLen = 0;
        if (crlfcrlf >= 0 && (lflf < 0 || crlfcrlf <= lflf)) {
          headerEnd = crlfcrlf;
          sepLen = 4;
        } else if (lflf >= 0) {
          headerEnd = lflf;
          sepLen = 2;
        }

        if (headerEnd < 0) {
          if (this.rxBuf.length > MAX_HEADER_BYTES) {
            throw new McpError(502, 'MCP stdio framing header exceeded maximum length');
          }
          // Wait for more bytes unless we have a complete single line that is clearly not a header
          const nl = this.rxBuf.indexOf(0x0a);
          if (nl >= 0) {
            const firstLine = this.rxBuf.subarray(0, nl).toString('utf8').replace(/\r$/, '');
            if (!/^(?:content-length|content-type):/i.test(firstLine)) {
              // Discard unexpected non-JSON/non-header line or attempt JSON parse
              this.rxBuf = this.rxBuf.subarray(nl + 1);
              const trimmed = firstLine.trim();
              if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
                this.handleParsedMessage(JSON.parse(trimmed) as JsonRpcMessage);
              }
              continue;
            }
          }
          break;
        }

        if (headerEnd > MAX_HEADER_BYTES) {
          throw new McpError(502, 'MCP stdio framing header exceeded maximum length');
        }

        const headerStr = this.rxBuf.subarray(0, headerEnd).toString('ascii');
        const lenMatch = /^content-length:\s*(\d+)\s*$/im.exec(headerStr);
        if (!lenMatch || !lenMatch[1]) {
          throw new McpError(502, 'MCP stdio Content-Length header missing or invalid');
        }
        const contentLength = Number(lenMatch[1]);
        if (!Number.isSafeInteger(contentLength) || contentLength < 0 || contentLength > MAX_MESSAGE_BYTES) {
          throw new McpError(502, 'MCP stdio Content-Length out of bounds');
        }

        const bodyStart = headerEnd + sepLen;
        if (this.rxBuf.length < bodyStart + contentLength) {
          break;
        }

        const bodyBuf = this.rxBuf.subarray(bodyStart, bodyStart + contentLength);
        this.rxBuf = this.rxBuf.subarray(bodyStart + contentLength);
        this.outboundFraming = 'content-length';
        const parsed = JSON.parse(bodyBuf.toString('utf8')) as JsonRpcMessage | JsonRpcMessage[];
        this.handleParsedMessage(parsed);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.failAllPending(new McpError(502, scrubMcpText(`MCP stdio protocol error: ${msg}`, this.secrets)));
      void this.close();
    }
  }

  private handleParsedMessage(msgOrBatch: JsonRpcMessage | JsonRpcMessage[]): void {
    const messages = Array.isArray(msgOrBatch) ? msgOrBatch : [msgOrBatch];
    for (const msg of messages) {
      if (!msg || typeof msg !== 'object') continue;
      if (msg.id !== undefined && msg.id !== null && typeof msg.method === 'string') {
        // Server-initiated JSON-RPC request
        try {
          if (msg.method === 'ping') {
            this.writeFrame({ jsonrpc: '2.0', id: msg.id, result: {} });
          } else {
            this.writeFrame({
              jsonrpc: '2.0',
              id: msg.id,
              error: { code: -32601, message: `Method not supported: ${msg.method}` },
            });
          }
        } catch {
          // ignore write errors if closing
        }
        continue;
      }

      if (msg.id !== undefined && msg.id !== null) {
        const entry = this.pending.get(msg.id);
        if (!entry) continue;
        this.pending.delete(msg.id);
        clearTimeout(entry.timer);
        entry.cleanupAbort?.();
        if (msg.error) {
          const code = typeof msg.error.code === 'number' ? msg.error.code : -32603;
          const errMsg = scrubMcpText(msg.error.message ?? 'MCP JSON-RPC error', this.secrets);
          if (code === -32601) {
            entry.reject(new JsonRpcMethodNotFoundError(errMsg));
          } else {
            entry.reject(new McpError(502, `MCP error (${code}): ${errMsg}`));
          }
        } else {
          entry.resolve(msg.result);
        }
      }
    }
  }

  private failAllPending(err: Error): void {
    for (const [id, entry] of this.pending) {
      this.pending.delete(id);
      clearTimeout(entry.timer);
      entry.cleanupAbort?.();
      entry.reject(err);
    }
  }

  request(method: string, params?: Record<string, unknown>, signal?: AbortSignal): Promise<unknown> {
    if (!this.isAlive()) {
      return Promise.reject(new McpError(502, 'MCP stdio transport is closed'));
    }
    if (signal?.aborted) {
      return Promise.reject(new McpError(499, 'MCP request aborted'));
    }

    const id = this.nextId++;
    return new Promise((resolvePromise, rejectPromise) => {
      const timer = setTimeout(() => {
        const entry = this.pending.get(id);
        if (!entry) return;
        this.pending.delete(id);
        entry.cleanupAbort?.();
        rejectPromise(
          new McpError(504, `MCP stdio request '${method}' timed out after ${this.timeoutMs}ms`),
        );
      }, this.timeoutMs);
      timer.unref?.();

      const onAbort = () => {
        const entry = this.pending.get(id);
        if (!entry) return;
        this.pending.delete(id);
        clearTimeout(timer);
        rejectPromise(new McpError(499, `MCP stdio request '${method}' aborted`));
      };

      signal?.addEventListener('abort', onAbort, { once: true });

      this.pending.set(id, {
        resolve: resolvePromise,
        reject: rejectPromise,
        timer,
        cleanupAbort: () => signal?.removeEventListener('abort', onAbort),
      });

      try {
        this.writeFrame({
          jsonrpc: '2.0',
          id,
          method,
          ...(params !== undefined ? { params } : {}),
        });
      } catch (err) {
        const entry = this.pending.get(id);
        if (entry) {
          this.pending.delete(id);
          clearTimeout(entry.timer);
          entry.cleanupAbort?.();
        }
        rejectPromise(err instanceof Error ? err : new McpError(502, String(err)));
      }
    });
  }

  async notify(method: string, params?: Record<string, unknown>): Promise<void> {
    this.writeFrame({
      jsonrpc: '2.0',
      method,
      ...(params !== undefined ? { params } : {}),
    });
  }

  close(): Promise<void> {
    if (this.closingPromise) return this.closingPromise;
    this.closed = true;
    this.failAllPending(new McpError(502, 'MCP stdio client closed'));

    const child = this.child;
    if (!child || this.exited || child.exitCode !== null || child.signalCode !== null) {
      this.child = null;
      this.closingPromise = Promise.resolve();
      return this.closingPromise;
    }

    this.closingPromise = new Promise<void>((resolveClose) => {
      let settled = false;
      let termTimer: NodeJS.Timeout | undefined;
      let killTimer: NodeJS.Timeout | undefined;

      const finish = () => {
        if (settled) return;
        settled = true;
        if (termTimer) clearTimeout(termTimer);
        if (killTimer) clearTimeout(killTimer);
        this.child = null;
        resolveClose();
      };

      child.once('exit', finish);

      try {
        child.stdin.end();
      } catch {
        // ignore
      }

      termTimer = setTimeout(() => {
        if (settled || child.exitCode !== null || child.signalCode !== null) {
          finish();
          return;
        }
        try {
          child.kill('SIGTERM');
        } catch {
          finish();
          return;
        }
        killTimer = setTimeout(() => {
          if (settled || child.exitCode !== null || child.signalCode !== null) {
            finish();
            return;
          }
          try {
            child.kill('SIGKILL');
          } catch {
            // ignore
          }
          finish();
        }, 750);
        killTimer.unref?.();
      }, 150);
      termTimer.unref?.();
    });

    return this.closingPromise;
  }
}

class HttpMcpClient implements McpClientSession {
  private endpointUrl = '';
  private baseUrl = '';
  private resolvedHeaders: Record<string, string> = {};
  private sessionId: string | undefined;
  private nextId = 1;
  private closed = false;
  private closingPromise: Promise<void> | null = null;
  private sseAbort: AbortController | null = null;
  private sseReaderDone: Promise<void> | null = null;
  private classicSsePending = new Map<string | number, PendingRpc>();
  private classicSseMode = false;
  private readonly secrets: string[];

  constructor(
    private readonly server: McpServerConfig,
    private readonly timeoutMs: number,
  ) {
    this.secrets = collectServerSecrets(server);
  }

  isAlive(): boolean {
    return !this.closed;
  }

  async connect(): Promise<void> {
    if (!this.server.url) {
      throw new McpError(400, 'HTTP/SSE MCP server requires a url');
    }

    const extraSecrets: string[] = [];
    const expandedUrl = expandEnvVars(this.server.url);
    validateUrlSyntax(expandedUrl, false);
    await assertSafeMcpHttpUrl(expandedUrl);
    this.baseUrl = expandedUrl;
    this.endpointUrl = expandedUrl;

    const headers: Record<string, string> = {};
    if (this.server.headers) {
      for (const [k, rawVal] of Object.entries(this.server.headers)) {
        if (!HEADER_NAME_RE.test(k)) {
          throw new McpError(400, `Invalid HTTP header name: ${k}`);
        }
        const expanded = expandEnvVars(rawVal);
        if (/[\r\n\0]/.test(expanded)) {
          throw new McpError(400, `Invalid HTTP header value for ${k}`);
        }
        headers[k] = expanded;
        if (isSecretShapedEntry(k, expanded) && expanded.length >= 4) {
          extraSecrets.push(expanded);
        }
      }
    }

    const authType = this.server.authType ?? 'none';
    const authHeaderKey = Object.keys(headers).find((k) => k.toLowerCase() === 'authorization');
    if (authType === 'bearer') {
      if (!authHeaderKey || !headers[authHeaderKey]?.trim()) {
        throw new McpError(400, 'Bearer auth MCP server requires an Authorization header');
      }
      const rawAuth = headers[authHeaderKey]!.trim();
      if (!/^(?:Bearer|Basic|Token)\s+/i.test(rawAuth)) {
        headers[authHeaderKey] = `Bearer ${rawAuth}`;
      }
    } else if (authType === 'oauth') {
      if (!authHeaderKey || !headers[authHeaderKey]?.trim()) {
        throw new McpError(
          400,
          'OAuth authentication required: configure an Authorization header or token for this MCP server',
        );
      }
      const rawAuth = headers[authHeaderKey]!.trim();
      if (!/^(?:Bearer|Basic|Token)\s+/i.test(rawAuth)) {
        headers[authHeaderKey] = `Bearer ${rawAuth}`;
      }
    }

    this.resolvedHeaders = headers;
    this.secrets.splice(0, this.secrets.length, ...collectServerSecrets(this.server, extraSecrets));
  }

  private buildHeaders(): Record<string, string> {
    return {
      ...this.resolvedHeaders,
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
      ...(this.sessionId ? { 'Mcp-Session-Id': this.sessionId } : {}),
    };
  }

  private combinedSignal(signal?: AbortSignal): AbortSignal {
    const timeoutSig = AbortSignal.timeout(this.timeoutMs);
    return signal ? AbortSignal.any([signal, timeoutSig]) : timeoutSig;
  }

  private mcpFetch(url: string, init: RequestInit): Promise<Response> {
    if (mcpAllowPrivateUrls()) {
      return fetch(url, init);
    }
    const guarded: RequestInit & { dispatcher: Agent } = { ...init, dispatcher: guardedMcpDispatcher };
    return fetch(url, guarded);
  }

  private async readBoundedText(res: Response, maxBytes: number): Promise<string> {
    const reader = res.body?.getReader();
    if (!reader) return '';
    const decoder = new TextDecoder();
    let total = 0;
    let out = '';
    try {
      for (;;) {
        const part = await reader.read();
        if (part.done) break;
        total += part.value.length;
        if (total > maxBytes) {
          out += decoder.decode(part.value.subarray(0, Math.max(0, part.value.length - (total - maxBytes))), {
            stream: false,
          });
          break;
        }
        out += decoder.decode(part.value, { stream: true });
      }
      out += decoder.decode();
    } finally {
      await reader.cancel().catch(() => {});
    }
    return out;
  }

  private async openClassicSseEndpoint(signal?: AbortSignal): Promise<void> {
    const controller = new AbortController();
    this.sseAbort = controller;
    const connectSignal = this.combinedSignal(signal);

    const res = await this.mcpFetch(this.baseUrl, {
      method: 'GET',
      headers: {
        ...this.resolvedHeaders,
        Accept: 'text/event-stream',
      },
      redirect: 'error',
      signal: AbortSignal.any([controller.signal, connectSignal]),
    });

    if (!res.ok) {
      await res.body?.cancel().catch(() => {});
      throw new McpError(
        res.status,
        scrubMcpText(`MCP SSE GET failed (${res.status})`, this.secrets),
      );
    }

    const contentType = res.headers.get('content-type')?.toLowerCase() ?? '';
    if (!contentType.includes('text/event-stream') || !res.body) {
      await res.body?.cancel().catch(() => {});
      throw new McpError(502, 'MCP SSE endpoint did not return text/event-stream');
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder();

    let resolvedEndpoint = false;
    let resolveEndpoint!: (url: string) => void;
    let rejectEndpoint!: (err: Error) => void;
    const endpointPromise = new Promise<string>((resFn, rejFn) => {
      resolveEndpoint = resFn;
      rejectEndpoint = rejFn;
    });

    const timer = setTimeout(() => {
      if (!resolvedEndpoint) {
        rejectEndpoint(new McpError(504, `MCP SSE endpoint discovery timed out after ${this.timeoutMs}ms`));
      }
    }, this.timeoutMs);
    timer.unref?.();

    const onAbort = () => {
      if (!resolvedEndpoint) {
        rejectEndpoint(new McpError(499, 'MCP SSE endpoint discovery aborted'));
      }
    };
    connectSignal.addEventListener('abort', onAbort, { once: true });

    const parser = createParser({
      maxBufferSize: MAX_MESSAGE_BYTES,
      onError: (parseErr) => {
        const err = new McpError(502, scrubMcpText(`Invalid SSE stream: ${parseErr.message}`, this.secrets));
        if (!resolvedEndpoint) rejectEndpoint(err);
        this.failClassicPending(err);
      },
      onEvent: (event: EventSourceMessage) => {
        if (event.event === 'endpoint') {
          try {
            const base = new URL(this.baseUrl);
            const target = new URL(event.data.trim(), base);
            if (target.origin !== base.origin) {
              throw new McpError(400, 'MCP SSE endpoint origin mismatch');
            }
            validateUrlSyntax(target.toString(), false);
            resolvedEndpoint = true;
            resolveEndpoint(target.toString());
          } catch (err) {
            rejectEndpoint(err instanceof Error ? err : new McpError(400, 'Invalid MCP SSE endpoint'));
          }
          return;
        }

        if (event.event === 'message' || event.event === undefined) {
          const data = event.data.trim();
          if (!data || data === '[DONE]') return;
          try {
            const parsed = JSON.parse(data) as JsonRpcMessage | JsonRpcMessage[];
            const list = Array.isArray(parsed) ? parsed : [parsed];
            for (const msg of list) {
              if (msg && msg.id !== undefined && msg.id !== null) {
                const pending = this.classicSsePending.get(msg.id);
                if (!pending) continue;
                this.classicSsePending.delete(msg.id);
                clearTimeout(pending.timer);
                pending.cleanupAbort?.();
                if (msg.error) {
                  const code = typeof msg.error.code === 'number' ? msg.error.code : -32603;
                  const errMsg = scrubMcpText(msg.error.message ?? 'MCP JSON-RPC error', this.secrets);
                  if (code === -32601) {
                    pending.reject(new JsonRpcMethodNotFoundError(errMsg));
                  } else {
                    pending.reject(new McpError(502, `MCP error (${code}): ${errMsg}`));
                  }
                } else {
                  pending.resolve(msg.result);
                }
              }
            }
          } catch {
            // ignore non-JSON SSE keepalives
          }
        }
      },
    });

    this.sseReaderDone = (async () => {
      try {
        for (;;) {
          if (controller.signal.aborted) break;
          const part = await reader.read();
          if (part.done) break;
          parser.feed(decoder.decode(part.value, { stream: true }));
        }
        parser.feed(decoder.decode());
      } catch (err) {
        if (!this.closed && !controller.signal.aborted) {
          const mcpErr = new McpError(
            502,
            scrubMcpText(
              `MCP SSE stream closed: ${err instanceof Error ? err.message : String(err)}`,
              this.secrets,
            ),
          );
          if (!resolvedEndpoint) rejectEndpoint(mcpErr);
          this.failClassicPending(mcpErr);
        }
      } finally {
        await reader.cancel().catch(() => {});
        if (!resolvedEndpoint) {
          rejectEndpoint(new McpError(502, 'MCP SSE stream ended before endpoint event'));
        }
        if (!this.closed) {
          this.failClassicPending(new McpError(502, 'MCP SSE stream closed'));
        }
      }
    })();

    try {
      this.endpointUrl = await endpointPromise;
      this.classicSseMode = true;
    } finally {
      clearTimeout(timer);
      connectSignal.removeEventListener('abort', onAbort);
    }
  }

  private failClassicPending(err: Error): void {
    for (const [id, entry] of this.classicSsePending) {
      this.classicSsePending.delete(id);
      clearTimeout(entry.timer);
      entry.cleanupAbort?.();
      entry.reject(err);
    }
  }

  private async readPostSseResponse(
    res: Response,
    expectedId: string | number,
    signal: AbortSignal,
  ): Promise<unknown> {
    const reader = res.body?.getReader();
    if (!reader) {
      throw new McpError(502, 'MCP SSE response had empty body');
    }
    const decoder = new TextDecoder();
    let bytes = 0;
    let settled = false;
    let resultValue: unknown;
    let errorValue: Error | undefined;

    const parser = createParser({
      maxBufferSize: MAX_MESSAGE_BYTES,
      onError: (parseErr) => {
        errorValue = new McpError(502, scrubMcpText(`Invalid SSE stream: ${parseErr.message}`, this.secrets));
        settled = true;
      },
      onEvent: (event: EventSourceMessage) => {
        if (settled) return;
        if (event.event && event.event !== 'message') return;
        const raw = event.data.trim();
        if (!raw || raw === '[DONE]') return;
        let parsed: JsonRpcMessage | JsonRpcMessage[];
        try {
          parsed = JSON.parse(raw) as JsonRpcMessage | JsonRpcMessage[];
        } catch {
          return;
        }
        const messages = Array.isArray(parsed) ? parsed : [parsed];
        for (const msg of messages) {
          if (msg && msg.id === expectedId) {
            settled = true;
            if (msg.error) {
              const code = typeof msg.error.code === 'number' ? msg.error.code : -32603;
              const errMsg = scrubMcpText(msg.error.message ?? 'MCP JSON-RPC error', this.secrets);
              errorValue =
                code === -32601
                  ? new JsonRpcMethodNotFoundError(errMsg)
                  : new McpError(502, `MCP error (${code}): ${errMsg}`);
            } else {
              resultValue = msg.result;
            }
            return;
          }
        }
      },
    });

    const onAbort = () => {
      void reader.cancel().catch(() => {});
    };
    signal.addEventListener('abort', onAbort, { once: true });

    try {
      while (!settled) {
        signal.throwIfAborted();
        const part = await reader.read();
        if (part.done) break;
        bytes += part.value.length;
        if (bytes > MAX_MESSAGE_BYTES) {
          throw new McpError(502, 'MCP SSE response exceeded 16 MiB limit');
        }
        parser.feed(decoder.decode(part.value, { stream: true }));
      }
      if (!settled) {
        parser.feed(decoder.decode());
      }
    } finally {
      signal.removeEventListener('abort', onAbort);
      await reader.cancel().catch(() => {});
    }

    if (errorValue) throw errorValue;
    if (!settled) {
      throw new McpError(502, 'MCP SSE stream ended without matching JSON-RPC response');
    }
    return resultValue;
  }

  async request(
    method: string,
    params?: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<unknown> {
    if (this.closed) {
      throw new McpError(502, 'MCP HTTP client is closed');
    }
    const id = this.nextId++;
    const payload = {
      jsonrpc: '2.0',
      id,
      method,
      ...(params !== undefined ? { params } : {}),
    };

    if (this.classicSseMode) {
      return this.requestViaClassicSse(id, payload, method, signal);
    }

    const sig = this.combinedSignal(signal);
    let res: Response;
    try {
      res = await this.mcpFetch(this.endpointUrl, {
        method: 'POST',
        headers: this.buildHeaders(),
        body: JSON.stringify(payload),
        redirect: 'error',
        signal: sig,
      });
    } catch (err) {
      if (sig.aborted) {
        throw new McpError(504, `MCP HTTP request '${method}' timed out or aborted`);
      }
      throw new McpError(
        502,
        scrubMcpText(
          `MCP HTTP request failed: ${err instanceof Error ? err.message : String(err)}`,
          this.secrets,
        ),
        true,
      );
    }

    const nextSessionId = res.headers.get('mcp-session-id');
    if (nextSessionId) {
      this.sessionId = nextSessionId;
    }

    // Classic SSE fallback on initial initialize POST returning 404/405 for transport: 'sse'
    if (
      this.server.transport === 'sse' &&
      method === 'initialize' &&
      (res.status === 404 || res.status === 405)
    ) {
      await res.body?.cancel().catch(() => {});
      await this.openClassicSseEndpoint(signal);
      return this.requestViaClassicSse(id, payload, method, signal);
    }

    if (!res.ok) {
      // Never surface a raw upstream body: it can disclose internal data to dashboard callers.
      await res.body?.cancel().catch(() => {});
      throw new McpError(
        res.status >= 400 ? res.status : 502,
        scrubMcpText(`MCP HTTP ${res.status} error`, this.secrets),
        true,
      );
    }

    const contentType = res.headers.get('content-type')?.toLowerCase() ?? '';
    if (contentType.includes('text/event-stream')) {
      return this.readPostSseResponse(res, id, sig);
    }

    const bodyText = await this.readBoundedText(res, MAX_MESSAGE_BYTES);
    if (!bodyText.trim()) {
      throw new McpError(502, 'MCP HTTP server returned empty JSON-RPC response');
    }

    let parsed: JsonRpcMessage | JsonRpcMessage[];
    try {
      parsed = JSON.parse(bodyText) as JsonRpcMessage | JsonRpcMessage[];
    } catch {
      throw new McpError(502, 'MCP HTTP server returned invalid JSON');
    }

    const messages = Array.isArray(parsed) ? parsed : [parsed];
    const match = messages.find((m) => m && m.id === id) ?? messages[0];
    if (!match) {
      throw new McpError(502, 'MCP HTTP server returned empty JSON-RPC batch');
    }
    if (match.error) {
      const code = typeof match.error.code === 'number' ? match.error.code : -32603;
      const errMsg = scrubMcpText(match.error.message ?? 'MCP JSON-RPC error', this.secrets);
      if (code === -32601) {
        throw new JsonRpcMethodNotFoundError(errMsg);
      }
      throw new McpError(502, `MCP error (${code}): ${errMsg}`);
    }
    return match.result;
  }

  private async requestViaClassicSse(
    id: number,
    payload: Record<string, unknown>,
    method: string,
    signal?: AbortSignal,
  ): Promise<unknown> {
    if (this.closed) {
      throw new McpError(502, 'MCP SSE client closed');
    }

    const responsePromise = new Promise<unknown>((resolvePromise, rejectPromise) => {
      const timer = setTimeout(() => {
        const entry = this.classicSsePending.get(id);
        if (!entry) return;
        this.classicSsePending.delete(id);
        entry.cleanupAbort?.();
        rejectPromise(
          new McpError(504, `MCP SSE request '${method}' timed out after ${this.timeoutMs}ms`),
        );
      }, this.timeoutMs);
      timer.unref?.();

      const onAbort = () => {
        const entry = this.classicSsePending.get(id);
        if (!entry) return;
        this.classicSsePending.delete(id);
        clearTimeout(timer);
        rejectPromise(new McpError(499, `MCP SSE request '${method}' aborted`));
      };
      signal?.addEventListener('abort', onAbort, { once: true });

      this.classicSsePending.set(id, {
        resolve: resolvePromise,
        reject: rejectPromise,
        timer,
        cleanupAbort: () => signal?.removeEventListener('abort', onAbort),
      });
    });

    const sig = this.combinedSignal(signal);
    try {
      const res = await this.mcpFetch(this.endpointUrl, {
        method: 'POST',
        headers: this.buildHeaders(),
        body: JSON.stringify(payload),
        redirect: 'error',
        signal: sig,
      });
      const nextSessionId = res.headers.get('mcp-session-id');
      if (nextSessionId) this.sessionId = nextSessionId;
      if (!res.ok) {
        await res.body?.cancel().catch(() => {});
        throw new McpError(
          res.status >= 400 ? res.status : 502,
          scrubMcpText(`MCP SSE POST failed (${res.status})`, this.secrets),
          true,
        );
      }
      await res.body?.cancel().catch(() => {});
    } catch (err) {
      const entry = this.classicSsePending.get(id);
      if (entry) {
        this.classicSsePending.delete(id);
        clearTimeout(entry.timer);
        entry.cleanupAbort?.();
      }
      throw err instanceof Error
        ? err
        : new McpError(502, scrubMcpText(String(err), this.secrets));
    }

    return responsePromise;
  }

  async notify(
    method: string,
    params?: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<void> {
    if (this.closed) return;
    const sig = this.combinedSignal(signal);
    const res = await this.mcpFetch(this.endpointUrl, {
      method: 'POST',
      headers: this.buildHeaders(),
      body: JSON.stringify({
        jsonrpc: '2.0',
        method,
        ...(params !== undefined ? { params } : {}),
      }),
      redirect: 'error',
      signal: sig,
    });
    const nextSessionId = res.headers.get('mcp-session-id');
    if (nextSessionId) this.sessionId = nextSessionId;
    if (!res.ok) {
      await res.body?.cancel().catch(() => {});
      throw new McpError(
        res.status >= 400 ? res.status : 502,
        scrubMcpText(`MCP HTTP notification failed (${res.status})`, this.secrets),
        true,
      );
    }
    await res.body?.cancel().catch(() => {});
  }

  close(): Promise<void> {
    if (this.closingPromise) return this.closingPromise;
    this.closed = true;
    this.failClassicPending(new McpError(502, 'MCP HTTP client closed'));
    this.sseAbort?.abort();

    this.closingPromise = (async () => {
      if (this.sseReaderDone) {
        await this.sseReaderDone.catch(() => {});
      }
      if (this.sessionId && this.endpointUrl) {
        try {
          const res = await this.mcpFetch(this.endpointUrl, {
            method: 'DELETE',
            headers: {
              ...this.resolvedHeaders,
              'Mcp-Session-Id': this.sessionId,
            },
            redirect: 'error',
            signal: AbortSignal.timeout(1000),
          });
          await res.body?.cancel().catch(() => {});
        } catch {
          // best-effort session cleanup
        }
      }
    })();

    return this.closingPromise;
  }
}

interface StoredFileShape {
  version: number;
  servers: Record<string, McpServerConfig>;
}

export class McpManager {
  private readonly explicitDataDir?: string;
  readonly timeoutMs: number;
  private readonly clients = new Map<string, McpClientSession>();
  private readonly closingPromises = new Set<Promise<void>>();

  constructor(options: McpManagerOptions = {}) {
    this.explicitDataDir = options.dataDir ? resolve(options.dataDir) : undefined;
    const rawTimeout = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    if (!Number.isFinite(rawTimeout) || rawTimeout <= 0) {
      throw new McpError(400, 'MCP timeoutMs must be a positive finite number');
    }
    this.timeoutMs = rawTimeout;
  }

  private get dataDir(): string {
    return this.explicitDataDir ?? config.dataDir;
  }

  private get filePath(): string {
    return join(this.dataDir, 'mcp-servers.json');
  }

  private validateStoredEntry(name: string, raw: unknown): McpServerConfig | null {
    if (!isPlainRecord(raw)) return null;
    try {
      const validName = validateServerName(raw.name ?? name);
      if (validName !== name) return null;
      const transport = validateTransport(raw.transport);
      const enabled = typeof raw.enabled === 'boolean' ? raw.enabled : true;
      const createdAt = typeof raw.createdAt === 'string' ? raw.createdAt : new Date(0).toISOString();
      const updatedAt = typeof raw.updatedAt === 'string' ? raw.updatedAt : createdAt;

      if (transport === 'stdio') {
        const command = validateStdioCommand(raw.command);
        const args = validateStdioArgs(raw.args);
        const env = validateEnvMap(raw.env);
        const toolInclude = validateToolPatterns(raw.toolInclude, 'toolInclude');
        const toolExclude = validateToolPatterns(raw.toolExclude, 'toolExclude');
        return {
          name: validName,
          transport,
          enabled,
          command,
          ...(args !== undefined ? { args } : {}),
          ...(env !== undefined ? { env } : {}),
          ...(toolInclude !== undefined ? { toolInclude } : {}),
          ...(toolExclude !== undefined ? { toolExclude } : {}),
          createdAt,
          updatedAt,
        };
      }

      const url = validateHttpUrlTemplate(raw.url);
      const authType = validateAuthType(raw.authType);
      const headers = validateHeadersMap(raw.headers);
      const toolInclude = validateToolPatterns(raw.toolInclude, 'toolInclude');
      const toolExclude = validateToolPatterns(raw.toolExclude, 'toolExclude');
      return {
        name: validName,
        transport,
        enabled,
        url,
        authType,
        ...(headers !== undefined ? { headers } : {}),
        ...(toolInclude !== undefined ? { toolInclude } : {}),
        ...(toolExclude !== undefined ? { toolExclude } : {}),
        createdAt,
        updatedAt,
      };
    } catch {
      return null;
    }
  }

  private readStore(forMutation: boolean): Record<string, McpServerConfig> {
    if (!existsSync(this.filePath)) {
      return {};
    }
    const stat = lstatSync(this.filePath);
    if (stat.isSymbolicLink() || !stat.isFile()) {
      throw new McpError(500, 'Unsafe MCP config store file');
    }

    let raw = '';
    try {
      raw = readFileSync(this.filePath, 'utf8');
    } catch (err) {
      logger.warn({ event: 'mcp_store_unreadable', err: errorType(err) }, 'Failed to read MCP config store');
      if (forMutation) {
        throw new McpError(500, 'MCP config store is unreadable');
      }
      return {};
    }

    if (raw.trim() === '') {
      logger.warn({ event: 'mcp_store_empty' }, 'MCP config store is empty');
      return {};
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch (err) {
      logger.warn({ event: 'mcp_store_corrupt', err: errorType(err) }, 'MCP config store contains corrupt JSON');
      if (forMutation) {
        const backupPath = `${this.filePath}.corrupt-${Date.now()}`;
        renameSync(this.filePath, backupPath);
        return {};
      }
      return {};
    }

    if (!isPlainRecord(parsed)) {
      logger.warn({ event: 'mcp_store_invalid_shape' }, 'MCP config store has invalid root shape');
      if (forMutation) {
        const backupPath = `${this.filePath}.corrupt-${Date.now()}`;
        renameSync(this.filePath, backupPath);
        return {};
      }
      return {};
    }

    const rawServers = isPlainRecord(parsed.servers) ? parsed.servers : parsed;
    const out: Record<string, McpServerConfig> = {};
    for (const [k, v] of Object.entries(rawServers)) {
      if (k === 'version' && typeof v === 'number') continue;
      const valid = this.validateStoredEntry(k, v);
      if (valid) {
        out[k] = valid;
      } else {
        logger.warn({ event: 'mcp_store_invalid_entry', server: k }, 'Skipping invalid MCP server entry');
      }
    }
    return out;
  }

  private writeStore(servers: Record<string, McpServerConfig>): void {
    mkdirSync(this.dataDir, { recursive: true, mode: 0o700 });
    if (existsSync(this.filePath)) {
      const stat = lstatSync(this.filePath);
      if (stat.isSymbolicLink() || !stat.isFile()) {
        throw new McpError(500, 'Unsafe MCP config store target');
      }
    }

    const payload: StoredFileShape = {
      version: 1,
      servers,
    };
    const serialized = `${JSON.stringify(payload, null, 2)}\n`;
    const tmpPath = `${this.filePath}.${process.pid}.${randomUUID()}.tmp`;
    let fd: number | undefined;
    try {
      fd = openSync(
        tmpPath,
        constants.O_WRONLY | constants.O_CREAT | constants.O_TRUNC | constants.O_NOFOLLOW,
        0o600,
      );
      fchmodSync(fd, 0o600);
      writeFileSync(fd, serialized, 'utf8');
      fsyncSync(fd);
      closeSync(fd);
      fd = undefined;
      renameSync(tmpPath, this.filePath);
      try {
        const dirFd = openSync(this.dataDir, constants.O_RDONLY);
        try {
          fsyncSync(dirFd);
        } finally {
          closeSync(dirFd);
        }
      } catch {
        // directory fsync may be unsupported on some filesystems
      }
    } catch (err) {
      if (fd !== undefined) {
        try {
          closeSync(fd);
        } catch {
          // ignore
        }
      }
      try {
        rmSync(tmpPath, { force: true });
      } catch {
        // ignore
      }
      throw err;
    }
  }

  private invalidateClient(name: string): void {
    const existing = this.clients.get(name);
    if (!existing) return;
    this.clients.delete(name);
    const p = existing.close().catch(() => {}).finally(() => {
      this.closingPromises.delete(p);
    });
    this.closingPromises.add(p);
  }

  list(): McpServerView[] {
    const store = this.readStore(false);
    return Object.values(store)
      .sort((a, b) => a.name.localeCompare(b.name))
      .map(maskServerConfig);
  }

  get(name: string): McpServerView {
    const validName = validateServerName(name);
    const store = this.readStore(false);
    const entry = store[validName];
    if (!entry) {
      throw new McpError(404, `MCP server '${validName}' not found`);
    }
    return maskServerConfig(entry);
  }

  add(input: McpServerInput): McpServerView {
    const name = validateServerName(input?.name);
    const transport = validateTransport(input?.transport);
    const enabled = input.enabled === undefined ? true : Boolean(input.enabled);
    if (input.enabled !== undefined && typeof input.enabled !== 'boolean') {
      throw new McpError(400, 'MCP enabled must be a boolean');
    }

    const toolInclude = validateToolPatterns(input.toolInclude, 'toolInclude');
    const toolExclude = validateToolPatterns(input.toolExclude, 'toolExclude');
    const now = new Date().toISOString();

    let server: McpServerConfig;
    if (transport === 'stdio') {
      const command = validateStdioCommand(input.command);
      const args = validateStdioArgs(input.args);
      const env = validateEnvMap(input.env);
      server = {
        name,
        transport,
        enabled,
        command,
        ...(args !== undefined ? { args } : {}),
        ...(env !== undefined ? { env } : {}),
        ...(toolInclude !== undefined ? { toolInclude } : {}),
        ...(toolExclude !== undefined ? { toolExclude } : {}),
        createdAt: now,
        updatedAt: now,
      };
    } else {
      const url = validateHttpUrlTemplate(input.url);
      const authType = validateAuthType(input.authType);
      const headers = validateHeadersMap(input.headers);
      server = {
        name,
        transport,
        enabled,
        url,
        authType,
        ...(headers !== undefined ? { headers } : {}),
        ...(toolInclude !== undefined ? { toolInclude } : {}),
        ...(toolExclude !== undefined ? { toolExclude } : {}),
        createdAt: now,
        updatedAt: now,
      };
    }

    const store = this.readStore(true);
    if (store[name]) {
      throw new McpError(409, `MCP server '${name}' already exists`);
    }
    store[name] = server;
    this.writeStore(store);
    return maskServerConfig(server);
  }

  update(name: string, patch: McpServerPatch): McpServerView {
    const validName = validateServerName(name);
    if (!isPlainRecord(patch)) {
      throw new McpError(400, 'MCP update patch must be an object');
    }
    const store = this.readStore(true);
    const existing = store[validName];
    if (!existing) {
      throw new McpError(404, `MCP server '${validName}' not found`);
    }

    const transport =
      patch.transport !== undefined ? validateTransport(patch.transport) : existing.transport;

    let enabled = existing.enabled;
    if (patch.enabled !== undefined) {
      if (typeof patch.enabled !== 'boolean') {
        throw new McpError(400, 'MCP enabled must be a boolean');
      }
      enabled = patch.enabled;
    }

    const toolInclude =
      patch.toolInclude !== undefined
        ? validateToolPatterns(patch.toolInclude, 'toolInclude')
        : existing.toolInclude;
    const toolExclude =
      patch.toolExclude !== undefined
        ? validateToolPatterns(patch.toolExclude, 'toolExclude')
        : existing.toolExclude;

    const now = new Date().toISOString();
    let updated: McpServerConfig;
    if (transport === 'stdio') {
      const command = validateStdioCommand(
        patch.command !== undefined ? patch.command : existing.command,
      );
      const args =
        patch.args !== undefined ? validateStdioArgs(patch.args) : existing.args;
      const env =
        patch.env !== undefined ? validateEnvMap(patch.env) : existing.env;
      updated = {
        name: validName,
        transport,
        enabled,
        command,
        ...(args !== undefined ? { args } : {}),
        ...(env !== undefined ? { env } : {}),
        ...(toolInclude !== undefined ? { toolInclude } : {}),
        ...(toolExclude !== undefined ? { toolExclude } : {}),
        createdAt: existing.createdAt,
        updatedAt: now,
      };
    } else {
      const url = validateHttpUrlTemplate(
        patch.url !== undefined ? patch.url : existing.url,
      );
      const authType =
        patch.authType !== undefined
          ? validateAuthType(patch.authType)
          : existing.authType ?? 'none';
      const headers =
        patch.headers !== undefined ? validateHeadersMap(patch.headers) : existing.headers;
      updated = {
        name: validName,
        transport,
        enabled,
        url,
        authType,
        ...(headers !== undefined ? { headers } : {}),
        ...(toolInclude !== undefined ? { toolInclude } : {}),
        ...(toolExclude !== undefined ? { toolExclude } : {}),
        createdAt: existing.createdAt,
        updatedAt: now,
      };
    }

    store[validName] = updated;
    this.writeStore(store);
    this.invalidateClient(validName);
    return maskServerConfig(updated);
  }

  setEnabled(name: string, enabled: boolean): McpServerView {
    if (typeof enabled !== 'boolean') {
      throw new McpError(400, 'MCP enabled must be a boolean');
    }
    return this.update(name, { enabled });
  }

  remove(name: string): void {
    const validName = validateServerName(name);
    const store = this.readStore(true);
    if (!store[validName]) {
      throw new McpError(404, `MCP server '${validName}' not found`);
    }
    delete store[validName];
    this.writeStore(store);
    this.invalidateClient(validName);
  }

  private async openAndInitialize(server: McpServerConfig): Promise<McpClientSession> {
    const client: McpClientSession =
      server.transport === 'stdio'
        ? new StdioMcpClient(server, this.timeoutMs)
        : new HttpMcpClient(server, this.timeoutMs);

    try {
      if (client instanceof StdioMcpClient || client instanceof HttpMcpClient) {
        await client.connect();
      }
      await client.request('initialize', {
        protocolVersion: MCP_PROTOCOL_VERSION,
        capabilities: {},
        clientInfo: { name: 'mochi', version: '1.0.0' },
      });
      await client.notify('notifications/initialized', {});
      return client;
    } catch (err) {
      await client.close().catch(() => {});
      throw err;
    }
  }

  private async getOrConnectClient(server: McpServerConfig): Promise<McpClientSession> {
    const existing = this.clients.get(server.name);
    if (existing && existing.isAlive()) {
      return existing;
    }
    if (existing) {
      this.clients.delete(server.name);
      await existing.close().catch(() => {});
    }
    const created = await this.openAndInitialize(server);
    this.clients.set(server.name, created);
    return created;
  }

  private async fetchPaginated<T>(
    client: McpClientSession,
    method: string,
    field: string,
    tolerateUnsupported: boolean,
  ): Promise<T[]> {
    const collected: T[] = [];
    let cursor: string | undefined;
    let pages = 0;

    do {
      let raw: unknown;
      try {
        raw = await client.request(method, cursor ? { cursor } : {});
      } catch (err) {
        if (tolerateUnsupported && err instanceof JsonRpcMethodNotFoundError) {
          return [];
        }
        throw err;
      }

      if (isPlainRecord(raw) && Array.isArray(raw[field])) {
        collected.push(...(raw[field] as T[]));
      }
      cursor =
        isPlainRecord(raw) && typeof raw.nextCursor === 'string' && raw.nextCursor.length > 0
          ? raw.nextCursor
          : undefined;
      pages++;
    } while (cursor && pages < 100);

    return collected;
  }

  async testConnection(name: string): Promise<McpTestResult> {
    const validName = validateServerName(name);
    const store = this.readStore(false);
    const server = store[validName];
    if (!server) {
      throw new McpError(404, `MCP server '${validName}' not found`);
    }

    const secrets = collectServerSecrets(server);
    let client: McpClientSession | undefined;
    try {
      client = await this.openAndInitialize(server);
      const rawTools = await this.fetchPaginated<Record<string, unknown>>(
        client,
        'tools/list',
        'tools',
        true,
      );
      const rawPrompts = await this.fetchPaginated<Record<string, unknown>>(
        client,
        'prompts/list',
        'prompts',
        true,
      );
      const rawResources = await this.fetchPaginated<Record<string, unknown>>(
        client,
        'resources/list',
        'resources',
        true,
      );

      const tools: McpToolInfo[] = rawTools
        .filter((t) => typeof t?.name === 'string')
        .map((t) => ({
          name: String(t.name),
          ...(typeof t.description === 'string'
            ? { description: scrubMcpText(t.description, secrets) }
            : {}),
          ...(isPlainRecord(t.inputSchema) ? { inputSchema: t.inputSchema } : {}),
        }));

      const prompts: McpPromptInfo[] = rawPrompts
        .filter((p) => typeof p?.name === 'string')
        .map((p) => ({
          name: String(p.name),
          ...(typeof p.description === 'string'
            ? { description: scrubMcpText(p.description, secrets) }
            : {}),
          ...(Array.isArray(p.arguments)
            ? {
                arguments: p.arguments
                  .filter((a): a is Record<string, unknown> => isPlainRecord(a) && typeof a.name === 'string')
                  .map((a) => ({
                    name: String(a.name),
                    ...(typeof a.description === 'string' ? { description: a.description } : {}),
                    ...(typeof a.required === 'boolean' ? { required: a.required } : {}),
                  })),
              }
            : {}),
        }));

      const resources: McpResourceInfo[] = rawResources
        .filter((r) => typeof r?.uri === 'string')
        .map((r) => ({
          uri: String(r.uri),
          name: typeof r.name === 'string' ? r.name : String(r.uri),
          ...(typeof r.description === 'string'
            ? { description: scrubMcpText(r.description, secrets) }
            : {}),
          ...(typeof r.mimeType === 'string' ? { mimeType: r.mimeType } : {}),
        }));

      return { ok: true, tools, prompts, resources };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return {
        ok: false,
        tools: [],
        prompts: [],
        resources: [],
        error: err instanceof McpError ? err.message : scrubMcpText(msg, secrets),
      };
    } finally {
      if (client) {
        await client.close().catch(() => {});
      }
    }
  }

  async getActiveTools(profile?: McpProfileFilter): Promise<ToolSet> {
    const store = this.readStore(false);
    const allowSet =
      profile?.mcpServers !== undefined ? new Set(profile.mcpServers) : undefined;

    const tools: ToolSet = {};

    for (const server of Object.values(store)) {
      if (!server.enabled) continue;
      if (allowSet && !allowSet.has(server.name)) continue;

      const secrets = collectServerSecrets(server);
      let remoteTools: Record<string, unknown>[];
      try {
        const client = await this.getOrConnectClient(server);
        remoteTools = await this.fetchPaginated<Record<string, unknown>>(
          client,
          'tools/list',
          'tools',
          true,
        );
      } catch (err) {
        this.invalidateClient(server.name);
        logger.warn(
          {
            event: 'mcp_server_tools_failed',
            server: server.name,
            err: errorType(err),
            detail: err instanceof McpError
              ? err.message
              : scrubMcpText(err instanceof Error ? err.message : String(err), secrets),
          },
          'Skipping unavailable MCP server',
        );
        continue;
      }

      for (const rawTool of remoteTools) {
        if (typeof rawTool?.name !== 'string' || rawTool.name.length === 0) continue;
        const remoteName = rawTool.name;
        if (!matchesToolFilter(remoteName, server.toolInclude, server.toolExclude)) {
          continue;
        }

        const sdkToolName = formatSdkToolName(server.name, remoteName, tools);
        const description =
          typeof rawTool.description === 'string' && rawTool.description.trim()
            ? `[MCP ${server.name}] ${scrubMcpText(rawTool.description, secrets)}`
            : `MCP tool ${remoteName} from server ${server.name}`;
        const schema = jsonSchema<Record<string, unknown>>(
          normalizeToolInputSchema(
            isPlainRecord(rawTool.inputSchema) ? rawTool.inputSchema : undefined,
          ),
        );

        tools[sdkToolName] = tool({
          description,
          inputSchema: schema,
          execute: async (
            input: Record<string, unknown>,
            options: ToolExecutionOptions<Record<string, unknown>>,
          ) => {
            options.abortSignal?.throwIfAborted();
            const args = isPlainRecord(input) ? input : {};
            const liveStore = this.readStore(false);
            const liveServer = liveStore[server.name];
            if (!liveServer || !liveServer.enabled) {
              throw new McpError(404, `MCP server '${server.name}' is no longer enabled`);
            }
            const liveSecrets = collectServerSecrets(liveServer);
            try {
              const liveClient = await this.getOrConnectClient(liveServer);
              const rawResult = await liveClient.request(
                'tools/call',
                { name: remoteName, arguments: args },
                options.abortSignal,
              );
              const scrubbed = scrubUnknown(rawResult, liveSecrets);
              if (isPlainRecord(scrubbed)) {
                const content = Array.isArray(scrubbed.content) ? scrubbed.content : [];
                const text = content
                  .filter(
                    (part): part is Record<string, unknown> =>
                      isPlainRecord(part) && typeof part.text === 'string',
                  )
                  .map((part) => String(part.text))
                  .join('\n');
                return {
                  content,
                  text,
                  isError: Boolean(scrubbed.isError),
                  ...(scrubbed.structuredContent !== undefined
                    ? { structuredContent: scrubbed.structuredContent }
                    : {}),
                };
              }
              return { content: [], text: scrubMcpText(String(scrubbed ?? ''), liveSecrets), isError: false };
            } catch (err) {
              if (options.abortSignal?.aborted) {
                throw err;
              }
              if (err instanceof McpError) {
                throw err;
              }
              const msg = err instanceof Error ? err.message : String(err);
              throw new McpError(502, scrubMcpText(msg, liveSecrets), true);
            }
          },
        });
      }
    }

    return tools;
  }

  async shutdown(): Promise<void> {
    const active = [...this.clients.values()];
    this.clients.clear();
    const pendingCloses = [...this.closingPromises];
    await Promise.allSettled([
      ...active.map((c) => c.close()),
      ...pendingCloses,
    ]);
  }
}

export const mcpManager = new McpManager();
export const mcp = mcpManager;
