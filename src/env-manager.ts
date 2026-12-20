import {
  accessSync,
  appendFileSync,
  chmodSync,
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
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { randomBytes } from 'node:crypto';
import { dirname, join, resolve } from 'node:path';
import { parse as parseDotenv } from 'dotenv';
import { config } from './config.js';
import { endpoint } from './config.js';
import { redactCredentials } from './credentials.js';
import { logger } from './logger.js';
import { validateBuilder, type GenerationPart } from './generation-config.js';
import { transcriptionApiStyle } from './chat-transcription.js';
import {
  providerFetch,
  providerNames,
  providerUrl,
  validateProvider,
  type ProviderPart,
} from './provider-settings.js';

export type EnvHttpStatus = 400 | 404 | 429;

export type EnvErrorCode =
  | 'ENV_INVALID_KEY'
  | 'ENV_DENYLISTED_KEY'
  | 'ENV_REDACTED_VALUE'
  | 'ENV_INVALID_VALUE'
  | 'ENV_KEY_NOT_FOUND'
  | 'ENV_RATE_LIMITED'
  | 'ENV_VALIDATION_ERROR';

export interface EnvErrorOptions {
  field?: string;
  retryAfterSeconds?: number;
}

export class EnvManagerError extends Error {
  readonly statusCode: EnvHttpStatus;
  readonly code: EnvErrorCode;
  readonly field?: string;
  readonly retryAfterSeconds?: number;

  constructor(
    statusCode: EnvHttpStatus,
    code: EnvErrorCode,
    message: string,
    options?: EnvErrorOptions,
  ) {
    super(message);
    this.name = 'EnvManagerError';
    this.statusCode = statusCode;
    this.code = code;
    if (options?.field !== undefined) this.field = options.field;
    if (options?.retryAfterSeconds !== undefined) {
      this.retryAfterSeconds = options.retryAfterSeconds;
    }
  }

  toJSON(): {
    error: string;
    code: EnvErrorCode;
    field?: string;
    retryAfterSeconds?: number;
  } {
    return {
      error: this.message,
      code: this.code,
      ...(this.field !== undefined ? { field: this.field } : {}),
      ...(this.retryAfterSeconds !== undefined
        ? { retryAfterSeconds: this.retryAfterSeconds }
        : {}),
    };
  }
}

export type EnvCategory =
  | 'storage'
  | 'providers'
  | 'models'
  | 'channels'
  | 'sandbox'
  | 'desktop'
  | 'memory'
  | 'voice'
  | 'media'
  | 'search'
  | 'plugins'
  | 'logging'
  | 'security'
  | 'general'
  | 'custom';

export interface EnvCatalogEntry {
  readonly key: string;
  readonly category: EnvCategory;
  readonly description: string;
  readonly isPassword: boolean;
  readonly advanced: boolean;
  readonly restartRequired: boolean;
  readonly defaultValue: string;
}

export type EnvValueSource = 'env' | 'advanced' | 'overlay' | 'process' | 'unset';

export interface EnvKeyEntry {
  key: string;
  value: string | null;
  isSet: boolean;
  maskedPreview: string | null;
  category: EnvCategory;
  description: string;
  isPassword: boolean;
  advanced: boolean;
  custom: boolean;
  restartRequired: boolean;
  source: EnvValueSource;
  defaultValue: string;
}

export interface EnvListOptions {
  includeAdvanced?: boolean;
  category?: string;
}

export interface EnvListResult {
  keys: EnvKeyEntry[];
  file: string;
  advancedFile: string;
  writable: boolean;
  dotenvWritable: boolean;
  usingOverlay: boolean;
  overlayFile: string;
}

export interface EnvSetOptions {
  target?: 'env' | 'advanced';
}

export interface EnvSetResult {
  key: string;
  isSet: boolean;
  maskedPreview: string | null;
  restartRequired: boolean;
  target: 'env' | 'advanced' | 'overlay';
}

export interface EnvDeleteResult {
  key: string;
  deleted: boolean;
  restartRequired: boolean;
}

export interface EnvRevealResult {
  key: string;
  value: string;
}

export interface EnvAuditEvent {
  ts: string;
  event: 'owner_env_reveal';
  action: 'env/reveal';
  key: string;
  actor: string;
}

export interface ValidateProviderKeyOptions {
  apiKey?: string;
  baseUrl?: string;
  model?: string;
  apiStyle?: string;
  userId?: string;
  privateKey?: string;
  part?: GenerationPart;
  probe?: boolean;
  timeoutMs?: number;
}

export interface ProviderKeyValidationResult {
  valid: boolean;
  provider: string;
  formatValid: boolean;
  checked: boolean;
  reachable?: boolean;
  status?: number;
  models?: string[];
  error?: string;
  note?: string;
}

export interface EnvManagerOptions {
  envPath?: string;
  advancedPath?: string;
  dataDir?: string;
  auditLogPath?: string;
  env?: Record<string, string | undefined>;
  syncProcessEnv?: boolean;
  syncOverlayOnInit?: boolean;
  now?: () => number;
  fetchImpl?: typeof fetch;
  revealMaxAttempts?: number;
  revealWindowMs?: number;
  onAudit?: (event: EnvAuditEvent) => void;
}

interface EnvOverlayFile {
  version: 1;
  set: Record<string, string>;
  deleted: string[];
}

interface DotenvSpan {
  start: number;
  end: number;
  hasNewline: boolean;
  key: string;
  exportPrefix: string;
  separator: string;
  inlineComment: string;
}

const ENV_KEY_RE = /^[A-Z][A-Z0-9_]{0,127}$/;

const OS_ENV_DENY_PREFIXES = ['LD_', 'DYLD_', 'BASH_FUNC_'] as const;

const OS_ENV_DENYLIST = new Set<string>([
  'PATH',
  'HOME',
  'SHELL',
  'USER',
  'LOGNAME',
  'UID',
  'EUID',
  'IFS',
  'ENV',
  'BASH_ENV',
  'ZDOTDIR',
  'TMPDIR',
  'TEMP',
  'TMP',
  'PWD',
  'OLDPWD',
  'TERM',
  'LANG',
  'LC_ALL',
  'NODE_OPTIONS',
  'NODE_PATH',
  'NODE_EXTRA_CA_CERTS',
  'ELECTRON_RUN_AS_NODE',
  'PYTHONPATH',
  'PYTHONHOME',
  'PYTHONSTARTUP',
  'PERL5LIB',
  'PERL5OPT',
  'RUBYLIB',
  'RUBYOPT',
  'JAVA_TOOL_OPTIONS',
  '_JAVA_OPTIONS',
  'CLASSPATH',
  'OPENSSL_CONF',
  'SSL_CERT_FILE',
  'SSL_CERT_DIR',
  'DOTENV_CONFIG_PATH',
  'DOTENV_KEY',
  'DOTENV_CONFIG_DEBUG',
  'DOTENV_CONFIG_QUIET',
  'SUDO_USER',
  'SUDO_UID',
  'SSH_AUTH_SOCK',
  'PROVIDER_API_KEY',
]);

const REDACTED_PREVIEW_PATTERNS = [
  /^«redacted/i,
  /^\*{3,}$/,
  /^.{4}\.\.\..{4}$/,
] as const;

const REDACTED_EXACT_SENTINELS = new Set<string>([
  '[credential redacted]',
  '[desktop access redacted]',
  '[result access redacted]',
  '[capability redacted]',
]);

const SECRET_KEY_SUFFIX_RE = /(?:^|_)(?:KEY|TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIAL|PRIVATE_KEY)$/i;

const FALLBACK_FS_CODES = new Set<string>(['EROFS', 'EACCES', 'EPERM', 'EBUSY', 'ENOENT']);

const DEFAULT_REVEAL_LIMIT = 5;
const DEFAULT_REVEAL_WINDOW_MS = 30_000;

function entry(
  key: string,
  category: EnvCategory,
  description: string,
  opts: { isPassword?: boolean; advanced: boolean; restartRequired: boolean; defaultValue?: string },
): EnvCatalogEntry {
  return {
    key,
    category,
    description,
    isPassword: opts.isPassword ?? false,
    advanced: opts.advanced,
    restartRequired: opts.restartRequired,
    defaultValue: opts.defaultValue ?? '',
  };
}

/**
 * Complete static Mochi environment variable catalog (305 keys):
 * - 59 normal keys from .env.example (takes precedence for LOCAL_DEVICES_PUBLIC_URL -> advanced: false)
 * - 216 remaining advanced keys from .env.advanced.example
 * - 30 src/-only optional advanced keys
 */
export const ENV_CATALOG: readonly EnvCatalogEntry[] = [
  // === Normal (.env.example, 59 keys) ===
  entry('STORAGE', 'storage', 'Storage backend (mongo or sqlite)', { advanced: false, restartRequired: true, defaultValue: 'mongo' }),
  entry('LLM_PROVIDER', 'providers', 'Chat generation provider selector (openai or builder)', { advanced: false, restartRequired: true, defaultValue: 'openai' }),
  entry('BUILDER_API_KEY', 'providers', 'Chat Builder provider API key', { isPassword: true, advanced: false, restartRequired: false }),
  entry('BUILDER_USER_ID', 'providers', 'Chat Builder provider user ID', { advanced: false, restartRequired: false }),
  entry('BUILDER_PRIVATE_KEY', 'providers', 'Chat Builder bearer private key', { isPassword: true, advanced: false, restartRequired: false }),
  entry('BUILDER_MODEL', 'models', 'Chat Builder model (builder-model)', { advanced: false, restartRequired: false }),
  entry('OPENAI_API_KEY', 'providers', 'Chat OpenAI-compatible API key', { isPassword: true, advanced: false, restartRequired: false }),
  entry('OPENAI_MODEL', 'models', 'Chat model ID', { advanced: false, restartRequired: false }),
  entry('OPENAI_BASE_URL', 'providers', 'Chat provider base URL', { advanced: false, restartRequired: false, defaultValue: 'https://api.openai.com/v1' }),
  entry('TELEGRAM_BOT_TOKEN', 'channels', 'Telegram Bot API token', { isPassword: true, advanced: false, restartRequired: true }),
  entry('TELEGRAM_ALLOWED_CHATS', 'channels', 'Comma-separated allowed Telegram chat IDs', { advanced: false, restartRequired: true }),
  entry('DISCORD_ENABLED', 'channels', 'Enable Discord bot transport', { advanced: false, restartRequired: true, defaultValue: 'false' }),
  entry('DISCORD_BOT_TOKEN', 'channels', 'Discord bot token', { isPassword: true, advanced: false, restartRequired: true }),
  entry('DISCORD_ALLOWED_USERS', 'channels', 'Comma-separated Discord user snowflakes', { advanced: false, restartRequired: true }),
  entry('DISCORD_OWNER_IDS', 'channels', 'JSON map of Discord snowflake to canonical owner ID', { advanced: false, restartRequired: true, defaultValue: '{}' }),
  entry('WHATSAPP_ENABLED', 'channels', 'Enable WhatsApp Baileys transport', { advanced: false, restartRequired: true, defaultValue: 'false' }),
  entry('WHATSAPP_ALLOWED_NUMBERS', 'channels', 'Comma-separated +E.164 WhatsApp numbers', { advanced: false, restartRequired: true }),
  entry('WHATSAPP_OWNER_NUMBERS', 'channels', 'JSON map of +E.164 number to canonical owner ID', { advanced: false, restartRequired: true, defaultValue: '{}' }),
  entry('EMBEDDING_BASE_URL', 'providers', 'Embedding provider base URL', { advanced: false, restartRequired: true }),
  entry('EMBEDDING_API_KEY', 'providers', 'Embedding provider API key', { isPassword: true, advanced: false, restartRequired: true }),
  entry('EMBEDDING_MODEL', 'models', 'Embedding model ID', { advanced: false, restartRequired: true }),
  entry('DEFAULT_TIMEZONE', 'general', 'Default IANA timezone', { advanced: false, restartRequired: false, defaultValue: 'UTC' }),
  entry('SANDBOX_ALLOWED_USERS', 'security', 'Authorized canonical owner IDs', { advanced: false, restartRequired: true }),
  entry('PERSONA_FILE', 'general', 'Host persona file mount path (Compose)', { advanced: false, restartRequired: true, defaultValue: './persona.md' }),
  entry('CONFIG_DIR', 'general', 'Host config directory mount path (Compose)', { advanced: false, restartRequired: true, defaultValue: './config' }),
  entry('MONGODB_URI', 'storage', 'MongoDB connection URI', { isPassword: true, advanced: false, restartRequired: true, defaultValue: 'mongodb://mongo:27017' }),
  entry('MONGODB_DATABASE', 'storage', 'MongoDB database name', { advanced: false, restartRequired: true, defaultValue: 'kamakura' }),
  entry('MONGODB_IMAGE', 'storage', 'MongoDB Docker image', { advanced: false, restartRequired: true, defaultValue: 'mongodb/mongodb-community-server:8.0-ubi8' }),
  entry('NOVNC_BIND_ADDRESS', 'desktop', 'Compose host bind IP for Desktop gateway', { advanced: false, restartRequired: true, defaultValue: '127.0.0.1' }),
  entry('NOVNC_PORT', 'desktop', 'Desktop gateway listen/publish port', { advanced: false, restartRequired: true, defaultValue: '47831' }),
  entry('DESKTOP_PORT', 'desktop', 'Legacy alias for NOVNC_PORT', { advanced: false, restartRequired: true, defaultValue: '47831' }),
  entry('DESKTOP_BIND_ADDRESS', 'desktop', 'Legacy alias for NOVNC_BIND_ADDRESS', { advanced: false, restartRequired: true, defaultValue: '127.0.0.1' }),
  entry('SANDBOX_IMAGE', 'sandbox', 'Owner sandbox container image', { advanced: false, restartRequired: true, defaultValue: 'kamakura-sandbox:local' }),
  entry('SANDBOX_EGRESS_IMAGE', 'sandbox', 'Owner egress firewall container image', { advanced: false, restartRequired: true, defaultValue: 'kamakura-egress:local' }),
  entry('SANDBOX_DENIED_IPS', 'sandbox', 'Comma-separated host/LAN IPs blocked from sandboxes', { advanced: false, restartRequired: true }),
  entry('SANDBOX_ROOTFS_SIZE', 'sandbox', 'Optional XFS project quota rootfs size', { advanced: false, restartRequired: true }),
  entry('SANDBOX_DOCKER_SOCKET', 'sandbox', 'Host Docker socket mount for sandboxes', { advanced: false, restartRequired: true, defaultValue: '/var/run/docker.sock' }),
  entry('SANDBOX_INSTANCE', 'sandbox', 'Sandbox instance slug', { advanced: false, restartRequired: true, defaultValue: 'default' }),
  entry('SANDBOX_DISK', 'sandbox', 'Sandbox soft disk quota', { advanced: false, restartRequired: true, defaultValue: '35G' }),
  entry('SANDBOX_CPUS', 'sandbox', 'Sandbox CPU limit (0.1..32)', { advanced: false, restartRequired: true, defaultValue: '2' }),
  entry('SANDBOX_MEMORY', 'sandbox', 'Sandbox memory limit', { advanced: false, restartRequired: true, defaultValue: '3g' }),
  entry('SANDBOX_PIDS', 'sandbox', 'Sandbox PIDs limit (16..1024)', { advanced: false, restartRequired: true, defaultValue: '256' }),
  entry('SANDBOX_IDLE_SECONDS', 'sandbox', 'Sandbox pause inactivity seconds', { advanced: false, restartRequired: true, defaultValue: '1800' }),
  entry('SANDBOX_COMMAND_TIMEOUT_SECONDS', 'sandbox', 'Sandbox command timeout seconds', { advanced: false, restartRequired: true, defaultValue: '30' }),
  entry('SANDBOX_MAX_OUTPUT_BYTES', 'sandbox', 'Sandbox output cap bytes', { advanced: false, restartRequired: true, defaultValue: '16000' }),
  entry('SANDBOX_ROOT', 'sandbox', 'Host bind root for sandbox workspaces', { advanced: false, restartRequired: true, defaultValue: './sandboxes' }),
  entry('SANDBOX_ALLOW_SOFT_QUOTA', 'sandbox', 'Accept soft disk check without XFS hard quota', { advanced: false, restartRequired: true, defaultValue: 'false' }),
  entry('DOCKER_GID', 'sandbox', 'Docker socket GID for Compose group_add', { advanced: false, restartRequired: true, defaultValue: '0' }),
  entry('KAMAKURA_UID', 'sandbox', 'Container UID for core and data ownership', { advanced: false, restartRequired: true, defaultValue: '1000' }),
  entry('KAMAKURA_GID', 'sandbox', 'Container GID for core and data ownership', { advanced: false, restartRequired: true, defaultValue: '1000' }),
  entry('SANDBOX_NETWORK_NAME', 'sandbox', 'Custom Docker bridge network name', { advanced: false, restartRequired: true }),
  entry('LOCAL_DEVICES_PORT', 'security', 'Local devices WS port', { advanced: false, restartRequired: true, defaultValue: '47943' }),
  entry('LOCAL_DEVICES_BIND_ADDRESS', 'security', 'Compose host bind IP for local devices', { advanced: false, restartRequired: true, defaultValue: '127.0.0.1' }),
  entry('DISCORD_VOICE_BUILD', 'voice', 'Build-time Discord voice Python venv opt-in', { advanced: false, restartRequired: true, defaultValue: 'false' }),
  entry('DISCORD_VOICE_ENABLED', 'voice', 'Enable Discord voice sidecar', { advanced: false, restartRequired: true, defaultValue: 'false' }),
  entry('LOCAL_DEVICES_PUBLIC_URL', 'security', 'Public WSS/HTTPS origin for local devices', { advanced: false, restartRequired: true }),
  entry('DEBUG_WEBCHAT', 'channels', 'Enable Web UI / HTTP+WS transport (1 enables)', { advanced: false, restartRequired: true, defaultValue: '0' }),
  entry('DEBUG_WEBCHAT_HOST', 'channels', 'Web transport bind host', { advanced: false, restartRequired: true, defaultValue: '127.0.0.1' }),
  entry('DEBUG_WEBCHAT_PORT', 'channels', 'Web transport listen port (0..65535)', { advanced: false, restartRequired: true, defaultValue: '47863' }),
  entry('DEBUG_WEBCHAT_OWNER_ID', 'channels', 'Numeric owner ID for Web transport', { advanced: false, restartRequired: true }),
  entry('DEBUG_WEBCHAT_TOKEN', 'channels', 'Bearer/query auth token for Web transport', { isPassword: true, advanced: false, restartRequired: true }),

  // === Advanced (.env.advanced.example + src/-only keys) ===
  entry('PERSONA_PATH', 'general', 'Persona markdown path inside core', { advanced: true, restartRequired: true, defaultValue: './persona.md' }),
  entry('BOT_NAME', 'general', 'Display name override ({{BOT_NAME}})', { advanced: true, restartRequired: true }),
  entry('BOT_PERSONALITY', 'general', 'Additional operator personality text', { advanced: true, restartRequired: true }),
  entry('SYSTEM_PROMPT', 'general', 'Inline system presentation override', { advanced: true, restartRequired: true }),
  entry('SYSTEM_PROMPT_PATH', 'general', 'System prompt file path', { advanced: true, restartRequired: true }),
  entry('PERSONA_TEXT', 'general', 'Inline persona fallback text', { advanced: true, restartRequired: true }),
  entry('CHAT_STYLE_MODE', 'general', 'Conversation style mode (default, persona, custom)', { advanced: true, restartRequired: false }),
  entry('CHAT_STYLE_TEXT', 'general', 'Inline custom style text', { advanced: true, restartRequired: false }),
  entry('CHAT_STYLE_PATH', 'general', 'Custom style file path', { advanced: true, restartRequired: false }),
  entry('OPENAI_API_STYLE', 'providers', 'Chat wire API style override (responses, chat, anthropic)', { advanced: true, restartRequired: false }),
  entry('OPENAI_REASONING_EFFORT', 'models', 'Chat reasoning effort', { advanced: true, restartRequired: false, defaultValue: 'low' }),
  entry('CHAT_CASUAL_REASONING_EFFORT', 'models', 'Casual turn reasoning effort', { advanced: true, restartRequired: false, defaultValue: 'none' }),
  entry('CHAT_MAX_STEPS', 'models', 'Max chat tool steps per turn (2..30)', { advanced: true, restartRequired: false, defaultValue: '12' }),
  entry('CHAT_CONTEXT_TOKENS', 'models', 'Chat context compaction budget', { advanced: true, restartRequired: false, defaultValue: '256000' }),
  entry('WORKER_CONTEXT_TOKENS', 'models', 'Worker context compaction budget', { advanced: true, restartRequired: false, defaultValue: '256000' }),
  entry('OPENAI_WORKER_EFFORT', 'models', 'Deep worker reasoning effort', { advanced: true, restartRequired: false, defaultValue: 'high' }),
  entry('WORKER_TIMEOUT_MS', 'models', 'Worker job timeout ms', { advanced: true, restartRequired: true, defaultValue: '600000' }),
  entry('WORKER_MAX_OUTPUT_TOKENS', 'models', 'Worker per-step max output tokens', { advanced: true, restartRequired: false, defaultValue: '4096' }),
  entry('WORKER_MAX_STEPS', 'models', 'Worker max tool steps (2..200)', { advanced: true, restartRequired: false, defaultValue: '24' }),
  entry('WORKER_MAX_CONCURRENT', 'models', 'Max concurrent background workers', { advanced: true, restartRequired: true, defaultValue: '2' }),
  entry('WORKER_MAX_PER_OWNER', 'models', 'Max concurrent workers per owner', { advanced: true, restartRequired: true, defaultValue: '3' }),
  entry('OPENAI_WORKER_BASE_URL', 'providers', 'Worker OpenAI base URL', { advanced: true, restartRequired: false, defaultValue: 'https://api.openai.com/v1' }),
  entry('OPENAI_WORKER_API_KEY', 'providers', 'Worker OpenAI API key', { isPassword: true, advanced: true, restartRequired: false }),
  entry('OPENAI_WORKER_MODEL', 'models', 'Worker primary model ID', { advanced: true, restartRequired: false }),
  entry('OPENAI_WORKER_API_STYLE', 'providers', 'Worker wire API style', { advanced: true, restartRequired: false }),
  entry('WORKER_QUICK_MODEL', 'models', 'Faster model on worker provider for quick tasks', { advanced: true, restartRequired: false }),
  entry('WORKER_QUICK_EFFORT', 'models', 'Quick worker reasoning effort', { advanced: true, restartRequired: false, defaultValue: 'low' }),
  entry('WORKER_VISION_MODEL', 'models', 'Fallback vision model on worker provider', { advanced: true, restartRequired: false }),
  entry('WORKER_SUPERVISOR', 'models', 'Enable worker evidence/continuation supervisor (on/off)', { advanced: true, restartRequired: true, defaultValue: 'on' }),
  entry('WORKER_SUPERVISOR_MODEL', 'models', 'Model on worker provider for supervisor', { advanced: true, restartRequired: false }),
  entry('WORKER_AUTO_CONTINUE', 'models', 'Auto-continuations of cut-off worker runs (0..5)', { advanced: true, restartRequired: true, defaultValue: '2' }),
  entry('WORKER_REPORT_CONDENSE', 'models', 'Condense long worker reports into chat message (on/off)', { advanced: true, restartRequired: false, defaultValue: 'on' }),
  entry('OPENAI_SUMMARY_BASE_URL', 'providers', 'Compaction summary base URL', { advanced: true, restartRequired: false, defaultValue: 'https://api.openai.com/v1' }),
  entry('OPENAI_SUMMARY_API_KEY', 'providers', 'Compaction summary API key', { isPassword: true, advanced: true, restartRequired: false }),
  entry('OPENAI_SUMMARY_MODEL', 'models', 'Compaction summary model ID', { advanced: true, restartRequired: false }),
  entry('OPENAI_SUMMARY_API_STYLE', 'providers', 'Compaction summary wire API style', { advanced: true, restartRequired: false }),
  entry('OPENAI_LEARNING_BASE_URL', 'providers', 'Learning reflection base URL', { advanced: true, restartRequired: false, defaultValue: 'https://api.openai.com/v1' }),
  entry('OPENAI_LEARNING_API_KEY', 'providers', 'Learning reflection API key', { isPassword: true, advanced: true, restartRequired: false }),
  entry('OPENAI_LEARNING_MODEL', 'models', 'Learning reflection model ID', { advanced: true, restartRequired: false }),
  entry('OPENAI_LEARNING_API_STYLE', 'providers', 'Learning reflection wire API style', { advanced: true, restartRequired: false }),
  entry('OPENAI_REVIEW_BASE_URL', 'providers', 'Reply review base URL', { advanced: true, restartRequired: false, defaultValue: 'https://api.openai.com/v1' }),
  entry('OPENAI_REVIEW_API_KEY', 'providers', 'Reply review API key', { isPassword: true, advanced: true, restartRequired: false }),
  entry('OPENAI_REVIEW_MODEL', 'models', 'Reply review model ID', { advanced: true, restartRequired: false }),
  entry('OPENAI_REVIEW_API_STYLE', 'providers', 'Reply review wire API style', { advanced: true, restartRequired: false }),
  entry('TELEGRAM_GROUP_MODE', 'channels', 'Telegram group reply mode (ambient or mentions)', { advanced: true, restartRequired: true, defaultValue: 'ambient' }),
  entry('ENABLE_REACTIONS', 'channels', 'Allow emoji reaction tool in chat', { advanced: true, restartRequired: false, defaultValue: 'true' }),
  entry('WHATSAPP_AUTH_DIR', 'channels', 'Private absolute WhatsApp auth volume path', { advanced: true, restartRequired: true, defaultValue: '/run/kamakura-whatsapp' }),
  entry('WHATSAPP_LID_BINDINGS', 'channels', 'JSON map of <digits>@lid to +E.164', { advanced: true, restartRequired: true, defaultValue: '{}' }),
  entry('GROUP_MUTE_PROTECTED', 'channels', 'Comma-separated Discord IDs, WhatsApp +E.164 numbers/JIDs, or guest sender IDs the agent cannot mute', { advanced: true, restartRequired: false }),
  entry('DATA_DIR', 'storage', 'Persistent data directory', { advanced: true, restartRequired: true, defaultValue: './data' }),
  entry('HISTORY_LIMIT', 'general', 'Retained messages per chat window (2..200)', { advanced: true, restartRequired: true, defaultValue: '40' }),
  entry('HISTORY_CONTEXT_MESSAGES', 'general', 'Same-owner chronological neighbor messages (0..10)', { advanced: true, restartRequired: false, defaultValue: '3' }),
  entry('STORAGE_BUFFER_MAX_BYTES', 'storage', 'Pending history recovery journal byte cap', { advanced: true, restartRequired: true, defaultValue: '16777216' }),
  entry('EMBEDDING_API_STYLE', 'providers', 'Embedding wire API style', { advanced: true, restartRequired: true }),
  entry('EMBEDDING_DIMENSIONS', 'models', 'Embedding vector dimensions (1..8192)', { advanced: true, restartRequired: true, defaultValue: '768' }),
  entry('EMBEDDING_TIMEOUT_MS', 'providers', 'Embedding request timeout ms (1..60000)', { advanced: true, restartRequired: true, defaultValue: '5000' }),
  entry('EMBEDDING_MIN_SCORE', 'providers', 'Cosine similarity threshold (-1..1)', { advanced: true, restartRequired: true, defaultValue: '0.3' }),
  entry('EMBEDDING_KEEP_ALIVE', 'providers', 'Ollama /api/embed keep-alive duration', { advanced: true, restartRequired: true }),
  entry('LEARNING_OWNER_IDS', 'memory', 'Authorized owner IDs allowed to teach lessons', { advanced: true, restartRequired: false }),
  entry('ENABLE_LEARNING', 'memory', 'Enable owner lesson learning & reflection', { advanced: true, restartRequired: false, defaultValue: 'true' }),
  entry('LEARNING_MAX_BYTES', 'memory', 'Max lesson store bytes (2048..32768)', { advanced: true, restartRequired: false, defaultValue: '16384' }),
  entry('LEARNING_MAX_LESSONS', 'memory', 'Max lessons per owner (1..64)', { advanced: true, restartRequired: false, defaultValue: '32' }),
  entry('LEARNING_REVISIONS', 'memory', 'Retained lesson history revisions (1..20)', { advanced: true, restartRequired: false, defaultValue: '10' }),
  entry('LEARNING_DEBOUNCE_MS', 'memory', 'Lesson reflection debounce ms', { advanced: true, restartRequired: false, defaultValue: '15000' }),
  entry('LEARNING_INTERVAL_MS', 'memory', 'Min interval between reflections ms', { advanced: true, restartRequired: false, defaultValue: '60000' }),
  entry('LEARNING_TIMEOUT_MS', 'memory', 'Learning model call timeout ms', { advanced: true, restartRequired: false, defaultValue: '30000' }),
  entry('OWNER_PROFILE', 'memory', 'Enable owner rhythm/profile modeling', { advanced: true, restartRequired: false, defaultValue: 'true' }),
  entry('OWNER_PROFILE_INITIATIVE', 'memory', 'Enable proactive initiative suggestions', { advanced: true, restartRequired: false, defaultValue: 'true' }),
  entry('OWNER_OBSERVE', 'memory', 'Observe paired device activity for rhythm', { advanced: true, restartRequired: false, defaultValue: 'true' }),
  entry('OWNER_PROFILE_MODEL', 'memory', 'Model on review provider for owner profiling', { advanced: true, restartRequired: false }),
  entry('ENABLE_REPLY_REVIEW', 'memory', 'Enable casual reply editor pass', { advanced: true, restartRequired: false, defaultValue: 'false' }),
  entry('REPLY_REVIEW_TIMEOUT_MS', 'memory', 'Reply review call timeout ms', { advanced: true, restartRequired: false, defaultValue: '12000' }),
  entry('ENABLE_CLAIM_CHECK', 'memory', 'Enable pre-delivery claim-check pass', { advanced: true, restartRequired: false, defaultValue: 'false' }),
  entry('CLAIM_CHECK_TIMEOUT_MS', 'memory', 'Claim-check call timeout ms', { advanced: true, restartRequired: false, defaultValue: '8000' }),
  entry('CLAIM_CHECK_MODEL', 'memory', 'Fast model on review provider for claim-check', { advanced: true, restartRequired: false }),
  entry('OWNER_TIMEZONES', 'general', 'JSON map of owner ID to IANA timezone', { advanced: true, restartRequired: false, defaultValue: '{}' }),
  entry('DEBOUNCE_MS', 'general', 'Incoming message batch debounce ms (100..60000)', { advanced: true, restartRequired: true, defaultValue: '1500' }),
  entry('LATENCY_METRICS', 'logging', 'Log stage timing and cache count metrics', { advanced: true, restartRequired: false, defaultValue: 'false' }),
  entry('FAST_BASE_URL', 'providers', 'Fast casual-turn OpenAI base URL', { advanced: true, restartRequired: false }),
  entry('FAST_API_KEY', 'providers', 'Fast casual-turn API key', { isPassword: true, advanced: true, restartRequired: false }),
  entry('FAST_MODEL', 'models', 'Fast casual-turn model ID', { advanced: true, restartRequired: false }),
  entry('FAST_API_STYLE', 'providers', 'Fast casual-turn wire API style', { advanced: true, restartRequired: false }),
  entry('ELIDE_TOOL_OUTPUTS', 'general', 'Elide older passive read outputs before compaction', { advanced: true, restartRequired: false, defaultValue: 'true' }),
  entry('MESSAGE_DELAY_MS', 'general', 'Multi-bubble pacing delay ms (0..10000)', { advanced: true, restartRequired: false, defaultValue: '800' }),
  entry('MAX_REPLY_MESSAGES', 'general', 'Max chat bubbles per turn (1..10)', { advanced: true, restartRequired: false, defaultValue: '3' }),
  entry('MAX_REPLY_CHARS', 'general', 'Max characters per bubble (100..4000)', { advanced: true, restartRequired: false, defaultValue: '1200' }),
  entry('MAX_INPUT_CHARS', 'general', 'Max incoming batch characters (100..50000)', { advanced: true, restartRequired: true, defaultValue: '8000' }),
  entry('MAX_OUTPUT_TOKENS', 'models', 'Chat max output tokens per step', { advanced: true, restartRequired: false, defaultValue: '2048' }),
  entry('MAX_CONCURRENT_REQUESTS', 'general', 'Max concurrent chat turns (1..10)', { advanced: true, restartRequired: true, defaultValue: '2' }),
  entry('REQUEST_TIMEOUT_MS', 'general', 'Chat turn timeout ms (1000..300000)', { advanced: true, restartRequired: false, defaultValue: '120000' }),
  entry('LOG_LEVEL', 'logging', 'Pino log level', { advanced: true, restartRequired: false, defaultValue: 'info' }),
  entry('EVENT_LOG', 'logging', 'Persist scrubbed events.log (false disables)', { advanced: true, restartRequired: true, defaultValue: 'true' }),
  entry('TZ', 'general', 'Legacy timezone fallback when DEFAULT_TIMEZONE unset', { advanced: true, restartRequired: false }),
  entry('SPEECH_TTS_BASE_URL', 'providers', 'Optional TTS base URL', { advanced: true, restartRequired: false }),
  entry('SPEECH_TTS_API_KEY', 'providers', 'Optional TTS API key', { isPassword: true, advanced: true, restartRequired: false }),
  entry('SPEECH_TTS_MODEL', 'models', 'Optional TTS model', { advanced: true, restartRequired: false }),
  entry('SPEECH_TTS_VOICE', 'voice', 'Optional TTS voice name', { advanced: true, restartRequired: false }),
  entry('SPEECH_TTS_API_STYLE', 'providers', 'Optional TTS wire API style', { advanced: true, restartRequired: false }),
  entry('STT_URL', 'providers', 'Voice-note STT base URL', { advanced: true, restartRequired: false }),
  entry('STT_KEY', 'providers', 'Voice-note STT API key', { isPassword: true, advanced: true, restartRequired: false }),
  entry('STT_MODEL', 'models', 'Voice-note STT model ID', { advanced: true, restartRequired: false, defaultValue: 'Systran/faster-distil-whisper-large-v3' }),
  entry('STT_API_STYLE', 'providers', 'Voice-note STT API style (transcriptions, chat or gemini)', { advanced: true, restartRequired: false }),
  entry('OPENAI_TRANSCRIBE_MODEL', 'models', 'Video audio transcription model', { advanced: true, restartRequired: false }),
  entry('OPENAI_TRANSCRIBE_API_STYLE', 'providers', 'Video audio transcription API style', { advanced: true, restartRequired: false }),
  entry('OPENAI_TRANSCRIBE_BASE_URL', 'providers', 'Video audio transcription base URL', { advanced: true, restartRequired: false }),
  entry('OPENAI_TRANSCRIBE_API_KEY', 'providers', 'Video audio transcription API key', { isPassword: true, advanced: true, restartRequired: false }),
  entry('VISION_ENABLED', 'media', 'Allow image attachments and frame inspection', { advanced: true, restartRequired: false, defaultValue: 'true' }),
  entry('MAX_MEDIA_BYTES', 'media', 'Max incoming media size bytes', { advanced: true, restartRequired: false, defaultValue: '20971520' }),
  entry('MEDIA_TIMEOUT_MS', 'media', 'Media processing timeout ms', { advanced: true, restartRequired: false, defaultValue: '90000' }),
  entry('VIDEO_MAX_SECONDS', 'media', 'Max direct video attachment seconds', { advanced: true, restartRequired: false, defaultValue: '20' }),
  entry('AUDIO_MAX_SECONDS', 'media', 'Max direct audio attachment seconds', { advanced: true, restartRequired: false, defaultValue: '300' }),
  entry('SONG_ID', 'media', 'Shazam song recognition tool (on/off)', { advanced: true, restartRequired: true, defaultValue: 'on' }),
  entry('NOVNC_PUBLIC_URL', 'desktop', 'HTTPS origin for owner desktop links', { advanced: true, restartRequired: true }),
  entry('NOVNC_HOST', 'desktop', 'Desktop gateway container listener IP', { advanced: true, restartRequired: true, defaultValue: '0.0.0.0' }),
  entry('NOVNC_TRUSTED_PROXIES', 'desktop', 'Immediate reverse-proxy peer IPs', { advanced: true, restartRequired: true }),
  entry('DESKTOP_TOKEN_TTL_MS', 'desktop', 'Desktop link/session lifetime ms', { advanced: true, restartRequired: false, defaultValue: '3600000' }),
  entry('DESKTOP_PUBLIC_BASE_URL', 'desktop', 'Legacy alias for NOVNC_PUBLIC_URL', { advanced: true, restartRequired: true }),
  entry('DESKTOP_HOST', 'desktop', 'Legacy alias for NOVNC_HOST', { advanced: true, restartRequired: true, defaultValue: '0.0.0.0' }),
  entry('CORE_DOCKER_SOCKET_PATH', 'sandbox', 'Core Docker socket path', { advanced: true, restartRequired: true, defaultValue: '/var/run/docker.sock' }),
  entry('DOCKER_SOCKET_PATH', 'sandbox', 'Sandbox Docker socket path inside core', { advanced: true, restartRequired: true, defaultValue: '/var/run/kamakura-sandbox.sock' }),
  entry('SANDBOX_ROOT_VIEW', 'sandbox', 'Read-only container view of sandbox root', { advanced: true, restartRequired: true, defaultValue: '/app/sandboxes' }),
  entry('SANDBOX_HOST_SSH_IP', 'sandbox', 'Optional IPv4 for direct host SSH from sandbox', { advanced: true, restartRequired: true }),
  entry('SANDBOX_TAILSCALE_PORT', 'sandbox', 'Base UDP port for sandbox egress Tailscale (default 41641)', { advanced: true, restartRequired: true, defaultValue: '41641' }),
  entry('LOCAL_DEVICES_ENABLED', 'security', 'Enable owner-local device connector', { advanced: true, restartRequired: true, defaultValue: 'false' }),
  entry('LOCAL_DEVICES_HOST', 'security', 'Local devices WS listener IP', { advanced: true, restartRequired: true, defaultValue: '0.0.0.0' }),
  entry('DISCORD_VOICE_SELF_ID', 'voice', 'Discord self-account snowflake for voice/DM', { advanced: true, restartRequired: true }),
  entry('DISCORD_VOICE_USER_TOKEN', 'voice', 'Discord user-account token for voice/self-DM', { isPassword: true, advanced: true, restartRequired: true }),
  entry('DISCORD_VOICE_ALLOWED_USERS', 'voice', 'Comma-separated Discord caller snowflakes', { advanced: true, restartRequired: true }),
  entry('DISCORD_VOICE_GUEST_IDS', 'voice', 'Comma-separated Discord snowflakes of non-owners she picks up for voice only', { advanced: true, restartRequired: true }),
  entry('DISCORD_VOICE_GROUP_CALLERS', 'voice', 'Discord user IDs whose presence lets her join a group DM call (owner always allowed)', { advanced: true, restartRequired: true }),
  entry('DISCORD_VOICE_OWNER_IDS', 'voice', 'JSON map of voice caller snowflake to owner ID', { advanced: true, restartRequired: true, defaultValue: '{}' }),
  entry('DISCORD_VOICE_PYTHON', 'voice', 'Python binary path for voice sidecar', { advanced: true, restartRequired: true, defaultValue: '/app/voice-venv/bin/python' }),
  entry('DISCORD_VOICE_IPC_DIR', 'voice', 'Private IPC directory for voice/self-DM', { advanced: true, restartRequired: true, defaultValue: '/tmp/kamakura-discord-voice' }),
  entry('DISCORD_VOICE_PROVIDER', 'voice', 'Discord voice realtime provider (gpt-live or xai)', { advanced: true, restartRequired: true, defaultValue: 'gpt-live' }),
  entry('XAI_VOICE_BASE_URL', 'voice', 'Discord voice xAI Realtime base URL', { advanced: true, restartRequired: true, defaultValue: 'https://api.x.ai/v1' }),
  entry('XAI_VOICE_API_KEY', 'voice', 'Discord voice xAI Realtime API key', { isPassword: true, advanced: true, restartRequired: true }),
  entry('XAI_VOICE_MODEL', 'voice', 'Discord voice xAI model', { advanced: true, restartRequired: true }),
  entry('XAI_VOICE_VOICE', 'voice', 'Discord voice xAI speaker name', { advanced: true, restartRequired: true, defaultValue: 'Eve' }),
  entry('XAI_VOICE_ENDPOINT', 'voice', 'Optional xAI Realtime WS override', { advanced: true, restartRequired: true }),
  entry('DISCORD_VOICE_BACKEND_PROVIDER', 'voice', 'Discord voice delegation backend provider (openai, xai or gemini)', { advanced: true, restartRequired: true, defaultValue: 'openai' }),
  entry('OPENAI_LIVE_API_KEY', 'voice', 'Discord voice GPT Live API key', { isPassword: true, advanced: true, restartRequired: true }),
  entry('OPENAI_LIVE_MODEL', 'voice', 'Discord voice GPT Live model', { advanced: true, restartRequired: true }),
  entry('OPENAI_LIVE_BASE_URL', 'voice', 'Discord voice GPT Live HTTP(S) root', { advanced: true, restartRequired: true, defaultValue: 'https://api.openai.com/v1' }),
  entry('OPENAI_LIVE_ENDPOINT', 'voice', 'Optional Discord voice GPT Live WS/HTTP override', { advanced: true, restartRequired: true }),
  entry('OPENAI_LIVE_API_STYLE', 'voice', 'Discord voice GPT Live API style', { advanced: true, restartRequired: true }),
  entry('GEMINI_LIVE_BASE_URL', 'voice', 'Discord voice Gemini Live HTTP(S) root', { advanced: true, restartRequired: true }),
  entry('GEMINI_LIVE_API_KEY', 'voice', 'Discord voice Gemini Live API key', { isPassword: true, advanced: true, restartRequired: true }),
  entry('GEMINI_LIVE_MODEL', 'voice', 'Discord voice Gemini Live model ID', { advanced: true, restartRequired: true }),
  entry('GEMINI_LIVE_VOICE', 'voice', 'Discord voice Gemini Live speaker', { advanced: true, restartRequired: true }),
  entry('GEMINI_LIVE_ENDPOINT', 'voice', 'Optional Discord voice Gemini Live WS/HTTP override', { advanced: true, restartRequired: true }),
  entry('DISCORD_VOICE_BACKEND_BASE_URL', 'voice', 'Voice delegation backend base URL', { advanced: true, restartRequired: true, defaultValue: 'https://api.openai.com/v1' }),
  entry('DISCORD_VOICE_BACKEND_API_KEY', 'voice', 'Voice delegation backend API key', { isPassword: true, advanced: true, restartRequired: true }),
  entry('DISCORD_VOICE_BACKEND_MODEL', 'voice', 'Voice delegation backend model', { advanced: true, restartRequired: true }),
  entry('DISCORD_VOICE_BACKEND_API_STYLE', 'voice', 'Voice delegation backend wire style', { advanced: true, restartRequired: true }),
  entry('DISCORD_VOICE_VOICE', 'voice', 'Discord voice speaker name', { advanced: true, restartRequired: true, defaultValue: 'marin' }),
  entry('DISCORD_VOICE_MAX_SECONDS', 'voice', 'Max voice call duration seconds (10..300)', { advanced: true, restartRequired: true, defaultValue: '300' }),
  entry('DISCORD_VOICE_CONTEXT_ENABLED', 'voice', 'Inject owner chat context into voice sessions', { advanced: true, restartRequired: true, defaultValue: 'false' }),
  entry('DISCORD_VOICE_MAIN_AGENT_ENABLED', 'voice', 'Allow voice delegation to main agent', { advanced: true, restartRequired: true, defaultValue: 'false' }),
  entry('DISCORD_VOICE_TRANSCRIPT_ENABLED', 'voice', 'Persist voice call transcripts to chat history', { advanced: true, restartRequired: true, defaultValue: 'false' }),
  entry('DISCORD_VOICE_MAIN_CHATS', 'voice', 'JSON map of owner ID to destination chat key', { advanced: true, restartRequired: true, defaultValue: '{}' }),
  entry('DISCORD_VOICE_CONTEXT_BYTES', 'voice', 'Voice context budget in bytes (256..5000)', { advanced: true, restartRequired: true, defaultValue: '4000' }),
  entry('DISCORD_VOICE_TRANSCRIPT_BYTES', 'voice', 'Voice transcript byte cap (12000..4194304)', { advanced: true, restartRequired: true, defaultValue: '1048576' }),
  entry('VIDEO_LINK_ENABLED', 'media', 'Enable public video link inspection tools', { advanced: true, restartRequired: false, defaultValue: 'true' }),
  entry('VIDEO_LINK_INITIAL_SECONDS', 'media', 'Initial clip seconds (1..60)', { advanced: true, restartRequired: false, defaultValue: '5' }),
  entry('VIDEO_LINK_INITIAL_FRAMES', 'media', 'Initial sampled frames (1..8)', { advanced: true, restartRequired: false, defaultValue: '2' }),
  entry('VIDEO_LINK_CHUNK_SECONDS', 'media', 'Follow-up chunk seconds (1..60)', { advanced: true, restartRequired: false, defaultValue: '5' }),
  entry('VIDEO_LINK_MAX_UNIQUE_SECONDS', 'media', 'Max unique inspected seconds (1..60)', { advanced: true, restartRequired: false, defaultValue: '20' }),
  entry('VIDEO_LINK_MAX_PROCESSED_SECONDS', 'media', 'Max total processed seconds (1..120)', { advanced: true, restartRequired: false, defaultValue: '60' }),
  entry('VIDEO_LINK_MAX_FRAMES', 'media', 'Max frames per inspection (1..32)', { advanced: true, restartRequired: false, defaultValue: '8' }),
  entry('VIDEO_LINK_MAX_POSITION_SECONDS', 'media', 'Max seek timestamp seconds (1..3600)', { advanced: true, restartRequired: false, defaultValue: '3600' }),
  entry('VIDEO_LINK_TTL_SECONDS', 'media', 'Inspection handle TTL seconds (1..1800)', { advanced: true, restartRequired: false, defaultValue: '300' }),
  entry('VIDEO_LINK_MAX_HANDLES', 'media', 'Max cached video handles (1..128)', { advanced: true, restartRequired: false, defaultValue: '32' }),
  entry('VIDEO_LINK_MAX_ATTEMPTS', 'media', 'Max attempts per handle (1..32)', { advanced: true, restartRequired: false, defaultValue: '8' }),
  entry('VIDEO_LINK_CACHE_BYTES', 'media', 'Video cache byte cap', { advanced: true, restartRequired: false, defaultValue: '16777216' }),
  entry('VIDEO_LINK_MAX_BYTES', 'media', 'Video download cap bytes', { advanced: true, restartRequired: false, defaultValue: '33554432' }),
  entry('VIDEO_LINK_TIMEOUT_SECONDS', 'media', 'Video extractor timeout seconds (3..90)', { advanced: true, restartRequired: false, defaultValue: '25' }),
  entry('DISCORD_SELF_DM_ENABLED', 'channels', 'Enable self-account Discord DM transport', { advanced: true, restartRequired: true, defaultValue: 'false' }),
  entry('DEBUG_WEBCHAT_STATIC_DIR', 'channels', 'Override static Web UI directory', { advanced: true, restartRequired: true }),
  entry('DEBUG_WEBCHAT_WORKSPACE_DIR', 'channels', 'Override Web UI workspace browser root', { advanced: true, restartRequired: true }),
  entry('VIDEO_OVERVIEW_COUNT', 'media', 'Overview frame count (1..6)', { advanced: true, restartRequired: false, defaultValue: '4' }),
  entry('VIDEO_OVERVIEW_RESOLUTION', 'media', 'Overview frame dimension px (1..640)', { advanced: true, restartRequired: false, defaultValue: '320' }),
  entry('VIDEO_OVERVIEW_MAX_DURATION_SECONDS', 'media', 'Max overview video duration', { advanced: true, restartRequired: false, defaultValue: '3600' }),
  entry('VIDEO_OVERVIEW_MAX_BYTES', 'media', 'Overview transfer cap bytes', { advanced: true, restartRequired: false, defaultValue: '8388608' }),
  entry('VIDEO_METADATA_DESCRIPTION_CHARS', 'media', 'Metadata description char cap', { advanced: true, restartRequired: false, defaultValue: '4000' }),
  entry('VIDEO_METADATA_MAX_CHAPTERS', 'media', 'Metadata chapter cap', { advanced: true, restartRequired: false, defaultValue: '24' }),
  entry('VIDEO_CAPTION_MAX_BYTES', 'media', 'Caption file byte cap', { advanced: true, restartRequired: false, defaultValue: '65536' }),
  entry('VIDEO_CAPTION_MAX_CHARS', 'media', 'Caption text char cap', { advanced: true, restartRequired: false, defaultValue: '12000' }),
  entry('VIDEO_CAPTION_MAX_TRACKS', 'media', 'Max caption tracks (1..2)', { advanced: true, restartRequired: false, defaultValue: '1' }),
  entry('VIDEO_CAPTION_MAX_LANGUAGES', 'media', 'Max caption languages (1..4)', { advanced: true, restartRequired: false, defaultValue: '2' }),
  entry('VIDEO_CAPTION_AUTO', 'media', 'Allow auto-generated captions', { advanced: true, restartRequired: false, defaultValue: 'true' }),
  entry('VIDEO_SCENE_THRESHOLD', 'media', 'Scene change threshold (0.05..1)', { advanced: true, restartRequired: false, defaultValue: '0.35' }),
  entry('VIDEO_FRAME_DEDUPE_BITS', 'media', 'Frame perceptual hash bit diff (1..16)', { advanced: true, restartRequired: false, defaultValue: '2' }),
  entry('VIDEO_SCENE_SCAN_SECONDS', 'media', 'Scene scan interval seconds (1..10)', { advanced: true, restartRequired: false, defaultValue: '5' }),
  entry('GEMINI_VIDEO_BASE_URL', 'media', 'Native Gemini video HTTPS origin', { advanced: true, restartRequired: false }),
  entry('GEMINI_VIDEO_KEY', 'media', 'Native Gemini video API key', { isPassword: true, advanced: true, restartRequired: false }),
  entry('GEMINI_VIDEO_MODEL', 'media', 'Native Gemini video model ID', { advanced: true, restartRequired: false }),
  entry('GEMINI_VIDEO_TIMEOUT_SECONDS', 'media', 'Gemini video API timeout (1..90)', { advanced: true, restartRequired: false, defaultValue: '45' }),
  entry('GEMINI_VIDEO_INLINE_BYTES', 'media', 'Inline upload byte cap', { advanced: true, restartRequired: false, defaultValue: '4194304' }),
  entry('GEMINI_VIDEO_MAX_SHORT_SECONDS', 'media', 'Static clip threshold seconds (1..300)', { advanced: true, restartRequired: false, defaultValue: '300' }),
  entry('GEMINI_VIDEO_MAX_LONG_SECONDS', 'media', 'Long video agentic cap (300..3600)', { advanced: true, restartRequired: false, defaultValue: '1800' }),
  entry('GEMINI_VIDEO_DIMENSION', 'media', 'Preprocessed Gemini frame size (360 or 480)', { advanced: true, restartRequired: false, defaultValue: '360' }),
  entry('GEMINI_VIDEO_FPS', 'media', 'Gemini video FPS (0.1..1)', { advanced: true, restartRequired: false, defaultValue: '1' }),
  entry('GEMINI_VIDEO_MEDIA_RESOLUTION', 'media', 'Default Gemini media resolution', { advanced: true, restartRequired: false, defaultValue: 'MEDIA_RESOLUTION_LOW' }),
  entry('GEMINI_VIDEO_RUNTIME_SECONDS', 'media', 'Preprocessing runtime cap (1..60)', { advanced: true, restartRequired: false, defaultValue: '60' }),
  entry('GEMINI_VIDEO_GOOGLE_SEARCH', 'media', 'Opt-in Gemini Google Search grounding', { advanced: true, restartRequired: true, defaultValue: 'false' }),
  entry('MEDIA_POST_MAX_SLIDES', 'media', 'Max carousel slides (1..20)', { advanced: true, restartRequired: false, defaultValue: '20' }),
  entry('MEDIA_POST_MAX_BYTES', 'media', 'Post download byte cap', { advanced: true, restartRequired: false, defaultValue: '33554432' }),
  entry('MEDIA_POST_MAX_PIXELS', 'media', 'Post source pixel cap', { advanced: true, restartRequired: false, defaultValue: '80000000' }),
  entry('MEDIA_POST_RUNTIME_SECONDS', 'media', 'Post helper runtime seconds (1..60)', { advanced: true, restartRequired: false, defaultValue: '60' }),
  entry('MEDIA_POST_IMAGE_BYTES', 'media', 'Per-image input byte cap', { advanced: true, restartRequired: false, defaultValue: '8388608' }),
  entry('MEDIA_POST_OUTPUT_BYTES', 'media', 'Encoded slide output cap', { advanced: true, restartRequired: false, defaultValue: '8388608' }),
  entry('MEDIA_POST_DIMENSION', 'media', 'Encoded image max dimension (1..1536)', { advanced: true, restartRequired: false, defaultValue: '1024' }),
  entry('MEDIA_POST_VIDEO_SECONDS', 'media', 'Post video duration cap (1..1800)', { advanced: true, restartRequired: false, defaultValue: '1800' }),
  entry('STT_REQUEST_TIMEOUT_SECONDS', 'voice', 'Voice-note STT deadline seconds (1..120)', { advanced: true, restartRequired: false, defaultValue: '60' }),
  entry('LOW_DISK_WARNING_BYTES', 'logging', 'DATA_DIR free-space warning threshold bytes', { advanced: true, restartRequired: false, defaultValue: '1073741824' }),
  entry('SANDBOX_DISTRO', 'sandbox', 'Build-time sandbox target distro', { advanced: true, restartRequired: true, defaultValue: 'ubuntu' }),
  entry('SANDBOX_STOP_IDLE_SECONDS', 'sandbox', 'Sandbox stop inactivity seconds', { advanced: true, restartRequired: true, defaultValue: '21600' }),
  entry('FAST_LLM_PROVIDER', 'providers', 'Fast casual-turn provider selector', { advanced: true, restartRequired: true, defaultValue: 'openai' }),
  entry('BUILDER_FAST_API_KEY', 'providers', 'Fast Builder API key', { isPassword: true, advanced: true, restartRequired: false }),
  entry('BUILDER_FAST_USER_ID', 'providers', 'Fast Builder user ID', { advanced: true, restartRequired: false }),
  entry('BUILDER_FAST_PRIVATE_KEY', 'providers', 'Fast Builder private key', { isPassword: true, advanced: true, restartRequired: false }),
  entry('BUILDER_FAST_MODEL', 'models', 'Fast Builder model (builder-model)', { advanced: true, restartRequired: false }),
  entry('WORKER_LLM_PROVIDER', 'providers', 'Worker provider selector', { advanced: true, restartRequired: true, defaultValue: 'openai' }),
  entry('BUILDER_WORKER_API_KEY', 'providers', 'Worker Builder API key', { isPassword: true, advanced: true, restartRequired: false }),
  entry('BUILDER_WORKER_USER_ID', 'providers', 'Worker Builder user ID', { advanced: true, restartRequired: false }),
  entry('BUILDER_WORKER_PRIVATE_KEY', 'providers', 'Worker Builder private key', { isPassword: true, advanced: true, restartRequired: false }),
  entry('BUILDER_WORKER_MODEL', 'models', 'Worker Builder model (builder-model)', { advanced: true, restartRequired: false }),
  entry('SUMMARY_LLM_PROVIDER', 'providers', 'Compaction summary provider selector', { advanced: true, restartRequired: true, defaultValue: 'openai' }),
  entry('BUILDER_SUMMARY_API_KEY', 'providers', 'Summary Builder API key', { isPassword: true, advanced: true, restartRequired: false }),
  entry('BUILDER_SUMMARY_USER_ID', 'providers', 'Summary Builder user ID', { advanced: true, restartRequired: false }),
  entry('BUILDER_SUMMARY_PRIVATE_KEY', 'providers', 'Summary Builder private key', { isPassword: true, advanced: true, restartRequired: false }),
  entry('BUILDER_SUMMARY_MODEL', 'models', 'Summary Builder model (builder-model)', { advanced: true, restartRequired: false }),
  entry('LEARNING_LLM_PROVIDER', 'providers', 'Learning reflection provider selector', { advanced: true, restartRequired: true, defaultValue: 'openai' }),
  entry('BUILDER_LEARNING_API_KEY', 'providers', 'Learning Builder API key', { isPassword: true, advanced: true, restartRequired: false }),
  entry('BUILDER_LEARNING_USER_ID', 'providers', 'Learning Builder user ID', { advanced: true, restartRequired: false }),
  entry('BUILDER_LEARNING_PRIVATE_KEY', 'providers', 'Learning Builder private key', { isPassword: true, advanced: true, restartRequired: false }),
  entry('BUILDER_LEARNING_MODEL', 'models', 'Learning Builder model (builder-model)', { advanced: true, restartRequired: false }),
  entry('REVIEW_LLM_PROVIDER', 'providers', 'Reply review / claim-check provider selector', { advanced: true, restartRequired: true, defaultValue: 'openai' }),
  entry('BUILDER_REVIEW_API_KEY', 'providers', 'Review Builder API key', { isPassword: true, advanced: true, restartRequired: false }),
  entry('BUILDER_REVIEW_USER_ID', 'providers', 'Review Builder user ID', { advanced: true, restartRequired: false }),
  entry('BUILDER_REVIEW_PRIVATE_KEY', 'providers', 'Review Builder private key', { isPassword: true, advanced: true, restartRequired: false }),
  entry('BUILDER_REVIEW_MODEL', 'models', 'Review Builder model (builder-model)', { advanced: true, restartRequired: false }),
  entry('ENABLE_WEB_SEARCH', 'search', 'Enable web_search and web_read tools', { advanced: true, restartRequired: false, defaultValue: 'false' }),
  entry('SEARXNG_URL', 'search', 'SearXNG service base URL', { advanced: true, restartRequired: false, defaultValue: 'http://searxng:8080' }),
  entry('WEB_SEARCH_TIMEOUT_MS', 'search', 'Web search HTTP timeout ms (1000..60000)', { advanced: true, restartRequired: false, defaultValue: '15000' }),
  entry('SEARXNG_SECRET', 'search', 'SearXNG secret key', { isPassword: true, advanced: true, restartRequired: true }),
  entry('SEARXNG_IMAGE', 'search', 'SearXNG Docker image', { advanced: true, restartRequired: true, defaultValue: 'searxng/searxng:latest' }),
  entry('WEB_SEARCH_PROVIDER', 'search', 'Web search backend (searxng, deepseek, commandcode)', { advanced: true, restartRequired: false, defaultValue: 'searxng' }),
  entry('WEB_SEARCH_MODEL', 'search', 'Model for commandcode built-in web_search', { advanced: true, restartRequired: false }),
  entry('WEB_TOOLS_BASE_URL', 'search', 'DeepSeek web tools base URL', { advanced: true, restartRequired: false, defaultValue: 'https://api.deepseek.com' }),
  entry('WEB_TOOLS_API_KEY', 'search', 'DeepSeek hosted search/fetch API key', { isPassword: true, advanced: true, restartRequired: false }),
  entry('WEB_READ_PAGE_CHARS', 'search', 'Chars returned per web_read page (1000..20000)', { advanced: true, restartRequired: false, defaultValue: '6000' }),
  entry('ENABLE_PLUGINS', 'plugins', 'Enable in-repo plugin system', { advanced: true, restartRequired: true, defaultValue: 'false' }),
  entry('ENABLED_PLUGINS', 'plugins', 'Comma-separated plugin names to activate', { advanced: true, restartRequired: true }),
  entry('ANIME_DEFAULT_HOST', 'plugins', 'Default SSH host alias for anime plugin', { advanced: true, restartRequired: false }),
  entry('MEMORY_PROVIDER', 'providers', 'Memory provider backend (local or hindsight)', { advanced: true, restartRequired: false, defaultValue: 'local' }),
  entry('HINDSIGHT_API_URL', 'providers', 'Hindsight memory server base URL', { advanced: true, restartRequired: false }),
  entry('HINDSIGHT_API_TOKEN', 'providers', 'Hindsight API bearer token', { isPassword: true, advanced: true, restartRequired: false }),
  entry('HINDSIGHT_BANK_ID', 'providers', 'Hindsight memory bank prefix', { advanced: true, restartRequired: false, defaultValue: 'mochi' }),
  entry('HINDSIGHT_OWNER_BANK_ID', 'providers', 'Optional exact Hindsight bank ID for authenticated owner DMs', { advanced: true, restartRequired: false }),
  entry('HINDSIGHT_SHARE_GROUPS', 'providers', 'Allow group chats to use the shared/owner Hindsight bank', { advanced: true, restartRequired: false, defaultValue: 'false' }),
  entry('HINDSIGHT_TIMEOUT_MS', 'providers', 'Hindsight HTTP timeout ms (1000..30000)', { advanced: true, restartRequired: false, defaultValue: '5000' }),
  entry('HINDSIGHT_RECALL_BUDGET', 'providers', 'Hindsight recall effort budget (low, mid, high)', { advanced: true, restartRequired: false, defaultValue: 'low' }),
  entry('HINDSIGHT_RECALL_MAX_TOKENS', 'providers', 'Hindsight recall max tokens (128..8192)', { advanced: true, restartRequired: false, defaultValue: '1024' }),
  entry('HINDSIGHT_AUTO_RETAIN', 'providers', 'Automatically retain turns in Hindsight', { advanced: true, restartRequired: false, defaultValue: 'true' }),
  entry('GEMINI_DECISIONS_ENABLED', 'providers', 'Enable non-generative Gemini Decisions fast triage', { advanced: true, restartRequired: false, defaultValue: 'true' }),
  entry('GEMINI_DECISIONS_BASE_URL', 'providers', 'Gemini Decisions HTTPS API origin', { advanced: true, restartRequired: false, defaultValue: 'https://generativelanguage.googleapis.com' }),
  entry('GEMINI_DECISIONS_API_KEY', 'providers', 'Gemini Decisions API key (optional; falls back to GEMINI_* keys)', { isPassword: true, advanced: true, restartRequired: false }),
  entry('GEMINI_DECISIONS_MODEL', 'models', 'Gemini Decisions model ID', { advanced: true, restartRequired: false, defaultValue: 'gemini-decision-1' }),
  entry('GEMINI_DECISIONS_TIMEOUT_MS', 'providers', 'Gemini Decisions HTTP timeout ms (1000..30000)', { advanced: true, restartRequired: false, defaultValue: '8000' }),
  entry('GEMINI_IMAGE_ENABLED', 'media', 'Enable Gemini Nano Banana image generation tool', { advanced: true, restartRequired: false, defaultValue: 'true' }),
  entry('GEMINI_IMAGE_BASE_URL', 'providers', 'Gemini image HTTPS API origin', { advanced: true, restartRequired: false, defaultValue: 'https://generativelanguage.googleapis.com' }),
  entry('GEMINI_IMAGE_API_KEY', 'providers', 'Gemini image API key (optional; falls back to GEMINI_* keys)', { isPassword: true, advanced: true, restartRequired: false }),
  entry('GEMINI_IMAGE_MODEL', 'models', 'Gemini image model ID', { advanced: true, restartRequired: false, defaultValue: 'gemini-nano-banana-3' }),
  entry('GEMINI_IMAGE_SIZE', 'models', 'Default Gemini image output size (1K, 2K or 4K)', { advanced: true, restartRequired: false, defaultValue: '1K' }),
  entry('GEMINI_IMAGE_TIMEOUT_SECONDS', 'providers', 'Gemini image generation timeout seconds (10..300)', { advanced: true, restartRequired: false, defaultValue: '120' }),
];

const CATALOG_MAP = new Map<string, EnvCatalogEntry>(
  ENV_CATALOG.map((item) => [item.key, item]),
);

export function maskSecret(value: string): string {
  if (value.length <= 12 || /[\r\n]/.test(value)) {
    return '«redacted-secret»';
  }
  return `«redacted:${value.slice(0, 4)}...${value.slice(-4)}»`;
}

export function isRedactedPreview(value: string): boolean {
  const trimmed = value.trim();
  if (!trimmed) return false;
  if (REDACTED_EXACT_SENTINELS.has(trimmed.toLowerCase())) return true;
  if (REDACTED_EXACT_SENTINELS.has(value)) return true;
  return REDACTED_PREVIEW_PATTERNS.some((pattern) => pattern.test(trimmed));
}

export function isSecretKey(key: string): boolean {
  const known = CATALOG_MAP.get(key);
  if (known) return known.isPassword;
  if (SECRET_KEY_SUFFIX_RE.test(key)) return true;
  // Unrecognized/custom keys default to secret for fail-closed protection.
  return true;
}

function isDenylistedEnvKey(key: string): boolean {
  if (OS_ENV_DENYLIST.has(key)) return true;
  return OS_ENV_DENY_PREFIXES.some((prefix) => key.startsWith(prefix));
}

function validateEnvKey(key: string): void {
  if (typeof key !== 'string') {
    throw new EnvManagerError(
      400,
      'ENV_INVALID_KEY',
      'Environment variable name must match ^[A-Z][A-Z0-9_]{0,127}$.',
    );
  }
  if (isDenylistedEnvKey(key)) {
    throw new EnvManagerError(
      400,
      'ENV_DENYLISTED_KEY',
      `Refusing to modify protected OS/runtime environment variable: ${key}`,
      { field: key },
    );
  }
  if (!ENV_KEY_RE.test(key)) {
    throw new EnvManagerError(
      400,
      'ENV_INVALID_KEY',
      'Environment variable name must match ^[A-Z][A-Z0-9_]{0,127}$.',
      { field: key },
    );
  }
}

function isRegularFile(filePath: string): boolean {
  try {
    const lst = lstatSync(filePath);
    return !lst.isSymbolicLink() && lst.isFile();
  } catch {
    return false;
  }
}

function isTargetWritable(filePath: string): boolean {
  const parent = dirname(filePath);
  try {
    if (!existsSync(parent)) return false;
    const parentStat = statSync(parent);
    if (!parentStat.isDirectory()) return false;
    accessSync(parent, constants.W_OK | constants.X_OK);
    if (existsSync(filePath)) {
      if (!isRegularFile(filePath)) return false;
      accessSync(filePath, constants.W_OK);
    }
    return true;
  } catch {
    return false;
  }
}

function atomicWritePrivate(filePath: string, content: string): void {
  const dir = dirname(filePath);
  if (!existsSync(dir)) {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
  }
  if (existsSync(filePath) && !isRegularFile(filePath)) {
    const err = new Error(`Refusing to write non-regular file: ${filePath}`) as NodeJS.ErrnoException;
    err.code = 'EPERM';
    throw err;
  }
  const tmp = `${filePath}.tmp.${process.pid}.${randomBytes(4).toString('hex')}`;
  let fd: number | undefined;
  try {
    fd = openSync(
      tmp,
      constants.O_WRONLY | constants.O_CREAT | constants.O_TRUNC | constants.O_NOFOLLOW,
      0o600,
    );
    fchmodSync(fd, 0o600);
    writeFileSync(fd, content, 'utf8');
    fsyncSync(fd);
    closeSync(fd);
    fd = undefined;
    renameSync(tmp, filePath);
    try {
      const dirFd = openSync(dir, constants.O_RDONLY);
      try {
        fsyncSync(dirFd);
      } finally {
        closeSync(dirFd);
      }
    } catch {
      // Directory fsync may be unsupported on some filesystems; rename already succeeded.
    }
  } catch (err) {
    if (fd !== undefined) {
      try {
        closeSync(fd);
      } catch {
        // ignore close cleanup failure
      }
    }
    try {
      if (existsSync(tmp)) unlinkSync(tmp);
    } catch {
      // ignore temp cleanup failure
    }
    throw err;
  }
}

function isFallbackFsError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const code = (err as { code?: unknown }).code;
  return typeof code === 'string' && FALLBACK_FS_CODES.has(code);
}

/**
 * Formats a single-line value so dotenv@17.0.0 parses it back identically
 * without silently corrupting quotes, backslashes, or escape sequences.
 */
function formatEnvValue(value: string): string {
  if (value === '') return '';
  const candidates: string[] = [];
  if (!/[\s"'`#$\\]/.test(value)) candidates.push(value);
  if (!value.includes("'")) candidates.push(`'${value}'`);
  if (!value.includes('`')) candidates.push(`\`${value}\``);
  if (!value.includes('"')) candidates.push(`"${value}"`);
  for (const candidate of candidates) {
    if (parseDotenv(`K=${candidate}`).K === value) return candidate;
  }
  throw new EnvManagerError(
    400,
    'ENV_VALIDATION_ERROR',
    'Value contains an unrepresentable combination of quote characters for .env format.',
  );
}

function scanDotenvSpans(normalized: string): DotenvSpan[] {
  const spans: DotenvSpan[] = [];
  let pos = 0;

  while (pos < normalized.length) {
    const lineEndIdx = normalized.indexOf('\n', pos);
    const lineEnd = lineEndIdx === -1 ? normalized.length : lineEndIdx;
    const line = normalized.slice(pos, lineEnd);

    // Blank or comment line: keep untouched.
    if (/^[ \t]*(?:#.*)?$/.test(line)) {
      pos = lineEndIdx === -1 ? normalized.length : lineEndIdx + 1;
      continue;
    }

    const headerRe = /[ \t]*(export[ \t]+)?([\w.-]+)([ \t]*=[ \t]*|:[ \t]+)/y;
    headerRe.lastIndex = pos;
    const headerMatch = headerRe.exec(normalized);
    if (!headerMatch) {
      pos = lineEndIdx === -1 ? normalized.length : lineEndIdx + 1;
      continue;
    }

    const exportPrefix = headerMatch[1] ?? '';
    const key = headerMatch[2] ?? '';
    const separator = headerMatch[3] ?? '=';
    const valStart = headerRe.lastIndex;

    let end = lineEnd;
    let hasNewline = lineEndIdx !== -1;
    let inlineComment = '';

    const firstChar = normalized[valStart];
    if (firstChar === "'" || firstChar === '"' || firstChar === '`') {
      const q = firstChar;
      let i = valStart + 1;
      let closedAt = -1;
      while (i < normalized.length) {
        const ch = normalized[i];
        if (ch === '\\' && normalized[i + 1] === q) {
          i += 2;
          continue;
        }
        if (ch === q) {
          closedAt = i + 1;
          break;
        }
        i += 1;
      }

      if (closedAt !== -1) {
        const closeLineEndIdx = normalized.indexOf('\n', closedAt);
        const closeLineEnd = closeLineEndIdx === -1 ? normalized.length : closeLineEndIdx;
        const afterQuote = normalized.slice(closedAt, closeLineEnd);
        if (/^[ \t]*(?:#[^\n]*)?$/.test(afterQuote)) {
          inlineComment = afterQuote;
          end = closeLineEndIdx === -1 ? normalized.length : closeLineEndIdx + 1;
          hasNewline = closeLineEndIdx !== -1;
          spans.push({
            start: pos,
            end,
            hasNewline,
            key,
            exportPrefix,
            separator,
            inlineComment,
          });
          pos = end;
          continue;
        }
      }
    }

    // Unquoted or non-matching quote fallback: single line up to inline # comment.
    const rest = normalized.slice(valStart, lineEnd);
    const commentMatch = /[ \t]*#[^\n]*$/.exec(rest);
    if (commentMatch) {
      inlineComment = commentMatch[0];
    }
    end = lineEndIdx === -1 ? normalized.length : lineEndIdx + 1;
    spans.push({
      start: pos,
      end,
      hasNewline,
      key,
      exportPrefix,
      separator,
      inlineComment,
    });
    pos = end;
  }

  return spans;
}

function upsertDotenvText(raw: string, key: string, formattedValue: string): string {
  const usesCrLf = raw.includes('\r\n');
  const norm = raw.replace(/\r\n?/g, '\n');
  const spans = scanDotenvSpans(norm);
  const matching = spans.filter((s) => s.key === key);

  let nextNorm: string;
  if (matching.length === 0) {
    const prefix = norm.length === 0 ? '' : norm.endsWith('\n') ? norm : `${norm}\n`;
    nextNorm = `${prefix}${key}=${formattedValue}\n`;
  } else {
    const last = matching[matching.length - 1]!;
    const commentSuffix =
      last.inlineComment.length > 0 &&
      formattedValue.length > 0 &&
      !/^\s/.test(last.inlineComment)
        ? ` ${last.inlineComment}`
        : last.inlineComment;
    const replacement = `${last.exportPrefix}${key}=${formattedValue}${commentSuffix}${
      last.hasNewline ? '\n' : ''
    }`;

    let out = '';
    let cursor = 0;
    for (const span of matching) {
      out += norm.slice(cursor, span.start);
      if (span === last) {
        out += replacement;
      }
      cursor = span.end;
    }
    out += norm.slice(cursor);
    nextNorm = out;
  }

  return usesCrLf ? nextNorm.replace(/\n/g, '\r\n') : nextNorm;
}

function deleteDotenvText(raw: string, key: string): { text: string; changed: boolean } {
  const usesCrLf = raw.includes('\r\n');
  const norm = raw.replace(/\r\n?/g, '\n');
  const spans = scanDotenvSpans(norm);
  const matching = spans.filter((s) => s.key === key);
  if (matching.length === 0) {
    return { text: raw, changed: false };
  }

  let out = '';
  let cursor = 0;
  for (const span of matching) {
    out += norm.slice(cursor, span.start);
    cursor = span.end;
  }
  out += norm.slice(cursor);

  const restored = usesCrLf ? out.replace(/\n/g, '\r\n') : out;
  return { text: restored, changed: true };
}

function readDotenvFileSafe(filePath: string): { exists: boolean; raw: string; parsed: Record<string, string> } {
  if (!isRegularFile(filePath)) {
    return { exists: false, raw: '', parsed: {} };
  }
  try {
    const raw = readFileSync(filePath, 'utf8');
    const parsed = parseDotenv(raw);
    return { exists: true, raw, parsed };
  } catch {
    return { exists: false, raw: '', parsed: {} };
  }
}

function scrubSecretMessage(raw: string, secrets: string[]): string {
  let text = redactCredentials(raw);
  const sorted = secrets
    .filter((s) => s.length > 0)
    .sort((a, b) => b.length - a.length);
  for (const secret of sorted) {
    for (const variant of [secret, encodeURIComponent(secret)]) {
      if (variant) {
        text = text.split(variant).join('[credential redacted]');
      }
    }
  }
  return text.slice(0, 300);
}

export class EnvManager {
  readonly envPath: string;
  readonly advancedPath: string;
  readonly dataDir: string;
  readonly overlayFile: string;
  readonly auditLogPath: string;
  private readonly env: Record<string, string | undefined>;
  private readonly syncProcessEnv: boolean;
  private readonly now: () => number;
  private readonly fetchImpl: typeof fetch;
  private readonly revealMaxAttempts: number;
  private readonly revealWindowMs: number;
  private readonly onAudit?: (event: EnvAuditEvent) => void;
  private readonly revealTimestamps = new Map<string, number[]>();

  constructor(options: EnvManagerOptions = {}) {
    this.env = options.env ?? process.env;
    const rawEnvPath =
      options.envPath ??
      this.env.DOTENV_CONFIG_PATH ??
      process.env.DOTENV_CONFIG_PATH ??
      '.env';
    this.envPath = resolve(rawEnvPath);
    this.advancedPath = options.advancedPath
      ? resolve(options.advancedPath)
      : resolve(this.envPath, '..', '.env.advanced');
    this.dataDir = resolve(options.dataDir ?? this.env.DATA_DIR ?? config.dataDir);
    this.overlayFile = join(this.dataDir, 'env-overlay.json');
    this.auditLogPath = options.auditLogPath
      ? resolve(options.auditLogPath)
      : join(this.dataDir, 'logs', 'env-audit.log');
    this.syncProcessEnv = options.syncProcessEnv ?? true;
    this.now = options.now ?? (() => Date.now());
    this.fetchImpl = options.fetchImpl ?? providerFetch;
    this.revealMaxAttempts = options.revealMaxAttempts ?? DEFAULT_REVEAL_LIMIT;
    this.revealWindowMs = options.revealWindowMs ?? DEFAULT_REVEAL_WINDOW_MS;
    this.onAudit = options.onAudit;

    if (options.syncOverlayOnInit) {
      this.applyOverlayToProcessEnv();
    }
  }

  private readOverlay(): EnvOverlayFile {
    if (!isRegularFile(this.overlayFile)) {
      return { version: 1, set: {}, deleted: [] };
    }
    try {
      const parsed = JSON.parse(readFileSync(this.overlayFile, 'utf8')) as unknown;
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return { version: 1, set: {}, deleted: [] };
      }
      const record = parsed as Record<string, unknown>;
      const setObj: Record<string, string> = {};
      if (record.set && typeof record.set === 'object' && !Array.isArray(record.set)) {
        for (const [k, v] of Object.entries(record.set as Record<string, unknown>)) {
          if (typeof v === 'string') setObj[k] = v;
        }
      }
      const deleted: string[] = Array.isArray(record.deleted)
        ? record.deleted.filter((k): k is string => typeof k === 'string')
        : [];
      return { version: 1, set: setObj, deleted };
    } catch {
      return { version: 1, set: {}, deleted: [] };
    }
  }

  private writeOverlay(overlay: EnvOverlayFile): void {
    const normalized: EnvOverlayFile = {
      version: 1,
      set: overlay.set,
      deleted: [...new Set(overlay.deleted)],
    };
    atomicWritePrivate(this.overlayFile, JSON.stringify(normalized, null, 2) + '\n');
  }

  applyOverlayToProcessEnv(): void {
    const overlay = this.readOverlay();
    for (const [k, v] of Object.entries(overlay.set)) {
      if (ENV_KEY_RE.test(k) && !isDenylistedEnvKey(k)) {
        this.env[k] = v;
      }
    }
    for (const k of overlay.deleted) {
      if (ENV_KEY_RE.test(k) && !isDenylistedEnvKey(k)) {
        delete this.env[k];
      }
    }
  }

  private resolveEffectiveValues(): {
    values: Map<string, { value: string; source: EnvValueSource }>;
    envMap: Record<string, string>;
    advMap: Record<string, string>;
    overlay: EnvOverlayFile;
  } {
    const advFile = readDotenvFileSafe(this.advancedPath);
    const envFile = readDotenvFileSafe(this.envPath);
    const overlay = this.readOverlay();

    const values = new Map<string, { value: string; source: EnvValueSource }>();

    for (const [k, v] of Object.entries(advFile.parsed)) {
      values.set(k, { value: v, source: 'advanced' });
    }
    for (const [k, v] of Object.entries(envFile.parsed)) {
      values.set(k, { value: v, source: 'env' });
    }
    for (const [k, v] of Object.entries(overlay.set)) {
      values.set(k, { value: v, source: 'overlay' });
    }
    for (const k of overlay.deleted) {
      values.delete(k);
    }

    // Shell / process.env wins if defined and different from file/overlay value,
    // or if not defined in files/overlay at all.
    for (const [k, v] of Object.entries(this.env)) {
      if (v === undefined) continue;
      if (isDenylistedEnvKey(k) || !ENV_KEY_RE.test(k)) continue;
      const existing = values.get(k);
      if (!existing || existing.value !== v) {
        values.set(k, { value: v, source: 'process' });
      }
    }

    return {
      values,
      envMap: envFile.parsed,
      advMap: advFile.parsed,
      overlay,
    };
  }

  private isOverlayWritable(): boolean {
    if (existsSync(this.overlayFile)) {
      return isTargetWritable(this.overlayFile);
    }
    if (existsSync(this.dataDir)) {
      try {
        accessSync(this.dataDir, constants.W_OK | constants.X_OK);
        return true;
      } catch {
        return false;
      }
    }
    // Check nearest existing ancestor directory for creatable dataDir.
    let probe = dirname(this.dataDir);
    while (probe && !existsSync(probe)) {
      const next = dirname(probe);
      if (next === probe) break;
      probe = next;
    }
    try {
      accessSync(probe, constants.W_OK | constants.X_OK);
      return true;
    } catch {
      return false;
    }
  }

  listEnv(options: EnvListOptions = {}): EnvListResult {
    const includeAdvanced = options.includeAdvanced ?? true;
    const filterCategory = options.category;
    const { values, overlay } = this.resolveEffectiveValues();

    const dotenvWritable = isTargetWritable(this.envPath);
    const overlayWritable = this.isOverlayWritable();
    const writable = dotenvWritable || overlayWritable;
    const usingOverlay =
      !dotenvWritable ||
      Object.keys(overlay.set).length > 0 ||
      overlay.deleted.length > 0;

    const entries: EnvKeyEntry[] = [];
    const seen = new Set<string>();

    for (const item of ENV_CATALOG) {
      seen.add(item.key);
      if (!includeAdvanced && item.advanced) continue;
      if (filterCategory && item.category !== filterCategory) continue;

      const resolved = values.get(item.key);
      const rawValue = resolved?.value;
      const isSet = rawValue !== undefined && rawValue.length > 0;
      const source: EnvValueSource = resolved ? resolved.source : 'unset';

      entries.push({
        key: item.key,
        value: item.isPassword ? null : (rawValue ?? null),
        isSet,
        maskedPreview: item.isPassword && isSet && rawValue !== undefined ? maskSecret(rawValue) : null,
        category: item.category,
        description: item.description,
        isPassword: item.isPassword,
        advanced: item.advanced,
        custom: false,
        restartRequired: item.restartRequired,
        source,
        defaultValue: item.defaultValue,
      });
    }

    // Include custom / unrecognized keys found in .env, .env.advanced, or overlay
    // (skip unrelated ambient OS env vars unless present in files/overlay).
    const advFile = readDotenvFileSafe(this.advancedPath);
    const envFile = readDotenvFileSafe(this.envPath);
    const customCandidates = new Set<string>([
      ...Object.keys(envFile.parsed),
      ...Object.keys(advFile.parsed),
      ...Object.keys(overlay.set),
    ]);

    for (const key of [...customCandidates].sort()) {
      if (seen.has(key)) continue;
      if (!ENV_KEY_RE.test(key) || isDenylistedEnvKey(key)) continue;
      if (filterCategory && filterCategory !== 'custom') continue;

      const resolved = values.get(key);
      const rawValue = resolved?.value;
      const isSet = rawValue !== undefined && rawValue.length > 0;
      const source: EnvValueSource = resolved ? resolved.source : 'unset';
      const inAdvOnly = !(key in envFile.parsed) && key in advFile.parsed;

      entries.push({
        key,
        value: null, // Custom keys always treated as secret (isPassword: true)
        isSet,
        maskedPreview: isSet && rawValue !== undefined ? maskSecret(rawValue) : null,
        category: 'custom',
        description: 'Custom environment variable',
        isPassword: true,
        advanced: inAdvOnly,
        custom: true,
        restartRequired: false,
        source,
        defaultValue: '',
      });
    }

    return {
      keys: entries,
      file: this.envPath,
      advancedFile: this.advancedPath,
      writable,
      dotenvWritable,
      usingOverlay,
      overlayFile: this.overlayFile,
    };
  }

  setEnv(key: string, value: string, options?: EnvSetOptions): EnvSetResult {
    validateEnvKey(key);

    if (typeof value !== 'string') {
      throw new EnvManagerError(400, 'ENV_INVALID_VALUE', 'Environment variable value must be a string.', {
        field: key,
      });
    }
    if (/[\x00-\x1f\x7f]/.test(value)) {
      throw new EnvManagerError(
        400,
        'ENV_INVALID_VALUE',
        'Environment variable value must not contain NUL, newline, or control characters.',
        { field: key },
      );
    }
    if (isRedactedPreview(value)) {
      throw new EnvManagerError(
        400,
        'ENV_REDACTED_VALUE',
        'Refusing to save a redacted credential preview; re-enter the full secret to replace it.',
        { field: key },
      );
    }

    const catalogEntry = CATALOG_MAP.get(key);
    const password = isSecretKey(key);
    const restartRequired = catalogEntry?.restartRequired ?? false;

    const envFile = readDotenvFileSafe(this.envPath);
    const advFile = readDotenvFileSafe(this.advancedPath);

    let preferredTarget: 'env' | 'advanced';
    if (options?.target === 'advanced' || options?.target === 'env') {
      preferredTarget = options.target;
    } else if (key in envFile.parsed) {
      preferredTarget = 'env';
    } else if (key in advFile.parsed) {
      preferredTarget = 'advanced';
    } else if (catalogEntry?.advanced) {
      preferredTarget = 'advanced';
    } else {
      preferredTarget = 'env';
    }

    const targetFilePath = preferredTarget === 'advanced' ? this.advancedPath : this.envPath;
    const targetFileRaw = preferredTarget === 'advanced' ? advFile.raw : envFile.raw;
    const formatted = formatEnvValue(value);

    let writtenTarget: 'env' | 'advanced' | 'overlay';
    if (isTargetWritable(targetFilePath)) {
      try {
        const nextRaw = upsertDotenvText(targetFileRaw, key, formatted);
        atomicWritePrivate(targetFilePath, nextRaw);
        writtenTarget = preferredTarget;

        // Clean any stale overlay entry for this key so direct file edit takes effect cleanly.
        if (existsSync(this.overlayFile)) {
          const overlay = this.readOverlay();
          if (key in overlay.set || overlay.deleted.includes(key)) {
            delete overlay.set[key];
            overlay.deleted = overlay.deleted.filter((k) => k !== key);
            this.writeOverlay(overlay);
          }
        }
      } catch (err) {
        if (!isFallbackFsError(err)) throw err;
        writtenTarget = this.writeKeyToOverlay(key, value);
      }
    } else {
      writtenTarget = this.writeKeyToOverlay(key, value);
    }

    if (this.syncProcessEnv) {
      this.env[key] = value;
    }

    logger.info({ event: 'owner_env_set', key, target: writtenTarget }, `env/set: ${key}`);

    const isSet = value.length > 0;
    return {
      key,
      isSet,
      maskedPreview: password && isSet ? maskSecret(value) : null,
      restartRequired,
      target: writtenTarget,
    };
  }

  private writeKeyToOverlay(key: string, value: string): 'overlay' {
    const overlay = this.readOverlay();
    overlay.set[key] = value;
    overlay.deleted = overlay.deleted.filter((k) => k !== key);
    this.writeOverlay(overlay);
    return 'overlay';
  }

  deleteEnv(key: string): EnvDeleteResult {
    validateEnvKey(key);

    const catalogEntry = CATALOG_MAP.get(key);
    const restartRequired = catalogEntry?.restartRequired ?? false;

    let deleted = false;
    let needsTombstone = false;

    for (const path of [this.envPath, this.advancedPath]) {
      const file = readDotenvFileSafe(path);
      if (!file.exists || !(key in file.parsed)) continue;

      if (isTargetWritable(path)) {
        try {
          const next = deleteDotenvText(file.raw, key);
          if (next.changed) {
            atomicWritePrivate(path, next.text);
            deleted = true;
          }
        } catch (err) {
          if (!isFallbackFsError(err)) throw err;
          needsTombstone = true;
        }
      } else {
        needsTombstone = true;
      }
    }

    const overlay = this.readOverlay();
    let overlayChanged = false;
    if (key in overlay.set) {
      delete overlay.set[key];
      overlayChanged = true;
      deleted = true;
    }
    if (needsTombstone && !overlay.deleted.includes(key)) {
      overlay.deleted.push(key);
      overlayChanged = true;
      deleted = true;
    }
    if (overlayChanged) {
      this.writeOverlay(overlay);
    }

    if (this.env[key] !== undefined) {
      deleted = true;
    }
    if (this.syncProcessEnv) {
      delete this.env[key];
    }

    if (deleted) {
      logger.info({ event: 'owner_env_deleted', key }, `env/delete: ${key}`);
    }

    return {
      key,
      deleted,
      restartRequired,
    };
  }

  revealEnv(key: string, actor = 'web'): EnvRevealResult {
    const safeActor = actor || 'web';
    const currentTime = this.now();

    // Enforce sliding-window rate limit BEFORE key lookup to prevent key enumeration.
    const existingTimestamps = this.revealTimestamps.get(safeActor) ?? [];
    const activeWindow = existingTimestamps.filter(
      (ts) => currentTime - ts < this.revealWindowMs,
    );
    if (activeWindow.length >= this.revealMaxAttempts) {
      const oldest = activeWindow[0]!;
      const retryAfterSeconds = Math.max(
        1,
        Math.ceil((oldest + this.revealWindowMs - currentTime) / 1000),
      );
      this.revealTimestamps.set(safeActor, activeWindow);
      throw new EnvManagerError(
        429,
        'ENV_RATE_LIMITED',
        'Too many secret reveal requests. Try again shortly.',
        { retryAfterSeconds },
      );
    }
    activeWindow.push(currentTime);
    this.revealTimestamps.set(safeActor, activeWindow);

    if (typeof key !== 'string' || !ENV_KEY_RE.test(key)) {
      throw new EnvManagerError(
        400,
        'ENV_INVALID_KEY',
        'Environment variable name must match ^[A-Z][A-Z0-9_]{0,127}$.',
        { field: typeof key === 'string' ? key : undefined },
      );
    }

    const { values } = this.resolveEffectiveValues();
    const resolved = values.get(key);
    if (!resolved || resolved.value.length === 0) {
      throw new EnvManagerError(
        404,
        'ENV_KEY_NOT_FOUND',
        `Environment variable ${key} is not set.`,
        { field: key },
      );
    }

    const scrubbedActor = redactCredentials(safeActor);
    const auditRecord: EnvAuditEvent = {
      ts: new Date(currentTime).toISOString(),
      event: 'owner_env_reveal',
      action: 'env/reveal',
      key,
      actor: scrubbedActor,
    };

    logger.info(
      { event: 'owner_env_reveal', key, actor: scrubbedActor },
      `env/reveal: ${key}`,
    );

    const auditDir = dirname(this.auditLogPath);
    mkdirSync(auditDir, { recursive: true, mode: 0o700 });
    appendFileSync(this.auditLogPath, JSON.stringify(auditRecord) + '\n', {
      encoding: 'utf8',
      mode: 0o600,
    });
    try {
      chmodSync(this.auditLogPath, 0o600);
    } catch {
      // ignore chmod errors on special filesystems
    }

    this.onAudit?.(auditRecord);

    return {
      key,
      value: resolved.value,
    };
  }

  async validateProviderKey(
    provider: string,
    options: ValidateProviderKeyOptions = {},
  ): Promise<ProviderKeyValidationResult> {
    if (options.apiKey !== undefined && isRedactedPreview(options.apiKey)) {
      throw new EnvManagerError(
        400,
        'ENV_REDACTED_VALUE',
        'Refusing to validate a redacted credential preview; re-enter the full secret to validate it.',
        { field: 'apiKey' },
      );
    }
    if (options.privateKey !== undefined && isRedactedPreview(options.privateKey)) {
      throw new EnvManagerError(
        400,
        'ENV_REDACTED_VALUE',
        'Refusing to validate a redacted credential preview; re-enter the full secret to validate it.',
        { field: 'privateKey' },
      );
    }

    const normalizedProvider = provider.trim();
    const { values } = this.resolveEffectiveValues();
    const envVal = (k: string): string => values.get(k)?.value ?? '';

    const shouldProbe = options.probe ?? true;
    const boundedTimeoutMs = Math.min(Math.max(options.timeoutMs ?? 5000, 500), 15_000);

    // Resolve role mapping.
    const openaiRoleAlias: Record<string, ProviderPart> = {
      chat: 'chat',
      openai: 'chat',
      anthropic: 'chat',
      fast: 'fast',
      worker: 'worker',
      summary: 'summary',
      learning: 'learning',
      review: 'review',
      live: 'live',
      voiceBackend: 'voiceBackend',
      embedding: 'embedding',
      transcription: 'transcription',
      speech: 'speech',
    };

    const role = openaiRoleAlias[normalizedProvider];
    const isSpecialProvider = ['builder', 'gemini_video', 'gemini', 'stt', 'xai_voice', 'web_tools', 'deepseek_web'].includes(
      normalizedProvider,
    );

    if (!role && !isSpecialProvider) {
      throw new EnvManagerError(
        400,
        'ENV_VALIDATION_ERROR',
        `Unsupported provider role: ${normalizedProvider}`,
        { field: 'provider' },
      );
    }

    const rawSecrets = [options.apiKey ?? '', options.privateKey ?? ''];

    try {
      // 1. Builder provider
      if (normalizedProvider === 'builder') {
        const part: GenerationPart = options.part ?? 'chat';
        const prefix = part === 'chat' ? 'BUILDER' : `BUILDER_${part.toUpperCase()}`;
        const apiKey = (options.apiKey ?? envVal(`${prefix}_API_KEY`)).trim();
        const userId = (options.userId ?? envVal(`${prefix}_USER_ID`)).trim();
        const privateKey = (options.privateKey ?? envVal(`${prefix}_PRIVATE_KEY`)).trim();
        const model = (options.model ?? envVal(`${prefix}_MODEL`)) || 'builder-model';
        rawSecrets.push(apiKey, privateKey);

        validateBuilder(part, {
          provider: 'builder',
          apiKey,
          userId,
          privateKey,
          model,
        });

        return {
          valid: true,
          provider: normalizedProvider,
          formatValid: true,
          checked: false,
          note: 'Format validated; live probe skipped for Builder endpoint',
        };
      }

      // 2. Gemini video provider
      if (normalizedProvider === 'gemini_video' || normalizedProvider === 'gemini') {
        const apiKey = options.apiKey ?? envVal('GEMINI_VIDEO_KEY');
        const baseUrl = (options.baseUrl ?? envVal('GEMINI_VIDEO_BASE_URL')).trim();
        const model = (options.model ?? envVal('GEMINI_VIDEO_MODEL')).trim();
        rawSecrets.push(apiKey);

        if (!apiKey.trim() || apiKey !== apiKey.trim() || /[\r\n\x00-\x1f\x7f]/.test(apiKey)) {
          throw new Error('GEMINI_VIDEO_KEY must be non-empty without whitespace padding or control characters');
        }
        let parsedUrl: URL;
        try {
          parsedUrl = new URL(baseUrl);
        } catch {
          throw new Error('GEMINI_VIDEO_BASE_URL must be a valid HTTPS origin');
        }
        if (
          parsedUrl.protocol !== 'https:' ||
          parsedUrl.username ||
          parsedUrl.password ||
          parsedUrl.search ||
          parsedUrl.hash ||
          parsedUrl.pathname !== '/' ||
          (parsedUrl.port && parsedUrl.port !== '443')
        ) {
          throw new Error('GEMINI_VIDEO_BASE_URL must be a credential-free HTTPS origin');
        }
        if (model && !/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/.test(model)) {
          throw new Error('GEMINI_VIDEO_MODEL contains invalid characters');
        }

        if (!shouldProbe) {
          return {
            valid: true,
            provider: normalizedProvider,
            formatValid: true,
            checked: false,
          };
        }

        return await this.probeEndpoint(
          normalizedProvider,
          `${parsedUrl.origin}/v1beta/models`,
          { 'x-goog-api-key': apiKey },
          boundedTimeoutMs,
          rawSecrets,
        );
      }

      // 3. STT provider
      if (normalizedProvider === 'stt') {
        const apiKey = options.apiKey ?? envVal('STT_KEY');
        const baseUrl = providerUrl(options.baseUrl ?? envVal('STT_URL'), 'STT_URL');
        const model = options.model ?? envVal('STT_MODEL');
        const style = options.apiStyle ?? envVal('STT_API_STYLE');
        rawSecrets.push(apiKey);

        if (!apiKey.trim() || apiKey !== apiKey.trim() || /[\x00-\x1f\x7f]/.test(apiKey)) {
          throw new Error('STT_KEY is required without control characters');
        }
        if (model && (model.length > 200 || /[\x00-\x20\x7f]/.test(model))) {
          throw new Error('STT_MODEL is invalid');
        }
        if (style) {
          transcriptionApiStyle(style, 'STT_API_STYLE', (field) => new Error(field));
        }

        if (!shouldProbe) {
          return {
            valid: true,
            provider: normalizedProvider,
            formatValid: true,
            checked: false,
          };
        }

        // Native Gemini lists models under /v1beta with its own key header, never a bearer token.
        const gemini = style?.trim() === 'gemini';
        const modelsUrl = gemini ? `${baseUrl.replace(/\/v1(?:beta)?$/, '')}/v1beta/models` : baseUrl.endsWith('/v1') ? `${baseUrl}/models` : `${baseUrl}/v1/models`;
        return await this.probeEndpoint(
          normalizedProvider,
          modelsUrl,
          gemini ? { 'x-goog-api-key': apiKey } : { Authorization: `Bearer ${apiKey}` },
          boundedTimeoutMs,
          rawSecrets,
        );
      }

      // 4. Web tools (DeepSeek search/fetch)
      if (normalizedProvider === 'web_tools' || normalizedProvider === 'deepseek_web') {
        const apiKey = options.apiKey ?? envVal('WEB_TOOLS_API_KEY');
        const baseUrl = endpoint(
          options.baseUrl ?? (envVal('WEB_TOOLS_BASE_URL') || 'https://api.deepseek.com'),
          'WEB_TOOLS_BASE_URL',
        );
        rawSecrets.push(apiKey);

        if (!apiKey.trim() || apiKey !== apiKey.trim() || /[\x00-\x1f\x7f]/.test(apiKey)) {
          throw new Error('WEB_TOOLS_API_KEY is required without control characters');
        }

        if (!shouldProbe) {
          return {
            valid: true,
            provider: normalizedProvider,
            formatValid: true,
            checked: false,
          };
        }

        return await this.probeEndpoint(
          normalizedProvider,
          `${baseUrl}/models`,
          { Authorization: `Bearer ${apiKey}` },
          boundedTimeoutMs,
          rawSecrets,
        );
      }

      // 5. xAI voice (WebSocket Realtime)
      if (normalizedProvider === 'xai_voice') {
        const apiKey = options.apiKey ?? envVal('XAI_VOICE_API_KEY');
        const baseUrl = providerUrl(
          options.baseUrl ?? (envVal('XAI_VOICE_BASE_URL') || 'https://api.x.ai/v1'),
          'XAI_VOICE_BASE_URL',
        );
        rawSecrets.push(apiKey);

        if (!apiKey.trim() || apiKey !== apiKey.trim() || /[\x00-\x1f\x7f]/.test(apiKey)) {
          throw new Error('XAI_VOICE_API_KEY is required without control characters');
        }
        void baseUrl;

        return {
          valid: true,
          provider: normalizedProvider,
          formatValid: true,
          checked: false,
          note: 'Format validated; live probe skipped for WS endpoint',
        };
      }

      // 6. Standard OpenAI / Anthropic-compatible ProviderPart roles
      const part = role!;
      const prefix = providerNames[part];
      const apiKey = options.apiKey ?? envVal(`${prefix}_API_KEY`);
      rawSecrets.push(apiKey);

      const defaultBaseUrls: Partial<Record<ProviderPart, string>> = {
        chat: normalizedProvider === 'anthropic' ? 'https://api.anthropic.com/v1' : 'https://api.openai.com/v1',
        worker: 'https://api.openai.com/v1',
        summary: 'https://api.openai.com/v1',
        learning: 'https://api.openai.com/v1',
        review: 'https://api.openai.com/v1',
        live: 'https://api.openai.com/v1',
        voiceBackend: 'https://api.openai.com/v1',
      };

      const rawBaseUrl =
        options.baseUrl ?? (envVal(`${prefix}_BASE_URL`) || defaultBaseUrls[part] || '');
      const baseUrl = providerUrl(rawBaseUrl, `${prefix}_BASE_URL`, part === 'live');
      const model = options.model ?? envVal(`${prefix}_MODEL`);
      const apiStyle = (options.apiStyle ?? envVal(`${prefix}_API_STYLE`)).trim() || undefined;

      if (!apiKey.trim() || apiKey !== apiKey.trim() || /[\x00-\x1f\x7f]/.test(apiKey)) {
        throw new Error(`${prefix}_API_KEY is required without whitespace padding or control characters`);
      }
      if (apiStyle !== undefined && !['responses', 'chat', 'anthropic'].includes(apiStyle)) {
        throw new Error(`${prefix}_API_STYLE must be responses, chat, or anthropic`);
      }
      if (model.trim()) {
        validateProvider(part, {
          baseUrl,
          apiKey,
          model,
          ...(apiStyle ? { apiStyle } : {}),
        });
      }

      if (part === 'live') {
        return {
          valid: true,
          provider: normalizedProvider,
          formatValid: true,
          checked: false,
          note: 'Format validated; live probe skipped for WS endpoint',
        };
      }

      if (!shouldProbe) {
        return {
          valid: true,
          provider: normalizedProvider,
          formatValid: true,
          checked: false,
        };
      }

      const isAnthropic = normalizedProvider === 'anthropic' || apiStyle === 'anthropic';
      const probeHeaders: Record<string, string> = isAnthropic
        ? { 'x-api-key': apiKey, 'anthropic-version': '2023-06-01' }
        : { Authorization: `Bearer ${apiKey}` };
      const probeBase = baseUrl.replace(/\/$/, '');

      return await this.probeEndpoint(
        normalizedProvider,
        `${probeBase}/models`,
        probeHeaders,
        boundedTimeoutMs,
        rawSecrets,
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Validation failed';
      return {
        valid: false,
        provider: normalizedProvider,
        formatValid: false,
        checked: false,
        error: scrubSecretMessage(msg, rawSecrets),
      };
    }
  }

  private async probeEndpoint(
    provider: string,
    url: string,
    headers: Record<string, string>,
    timeoutMs: number,
    secrets: string[],
  ): Promise<ProviderKeyValidationResult> {
    try {
      const res = await this.fetchImpl(url, {
        method: 'GET',
        headers,
        redirect: 'error',
        signal: AbortSignal.timeout(timeoutMs),
      });

      if (res.status >= 200 && res.status < 300) {
        let models: string[] | undefined;
        try {
          const payload = (await res.json()) as { data?: Array<{ id?: unknown }> };
          if (Array.isArray(payload?.data)) {
            const ids = payload.data
              .map((item) => (typeof item?.id === 'string' ? item.id : null))
              .filter((id): id is string => id !== null)
              .slice(0, 100);
            models = ids;
          }
        } catch {
          // Non-JSON 2xx response is still considered valid/reachable.
        }
        return {
          valid: true,
          provider,
          formatValid: true,
          checked: true,
          reachable: true,
          status: res.status,
          ...(models !== undefined ? { models } : {}),
        };
      }

      await res.body?.cancel().catch(() => {});

      if (res.status === 401 || res.status === 403) {
        return {
          valid: false,
          provider,
          formatValid: true,
          checked: true,
          reachable: true,
          status: res.status,
          error: `Provider rejected credentials (HTTP ${res.status})`,
        };
      }

      if (res.status === 404 || res.status === 405) {
        return {
          valid: true,
          provider,
          formatValid: true,
          checked: true,
          reachable: true,
          status: res.status,
          note: 'Endpoint reachable; /models listing unsupported',
        };
      }

      return {
        valid: false,
        provider,
        formatValid: true,
        checked: true,
        reachable: true,
        status: res.status,
        error: `Provider probe returned HTTP ${res.status}`,
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Network error during provider probe';
      return {
        valid: false,
        provider,
        formatValid: true,
        checked: true,
        reachable: false,
        error: scrubSecretMessage(msg, secrets),
      };
    }
  }
}
