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
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { randomBytes } from 'node:crypto';
import { isIP } from 'node:net';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { config, endpoint, expandPath, sizeBytes } from './config.js';
import { hasCredentials, redactCredentials } from './credentials.js';
import type { EnvManager } from './env-manager.js';
import { logger } from './logger.js';
import { ownerId } from './owner-id.js';
import { providerUrl } from './provider-settings.js';
import { validateTimeZone } from './time-context.js';

/**
 * The process environment is process-wide, while a profile-scoped ConfigManager is a throwaway.
 * Keep the pre-override values here so any manager that applied an override can restore the real
 * baseline when the override is reset, regardless of which instance applied it first.
 */
const BOOT_ENV_BASELINE = new Map<string, string | undefined>();
const baselineKey = (filePath: string, envVar: string): string => `${filePath}\0${envVar}`;

export type ConfigHttpStatus = 400 | 404 | 413;

export type ConfigErrorCode =
  | 'CONFIG_VALIDATION_ERROR'
  | 'CONFIG_SECRET_REJECTED'
  | 'CONFIG_NOT_FOUND';

export class ConfigManagerError extends Error {
  readonly statusCode: ConfigHttpStatus;
  readonly code: ConfigErrorCode;
  readonly field?: string;

  constructor(
    statusCode: ConfigHttpStatus,
    code: ConfigErrorCode,
    message: string,
    field?: string,
  ) {
    super(message);
    this.name = 'ConfigManagerError';
    this.statusCode = statusCode;
    this.code = code;
    if (field !== undefined) this.field = field;
  }

  toJSON(): { error: string; code: ConfigErrorCode; field?: string } {
    return {
      error: this.message,
      code: this.code,
      ...(this.field !== undefined ? { field: this.field } : {}),
    };
  }
}

export type ConfigCategoryId =
  | 'general'
  | 'chat'
  | 'models'
  | 'providers'
  | 'sandbox'
  | 'memory'
  | 'security'
  | 'voice'
  | 'logging'
  | 'channels'
  | 'dashboard';

export interface ConfigCategoryMeta {
  readonly id: ConfigCategoryId;
  readonly label: string;
  readonly description: string;
}

export type ConfigFieldType =
  | 'string'
  | 'integer'
  | 'number'
  | 'boolean'
  | 'enum'
  | 'string[]'
  | 'record';

export type ConfigFieldValidator =
  | 'timezone'
  | 'httpUrlOrEmpty'
  | 'wsOrHttpUrlOrEmpty'
  | 'httpsOriginOrEmpty'
  | 'sizeBytes'
  | 'ownerIdOrEmpty'
  | 'ipOrEmpty'
  | 'absolutePathOrEmpty'
  | 'ownerTimeZones';

export type ConfigFieldValue = string | number | boolean | string[] | Record<string, string>;

export interface ConfigFieldDescriptor {
  readonly key: string;
  readonly path: string;
  readonly category: ConfigCategoryId;
  readonly label: string;
  readonly description: string;
  readonly type: ConfigFieldType;
  readonly defaultValue: ConfigFieldValue;
  readonly options?: readonly string[];
  readonly min?: number;
  readonly max?: number;
  readonly maxBytes?: number;
  readonly pattern?: string;
  readonly validator?: ConfigFieldValidator;
  readonly envVar?: string;
  readonly hotReloadable: boolean;
  readonly restartRequired: boolean;
  readonly secret: false;
}

export interface ConfigSchemaResult {
  categories: ConfigCategoryMeta[];
  fields: ConfigFieldDescriptor[];
}

export type ConfigValueSource = 'override' | 'env' | 'default';

export interface ResolvedConfigField {
  value: ConfigFieldValue;
  source: ConfigValueSource;
  envVar?: string;
}

export interface ConfigWithSourcesResult {
  config: Record<string, unknown>;
  sources: Record<string, Record<string, ConfigValueSource>>;
  envVars: Record<string, Record<string, string>>;
}

export interface ConfigUpdateResult {
  config: Record<string, unknown>;
  applied: string[];
  restartRequired: string[];
}

export interface ConfigRawResult {
  raw: string;
  format: 'json';
  path: string;
  exists: boolean;
}

export interface ConfigResetScope {
  category?: string;
  keys?: string[];
  paths?: string[];
}

export interface ConfigResetPreviewResult {
  config: Record<string, unknown>;
  resetKeys: string[];
}

export interface ConfigResetResult extends ConfigUpdateResult {
  resetKeys: string[];
}

export interface ConfigBootLogger {
  info(obj: Record<string, unknown>, msg: string): void;
  warn(obj: Record<string, unknown>, msg: string): void;
  debug?(obj: Record<string, unknown>, msg: string): void;
}

export interface ConfigBootApplyResult {
  applied: string[];
  skipped: string[];
  parseError?: string;
}

export interface ConfigManagerOptions {
  dataDir?: string;
  filePath?: string;
  configFilePath?: string;
  runtimeConfig?: typeof config | undefined;
  envManager?: EnvManager;
  loggerLevelSetter?: (level: string) => void;
  bootLogger?: ConfigBootLogger;
  maxBytes?: number;
}

const CATEGORIES: readonly ConfigCategoryMeta[] = [
  { id: 'general', label: 'General', description: 'Identity, persona paths, timezone, and plugins' },
  { id: 'chat', label: 'Chat', description: 'Conversation style, batching, limits, and media flags' },
  { id: 'models', label: 'Models', description: 'Model IDs, reasoning effort, context budgets, and workers' },
  { id: 'providers', label: 'Providers', description: 'Non-secret provider endpoints, API styles, and search URLs' },
  { id: 'sandbox', label: 'Sandbox', description: 'Container resource limits, images, and network boundaries' },
  { id: 'memory', label: 'Memory', description: 'Lesson learning, owner profiling, and reply review settings' },
  { id: 'security', label: 'Security', description: 'Local devices, desktop gateway, and web access endpoints' },
  { id: 'voice', label: 'Voice & Media', description: 'Discord voice bridge, TTS/STT options, and media caps' },
  { id: 'logging', label: 'Logging', description: 'Log verbosity, event journal, and disk warning thresholds' },
  { id: 'channels', label: 'Channels', description: 'Telegram, Discord, and WhatsApp transport configuration' },
  { id: 'dashboard', label: 'Dashboard', description: 'Web UI theme, typography, layout, and display preferences' },
];

const CATEGORY_IDS = new Set<string>(CATEGORIES.map((c) => c.id));

const DANGEROUS_KEYS = new Set<string>(['__proto__', 'constructor', 'prototype']);

const SECRET_KEY_RE = /api[_-]?key|private[_-]?key|token|secret|password|credential/i;

const DEFAULT_MAX_BYTES = 262_144;

function f(
  category: ConfigCategoryId,
  key: string,
  label: string,
  description: string,
  type: ConfigFieldType,
  defaultValue: ConfigFieldValue,
  opts: {
    options?: readonly string[];
    min?: number;
    max?: number;
    maxBytes?: number;
    pattern?: string;
    validator?: ConfigFieldValidator;
    envVar?: string;
    hotReloadable: boolean;
  },
): ConfigFieldDescriptor {
  return {
    key,
    path: `${category}.${key}`,
    category,
    label,
    description,
    type,
    defaultValue,
    ...(opts.options ? { options: opts.options } : {}),
    ...(opts.min !== undefined ? { min: opts.min } : {}),
    ...(opts.max !== undefined ? { max: opts.max } : {}),
    ...(opts.maxBytes !== undefined ? { maxBytes: opts.maxBytes } : {}),
    ...(opts.pattern !== undefined ? { pattern: opts.pattern } : {}),
    ...(opts.validator !== undefined ? { validator: opts.validator } : {}),
    ...(opts.envVar !== undefined ? { envVar: opts.envVar } : {}),
    hotReloadable: opts.hotReloadable,
    restartRequired: !opts.hotReloadable,
    secret: false,
  };
}

const REASONING_EFFORTS = ['none', 'low', 'medium', 'high', 'xhigh', 'max'] as const;
const API_STYLES = ['', 'responses', 'chat', 'anthropic'] as const;
const LLM_PROVIDERS = ['openai', 'builder'] as const;

export const CONFIG_SCHEMA_FIELDS: readonly ConfigFieldDescriptor[] = [
  // === 1. general ===
  f('general', 'botName', 'Bot Name', 'Display name override ({{BOT_NAME}})', 'string', 'Kamakura', { envVar: 'BOT_NAME', hotReloadable: false, maxBytes: 256 }),
  f('general', 'personality', 'Personality', 'Additional operator personality text', 'string', '', { envVar: 'BOT_PERSONALITY', hotReloadable: false, maxBytes: 16384 }),
  f('general', 'systemPrompt', 'System Prompt', 'Inline system presentation override', 'string', '', { envVar: 'SYSTEM_PROMPT', hotReloadable: false, maxBytes: 32768 }),
  f('general', 'systemPromptPath', 'System Prompt Path', 'System prompt file path inside core', 'string', '', { envVar: 'SYSTEM_PROMPT_PATH', hotReloadable: false, maxBytes: 1024 }),
  f('general', 'persona', 'Persona Path', 'Persona markdown path inside core', 'string', './persona.md', { envVar: 'PERSONA_PATH', hotReloadable: false, maxBytes: 1024 }),
  f('general', 'personaText', 'Persona Text', 'Inline persona fallback text', 'string', '', { envVar: 'PERSONA_TEXT', hotReloadable: false, maxBytes: 32768 }),
  f('general', 'defaultTimeZone', 'Default Timezone', 'Default IANA timezone', 'string', 'UTC', { envVar: 'DEFAULT_TIMEZONE', validator: 'timezone', hotReloadable: true }),
  f('general', 'ownerTimeZones', 'Owner Timezones', 'Map of canonical owner ID to IANA timezone', 'record', {}, { envVar: 'OWNER_TIMEZONES', validator: 'ownerTimeZones', hotReloadable: true }),
  f('general', 'pluginsEnabled', 'Plugins Enabled', 'Enable in-repo plugin system', 'boolean', false, { envVar: 'ENABLE_PLUGINS', hotReloadable: false }),
  f('general', 'pluginsNames', 'Enabled Plugins', 'Plugin registry names to activate', 'string[]', [], { envVar: 'ENABLED_PLUGINS', hotReloadable: false }),
  f('general', 'animeDefaultHost', 'Anime Default Host', 'Default SSH host alias for anime plugin', 'string', '', { envVar: 'ANIME_DEFAULT_HOST', hotReloadable: true, maxBytes: 256 }),

  // === 2. chat ===
  f('chat', 'styleMode', 'Style Mode', 'Conversation style mode', 'enum', 'default', { options: ['default', 'persona', 'custom'], envVar: 'CHAT_STYLE_MODE', hotReloadable: true }),
  f('chat', 'styleText', 'Style Text', 'Inline custom style text', 'string', '', { envVar: 'CHAT_STYLE_TEXT', hotReloadable: true, maxBytes: 16384 }),
  f('chat', 'stylePath', 'Style Path', 'Custom style file path', 'string', '', { envVar: 'CHAT_STYLE_PATH', hotReloadable: true, maxBytes: 1024 }),
  f('chat', 'historyLimit', 'History Limit', 'Retained messages per chat window', 'integer', 40, { min: 2, max: 200, envVar: 'HISTORY_LIMIT', hotReloadable: false }),
  f('chat', 'historyContextMessages', 'History Context Messages', 'Same-owner chronological neighbor messages', 'integer', 3, { min: 0, max: 10, envVar: 'HISTORY_CONTEXT_MESSAGES', hotReloadable: true }),
  f('chat', 'debounceMs', 'Debounce (ms)', 'Incoming message batch debounce window', 'integer', 1500, { min: 100, max: 60000, envVar: 'DEBOUNCE_MS', hotReloadable: false }),
  f('chat', 'messageDelayMs', 'Message Delay (ms)', 'Multi-bubble pacing delay', 'integer', 800, { min: 0, max: 10000, envVar: 'MESSAGE_DELAY_MS', hotReloadable: true }),
  f('chat', 'maxReplyMessages', 'Max Reply Messages', 'Max chat bubbles per turn', 'integer', 3, { min: 1, max: 10, envVar: 'MAX_REPLY_MESSAGES', hotReloadable: true }),
  f('chat', 'maxReplyChars', 'Max Reply Chars', 'Max characters per bubble', 'integer', 1200, { min: 100, max: 4000, envVar: 'MAX_REPLY_CHARS', hotReloadable: true }),
  f('chat', 'maxInputChars', 'Max Input Chars', 'Max incoming batch characters', 'integer', 8000, { min: 100, max: 50000, envVar: 'MAX_INPUT_CHARS', hotReloadable: false }),
  f('chat', 'maxOutputTokens', 'Max Output Tokens', 'Chat max output tokens per step', 'integer', 2048, { min: 64, max: 65536, envVar: 'MAX_OUTPUT_TOKENS', hotReloadable: false }),
  f('chat', 'concurrency', 'Max Concurrent Requests', 'Max concurrent chat turns', 'integer', 2, { min: 1, max: 10, envVar: 'MAX_CONCURRENT_REQUESTS', hotReloadable: false }),
  f('chat', 'timeoutMs', 'Request Timeout (ms)', 'Chat turn timeout in milliseconds', 'integer', 120000, { min: 1000, max: 300000, envVar: 'REQUEST_TIMEOUT_MS', hotReloadable: true }),
  f('chat', 'elideToolOutputs', 'Elide Tool Outputs', 'Elide older passive read outputs before compaction', 'boolean', true, { envVar: 'ELIDE_TOOL_OUTPUTS', hotReloadable: true }),
  f('chat', 'visionEnabled', 'Vision Enabled', 'Allow image attachments and frame inspection', 'boolean', true, { envVar: 'VISION_ENABLED', hotReloadable: true }),
  f('chat', 'latencyMetrics', 'Latency Metrics', 'Log stage timing and cache counts', 'boolean', false, { envVar: 'LATENCY_METRICS', hotReloadable: true }),
  f('chat', 'reactions', 'Reactions Enabled', 'Allow emoji reaction tool in chat', 'boolean', true, { envVar: 'ENABLE_REACTIONS', hotReloadable: true }),
  f('chat', 'maxSteps', 'Chat Max Steps', 'Maximum chat tool steps per turn', 'integer', 12, { min: 2, max: 30, envVar: 'CHAT_MAX_STEPS', hotReloadable: true }),

  // === 3. models ===
  f('models', 'chatModel', 'Chat Model', 'Provider model ID (for example qwen3.5-27b or mimo-v2.6-flash). Leave blank to use the provider default.', 'string', '', { envVar: 'OPENAI_MODEL', hotReloadable: true, maxBytes: 200 }),
  f('models', 'reasoningEffort', 'Chat Reasoning Effort', 'Reasoning effort for chat turns', 'enum', 'low', { options: REASONING_EFFORTS, envVar: 'OPENAI_REASONING_EFFORT', hotReloadable: true }),
  f('models', 'casualReasoningEffort', 'Casual Reasoning Effort', 'Reasoning effort for plain casual turns', 'enum', 'none', { options: REASONING_EFFORTS, envVar: 'CHAT_CASUAL_REASONING_EFFORT', hotReloadable: true }),
  f('models', 'chatMaxSteps', 'Chat Max Steps', 'Maximum chat tool steps per turn', 'integer', 12, { min: 2, max: 30, envVar: 'CHAT_MAX_STEPS', hotReloadable: true }),
  f('models', 'chatContextTokens', 'Chat Context Tokens', 'Chat context compaction budget', 'integer', 256000, { min: 4096, max: 2000000, envVar: 'CHAT_CONTEXT_TOKENS', hotReloadable: true }),
  f('models', 'fastModel', 'Fast Model', 'Optional casual-turn model ID (for example qwen3.5-27b or mimo-v2.6-flash). Leave blank to disable.', 'string', '', { envVar: 'FAST_MODEL', hotReloadable: true, maxBytes: 200 }),
  f('models', 'workerModel', 'Worker Model', 'Provider model ID (for example qwen3.5-27b or mimo-v2.6-flash). Leave blank to use the provider default.', 'string', '', { envVar: 'OPENAI_WORKER_MODEL', hotReloadable: true, maxBytes: 200 }),
  f('models', 'workerEffort', 'Worker Effort', 'Deep worker reasoning effort', 'enum', 'high', { options: REASONING_EFFORTS, envVar: 'OPENAI_WORKER_EFFORT', hotReloadable: true }),
  f('models', 'workerQuickModel', 'Worker Quick Model', 'Faster model on worker provider for quick tasks (for example qwen3.5-27b or mimo-v2.6-flash). Leave blank to use the worker model.', 'string', '', { envVar: 'WORKER_QUICK_MODEL', hotReloadable: true, maxBytes: 200 }),
  f('models', 'workerQuickEffort', 'Worker Quick Effort', 'Quick worker reasoning effort', 'enum', 'low', { options: REASONING_EFFORTS, envVar: 'WORKER_QUICK_EFFORT', hotReloadable: true }),
  f('models', 'workerVisionModel', 'Worker Vision Model', 'Fallback vision model on worker provider', 'string', '', { envVar: 'WORKER_VISION_MODEL', hotReloadable: true, maxBytes: 200 }),
  f('models', 'workerContextTokens', 'Worker Context Tokens', 'Worker context compaction budget', 'integer', 256000, { min: 4096, max: 2000000, envVar: 'WORKER_CONTEXT_TOKENS', hotReloadable: true }),
  f('models', 'workerMaxOutputTokens', 'Worker Max Output Tokens', 'Worker per-step max output tokens', 'integer', 4096, { min: 512, max: 65536, envVar: 'WORKER_MAX_OUTPUT_TOKENS', hotReloadable: true }),
  f('models', 'workerMaxSteps', 'Worker Max Steps', 'Worker maximum tool steps', 'integer', 24, { min: 2, max: 200, envVar: 'WORKER_MAX_STEPS', hotReloadable: true }),
  f('models', 'workerTimeoutMs', 'Worker Timeout (ms)', 'Worker job timeout in milliseconds', 'integer', 600000, { min: 1000, max: 1800000, envVar: 'WORKER_TIMEOUT_MS', hotReloadable: false }),
  f('models', 'workerConcurrency', 'Worker Concurrency', 'Maximum concurrent background workers', 'integer', 2, { min: 1, max: 10, envVar: 'WORKER_MAX_CONCURRENT', hotReloadable: false }),
  f('models', 'workerPerOwner', 'Workers Per Owner', 'Maximum concurrent workers per owner', 'integer', 3, { min: 1, max: 10, envVar: 'WORKER_MAX_PER_OWNER', hotReloadable: false }),
  f('models', 'workerSupervisor', 'Worker Supervisor', 'Enable worker evidence/continuation supervisor', 'enum', 'on', { options: ['on', 'off'], envVar: 'WORKER_SUPERVISOR', hotReloadable: false }),
  f('models', 'workerSupervisorModel', 'Worker Supervisor Model', 'Model on worker provider for supervisor', 'string', '', { envVar: 'WORKER_SUPERVISOR_MODEL', hotReloadable: true, maxBytes: 200 }),
  f('models', 'workerAutoContinue', 'Worker Auto Continue', 'Automatic continuations of cut-off worker runs', 'integer', 2, { min: 0, max: 5, envVar: 'WORKER_AUTO_CONTINUE', hotReloadable: false }),
  f('models', 'workerReportCondense', 'Worker Report Condense', 'Condense long worker reports into chat message', 'enum', 'on', { options: ['on', 'off'], envVar: 'WORKER_REPORT_CONDENSE', hotReloadable: true }),
  f('models', 'summaryModel', 'Summary Model', 'Compaction summary model ID (for example qwen3.5-27b or mimo-v2.6-flash). Leave blank to use the provider default.', 'string', '', { envVar: 'OPENAI_SUMMARY_MODEL', hotReloadable: true, maxBytes: 200 }),
  f('models', 'learningModel', 'Learning Model', 'Learning reflection model ID (for example qwen3.5-27b or mimo-v2.6-flash). Leave blank to use the provider default.', 'string', '', { envVar: 'OPENAI_LEARNING_MODEL', hotReloadable: true, maxBytes: 200 }),
  f('models', 'reviewModel', 'Review Model', 'Reply review model ID (for example qwen3.5-27b or mimo-v2.6-flash). Leave blank to use the provider default.', 'string', '', { envVar: 'OPENAI_REVIEW_MODEL', hotReloadable: true, maxBytes: 200 }),
  f('models', 'transcriptionModel', 'Transcription Model', 'Video audio transcription model ID. Leave blank to use the provider default.', 'string', '', { envVar: 'OPENAI_TRANSCRIBE_MODEL', hotReloadable: true, maxBytes: 200 }),
  f('models', 'speechModel', 'Speech TTS Model', 'Optional TTS model ID', 'string', '', { envVar: 'SPEECH_TTS_MODEL', hotReloadable: true, maxBytes: 200 }),
  f('models', 'speechVoice', 'Speech TTS Voice', 'Optional TTS voice name', 'string', '', { envVar: 'SPEECH_TTS_VOICE', hotReloadable: true, maxBytes: 200 }),
  f('models', 'sttModel', 'Voice-Note STT Model', 'Voice-note STT model ID', 'string', 'Systran/faster-distil-whisper-large-v3', { envVar: 'STT_MODEL', hotReloadable: true, maxBytes: 200 }),
  f('models', 'embeddingModel', 'Embedding Model', 'Embedding model ID', 'string', '', { envVar: 'EMBEDDING_MODEL', hotReloadable: false, maxBytes: 200 }),
  f('models', 'geminiVideoModel', 'Gemini Video Model', 'Native Gemini video model ID', 'string', '', { envVar: 'GEMINI_VIDEO_MODEL', pattern: '^(?:|[a-zA-Z0-9][a-zA-Z0-9._-]{0,127})$', hotReloadable: true }),

  // === 4. providers ===
  f('providers', 'chatSelector', 'Chat Provider Selector', 'Chat generation provider type', 'enum', 'openai', { options: LLM_PROVIDERS, envVar: 'LLM_PROVIDER', hotReloadable: false }),
  f('providers', 'chatBaseUrl', 'Chat Base URL', 'Chat OpenAI-compatible base URL', 'string', 'https://api.openai.com/v1', { envVar: 'OPENAI_BASE_URL', validator: 'httpUrlOrEmpty', hotReloadable: true }),
  f('providers', 'chatApiStyle', 'Chat API Style', 'Chat wire API style', 'enum', '', { options: API_STYLES, envVar: 'OPENAI_API_STYLE', hotReloadable: true }),
  f('providers', 'fastSelector', 'Fast Provider Selector', 'Fast casual-turn provider type', 'enum', 'openai', { options: LLM_PROVIDERS, envVar: 'FAST_LLM_PROVIDER', hotReloadable: false }),
  f('providers', 'fastBaseUrl', 'Fast Base URL', 'Fast casual-turn base URL', 'string', '', { envVar: 'FAST_BASE_URL', validator: 'httpUrlOrEmpty', hotReloadable: true }),
  f('providers', 'fastApiStyle', 'Fast API Style', 'Fast casual-turn wire API style', 'enum', '', { options: API_STYLES, envVar: 'FAST_API_STYLE', hotReloadable: true }),
  f('providers', 'workerSelector', 'Worker Provider Selector', 'Worker generation provider type', 'enum', 'openai', { options: LLM_PROVIDERS, envVar: 'WORKER_LLM_PROVIDER', hotReloadable: false }),
  f('providers', 'workerBaseUrl', 'Worker Base URL', 'Worker OpenAI-compatible base URL', 'string', 'https://api.openai.com/v1', { envVar: 'OPENAI_WORKER_BASE_URL', validator: 'httpUrlOrEmpty', hotReloadable: true }),
  f('providers', 'workerApiStyle', 'Worker API Style', 'Worker wire API style', 'enum', '', { options: API_STYLES, envVar: 'OPENAI_WORKER_API_STYLE', hotReloadable: true }),
  f('providers', 'summarySelector', 'Summary Provider Selector', 'Compaction summary provider type', 'enum', 'openai', { options: LLM_PROVIDERS, envVar: 'SUMMARY_LLM_PROVIDER', hotReloadable: false }),
  f('providers', 'summaryBaseUrl', 'Summary Base URL', 'Compaction summary base URL', 'string', 'https://api.openai.com/v1', { envVar: 'OPENAI_SUMMARY_BASE_URL', validator: 'httpUrlOrEmpty', hotReloadable: true }),
  f('providers', 'summaryApiStyle', 'Summary API Style', 'Compaction summary wire API style', 'enum', '', { options: API_STYLES, envVar: 'OPENAI_SUMMARY_API_STYLE', hotReloadable: true }),
  f('providers', 'learningSelector', 'Learning Provider Selector', 'Learning reflection provider type', 'enum', 'openai', { options: LLM_PROVIDERS, envVar: 'LEARNING_LLM_PROVIDER', hotReloadable: false }),
  f('providers', 'learningBaseUrl', 'Learning Base URL', 'Learning reflection base URL', 'string', 'https://api.openai.com/v1', { envVar: 'OPENAI_LEARNING_BASE_URL', validator: 'httpUrlOrEmpty', hotReloadable: true }),
  f('providers', 'learningApiStyle', 'Learning API Style', 'Learning reflection wire API style', 'enum', '', { options: API_STYLES, envVar: 'OPENAI_LEARNING_API_STYLE', hotReloadable: true }),
  f('providers', 'reviewSelector', 'Review Provider Selector', 'Reply review provider type', 'enum', 'openai', { options: LLM_PROVIDERS, envVar: 'REVIEW_LLM_PROVIDER', hotReloadable: false }),
  f('providers', 'reviewBaseUrl', 'Review Base URL', 'Reply review base URL', 'string', 'https://api.openai.com/v1', { envVar: 'OPENAI_REVIEW_BASE_URL', validator: 'httpUrlOrEmpty', hotReloadable: true }),
  f('providers', 'reviewApiStyle', 'Review API Style', 'Reply review wire API style', 'enum', '', { options: API_STYLES, envVar: 'OPENAI_REVIEW_API_STYLE', hotReloadable: true }),
  f('providers', 'embeddingBaseUrl', 'Embedding Base URL', 'Embedding provider base URL', 'string', '', { envVar: 'EMBEDDING_BASE_URL', validator: 'httpUrlOrEmpty', hotReloadable: false }),
  f('providers', 'embeddingDimensions', 'Embedding Dimensions', 'Embedding vector dimensions', 'integer', 768, { min: 1, max: 8192, envVar: 'EMBEDDING_DIMENSIONS', hotReloadable: false }),
  f('providers', 'embeddingTimeoutMs', 'Embedding Timeout (ms)', 'Embedding request timeout ms', 'integer', 5000, { min: 1, max: 60000, envVar: 'EMBEDDING_TIMEOUT_MS', hotReloadable: false }),
  f('providers', 'embeddingMinScore', 'Embedding Min Score', 'Cosine similarity threshold (-1..1)', 'number', 0.3, { min: -1, max: 1, envVar: 'EMBEDDING_MIN_SCORE', hotReloadable: false }),
  f('providers', 'embeddingKeepAlive', 'Embedding Keep-Alive', 'Ollama /api/embed keep-alive duration', 'string', '', { envVar: 'EMBEDDING_KEEP_ALIVE', pattern: '^(?:-1|\\d+[smh]?|)$', hotReloadable: false }),
  f('providers', 'transcriptionBaseUrl', 'Transcription Base URL', 'Video audio transcription base URL', 'string', '', { envVar: 'OPENAI_TRANSCRIBE_BASE_URL', validator: 'httpUrlOrEmpty', hotReloadable: true }),
  f('providers', 'transcriptionApiStyle', 'Transcription API Style', 'Video audio transcription API style', 'enum', '', { options: ['', 'transcriptions', 'chat', 'gemini'], envVar: 'OPENAI_TRANSCRIBE_API_STYLE', hotReloadable: true }),
  f('providers', 'speechBaseUrl', 'Speech TTS Base URL', 'Optional TTS base URL', 'string', '', { envVar: 'SPEECH_TTS_BASE_URL', validator: 'httpUrlOrEmpty', hotReloadable: true }),
  f('providers', 'sttUrl', 'Voice-Note STT URL', 'Voice-note STT base URL', 'string', '', { envVar: 'STT_URL', validator: 'httpUrlOrEmpty', hotReloadable: true }),
  f('providers', 'sttApiStyle', 'Voice-Note STT API Style', 'Voice-note STT API style', 'enum', '', { options: ['', 'transcriptions', 'chat', 'gemini'], envVar: 'STT_API_STYLE', hotReloadable: true }),
  f('providers', 'sttRequestTimeoutSeconds', 'STT Timeout (s)', 'Voice-note STT deadline seconds', 'integer', 60, { min: 1, max: 120, envVar: 'STT_REQUEST_TIMEOUT_SECONDS', hotReloadable: true }),
  f('providers', 'webSearchEnabled', 'Web Search Enabled', 'Enable web_search and web_read tools', 'boolean', false, { envVar: 'ENABLE_WEB_SEARCH', hotReloadable: true }),
  f('providers', 'webSearchProvider', 'Web Search Provider', 'Web search backend', 'enum', 'searxng', { options: ['searxng', 'deepseek', 'commandcode'], envVar: 'WEB_SEARCH_PROVIDER', hotReloadable: true }),
  f('providers', 'webSearchModel', 'Web Search Model', 'Model for commandcode web_search (for example qwen3.5-27b or mimo-v2.6-flash). Leave blank to use the provider default.', 'string', '', { envVar: 'WEB_SEARCH_MODEL', hotReloadable: true, maxBytes: 200 }),
  f('providers', 'searxngUrl', 'SearXNG URL', 'SearXNG service base URL', 'string', 'http://searxng:8080', { envVar: 'SEARXNG_URL', validator: 'httpUrlOrEmpty', hotReloadable: true }),
  f('providers', 'webSearchTimeoutMs', 'Web Search Timeout (ms)', 'Web search HTTP timeout ms', 'integer', 15000, { min: 1000, max: 60000, envVar: 'WEB_SEARCH_TIMEOUT_MS', hotReloadable: true }),
  f('providers', 'webToolsBaseUrl', 'Web Tools Base URL', 'DeepSeek hosted web tools base URL', 'string', 'https://api.deepseek.com', { envVar: 'WEB_TOOLS_BASE_URL', validator: 'httpUrlOrEmpty', hotReloadable: true }),
  f('providers', 'webReadPageChars', 'Web Read Page Chars', 'Characters returned per web_read page', 'integer', 6000, { min: 1000, max: 20000, envVar: 'WEB_READ_PAGE_CHARS', hotReloadable: true }),
  f('providers', 'memoryProvider', 'Memory Provider', 'Long-term memory backend', 'enum', 'local', { options: ['local', 'hindsight'], envVar: 'MEMORY_PROVIDER', hotReloadable: true }),
  f('providers', 'hindsightApiUrl', 'Hindsight API URL', 'Hindsight memory server base URL', 'string', '', { envVar: 'HINDSIGHT_API_URL', validator: 'httpUrlOrEmpty', hotReloadable: true }),
  f('providers', 'hindsightBankId', 'Hindsight Bank Prefix', 'Base bank ID prefix for Hindsight memory isolation', 'string', 'mochi', { envVar: 'HINDSIGHT_BANK_ID', pattern: '^[a-zA-Z0-9._:-]{1,64}$', hotReloadable: true }),
  f('providers', 'hindsightOwnerBankId', 'Hindsight Owner Bank ID', 'Optional exact Hindsight bank ID for owner DMs (e.g. owner)', 'string', '', { envVar: 'HINDSIGHT_OWNER_BANK_ID', pattern: '^(?:|[a-zA-Z0-9._:-]{1,64})$', hotReloadable: true }),
  f('providers', 'hindsightShareGroups', 'Hindsight Share Groups', 'Allow group chats to recall/retain with the owner/shared Hindsight bank', 'boolean', false, { envVar: 'HINDSIGHT_SHARE_GROUPS', hotReloadable: true }),
  f('providers', 'hindsightTimeoutMs', 'Hindsight Timeout (ms)', 'Hindsight HTTP timeout ms', 'integer', 5000, { min: 1000, max: 30000, envVar: 'HINDSIGHT_TIMEOUT_MS', hotReloadable: true }),
  f('providers', 'hindsightRecallBudget', 'Hindsight Recall Budget', 'Hindsight recall effort budget', 'enum', 'low', { options: ['low', 'mid', 'high'], envVar: 'HINDSIGHT_RECALL_BUDGET', hotReloadable: true }),
  f('providers', 'hindsightRecallMaxTokens', 'Hindsight Recall Max Tokens', 'Maximum tokens returned by Hindsight recall', 'integer', 1024, { min: 128, max: 8192, envVar: 'HINDSIGHT_RECALL_MAX_TOKENS', hotReloadable: true }),
  f('providers', 'hindsightAutoRetain', 'Hindsight Auto Retain', 'Automatically retain eligible conversation turns in Hindsight', 'boolean', true, { envVar: 'HINDSIGHT_AUTO_RETAIN', hotReloadable: true }),

  // === 5. sandbox ===
  f('sandbox', 'allowed', 'Allowed Owners', 'Authorized canonical owner IDs', 'string[]', [], { envVar: 'SANDBOX_ALLOWED_USERS', hotReloadable: false }),
  f('sandbox', 'image', 'Sandbox Image', 'Owner sandbox container image', 'string', 'kamakura-sandbox:local', { envVar: 'SANDBOX_IMAGE', hotReloadable: false, maxBytes: 512 }),
  f('sandbox', 'egressImage', 'Egress Image', 'Owner egress firewall container image', 'string', 'kamakura-egress:local', { envVar: 'SANDBOX_EGRESS_IMAGE', hotReloadable: false, maxBytes: 512 }),
  f('sandbox', 'instance', 'Sandbox Instance', 'Sandbox instance slug', 'string', 'default', { envVar: 'SANDBOX_INSTANCE', pattern: '^[a-z0-9-]{1,32}$', hotReloadable: false }),
  f('sandbox', 'distro', 'Sandbox Distro', 'Build-time sandbox target distro', 'string', 'ubuntu', { envVar: 'SANDBOX_DISTRO', hotReloadable: false, maxBytes: 64 }),
  f('sandbox', 'cpus', 'Sandbox CPUs', 'CPU quota per owner sandbox', 'number', 2, { min: 0.1, max: 32, envVar: 'SANDBOX_CPUS', hotReloadable: false }),
  f('sandbox', 'memory', 'Sandbox Memory', 'Memory limit (e.g. 3g, 512m)', 'string', '3g', { envVar: 'SANDBOX_MEMORY', validator: 'sizeBytes', hotReloadable: false }),
  f('sandbox', 'disk', 'Sandbox Disk', 'Soft disk quota (e.g. 35G)', 'string', '35G', { envVar: 'SANDBOX_DISK', validator: 'sizeBytes', hotReloadable: false }),
  f('sandbox', 'pids', 'Sandbox PIDs', 'PID limit per owner sandbox', 'integer', 256, { min: 16, max: 1024, envVar: 'SANDBOX_PIDS', hotReloadable: false }),
  f('sandbox', 'idleSeconds', 'Idle Pause (s)', 'Seconds of inactivity before pausing sandbox', 'integer', 1800, { min: 0, max: 2592000, envVar: 'SANDBOX_IDLE_SECONDS', hotReloadable: false }),
  f('sandbox', 'stopIdleSeconds', 'Idle Stop (s)', 'Seconds of total inactivity before stopping sandbox', 'integer', 21600, { min: 0, max: 2592000, envVar: 'SANDBOX_STOP_IDLE_SECONDS', hotReloadable: false }),
  f('sandbox', 'commandTimeoutSeconds', 'Command Timeout (s)', 'Sandbox command timeout seconds', 'integer', 30, { min: 1, max: 120, envVar: 'SANDBOX_COMMAND_TIMEOUT_SECONDS', hotReloadable: false }),
  f('sandbox', 'maxOutputBytes', 'Max Output Bytes', 'Sandbox command output cap bytes', 'integer', 16000, { min: 1024, max: 100000, envVar: 'SANDBOX_MAX_OUTPUT_BYTES', hotReloadable: false }),
  f('sandbox', 'root', 'Sandbox Root', 'Host bind root for sandbox workspaces', 'string', './sandboxes', { envVar: 'SANDBOX_ROOT', hotReloadable: false, maxBytes: 1024 }),
  f('sandbox', 'rootView', 'Sandbox Root View', 'Read-only container view of sandbox root', 'string', '/app/sandboxes', { envVar: 'SANDBOX_ROOT_VIEW', hotReloadable: false, maxBytes: 1024 }),
  f('sandbox', 'rootfsSize', 'Rootfs Quota Size', 'Optional XFS project quota rootfs size', 'string', '', { envVar: 'SANDBOX_ROOTFS_SIZE', hotReloadable: false, maxBytes: 64 }),
  f('sandbox', 'allowSoftQuota', 'Allow Soft Quota', 'Accept soft disk check without XFS hard quota', 'boolean', false, { envVar: 'SANDBOX_ALLOW_SOFT_QUOTA', hotReloadable: false }),
  f('sandbox', 'socketPath', 'Sandbox Docker Socket', 'Sandbox Docker socket path inside core', 'string', '/var/run/kamakura-sandbox.sock', { envVar: 'DOCKER_SOCKET_PATH', hotReloadable: false, maxBytes: 1024 }),
  f('sandbox', 'coreSocketPath', 'Core Docker Socket', 'Core Docker socket path', 'string', '/var/run/docker.sock', { envVar: 'CORE_DOCKER_SOCKET_PATH', hotReloadable: false, maxBytes: 1024 }),
  f('sandbox', 'networkName', 'Sandbox Network Name', 'Custom Docker bridge network name', 'string', '', { envVar: 'SANDBOX_NETWORK_NAME', hotReloadable: false, maxBytes: 128 }),
  f('sandbox', 'deniedIps', 'Denied IPs', 'Host/LAN IPs blocked from sandboxes', 'string[]', [], { envVar: 'SANDBOX_DENIED_IPS', hotReloadable: false }),
  f('sandbox', 'hostSshIp', 'Host SSH IP', 'Optional IPv4 for direct host SSH from sandbox', 'string', '', { envVar: 'SANDBOX_HOST_SSH_IP', validator: 'ipOrEmpty', hotReloadable: false }),
  f('sandbox', 'tailscalePort', 'Sandbox Tailscale UDP Port', 'Base UDP port for sandbox egress Tailscale (default 41641)', 'integer', 41641, { min: 1024, max: 65535, envVar: 'SANDBOX_TAILSCALE_PORT', hotReloadable: false }),

  // === 6. memory ===
  f('memory', 'learningEnabled', 'Learning Enabled', 'Enable owner lesson learning and reflection', 'boolean', true, { envVar: 'ENABLE_LEARNING', hotReloadable: true }),
  f('memory', 'learningOwners', 'Learning Owners', 'Authorized owner IDs allowed to teach lessons', 'string[]', [], { envVar: 'LEARNING_OWNER_IDS', hotReloadable: true }),
  f('memory', 'learningMaxBytes', 'Learning Max Bytes', 'Maximum lesson store bytes per owner', 'integer', 16384, { min: 2048, max: 32768, envVar: 'LEARNING_MAX_BYTES', hotReloadable: true }),
  f('memory', 'learningMaxLessons', 'Learning Max Lessons', 'Maximum lessons per owner', 'integer', 32, { min: 1, max: 64, envVar: 'LEARNING_MAX_LESSONS', hotReloadable: true }),
  f('memory', 'learningRevisions', 'Learning Revisions', 'Retained lesson history revisions', 'integer', 10, { min: 1, max: 20, envVar: 'LEARNING_REVISIONS', hotReloadable: true }),
  f('memory', 'learningDebounceMs', 'Learning Debounce (ms)', 'Lesson reflection debounce window', 'integer', 15000, { min: 100, max: 300000, envVar: 'LEARNING_DEBOUNCE_MS', hotReloadable: true }),
  f('memory', 'learningIntervalMs', 'Learning Interval (ms)', 'Minimum interval between reflections', 'integer', 60000, { min: 100, max: 3600000, envVar: 'LEARNING_INTERVAL_MS', hotReloadable: true }),
  f('memory', 'learningTimeoutMs', 'Learning Timeout (ms)', 'Learning model call timeout ms', 'integer', 30000, { min: 1000, max: 120000, envVar: 'LEARNING_TIMEOUT_MS', hotReloadable: true }),
  f('memory', 'profileEnabled', 'Owner Profile Enabled', 'Enable owner rhythm/profile modeling', 'boolean', true, { envVar: 'OWNER_PROFILE', hotReloadable: true }),
  f('memory', 'profileInitiative', 'Profile Initiative', 'Enable proactive initiative suggestions', 'boolean', true, { envVar: 'OWNER_PROFILE_INITIATIVE', hotReloadable: true }),
  f('memory', 'profileObserve', 'Profile Observe', 'Observe paired device activity for rhythm', 'boolean', true, { envVar: 'OWNER_OBSERVE', hotReloadable: true }),
  f('memory', 'profileModel', 'Profile Model', 'Model on review provider for owner profiling', 'string', '', { envVar: 'OWNER_PROFILE_MODEL', hotReloadable: true, maxBytes: 200 }),
  f('memory', 'replyReviewEnabled', 'Reply Review Enabled', 'Enable casual reply editor pass', 'boolean', false, { envVar: 'ENABLE_REPLY_REVIEW', hotReloadable: true }),
  f('memory', 'replyReviewTimeoutMs', 'Reply Review Timeout (ms)', 'Reply review call timeout ms', 'integer', 12000, { min: 1000, max: 30000, envVar: 'REPLY_REVIEW_TIMEOUT_MS', hotReloadable: true }),
  f('memory', 'claimCheckEnabled', 'Claim Check Enabled', 'Enable pre-delivery claim-check pass', 'boolean', false, { envVar: 'ENABLE_CLAIM_CHECK', hotReloadable: true }),
  f('memory', 'claimCheckTimeoutMs', 'Claim Check Timeout (ms)', 'Claim-check call timeout ms', 'integer', 8000, { min: 1000, max: 30000, envVar: 'CLAIM_CHECK_TIMEOUT_MS', hotReloadable: true }),
  f('memory', 'claimCheckModel', 'Claim Check Model', 'Fast model on review provider for claim-check', 'string', '', { envVar: 'CLAIM_CHECK_MODEL', hotReloadable: true, maxBytes: 200 }),
  f('memory', 'storageBufferMaxBytes', 'Storage Buffer Max Bytes', 'Pending history recovery journal byte cap', 'integer', 16777216, { min: 65536, max: 268435456, envVar: 'STORAGE_BUFFER_MAX_BYTES', hotReloadable: false }),

  // === 7. security ===
  f('security', 'localDevicesEnabled', 'Local Devices Enabled', 'Enable owner-local device connector', 'boolean', false, { envVar: 'LOCAL_DEVICES_ENABLED', hotReloadable: false }),
  f('security', 'localDevicesHost', 'Local Devices Host', 'Local devices WS listener IP', 'string', '0.0.0.0', { envVar: 'LOCAL_DEVICES_HOST', hotReloadable: false, maxBytes: 256 }),
  f('security', 'localDevicesPort', 'Local Devices Port', 'Local devices WS port', 'integer', 47943, { min: 1024, max: 65535, envVar: 'LOCAL_DEVICES_PORT', hotReloadable: false }),
  f('security', 'localDevicesPublicUrl', 'Local Devices Public URL', 'Public WSS/HTTPS origin for local devices', 'string', '', { envVar: 'LOCAL_DEVICES_PUBLIC_URL', validator: 'wsOrHttpUrlOrEmpty', hotReloadable: false }),
  f('security', 'desktopPublicBaseUrl', 'Desktop Public URL', 'HTTPS origin for owner desktop links', 'string', '', { envVar: 'NOVNC_PUBLIC_URL', validator: 'httpUrlOrEmpty', hotReloadable: false }),
  f('security', 'desktopHost', 'Desktop Host', 'Desktop gateway container listener IP', 'string', '0.0.0.0', { envVar: 'NOVNC_HOST', hotReloadable: false, maxBytes: 256 }),
  f('security', 'desktopPort', 'Desktop Port', 'Desktop gateway listen/publish port', 'integer', 47831, { min: 1024, max: 65535, envVar: 'NOVNC_PORT', hotReloadable: false }),
  f('security', 'desktopTrustedProxies', 'Desktop Trusted Proxies', 'Immediate reverse-proxy peer IPs', 'string[]', [], { envVar: 'NOVNC_TRUSTED_PROXIES', hotReloadable: false }),
  f('security', 'desktopTtlMs', 'Desktop Token TTL (ms)', 'Desktop link/session lifetime ms', 'integer', 3600000, { min: 1000, max: 86400000, envVar: 'DESKTOP_TOKEN_TTL_MS', hotReloadable: true }),
  f('security', 'webchatEnabled', 'Web UI Enabled', 'Enable Web UI / HTTP+WS transport', 'boolean', false, { envVar: 'DEBUG_WEBCHAT', hotReloadable: false }),
  f('security', 'webchatHost', 'Web UI Host', 'Web transport bind host', 'string', '127.0.0.1', { envVar: 'DEBUG_WEBCHAT_HOST', hotReloadable: false, maxBytes: 256 }),
  f('security', 'webchatPort', 'Web UI Port', 'Web transport listen port', 'integer', 47863, { min: 0, max: 65535, envVar: 'DEBUG_WEBCHAT_PORT', hotReloadable: false }),
  f('security', 'webchatOwnerId', 'Web UI Owner ID', 'Numeric owner ID for Web transport', 'string', '', { envVar: 'DEBUG_WEBCHAT_OWNER_ID', validator: 'ownerIdOrEmpty', hotReloadable: false }),

  // === 8. voice ===
  f('voice', 'discordVoiceEnabled', 'Discord Voice Enabled', 'Enable Discord voice sidecar', 'boolean', false, { envVar: 'DISCORD_VOICE_ENABLED', hotReloadable: false }),
  f('voice', 'provider', 'Voice Provider', 'Discord voice realtime provider', 'enum', 'gpt-live', { options: ['gpt-live', 'xai'], envVar: 'DISCORD_VOICE_PROVIDER', hotReloadable: false }),
  f('voice', 'backendProvider', 'Voice Backend Provider', 'Discord voice delegation backend provider', 'enum', 'openai', { options: ['openai', 'xai', 'gemini'], envVar: 'DISCORD_VOICE_BACKEND_PROVIDER', hotReloadable: false }),
  f('voice', 'voice', 'Discord Voice Speaker', 'Discord voice speaker name', 'string', 'marin', { envVar: 'DISCORD_VOICE_VOICE', hotReloadable: false, maxBytes: 128 }),
  f('voice', 'maxSeconds', 'Voice Max Seconds', 'Max voice call duration seconds', 'integer', 300, { min: 10, max: 300, envVar: 'DISCORD_VOICE_MAX_SECONDS', hotReloadable: false }),
  f('voice', 'selfId', 'Discord Voice Self ID', 'Discord self-account snowflake for voice/DM', 'string', '', { envVar: 'DISCORD_VOICE_SELF_ID', pattern: '^(?:|[1-9]\\d{16,19})$', hotReloadable: false }),
  f('voice', 'allowedUsers', 'Voice Allowed Users', 'Caller Discord snowflakes', 'string[]', [], { envVar: 'DISCORD_VOICE_ALLOWED_USERS', hotReloadable: false }),
  f('voice', 'guestIds', 'Voice Guest Callers', 'Discord snowflakes of non-owners she picks up for voice only: no tools, owner context or transcript', 'string[]', [], { envVar: 'DISCORD_VOICE_GUEST_IDS', hotReloadable: false }),
  f('voice', 'ownerIds', 'Voice Owner Mappings', 'Map of voice caller snowflake to canonical owner ID', 'record', {}, { envVar: 'DISCORD_VOICE_OWNER_IDS', hotReloadable: false }),
  f('voice', 'contextEnabled', 'Voice Context Bridge', 'Inject owner chat context into voice sessions', 'boolean', false, { envVar: 'DISCORD_VOICE_CONTEXT_ENABLED', hotReloadable: false }),
  f('voice', 'mainAgentEnabled', 'Voice Main Agent Bridge', 'Allow voice delegation to main agent', 'boolean', false, { envVar: 'DISCORD_VOICE_MAIN_AGENT_ENABLED', hotReloadable: false }),
  f('voice', 'transcriptEnabled', 'Voice Transcript Persistence', 'Persist voice call transcripts to chat history', 'boolean', false, { envVar: 'DISCORD_VOICE_TRANSCRIPT_ENABLED', hotReloadable: false }),
  f('voice', 'contextBytes', 'Voice Context Bytes', 'Voice context budget in bytes', 'integer', 4000, { min: 256, max: 5000, envVar: 'DISCORD_VOICE_CONTEXT_BYTES', hotReloadable: false }),
  f('voice', 'transcriptBytes', 'Voice Transcript Bytes', 'Voice transcript byte cap', 'integer', 1048576, { min: 12000, max: 4194304, envVar: 'DISCORD_VOICE_TRANSCRIPT_BYTES', hotReloadable: false }),
  f('voice', 'openaiLiveBaseUrl', 'OpenAI Live Base URL', 'Discord voice GPT Live HTTP(S) root', 'string', 'https://api.openai.com/v1', { envVar: 'OPENAI_LIVE_BASE_URL', validator: 'httpUrlOrEmpty', hotReloadable: false }),
  f('voice', 'openaiLiveEndpoint', 'OpenAI Live Endpoint', 'Optional GPT Live WS/HTTP override', 'string', '', { envVar: 'OPENAI_LIVE_ENDPOINT', validator: 'wsOrHttpUrlOrEmpty', hotReloadable: false }),
  f('voice', 'openaiLiveModel', 'OpenAI Live Model', 'Discord voice Live model ID. Leave blank to use the provider default.', 'string', '', { envVar: 'OPENAI_LIVE_MODEL', hotReloadable: false, maxBytes: 200 }),
  f('voice', 'xaiBaseUrl', 'xAI Voice Base URL', 'Discord voice xAI Realtime base URL', 'string', 'https://api.x.ai/v1', { envVar: 'XAI_VOICE_BASE_URL', validator: 'httpUrlOrEmpty', hotReloadable: false }),
  f('voice', 'xaiEndpoint', 'xAI Voice Endpoint', 'Optional xAI Realtime WS override', 'string', '', { envVar: 'XAI_VOICE_ENDPOINT', validator: 'wsOrHttpUrlOrEmpty', hotReloadable: false }),
  f('voice', 'xaiModel', 'xAI Voice Model', 'Discord voice xAI model ID. Leave blank to use the provider default.', 'string', '', { envVar: 'XAI_VOICE_MODEL', hotReloadable: false, maxBytes: 200 }),
  f('voice', 'xaiVoice', 'xAI Voice Speaker', 'Discord voice xAI speaker name', 'string', 'Eve', { envVar: 'XAI_VOICE_VOICE', pattern: '^(?:|[A-Za-z0-9_-]{1,128})$', hotReloadable: false }),
  f('voice', 'backendBaseUrl', 'Voice Backend Base URL', 'Voice delegation backend base URL', 'string', 'https://api.openai.com/v1', { envVar: 'DISCORD_VOICE_BACKEND_BASE_URL', validator: 'httpUrlOrEmpty', hotReloadable: false }),
  f('voice', 'backendModel', 'Voice Backend Model', 'Voice delegation backend model ID (for example qwen3.5-27b or mimo-v2.6-flash). Leave blank to use the provider default.', 'string', '', { envVar: 'DISCORD_VOICE_BACKEND_MODEL', hotReloadable: false, maxBytes: 200 }),
  f('voice', 'songId', 'Song ID', 'Shazam song recognition tool (on/off)', 'enum', 'on', { options: ['on', 'off'], envVar: 'SONG_ID', hotReloadable: false }),
  f('voice', 'videoLinkEnabled', 'Video Link Enabled', 'Enable public video link inspection tools', 'boolean', true, { envVar: 'VIDEO_LINK_ENABLED', hotReloadable: true }),
  f('voice', 'geminiVideoBaseUrl', 'Gemini Video Base URL', 'Native Gemini video HTTPS origin', 'string', '', { envVar: 'GEMINI_VIDEO_BASE_URL', validator: 'httpsOriginOrEmpty', hotReloadable: true }),
  f('voice', 'geminiVideoGoogleSearch', 'Gemini Video Search Grounding', 'Opt-in Gemini Google Search grounding', 'boolean', false, { envVar: 'GEMINI_VIDEO_GOOGLE_SEARCH', hotReloadable: false }),
  f('voice', 'mediaMaxBytes', 'Max Media Bytes', 'Max incoming media size bytes', 'integer', 20971520, { min: 1024, max: 20971520, envVar: 'MAX_MEDIA_BYTES', hotReloadable: true }),
  f('voice', 'mediaTimeoutMs', 'Media Timeout (ms)', 'Media processing timeout ms', 'integer', 90000, { min: 1000, max: 300000, envVar: 'MEDIA_TIMEOUT_MS', hotReloadable: true }),
  f('voice', 'videoMaxSeconds', 'Video Max Seconds', 'Max direct video attachment seconds', 'integer', 20, { min: 1, max: 20, envVar: 'VIDEO_MAX_SECONDS', hotReloadable: true }),
  f('voice', 'audioMaxSeconds', 'Audio Max Seconds', 'Max direct audio attachment seconds', 'integer', 300, { min: 1, max: 1200, envVar: 'AUDIO_MAX_SECONDS', hotReloadable: true }),

  // === 9. logging ===
  f('logging', 'logLevel', 'Log Level', 'Pino log level', 'enum', 'info', { options: ['trace', 'debug', 'info', 'warn', 'error', 'fatal'], envVar: 'LOG_LEVEL', hotReloadable: true }),
  f('logging', 'eventLog', 'Event Log', 'Persist scrubbed events.log across restarts', 'boolean', true, { envVar: 'EVENT_LOG', hotReloadable: false }),
  f('logging', 'lowDiskWarningBytes', 'Low Disk Warning Bytes', 'DATA_DIR free-space warning threshold bytes', 'integer', 1073741824, { min: 1048576, max: 1099511627776, envVar: 'LOW_DISK_WARNING_BYTES', hotReloadable: true }),

  // === 10. channels ===
  f('channels', 'telegramGroupMode', 'Telegram Group Mode', 'Telegram group reply mode', 'enum', 'ambient', { options: ['ambient', 'mentions'], envVar: 'TELEGRAM_GROUP_MODE', hotReloadable: false }),
  f('channels', 'telegramAllowed', 'Telegram Allowed Chats', 'Allowed Telegram chat IDs', 'string[]', [], { envVar: 'TELEGRAM_ALLOWED_CHATS', hotReloadable: false }),
  f('channels', 'discordEnabled', 'Discord Enabled', 'Enable Discord bot transport', 'boolean', false, { envVar: 'DISCORD_ENABLED', hotReloadable: false }),
  f('channels', 'discordSelfDmEnabled', 'Discord Self DM Enabled', 'Enable self-account Discord DM transport', 'boolean', false, { envVar: 'DISCORD_SELF_DM_ENABLED', hotReloadable: false }),
  f('channels', 'discordAllowedUsers', 'Discord Allowed Users', 'Allowed Discord user snowflakes', 'string[]', [], { envVar: 'DISCORD_ALLOWED_USERS', hotReloadable: false }),
  f('channels', 'discordOwnerIds', 'Discord Owner Mappings', 'Map of Discord snowflake to canonical owner ID', 'record', {}, { envVar: 'DISCORD_OWNER_IDS', hotReloadable: false }),
  f('channels', 'whatsappEnabled', 'WhatsApp Enabled', 'Enable WhatsApp Baileys transport', 'boolean', false, { envVar: 'WHATSAPP_ENABLED', hotReloadable: false }),
  f('channels', 'whatsappAuthDir', 'WhatsApp Auth Dir', 'Private absolute WhatsApp auth volume path', 'string', '/run/kamakura-whatsapp', { envVar: 'WHATSAPP_AUTH_DIR', validator: 'absolutePathOrEmpty', hotReloadable: false }),
  f('channels', 'whatsappAllowedNumbers', 'WhatsApp Allowed Numbers', 'Allowed +E.164 WhatsApp numbers', 'string[]', [], { envVar: 'WHATSAPP_ALLOWED_NUMBERS', hotReloadable: false }),
  f('channels', 'whatsappOwnerNumbers', 'WhatsApp Owner Mappings', 'Map of +E.164 number to canonical owner ID', 'record', {}, { envVar: 'WHATSAPP_OWNER_NUMBERS', hotReloadable: false }),
  f('channels', 'whatsappLidBindings', 'WhatsApp LID Bindings', 'Map of <digits>@lid to +E.164', 'record', {}, { envVar: 'WHATSAPP_LID_BINDINGS', hotReloadable: false }),
  f('channels', 'groupMuteProtected', 'Mute-Protected Users', 'Discord user IDs, WhatsApp +E.164 numbers/JIDs, or guest sender IDs the agent cannot mute in groups', 'string[]', [], { envVar: 'GROUP_MUTE_PROTECTED', hotReloadable: true }),

  // === 11. dashboard ===
  f('dashboard', 'theme', 'Dashboard Theme', 'Color theme for the Web UI dashboard', 'enum', 'default', { options: ['default', 'default-large', 'nous-blue', 'midnight', 'ember', 'mono', 'cyberpunk', 'rose', 'yotsuba', 'light', 'dark'], hotReloadable: true }),
  f('dashboard', 'font', 'Dashboard Font', 'Typography family for the Web UI dashboard', 'enum', 'system', { options: ['system', 'inter', 'jetbrains-mono', 'ibm-plex', 'source-sans', 'fira-code', 'space-grotesk'], hotReloadable: true }),
  f('dashboard', 'layout', 'Dashboard Layout', 'Workspace density and panel layout', 'enum', 'standard', { options: ['standard', 'cockpit', 'tiled'], hotReloadable: true }),
  f('dashboard', 'showTokenAnalytics', 'Show Token Analytics', 'Display Analytics page and token usage charts', 'boolean', true, { hotReloadable: true }),
  f('dashboard', 'sidebarCollapsed', 'Sidebar Collapsed', 'Start with navigation sidebar collapsed', 'boolean', false, { hotReloadable: true }),
  f('dashboard', 'autoRefreshIntervalMs', 'Auto Refresh Interval (ms)', 'Dashboard polling interval in milliseconds', 'integer', 5000, { min: 1000, max: 60000, hotReloadable: true }),
  f('dashboard', 'customCss', 'Custom CSS', 'Optional dashboard CSS overrides', 'string', '', { maxBytes: 32768, hotReloadable: true }),
  f('dashboard', 'publicUrl', 'Dashboard Public URL', 'Optional public HTTP(S) URL for dashboard links', 'string', '', { validator: 'httpUrlOrEmpty', hotReloadable: true }),
  f('dashboard', 'defaultPage', 'Default Page', 'Initial landing page in the Web UI dashboard', 'enum', 'status', { options: ['status', 'chat', 'config', 'keys', 'sessions', 'logs', 'analytics', 'cron', 'profiles', 'skills', 'mcp', 'webhooks', 'pairing', 'channels', 'system'], hotReloadable: true }),
  f('dashboard', 'setupCompleted', 'Setup Completed', 'Whether the first-run onboarding setup wizard has been completed', 'boolean', false, { hotReloadable: true }),
];

const FIELD_MAP = new Map<string, ConfigFieldDescriptor>(
  CONFIG_SCHEMA_FIELDS.map((field) => [field.path, field]),
);

const CATEGORY_FIELDS_MAP = new Map<ConfigCategoryId, ConfigFieldDescriptor[]>();
for (const cat of CATEGORIES) {
  CATEGORY_FIELDS_MAP.set(cat.id, []);
}
for (const field of CONFIG_SCHEMA_FIELDS) {
  CATEGORY_FIELDS_MAP.get(field.category)!.push(field);
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function cloneSafe<T>(value: T): T {
  if (Array.isArray(value)) {
    return value.map((item) => cloneSafe(item)) as unknown as T;
  }
  if (isPlainObject(value)) {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value)) {
      if (DANGEROUS_KEYS.has(key)) continue;
      out[key] = cloneSafe(value[key]);
    }
    return out as T;
  }
  return value;
}

function deepMergeSafe(
  base: Record<string, unknown>,
  patch: Record<string, unknown>,
): Record<string, unknown> {
  const result = cloneSafe(base);
  for (const key of Object.keys(patch)) {
    if (DANGEROUS_KEYS.has(key)) continue;
    const patchVal = patch[key];
    if (patchVal === undefined) continue;
    const baseVal = result[key];
    if (isPlainObject(baseVal) && isPlainObject(patchVal)) {
      result[key] = deepMergeSafe(baseVal, patchVal);
    } else {
      result[key] = cloneSafe(patchVal);
    }
  }
  return result;
}

function sanitizeParsedObject(raw: Record<string, unknown>): Record<string, unknown> {
  return cloneSafe(raw);
}

function buildDefaultsObject(): Record<string, Record<string, ConfigFieldValue>> {
  const out: Record<string, Record<string, ConfigFieldValue>> = {};
  for (const cat of CATEGORIES) {
    out[cat.id] = {};
  }
  for (const field of CONFIG_SCHEMA_FIELDS) {
    out[field.category]![field.key] = cloneSafe(field.defaultValue);
  }
  return out;
}

function getAtPath(obj: Record<string, unknown>, dotPath: string): unknown {
  const parts = dotPath.split('.');
  let cur: unknown = obj;
  for (const part of parts) {
    if (!isPlainObject(cur) || !Object.hasOwn(cur, part)) return undefined;
    cur = cur[part];
  }
  return cur;
}

function deleteAtPath(obj: Record<string, unknown>, dotPath: string): void {
  const parts = dotPath.split('.');
  if (parts.length !== 2) return;
  const [cat, key] = parts as [string, string];
  if (DANGEROUS_KEYS.has(cat) || DANGEROUS_KEYS.has(key)) return;
  const section = obj[cat];
  if (!isPlainObject(section)) return;
  delete section[key];
  if (Object.keys(section).length === 0) {
    delete obj[cat];
  }
}

function parseEnvFieldValue(
  field: ConfigFieldDescriptor,
  rawEnv: string,
): ConfigFieldValue | undefined {
  switch (field.type) {
    case 'boolean': {
      const norm = rawEnv.trim().toLowerCase();
      if (norm === 'true' || norm === '1') return true;
      if (norm === 'false' || norm === '0') return false;
      return undefined;
    }
    case 'integer': {
      const n = Number(rawEnv.trim());
      if (!Number.isInteger(n)) return undefined;
      if (field.min !== undefined && n < field.min) return undefined;
      if (field.max !== undefined && n > field.max) return undefined;
      return n;
    }
    case 'number': {
      const n = Number(rawEnv.trim());
      if (!Number.isFinite(n)) return undefined;
      if (field.min !== undefined && n < field.min) return undefined;
      if (field.max !== undefined && n > field.max) return undefined;
      return n;
    }
    case 'enum': {
      const trimmed = rawEnv.trim();
      if (field.options && field.options.includes(trimmed)) return trimmed;
      return undefined;
    }
    case 'string[]': {
      const items = rawEnv
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      return items.length > 0 ? items : undefined;
    }
    case 'record': {
      try {
        const parsed = JSON.parse(rawEnv) as unknown;
        if (!isPlainObject(parsed)) return undefined;
        for (const v of Object.values(parsed)) {
          if (typeof v !== 'string') return undefined;
        }
        return cloneSafe(parsed) as Record<string, string>;
      } catch {
        return undefined;
      }
    }
    case 'string':
      return rawEnv;
  }
}

function setAtPath(obj: Record<string, unknown>, dotPath: string, value: unknown): void {
  const parts = dotPath.split('.');
  let cur: Record<string, unknown> = obj;
  for (let i = 0; i < parts.length - 1; i++) {
    const part = parts[i]!;
    if (DANGEROUS_KEYS.has(part)) return;
    if (!isPlainObject(cur[part])) {
      cur[part] = {};
    }
    cur = cur[part] as Record<string, unknown>;
  }
  const last = parts[parts.length - 1]!;
  if (!DANGEROUS_KEYS.has(last)) {
    cur[last] = cloneSafe(value);
  }
}

function valuesEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (Array.isArray(a) && Array.isArray(b)) {
    return a.length === b.length && a.every((v, idx) => valuesEqual(v, b[idx]));
  }
  if (isPlainObject(a) && isPlainObject(b)) {
    const keysA = Object.keys(a);
    const keysB = Object.keys(b);
    return (
      keysA.length === keysB.length &&
      keysA.every((k) => Object.hasOwn(b, k) && valuesEqual(a[k], b[k]))
    );
  }
  return false;
}

function modelFamily(model: string): 'deepseek' | 'glm' | 'lfm' | 'other' {
  if (/deepseek/i.test(model)) return 'deepseek';
  if (/glm/i.test(model)) return 'glm';
  if (/lfm/i.test(model)) return 'lfm';
  return 'other';
}

function serializeForEnv(field: ConfigFieldDescriptor, value: unknown): string {
  if (field.envVar === 'DEBUG_WEBCHAT') {
    return value === true ? '1' : '0';
  }
  if (field.type === 'boolean') {
    return value === true ? 'true' : 'false';
  }
  if (field.type === 'integer' || field.type === 'number') {
    return String(value);
  }
  if (field.type === 'string[]') {
    return Array.isArray(value) ? value.join(',') : '';
  }
  if (field.type === 'record') {
    return JSON.stringify(value ?? {});
  }
  return typeof value === 'string' ? value : '';
}

function atomicWritePrivate(filePath: string, content: string): void {
  const dir = dirname(filePath);
  if (!existsSync(dir)) {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
  }
  if (existsSync(filePath)) {
    const lst = lstatSync(filePath);
    if (lst.isSymbolicLink() || !lst.isFile()) {
      throw new ConfigManagerError(
        400,
        'CONFIG_VALIDATION_ERROR',
        `Refusing to write non-regular config file: ${filePath}`,
      );
    }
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
      // Directory fsync may not be supported on all filesystems.
    }
  } catch (err) {
    if (fd !== undefined) {
      try {
        closeSync(fd);
      } catch {
        // ignore close failure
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

type RuntimeConfig = typeof config;

interface RuntimeBindingContext {
  loggerLevelSetter: (level: string) => void;
}

interface RuntimeBinding {
  get: (rt: RuntimeConfig) => unknown;
  set: (rt: RuntimeConfig, val: unknown, ctx: RuntimeBindingContext) => void;
  normalize?: (val: unknown) => unknown;
}

function setBinding(
  getSet: (rt: RuntimeConfig) => Set<string> | undefined,
  setSet: (rt: RuntimeConfig, next: Set<string>) => void,
): RuntimeBinding {
  return {
    get: (rt) => [...(getSet(rt) ?? [])],
    normalize: (val) => [...new Set(val as string[])],
    set: (rt, val) => {
      setSet(rt, new Set(val as string[]));
    },
  };
}

function providerBindings(
  prefix: string,
  part: 'chat' | 'fast' | 'worker' | 'summary' | 'learning' | 'review',
  getProvider: (rt: RuntimeConfig) => { baseUrl: string; apiStyle?: string },
): Record<string, RuntimeBinding> {
  return {
    [`providers.${prefix}Selector`]: {
      get: (rt) => rt.generation?.[part]?.provider,
      set: (rt, val) => {
        rt.generation[part].provider = val as 'openai' | 'builder';
      },
    },
    [`providers.${prefix}BaseUrl`]: {
      get: (rt) => getProvider(rt)?.baseUrl,
      set: (rt, val) => {
        getProvider(rt).baseUrl = val as string;
      },
    },
    [`providers.${prefix}ApiStyle`]: {
      get: (rt) => getProvider(rt)?.apiStyle ?? '',
      set: (rt, val) => {
        const provider = getProvider(rt);
        if (val) provider.apiStyle = val as string;
        else delete provider.apiStyle;
      },
    },
  };
}

const RUNTIME_BINDINGS: Record<string, RuntimeBinding> = {
  'general.botName': {
    get: (rt) => rt.botName,
    set: (rt, val) => { rt.botName = val as string; },
  },
  'general.personality': {
    get: (rt) => rt.personality,
    set: (rt, val) => { rt.personality = val as string; },
  },
  'general.systemPrompt': {
    get: (rt) => rt.systemPrompt,
    set: (rt, val) => { rt.systemPrompt = val as string; },
  },
  'general.systemPromptPath': {
    get: (rt) => rt.systemPromptPath,
    normalize: (val) => (val ? expandPath(val as string) : ''),
    set: (rt, val) => { rt.systemPromptPath = val ? expandPath(val as string) : ''; },
  },
  'general.persona': {
    get: (rt) => rt.persona,
    normalize: (val) => expandPath((val as string) || './persona.md'),
    set: (rt, val) => { rt.persona = expandPath((val as string) || './persona.md'); },
  },
  'general.personaText': {
    get: (rt) => rt.personaText,
    set: (rt, val) => { rt.personaText = val as string; },
  },
  'general.defaultTimeZone': {
    get: (rt) => rt.time?.defaultTimeZone,
    set: (rt, val) => { rt.time.defaultTimeZone = val as string; },
  },
  'general.ownerTimeZones': {
    get: (rt) => rt.time?.ownerTimeZones,
    set: (rt, val) => { rt.time.ownerTimeZones = { ...(val as Record<string, string>) }; },
  },
  'general.pluginsEnabled': {
    get: (rt) => rt.plugins?.enabled,
    set: (rt, val) => { rt.plugins.enabled = val as boolean; },
  },
  'general.pluginsNames': setBinding(
    (rt) => rt.plugins?.names,
    (rt, next) => { rt.plugins.names = next; },
  ),
  'chat.styleMode': {
    get: (rt) => rt.chatStyleMode,
    normalize: (val) => (val as string) || 'default',
    set: (rt, val) => { rt.chatStyleMode = (val as string) || 'default'; },
  },
  'chat.styleText': {
    get: (rt) => rt.chatStyleText,
    set: (rt, val) => { rt.chatStyleText = val as string; },
  },
  'chat.stylePath': {
    get: (rt) => rt.chatStylePath,
    normalize: (val) => (val ? expandPath(val as string) : ''),
    set: (rt, val) => { rt.chatStylePath = val ? expandPath(val as string) : ''; },
  },
  'chat.historyLimit': {
    get: (rt) => rt.historyLimit,
    set: (rt, val) => { rt.historyLimit = val as number; },
  },
  'chat.historyContextMessages': {
    get: (rt) => rt.historyContextMessages,
    set: (rt, val) => { rt.historyContextMessages = val as number; },
  },
  'chat.debounceMs': {
    get: (rt) => rt.debounceMs,
    set: (rt, val) => { rt.debounceMs = val as number; },
  },
  'chat.messageDelayMs': {
    get: (rt) => rt.messageDelayMs,
    set: (rt, val) => { rt.messageDelayMs = val as number; },
  },
  'chat.maxReplyMessages': {
    get: (rt) => rt.maxReplyMessages,
    set: (rt, val) => { rt.maxReplyMessages = val as number; },
  },
  'chat.maxReplyChars': {
    get: (rt) => rt.maxReplyChars,
    set: (rt, val) => { rt.maxReplyChars = val as number; },
  },
  'chat.maxInputChars': {
    get: (rt) => rt.maxInputChars,
    set: (rt, val) => { rt.maxInputChars = val as number; },
  },
  'chat.maxOutputTokens': {
    get: (rt) => rt.maxOutputTokens,
    set: (rt, val) => { rt.maxOutputTokens = val as number; },
  },
  'chat.concurrency': {
    get: (rt) => rt.concurrency,
    set: (rt, val) => { rt.concurrency = val as number; },
  },
  'chat.timeoutMs': {
    get: (rt) => rt.timeoutMs,
    set: (rt, val) => { rt.timeoutMs = val as number; },
  },
  'chat.elideToolOutputs': {
    get: (rt) => rt.elideToolOutputs,
    set: (rt, val) => { rt.elideToolOutputs = val as boolean; },
  },
  'chat.visionEnabled': {
    get: (rt) => rt.visionEnabled,
    set: (rt, val) => { rt.visionEnabled = val as boolean; },
  },
  'chat.latencyMetrics': {
    get: (rt) => rt.latencyMetrics,
    set: (rt, val) => { rt.latencyMetrics = val as boolean; },
  },
  'chat.reactions': {
    get: (rt) => rt.reactions,
    set: (rt, val) => { rt.reactions = val as boolean; },
  },
  'chat.maxSteps': {
    get: (rt) => rt.chatMaxSteps,
    set: (rt, val) => { rt.chatMaxSteps = val as number; },
  },
  'models.chatModel': {
    get: (rt) => rt.model,
    set: (rt, val) => { rt.model = val as string; },
  },
  'models.reasoningEffort': {
    get: (rt) => rt.reasoningEffort,
    set: (rt, val) => { rt.reasoningEffort = val as RuntimeConfig['reasoningEffort']; },
  },
  'models.casualReasoningEffort': {
    get: (rt) => rt.casualReasoningEffort,
    set: (rt, val) => { rt.casualReasoningEffort = val as RuntimeConfig['casualReasoningEffort']; },
  },
  'models.chatMaxSteps': {
    get: (rt) => rt.chatMaxSteps,
    set: (rt, val) => { rt.chatMaxSteps = val as number; },
  },
  'models.chatContextTokens': {
    get: (rt) => rt.chatContextTokens,
    set: (rt, val) => { rt.chatContextTokens = val as number; },
  },
  'models.fastModel': {
    get: (rt) => rt.fastModel,
    set: (rt, val) => { rt.fastModel = val as string; },
  },
  'models.workerModel': {
    get: (rt) => rt.workerModel,
    set: (rt, val) => { rt.workerModel = val as string; },
  },
  'models.workerEffort': {
    get: (rt) => rt.workerEffort,
    set: (rt, val) => { rt.workerEffort = val as RuntimeConfig['workerEffort']; },
  },
  'models.workerQuickModel': {
    get: (rt) => rt.workerQuickModel,
    set: (rt, val) => { rt.workerQuickModel = val as string; },
  },
  'models.workerQuickEffort': {
    get: (rt) => rt.workerQuickEffort,
    set: (rt, val) => { rt.workerQuickEffort = val as RuntimeConfig['workerQuickEffort']; },
  },
  'models.workerVisionModel': {
    get: (rt) => rt.workerVisionModel,
    set: (rt, val) => { rt.workerVisionModel = val as string; },
  },
  'models.workerContextTokens': {
    get: (rt) => rt.workerContextTokens,
    set: (rt, val) => { rt.workerContextTokens = val as number; },
  },
  'models.workerMaxOutputTokens': {
    get: (rt) => rt.workerMaxOutputTokens,
    set: (rt, val) => { rt.workerMaxOutputTokens = val as number; },
  },
  'models.workerMaxSteps': {
    get: (rt) => rt.workerMaxSteps,
    set: (rt, val) => { rt.workerMaxSteps = val as number; },
  },
  'models.workerTimeoutMs': {
    get: (rt) => rt.workerTimeoutMs,
    set: (rt, val) => { rt.workerTimeoutMs = val as number; },
  },
  'models.workerConcurrency': {
    get: (rt) => rt.workerConcurrency,
    set: (rt, val) => { rt.workerConcurrency = val as number; },
  },
  'models.workerPerOwner': {
    get: (rt) => rt.workerPerOwner,
    set: (rt, val) => { rt.workerPerOwner = val as number; },
  },
  'models.workerSupervisor': {
    get: (rt) => (rt.workerSupervisor ? 'on' : 'off'),
    set: (rt, val) => { rt.workerSupervisor = val === 'on'; },
  },
  'models.workerSupervisorModel': {
    get: (rt) => rt.workerSupervisorModel,
    set: (rt, val) => { rt.workerSupervisorModel = val as string; },
  },
  'models.workerAutoContinue': {
    get: (rt) => rt.workerAutoContinue,
    set: (rt, val) => { rt.workerAutoContinue = val as number; },
  },
  'models.workerReportCondense': {
    get: (rt) => (rt.workerReportCondense ? 'on' : 'off'),
    set: (rt, val) => { rt.workerReportCondense = val === 'on'; },
  },
  'models.summaryModel': {
    get: (rt) => rt.summaryModel,
    set: (rt, val) => { rt.summaryModel = val as string; },
  },
  'models.learningModel': {
    get: (rt) => rt.learningModel,
    set: (rt, val) => { rt.learningModel = val as string; },
  },
  'models.reviewModel': {
    get: (rt) => rt.reviewModel,
    set: (rt, val) => { rt.reviewModel = val as string; },
  },
  'models.transcriptionModel': {
    get: (rt) => rt.transcriptionModel,
    set: (rt, val) => { rt.transcriptionModel = val as string; },
  },
  'models.speechModel': {
    get: (rt) => rt.speech?.model,
    set: (rt, val) => { rt.speech.model = val as string; },
  },
  'models.speechVoice': {
    get: (rt) => rt.speech?.voice,
    set: (rt, val) => { rt.speech.voice = val as string; },
  },
  ...providerBindings('chat', 'chat', (rt) => rt.provider),
  ...providerBindings('fast', 'fast', (rt) => rt.fastProvider),
  ...providerBindings('worker', 'worker', (rt) => rt.workerProvider),
  ...providerBindings('summary', 'summary', (rt) => rt.summaryProvider),
  ...providerBindings('learning', 'learning', (rt) => rt.learningProvider),
  ...providerBindings('review', 'review', (rt) => rt.reviewProvider),
  'providers.transcriptionBaseUrl': {
    get: (rt) => rt.transcriptionBaseUrl,
    set: (rt, val) => { rt.transcriptionBaseUrl = val as string; },
  },
  'providers.speechBaseUrl': {
    get: (rt) => rt.speech?.baseUrl,
    set: (rt, val) => { rt.speech.baseUrl = val as string; },
  },
  'providers.webSearchEnabled': {
    get: (rt) => rt.webSearch,
    set: (rt, val) => { rt.webSearch = val as boolean; },
  },
  'providers.webSearchProvider': {
    get: (rt) => rt.webSearchProvider,
    set: (rt, val) => { rt.webSearchProvider = val as RuntimeConfig['webSearchProvider']; },
  },
  'providers.webSearchModel': {
    get: (rt) => rt.webSearchModel,
    set: (rt, val) => { rt.webSearchModel = val as string; },
  },
  'providers.searxngUrl': {
    get: (rt) => rt.searxngUrl,
    set: (rt, val) => { rt.searxngUrl = val as string; },
  },
  'providers.webSearchTimeoutMs': {
    get: (rt) => rt.webSearchTimeoutMs,
    set: (rt, val) => { rt.webSearchTimeoutMs = val as number; },
  },
  'providers.webToolsBaseUrl': {
    get: (rt) => rt.webTools?.baseUrl,
    set: (rt, val) => { rt.webTools.baseUrl = val as string; },
  },
  'providers.webReadPageChars': {
    get: (rt) => rt.webTools?.pageChars,
    set: (rt, val) => { rt.webTools.pageChars = val as number; },
  },
  'sandbox.allowed': setBinding(
    (rt) => rt.sandbox?.allowed,
    (rt, next) => { rt.sandbox.allowed = next; },
  ),
  'sandbox.image': {
    get: (rt) => rt.sandbox?.image,
    set: (rt, val) => { rt.sandbox.image = val as string; },
  },
  'sandbox.egressImage': {
    get: (rt) => rt.sandbox?.egressImage,
    set: (rt, val) => { rt.sandbox.egressImage = val as string; },
  },
  'sandbox.instance': {
    get: (rt) => rt.sandbox?.instance,
    set: (rt, val) => { rt.sandbox.instance = val as string; },
  },
  'sandbox.cpus': {
    get: (rt) => rt.sandbox?.cpus,
    set: (rt, val) => { rt.sandbox.cpus = val as number; },
  },
  'sandbox.memory': {
    get: (rt) => rt.sandbox?.memory,
    normalize: (val) => sizeBytes(val as string),
    set: (rt, val) => { rt.sandbox.memory = sizeBytes(val as string); },
  },
  'sandbox.disk': {
    get: (rt) => rt.sandbox?.disk,
    normalize: (val) => sizeBytes(val as string),
    set: (rt, val) => { rt.sandbox.disk = sizeBytes(val as string); },
  },
  'sandbox.pids': {
    get: (rt) => rt.sandbox?.pids,
    set: (rt, val) => { rt.sandbox.pids = val as number; },
  },
  'sandbox.idleSeconds': {
    get: (rt) => (rt.sandbox ? rt.sandbox.idleMs / 1000 : undefined),
    set: (rt, val) => { rt.sandbox.idleMs = (val as number) * 1000; },
  },
  'sandbox.stopIdleSeconds': {
    get: (rt) => (rt.sandbox ? rt.sandbox.stopIdleMs / 1000 : undefined),
    set: (rt, val) => { rt.sandbox.stopIdleMs = (val as number) * 1000; },
  },
  'sandbox.commandTimeoutSeconds': {
    get: (rt) => (rt.sandbox ? rt.sandbox.commandMs / 1000 : undefined),
    set: (rt, val) => { rt.sandbox.commandMs = (val as number) * 1000; },
  },
  'sandbox.maxOutputBytes': {
    get: (rt) => rt.sandbox?.maxOutput,
    set: (rt, val) => { rt.sandbox.maxOutput = val as number; },
  },
  'sandbox.root': {
    get: (rt) => rt.sandbox?.root,
    normalize: (val) => expandPath((val as string) || './sandboxes'),
    set: (rt, val) => { rt.sandbox.root = expandPath((val as string) || './sandboxes'); },
  },
  'sandbox.rootView': {
    get: (rt) => rt.sandbox?.rootView ?? '',
    normalize: (val) => (val ? expandPath(val as string) : ''),
    set: (rt, val) => { rt.sandbox.rootView = val ? expandPath(val as string) : undefined; },
  },
  'sandbox.allowSoftQuota': {
    get: (rt) => rt.sandbox?.allowSoftQuota,
    set: (rt, val) => { rt.sandbox.allowSoftQuota = val as boolean; },
  },
  'sandbox.socketPath': {
    get: (rt) => rt.sandbox?.socketPath,
    set: (rt, val) => { rt.sandbox.socketPath = val as string; },
  },
  'sandbox.coreSocketPath': {
    get: (rt) => rt.sandbox?.coreSocketPath,
    set: (rt, val) => { rt.sandbox.coreSocketPath = val as string; },
  },
  'memory.learningEnabled': {
    get: (rt) => rt.learning?.enabled,
    set: (rt, val) => { rt.learning.enabled = val as boolean; },
  },
  'memory.learningOwners': setBinding(
    (rt) => rt.learning?.owners,
    (rt, next) => { rt.learning.owners = next; },
  ),
  'memory.learningMaxBytes': {
    get: (rt) => rt.learning?.maxBytes,
    set: (rt, val) => { rt.learning.maxBytes = val as number; },
  },
  'memory.learningMaxLessons': {
    get: (rt) => rt.learning?.maxLessons,
    set: (rt, val) => { rt.learning.maxLessons = val as number; },
  },
  'memory.learningRevisions': {
    get: (rt) => rt.learning?.revisions,
    set: (rt, val) => { rt.learning.revisions = val as number; },
  },
  'memory.learningDebounceMs': {
    get: (rt) => rt.learning?.debounceMs,
    set: (rt, val) => { rt.learning.debounceMs = val as number; },
  },
  'memory.learningIntervalMs': {
    get: (rt) => rt.learning?.intervalMs,
    set: (rt, val) => { rt.learning.intervalMs = val as number; },
  },
  'memory.learningTimeoutMs': {
    get: (rt) => rt.learning?.timeoutMs,
    set: (rt, val) => { rt.learning.timeoutMs = val as number; },
  },
  'memory.profileEnabled': {
    get: (rt) => rt.profile?.enabled,
    set: (rt, val) => { rt.profile.enabled = val as boolean; },
  },
  'memory.profileInitiative': {
    get: (rt) => rt.profile?.initiative,
    set: (rt, val) => { rt.profile.initiative = val as boolean; },
  },
  'memory.profileObserve': {
    get: (rt) => rt.profile?.observe,
    set: (rt, val) => { rt.profile.observe = val as boolean; },
  },
  'memory.profileModel': {
    get: (rt) => rt.profile?.model,
    set: (rt, val) => { rt.profile.model = val as string; },
  },
  'memory.replyReviewEnabled': {
    get: (rt) => rt.replyReview?.enabled,
    set: (rt, val) => { rt.replyReview.enabled = val as boolean; },
  },
  'memory.replyReviewTimeoutMs': {
    get: (rt) => rt.replyReview?.timeoutMs,
    set: (rt, val) => { rt.replyReview.timeoutMs = val as number; },
  },
  'memory.claimCheckEnabled': {
    get: (rt) => rt.claimCheck?.enabled,
    set: (rt, val) => { rt.claimCheck.enabled = val as boolean; },
  },
  'memory.claimCheckTimeoutMs': {
    get: (rt) => rt.claimCheck?.timeoutMs,
    set: (rt, val) => { rt.claimCheck.timeoutMs = val as number; },
  },
  'memory.claimCheckModel': {
    get: (rt) => rt.claimCheck?.model,
    set: (rt, val) => { rt.claimCheck.model = val as string; },
  },
  'security.localDevicesEnabled': {
    get: (rt) => rt.localDevices?.enabled,
    set: (rt, val) => { rt.localDevices.enabled = val as boolean; },
  },
  'security.localDevicesHost': {
    get: (rt) => rt.localDevices?.host,
    set: (rt, val) => { rt.localDevices.host = val as string; },
  },
  'security.localDevicesPort': {
    get: (rt) => rt.localDevices?.port,
    set: (rt, val) => { rt.localDevices.port = val as number; },
  },
  'security.localDevicesPublicUrl': {
    get: (rt) => rt.localDevices?.publicUrl,
    set: (rt, val) => { rt.localDevices.publicUrl = val as string; },
  },
  'security.desktopPublicBaseUrl': {
    get: (rt) => rt.desktopPublicBaseUrl,
    set: (rt, val) => { rt.desktopPublicBaseUrl = val as string; },
  },
  'security.desktopHost': {
    get: (rt) => rt.desktopHost,
    set: (rt, val) => { rt.desktopHost = val as string; },
  },
  'security.desktopPort': {
    get: (rt) => rt.desktopPort,
    set: (rt, val) => { rt.desktopPort = val as number; },
  },
  'security.desktopTrustedProxies': setBinding(
    (rt) => rt.desktopTrustedProxies,
    (rt, next) => { rt.desktopTrustedProxies = next; },
  ),
  'security.desktopTtlMs': {
    get: (rt) => rt.desktopTtlMs,
    set: (rt, val) => { rt.desktopTtlMs = val as number; },
  },
  'voice.songId': {
    get: (rt) => (rt.songId ? 'on' : 'off'),
    set: (rt, val) => { rt.songId = val === 'on'; },
  },
  'voice.mediaMaxBytes': {
    get: (rt) => rt.maxMediaBytes,
    set: (rt, val) => { rt.maxMediaBytes = val as number; },
  },
  'voice.mediaTimeoutMs': {
    get: (rt) => rt.mediaTimeoutMs,
    set: (rt, val) => { rt.mediaTimeoutMs = val as number; },
  },
  'voice.videoMaxSeconds': {
    get: (rt) => rt.videoSeconds,
    set: (rt, val) => { rt.videoSeconds = val as number; },
  },
  'voice.audioMaxSeconds': {
    get: (rt) => rt.audioSeconds,
    set: (rt, val) => { rt.audioSeconds = val as number; },
  },
  'logging.logLevel': {
    get: (rt) => rt.logLevel,
    set: (rt, val, ctx) => {
      rt.logLevel = val as string;
      ctx.loggerLevelSetter(val as string);
    },
  },
  'channels.telegramGroupMode': {
    get: (rt) => rt.groupMode,
    set: (rt, val) => { rt.groupMode = val as string; },
  },
  'channels.telegramAllowed': setBinding(
    (rt) => rt.telegramAllowed,
    (rt, next) => { rt.telegramAllowed = next; },
  ),
  'channels.discordEnabled': {
    get: (rt) => rt.discord?.enabled,
    normalize: (val) => Boolean(val),
    set: (rt, val) => { rt.discord.enabled = (val as boolean) || rt.discord.self === true; },
  },
  'channels.discordSelfDmEnabled': {
    get: (rt) => Boolean(rt.discord?.self),
    set: (rt, val) => {
      rt.discord.self = val as boolean;
      if (val) rt.discord.enabled = true;
    },
  },
  'channels.discordOwnerIds': {
    get: (rt) => (rt.discord?.owners ? Object.fromEntries(rt.discord.owners) : undefined),
    set: (rt, val) => { rt.discord.owners = new Map(Object.entries(val as Record<string, string>)); },
  },
  'channels.groupMuteProtected': setBinding(
    (rt) => rt.groupMuteProtected,
    (rt, next) => { rt.groupMuteProtected = next; },
  ),
};

function hasCustomStyleSource(styleText: unknown, stylePath: unknown): boolean {
  return (
    (typeof styleText === 'string' && Boolean(styleText.trim())) ||
    (typeof stylePath === 'string' && Boolean(stylePath.trim()))
  );
}

function formatBootValue(value: unknown): string {
  const raw = typeof value === 'string' ? value : JSON.stringify(value);
  const redacted = redactCredentials(raw);
  return redacted.length > 120 ? redacted.slice(0, 117) + '...' : redacted;
}

export class ConfigManager {
  readonly dataDir: string;
  readonly filePath: string;
  private readonly runtimeConfig: typeof config | undefined;
  private readonly envManager?: EnvManager;
  private readonly loggerLevelSetter: (level: string) => void;
  private readonly bootLogger: ConfigBootLogger;
  private readonly maxBytes: number;

  constructor(options: ConfigManagerOptions = {}) {
    this.dataDir = resolve(options.dataDir ?? config.dataDir);
    const explicitPath = options.filePath ?? options.configFilePath;
    this.filePath = explicitPath
      ? resolve(explicitPath)
      : join(this.dataDir, 'dashboard-config.json');
    this.runtimeConfig =
      'runtimeConfig' in options ? options.runtimeConfig : config;
    this.envManager = options.envManager;
    this.loggerLevelSetter =
      options.loggerLevelSetter ??
      ((level: string) => {
        logger.level = level;
      });
    this.bootLogger = options.bootLogger ?? logger;
    this.maxBytes = options.maxBytes ?? DEFAULT_MAX_BYTES;
  }

  getSchema(): ConfigSchemaResult {
    return {
      categories: CATEGORIES.map((c) => ({ ...c })),
      fields: CONFIG_SCHEMA_FIELDS.map((field) => ({
        ...field,
        defaultValue: cloneSafe(field.defaultValue),
        ...(field.options ? { options: [...field.options] } : {}),
      })),
    };
  }

  getDefaults(): Record<string, unknown> {
    return buildDefaultsObject();
  }

  private readPersistedDetailed(): {
    exists: boolean;
    data: Record<string, unknown>;
    parseError?: string;
  } {
    if (!existsSync(this.filePath)) {
      return { exists: false, data: {} };
    }
    try {
      const lst = lstatSync(this.filePath);
      if (lst.isSymbolicLink() || !lst.isFile()) {
        return {
          exists: false,
          data: {},
          parseError: 'Persisted config path is not a regular file.',
        };
      }
      const parsed = JSON.parse(readFileSync(this.filePath, 'utf8')) as unknown;
      if (!isPlainObject(parsed)) {
        return {
          exists: true,
          data: {},
          parseError: 'Persisted config root must be a plain JSON object.',
        };
      }
      return { exists: true, data: sanitizeParsedObject(parsed) };
    } catch (err) {
      return {
        exists: true,
        data: {},
        parseError: err instanceof Error ? err.message : 'Failed to parse persisted config JSON.',
      };
    }
  }

  private readPersisted(): { exists: boolean; data: Record<string, unknown> } {
    const res = this.readPersistedDetailed();
    if (res.parseError === 'Persisted config root must be a plain JSON object.') {
      return { exists: true, data: {} };
    }
    if (res.parseError) {
      return { exists: false, data: {} };
    }
    return { exists: res.exists, data: res.data };
  }

  private hasPersistedOverride(
    persistedData: Record<string, unknown>,
    dotPath: string,
  ): boolean {
    const persistedVal = getAtPath(persistedData, dotPath);
    return (
      persistedVal !== undefined &&
      !(typeof persistedVal === 'string' && persistedVal === '')
    );
  }

  private mirrorFieldToProcessEnv(
    field: ConfigFieldDescriptor,
    value: unknown,
  ): boolean {
    if (!field.envVar) return true;
    const serialized = serializeForEnv(field, value);
    if (/[\x00-\x1f\x7f]/.test(serialized)) {
      this.bootLogger.debug?.(
        { field: field.path, envVar: field.envVar },
        'Skipped process.env mirror for control-character value; keeping runtime object value only',
      );
      return false;
    }
    if (!BOOT_ENV_BASELINE.has(baselineKey(this.filePath, field.envVar))) {
      BOOT_ENV_BASELINE.set(baselineKey(this.filePath, field.envVar), process.env[field.envVar]);
    }
    process.env[field.envVar] = serialized;
    return true;
  }

  private restoreUnsetEnvBaselines(
    nextPersisted: Record<string, unknown>,
    scopeFields?: readonly ConfigFieldDescriptor[],
  ): Array<{
    envVar: string;
    hadEnv: boolean;
    prevEnv: string | undefined;
    prevBaseline: string | undefined;
  }> {
    const rollback: Array<{
      envVar: string;
      hadEnv: boolean;
      prevEnv: string | undefined;
      prevBaseline: string | undefined;
    }> = [];
    if (BOOT_ENV_BASELINE.size === 0) return rollback;

    const targetEnvVars = scopeFields
      ? new Set(
          scopeFields
            .map((field) => field.envVar)
            .filter((v): v is string => Boolean(v)),
        )
      : undefined;

    for (const [key, baselineVal] of [...BOOT_ENV_BASELINE.entries()]) {
      const sep = key.indexOf('\0');
      const keyFile = key.slice(0, sep);
      const envVar = key.slice(sep + 1);
      if (keyFile !== this.filePath) continue;
      if (targetEnvVars && !targetEnvVars.has(envVar)) continue;
      const stillOverridden = CONFIG_SCHEMA_FIELDS.some(
        (field) =>
          field.envVar === envVar &&
          this.hasPersistedOverride(nextPersisted, field.path),
      );
      if (stillOverridden) continue;

      rollback.push({
        envVar,
        hadEnv: Object.hasOwn(process.env, envVar),
        prevEnv: process.env[envVar],
        prevBaseline: baselineVal,
      });

      if (baselineVal === undefined) {
        delete process.env[envVar];
      } else {
        process.env[envVar] = baselineVal;
      }
      BOOT_ENV_BASELINE.delete(key);
    }

    return rollback;
  }

  private rollbackRestoredEnvBaselines(
    rollback: Array<{
      envVar: string;
      hadEnv: boolean;
      prevEnv: string | undefined;
      prevBaseline: string | undefined;
    }>,
  ): void {
    for (const entry of rollback) {
      if (entry.hadEnv) {
        process.env[entry.envVar] = entry.prevEnv;
      } else {
        delete process.env[entry.envVar];
      }
      BOOT_ENV_BASELINE.set(baselineKey(this.filePath, entry.envVar), entry.prevBaseline);
    }
  }

  private resolveFieldFromPersisted(
    field: ConfigFieldDescriptor,
    persistedData: Record<string, unknown>,
    envOverrides?: ReadonlyMap<string, string | undefined>,
  ): ResolvedConfigField {
    const persistedVal = getAtPath(persistedData, field.path);
    const hasPersisted =
      persistedVal !== undefined &&
      !(typeof persistedVal === 'string' && persistedVal === '');

    if (hasPersisted) {
      return {
        value: cloneSafe(persistedVal as ConfigFieldValue),
        source: 'override',
        ...(field.envVar ? { envVar: field.envVar } : {}),
      };
    }

    if (field.envVar) {
      const rawEnv = envOverrides?.has(field.envVar)
        ? envOverrides.get(field.envVar)
        : process.env[field.envVar];
      if (rawEnv !== undefined && rawEnv.trim() !== '') {
        const parsed = parseEnvFieldValue(field, rawEnv);
        if (parsed !== undefined) {
          return {
            value: cloneSafe(parsed),
            source: 'env',
            envVar: field.envVar,
          };
        }
      }
    }

    return {
      value: cloneSafe(field.defaultValue),
      source: 'default',
      ...(field.envVar ? { envVar: field.envVar } : {}),
    };
  }

  private resolveAllFromPersisted(
    persistedData: Record<string, unknown>,
    envOverrides?: ReadonlyMap<string, string | undefined>,
  ): ConfigWithSourcesResult {
    const configOut = cloneSafe(persistedData);
    const sourcesOut: Record<string, Record<string, ConfigValueSource>> = {};
    const envVarsOut: Record<string, Record<string, string>> = {};

    for (const cat of CATEGORIES) {
      if (!isPlainObject(configOut[cat.id])) {
        configOut[cat.id] = {};
      }
      sourcesOut[cat.id] = {};
      envVarsOut[cat.id] = {};
    }

    for (const field of CONFIG_SCHEMA_FIELDS) {
      const resolved = this.resolveFieldFromPersisted(field, persistedData, envOverrides);
      (configOut[field.category] as Record<string, unknown>)[field.key] = resolved.value;
      sourcesOut[field.category]![field.key] = resolved.source;
      if (resolved.envVar) {
        envVarsOut[field.category]![field.key] = resolved.envVar;
      }
    }

    return {
      config: configOut,
      sources: sourcesOut,
      envVars: envVarsOut,
    };
  }

  resolveField(category: string, key: string): ResolvedConfigField {
    const path = `${category}.${key}`;
    const field = FIELD_MAP.get(path);
    if (!field) {
      throw new ConfigManagerError(
        404,
        'CONFIG_NOT_FOUND',
        `Unknown configuration field: ${path}`,
        path,
      );
    }
    const persisted = this.readPersisted();
    return this.resolveFieldFromPersisted(field, persisted.data);
  }

  getConfigWithSources(): ConfigWithSourcesResult {
    const persisted = this.readPersisted();
    return this.resolveAllFromPersisted(persisted.data);
  }

  getConfig(): Record<string, unknown> {
    return this.getConfigWithSources().config;
  }

  hasRuntimeConfig(): boolean {
    return Boolean(this.runtimeConfig);
  }

  getRaw(): ConfigRawResult {
    const persisted = this.readPersisted();
    const target = deepMergeSafe(this.getDefaults(), persisted.data);
    return {
      raw: JSON.stringify(target, null, 2) + '\n',
      format: 'json',
      path: this.filePath,
      exists: persisted.exists,
    };
  }

  private rejectUnknownFields(patch: Record<string, unknown>): void {
    for (const [cat, value] of Object.entries(patch)) {
      if (!isPlainObject(value)) continue;
      const known = new Set(CONFIG_SCHEMA_FIELDS.filter(f => f.category === cat).map(f => f.key));
      if (!known.size) continue;
      for (const key of Object.keys(value)) {
        if (!known.has(key)) {
          throw new ConfigManagerError(400, 'CONFIG_VALIDATION_ERROR', `Unknown setting ${cat}.${key}.`, `${cat}.${key}`);
        }
      }
    }
  }

  updateConfig(patch: unknown): ConfigUpdateResult {
    if (!isPlainObject(patch)) {
      throw new ConfigManagerError(
        400,
        'CONFIG_VALIDATION_ERROR',
        'Configuration patch must be a plain JSON object.',
      );
    }

    this.rejectSecretsRecursive(patch, '');
    this.rejectUnknownFields(patch);

    const previousEffective = this.getConfig();
    const persisted = this.readPersisted();
    const nextPersisted = deepMergeSafe(persisted.data, patch);
    const rollback = this.restoreUnsetEnvBaselines(nextPersisted);
    let nextEffective: Record<string, unknown>;
    try {
      nextEffective = this.resolveAllFromPersisted(nextPersisted).config;
      this.validateAllPresentFields(nextEffective);
      atomicWritePrivate(this.filePath, JSON.stringify(nextPersisted, null, 2) + '\n');
    } catch (err) {
      this.rollbackRestoredEnvBaselines(rollback);
      throw err;
    }

    const { applied, restartRequired } = this.applyChangesAndSync(
      previousEffective,
      nextEffective,
    );

    return {
      config: nextEffective,
      applied,
      restartRequired,
    };
  }

  updateRaw(raw: string): ConfigUpdateResult {
    if (typeof raw !== 'string') {
      throw new ConfigManagerError(
        400,
        'CONFIG_VALIDATION_ERROR',
        'Raw configuration payload must be a string.',
      );
    }
    if (Buffer.byteLength(raw, 'utf8') > this.maxBytes) {
      throw new ConfigManagerError(
        413,
        'CONFIG_VALIDATION_ERROR',
        `Raw configuration exceeds maximum allowed size of ${this.maxBytes} bytes.`,
      );
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      throw new ConfigManagerError(
        400,
        'CONFIG_VALIDATION_ERROR',
        'Raw configuration is not valid JSON.',
      );
    }
    if (!isPlainObject(parsed)) {
      throw new ConfigManagerError(
        400,
        'CONFIG_VALIDATION_ERROR',
        'Raw configuration root must be a JSON object.',
      );
    }

    const sanitized = sanitizeParsedObject(parsed);
    this.rejectSecretsRecursive(sanitized, '');

    const previousEffective = this.getConfig();
    const rollback = this.restoreUnsetEnvBaselines(sanitized);
    let nextEffective: Record<string, unknown>;
    try {
      nextEffective = this.resolveAllFromPersisted(sanitized).config;
      this.validateAllPresentFields(nextEffective);
      atomicWritePrivate(this.filePath, JSON.stringify(sanitized, null, 2) + '\n');
    } catch (err) {
      this.rollbackRestoredEnvBaselines(rollback);
      throw err;
    }

    const { applied, restartRequired } = this.applyChangesAndSync(
      previousEffective,
      nextEffective,
    );

    return {
      config: nextEffective,
      applied,
      restartRequired,
    };
  }

  private envBaselineForFile(): Map<string, string | undefined> {
    const prefix = `${this.filePath}\0`;
    const out = new Map<string, string | undefined>();
    for (const [key, value] of BOOT_ENV_BASELINE) {
      if (key.startsWith(prefix)) out.set(key.slice(prefix.length), value);
    }
    return out;
  }

  previewReset(scope?: ConfigResetScope): ConfigResetPreviewResult {
    const resetFields = this.resolveResetFields(scope);
    const currentPersisted = this.readPersisted().data;
    const candidatePersisted = cloneSafe(currentPersisted);

    for (const field of resetFields) {
      deleteAtPath(candidatePersisted, field.path);
    }

    const candidateConfig = this.resolveAllFromPersisted(
      candidatePersisted,
      this.envBaselineForFile(),
    ).config;
    return {
      config: candidateConfig,
      resetKeys: resetFields.map((field) => field.path),
    };
  }

  resetConfig(scope?: ConfigResetScope): ConfigResetResult {
    const resetFields = this.resolveResetFields(scope);
    const previousEffective = this.getConfig();
    const persisted = this.readPersisted();
    const nextPersisted = cloneSafe(persisted.data);

    for (const field of resetFields) {
      deleteAtPath(nextPersisted, field.path);
    }

    const rollback = this.restoreUnsetEnvBaselines(nextPersisted, resetFields);
    let nextEffective: Record<string, unknown>;
    try {
      nextEffective = this.resolveAllFromPersisted(nextPersisted).config;
      this.validateAllPresentFields(nextEffective);
      atomicWritePrivate(this.filePath, JSON.stringify(nextPersisted, null, 2) + '\n');
    } catch (err) {
      this.rollbackRestoredEnvBaselines(rollback);
      throw err;
    }

    const { applied, restartRequired } = this.applyChangesAndSync(
      previousEffective,
      nextEffective,
    );

    return {
      config: nextEffective,
      resetKeys: resetFields.map((field) => field.path),
      applied,
      restartRequired,
    };
  }

  private resolveResetFields(scope?: ConfigResetScope): ConfigFieldDescriptor[] {
    if (!scope || (scope.category === undefined && !scope.keys && !scope.paths)) {
      return [...CONFIG_SCHEMA_FIELDS];
    }

    const selected = new Map<string, ConfigFieldDescriptor>();

    if (scope.category !== undefined) {
      if (!CATEGORY_IDS.has(scope.category)) {
        throw new ConfigManagerError(
          404,
          'CONFIG_NOT_FOUND',
          `Unknown configuration category: ${scope.category}`,
          scope.category,
        );
      }
      const catFields = CATEGORY_FIELDS_MAP.get(scope.category as ConfigCategoryId) ?? [];
      for (const field of catFields) {
        selected.set(field.path, field);
      }
    }

    const keyList = [...(scope.keys ?? []), ...(scope.paths ?? [])];
    for (const keyPath of keyList) {
      const field = FIELD_MAP.get(keyPath);
      if (!field) {
        throw new ConfigManagerError(
          404,
          'CONFIG_NOT_FOUND',
          `Unknown configuration field: ${keyPath}`,
          keyPath,
        );
      }
      selected.set(field.path, field);
    }

    return [...selected.values()];
  }

  private rejectSecretsRecursive(obj: Record<string, unknown>, prefix: string): void {
    for (const key of Object.keys(obj)) {
      if (DANGEROUS_KEYS.has(key)) continue;
      const dotPath = prefix ? `${prefix}.${key}` : key;
      const val = obj[key];

      if (!FIELD_MAP.has(dotPath) && SECRET_KEY_RE.test(key)) {
        throw new ConfigManagerError(
          400,
          'CONFIG_SECRET_REJECTED',
          `Secret-shaped field "${dotPath}" cannot be stored in config; store secrets via EnvManager / .env instead.`,
          dotPath,
        );
      }

      if (typeof val === 'string') {
        if (hasCredentials(val)) {
          throw new ConfigManagerError(
            400,
            'CONFIG_SECRET_REJECTED',
            `Field "${dotPath}" appears to contain embedded credentials; store secrets via EnvManager / .env instead.`,
            dotPath,
          );
        }
      } else if (Array.isArray(val)) {
        for (const item of val) {
          if (typeof item === 'string' && hasCredentials(item)) {
            throw new ConfigManagerError(
              400,
              'CONFIG_SECRET_REJECTED',
              `Field "${dotPath}" appears to contain embedded credentials; store secrets via EnvManager / .env instead.`,
              dotPath,
            );
          } else if (isPlainObject(item)) {
            this.rejectSecretsRecursive(item, dotPath);
          }
        }
      } else if (isPlainObject(val)) {
        this.rejectSecretsRecursive(val, dotPath);
      }
    }
  }

  private validateAllPresentFields(effective: Record<string, unknown>): void {
    for (const field of CONFIG_SCHEMA_FIELDS) {
      const val = getAtPath(effective, field.path);
      if (val === undefined) {
        throw new ConfigManagerError(
          400,
          'CONFIG_VALIDATION_ERROR',
          `Missing configuration field ${field.path}.`,
          field.path,
        );
      }
      this.validateFieldValue(field, val);
    }

    // Cross-field validation: chat.styleMode === 'custom' requires styleText or stylePath.
    const styleMode = getAtPath(effective, 'chat.styleMode');
    const styleText = getAtPath(effective, 'chat.styleText');
    const stylePath = getAtPath(effective, 'chat.stylePath');
    if (styleMode === 'custom' && !hasCustomStyleSource(styleText, stylePath)) {
      throw new ConfigManagerError(
        400,
        'CONFIG_VALIDATION_ERROR',
        'Custom style mode requires chat.styleText or chat.stylePath.',
        'chat.styleMode',
      );
    }
  }

  private validateFieldValue(field: ConfigFieldDescriptor, value: unknown): void {
    switch (field.type) {
      case 'boolean': {
        if (typeof value !== 'boolean') {
          throw new ConfigManagerError(
            400,
            'CONFIG_VALIDATION_ERROR',
            `${field.path} must be a boolean.`,
            field.path,
          );
        }
        return;
      }
      case 'integer': {
        if (typeof value !== 'number' || !Number.isInteger(value)) {
          throw new ConfigManagerError(
            400,
            'CONFIG_VALIDATION_ERROR',
            `${field.path} must be an integer.`,
            field.path,
          );
        }
        if (
          (field.min !== undefined && value < field.min) ||
          (field.max !== undefined && value > field.max)
        ) {
          throw new ConfigManagerError(
            400,
            'CONFIG_VALIDATION_ERROR',
            `${field.path} must be between ${field.min ?? '-Infinity'} and ${field.max ?? 'Infinity'}.`,
            field.path,
          );
        }
        return;
      }
      case 'number': {
        if (typeof value !== 'number' || !Number.isFinite(value)) {
          throw new ConfigManagerError(
            400,
            'CONFIG_VALIDATION_ERROR',
            `${field.path} must be a finite number.`,
            field.path,
          );
        }
        if (
          (field.min !== undefined && value < field.min) ||
          (field.max !== undefined && value > field.max)
        ) {
          throw new ConfigManagerError(
            400,
            'CONFIG_VALIDATION_ERROR',
            `${field.path} must be between ${field.min ?? '-Infinity'} and ${field.max ?? 'Infinity'}.`,
            field.path,
          );
        }
        return;
      }
      case 'enum': {
        if (
          typeof value !== 'string' ||
          !field.options ||
          !field.options.includes(value)
        ) {
          throw new ConfigManagerError(
            400,
            'CONFIG_VALIDATION_ERROR',
            `${field.path} must be one of: ${(field.options ?? []).join(', ')}.`,
            field.path,
          );
        }
        return;
      }
      case 'string[]': {
        if (!Array.isArray(value) || value.some((item) => typeof item !== 'string')) {
          throw new ConfigManagerError(
            400,
            'CONFIG_VALIDATION_ERROR',
            `${field.path} must be an array of strings.`,
            field.path,
          );
        }
        if (value.some((item) => item.includes('\0'))) {
          throw new ConfigManagerError(
            400,
            'CONFIG_VALIDATION_ERROR',
            `${field.path} entries must not contain NUL bytes.`,
            field.path,
          );
        }
        return;
      }
      case 'record': {
        if (!isPlainObject(value)) {
          throw new ConfigManagerError(
            400,
            'CONFIG_VALIDATION_ERROR',
            `${field.path} must be a plain object mapping strings to strings.`,
            field.path,
          );
        }
        for (const [k, v] of Object.entries(value)) {
          if (typeof v !== 'string' || v.includes('\0')) {
            throw new ConfigManagerError(
              400,
              'CONFIG_VALIDATION_ERROR',
              `${field.path} values must be valid strings.`,
              field.path,
            );
          }
          if (field.validator === 'ownerTimeZones') {
            if (!ownerId(k)) {
              throw new ConfigManagerError(
                400,
                'CONFIG_VALIDATION_ERROR',
                `${field.path} contains invalid owner ID: ${k}`,
                field.path,
              );
            }
            try {
              validateTimeZone(v);
            } catch {
              throw new ConfigManagerError(
                400,
                'CONFIG_VALIDATION_ERROR',
                `${field.path} contains invalid IANA timezone for ${k}.`,
                field.path,
              );
            }
          }
        }
        return;
      }
      case 'string': {
        if (typeof value !== 'string' || value.includes('\0')) {
          throw new ConfigManagerError(
            400,
            'CONFIG_VALIDATION_ERROR',
            `${field.path} must be a string without NUL bytes.`,
            field.path,
          );
        }
        if (field.maxBytes !== undefined && Buffer.byteLength(value, 'utf8') > field.maxBytes) {
          throw new ConfigManagerError(
            400,
            'CONFIG_VALIDATION_ERROR',
            `${field.path} exceeds maximum length of ${field.maxBytes} bytes.`,
            field.path,
          );
        }
        if (field.pattern !== undefined && !new RegExp(field.pattern).test(value)) {
          throw new ConfigManagerError(
            400,
            'CONFIG_VALIDATION_ERROR',
            `${field.path} failed pattern validation.`,
            field.path,
          );
        }
        if (field.validator) {
          this.runStringValidator(field, value);
        }
        return;
      }
    }
  }

  private runStringValidator(field: ConfigFieldDescriptor, value: string): void {
    switch (field.validator) {
      case 'timezone': {
        try {
          validateTimeZone(value);
        } catch {
          throw new ConfigManagerError(
            400,
            'CONFIG_VALIDATION_ERROR',
            `${field.path} must be a valid IANA timezone.`,
            field.path,
          );
        }
        return;
      }
      case 'httpUrlOrEmpty': {
        if (!value) return;
        try {
          endpoint(value, field.path);
        } catch {
          throw new ConfigManagerError(
            400,
            'CONFIG_VALIDATION_ERROR',
            `${field.path} must be an HTTP(S) URL without credentials, query, or fragment.`,
            field.path,
          );
        }
        return;
      }
      case 'wsOrHttpUrlOrEmpty': {
        if (!value) return;
        try {
          providerUrl(value, field.path, true);
        } catch {
          throw new ConfigManagerError(
            400,
            'CONFIG_VALIDATION_ERROR',
            `${field.path} must be a valid HTTP(S)/WS(S) URL without credentials, query, or fragment.`,
            field.path,
          );
        }
        return;
      }
      case 'httpsOriginOrEmpty': {
        if (!value) return;
        let url: URL;
        try {
          url = new URL(value);
        } catch {
          throw new ConfigManagerError(
            400,
            'CONFIG_VALIDATION_ERROR',
            `${field.path} must be a valid HTTPS origin.`,
            field.path,
          );
        }
        if (
          url.protocol !== 'https:' ||
          url.username ||
          url.password ||
          url.search ||
          url.hash ||
          url.pathname !== '/' ||
          (url.port && url.port !== '443')
        ) {
          throw new ConfigManagerError(
            400,
            'CONFIG_VALIDATION_ERROR',
            `${field.path} must be a credential-free HTTPS origin.`,
            field.path,
          );
        }
        return;
      }
      case 'sizeBytes': {
        try {
          sizeBytes(value);
        } catch {
          throw new ConfigManagerError(
            400,
            'CONFIG_VALIDATION_ERROR',
            `${field.path} must be a valid byte size (e.g. 3g, 512m, 35G).`,
            field.path,
          );
        }
        return;
      }
      case 'ownerIdOrEmpty': {
        if (!value) return;
        if (!/^[1-9]\d{0,19}$/.test(value)) {
          throw new ConfigManagerError(
            400,
            'CONFIG_VALIDATION_ERROR',
            `${field.path} must be a numeric owner ID.`,
            field.path,
          );
        }
        return;
      }
      case 'ipOrEmpty': {
        if (!value) return;
        if (isIP(value) === 0) {
          throw new ConfigManagerError(
            400,
            'CONFIG_VALIDATION_ERROR',
            `${field.path} must be a valid IP address.`,
            field.path,
          );
        }
        return;
      }
      case 'absolutePathOrEmpty': {
        if (!value) return;
        if (!isAbsolute(value)) {
          throw new ConfigManagerError(
            400,
            'CONFIG_VALIDATION_ERROR',
            `${field.path} must be an absolute path.`,
            field.path,
          );
        }
        return;
      }
    }
  }

  private applyChangesAndSync(
    previousEffective: Record<string, unknown>,
    nextEffective: Record<string, unknown>,
  ): { applied: string[]; restartRequired: string[] } {
    const applied: string[] = [];
    const restartRequired: string[] = [];

    for (const field of CONFIG_SCHEMA_FIELDS) {
      const prevVal = getAtPath(previousEffective, field.path);
      const nextVal = getAtPath(nextEffective, field.path);
      if (valuesEqual(prevVal, nextVal)) continue;

      applied.push(field.path);

      const hasBinding = Boolean(RUNTIME_BINDINGS[field.path]);
      let requiresRestart = !field.hotReloadable || (field.category !== 'dashboard' && !hasBinding);

      if (field.path === 'models.chatModel') {
        const prevFamily = modelFamily(typeof prevVal === 'string' ? prevVal : '');
        const nextFamily = modelFamily(typeof nextVal === 'string' ? nextVal : '');
        if (prevFamily !== nextFamily) {
          requiresRestart = true;
        }
      }

      if (requiresRestart) {
        restartRequired.push(field.path);
      }

      if (this.runtimeConfig && !requiresRestart) {
        this.applyToRuntimeConfig(field.path, nextVal);
      } else if (this.runtimeConfig && field.envVar) {
        this.mirrorFieldToProcessEnv(field, nextVal);
      }
    }

    return { applied, restartRequired };
  }

  applyPersistedOverrides(): ConfigBootApplyResult {
    const rt = this.runtimeConfig;
    if (!rt) {
      return { applied: [], skipped: [] };
    }

    const persisted = this.readPersistedDetailed();
    if (persisted.parseError) {
      this.bootLogger.warn(
        { path: this.filePath, error: persisted.parseError },
        'Failed to parse persisted config; skipping boot overrides',
      );
      this.bootLogger.info({ applied: 0, skipped: 0 }, 'Bootstrapped stored config overrides');
      return { applied: [], skipped: [], parseError: persisted.parseError };
    }
    if (!persisted.exists) {
      this.bootLogger.info({ applied: 0, skipped: 0 }, 'Bootstrapped stored config overrides');
      return { applied: [], skipped: [] };
    }

    const applied: string[] = [];
    const skipped: string[] = [];

    for (const field of CONFIG_SCHEMA_FIELDS) {
      if (field.category === 'dashboard') continue;

      const persistedVal = getAtPath(persisted.data, field.path);
      if (!this.hasPersistedOverride(persisted.data, field.path)) continue;

      try {
        this.validateFieldValue(field, persistedVal);
      } catch (err) {
        this.bootLogger.warn(
          {
            field: field.path,
            error: err instanceof Error ? err.message : String(err),
          },
          'Skipping invalid persisted config override',
        );
        skipped.push(field.path);
        continue;
      }

      if (field.path === 'chat.styleMode' && persistedVal === 'custom') {
        const rawStyleText = getAtPath(persisted.data, 'chat.styleText');
        const rawStylePath = getAtPath(persisted.data, 'chat.stylePath');
        const effStyleText =
          typeof rawStyleText === 'string' && rawStyleText !== ''
            ? rawStyleText
            : rt.chatStyleText;
        const effStylePath =
          typeof rawStylePath === 'string' && rawStylePath !== ''
            ? rawStylePath
            : rt.chatStylePath;
        if (!hasCustomStyleSource(effStyleText, effStylePath)) {
          this.bootLogger.warn(
            {
              field: field.path,
              error: 'Custom style mode requires chat.styleText or chat.stylePath.',
            },
            'Skipping invalid persisted config override',
          );
          skipped.push(field.path);
          continue;
        }
      }

      const binding = RUNTIME_BINDINGS[field.path];
      if (!binding) {
        if (field.envVar) {
          this.mirrorFieldToProcessEnv(field, persistedVal);
          applied.push(field.path);
          this.bootLogger.info(
            { field: field.path, source: 'override', envVar: field.envVar },
            `Applied config override ${field.path} via ${field.envVar}`,
          );
        } else {
          skipped.push(field.path);
        }
        continue;
      }

      const currentVal = binding.get(rt);
      const nextComparable = binding.normalize
        ? binding.normalize(persistedVal)
        : persistedVal;
      if (valuesEqual(currentVal, nextComparable)) {
        continue;
      }

      const rawEnv = field.envVar ? process.env[field.envVar] : undefined;
      const hasEnv = rawEnv !== undefined && rawEnv.trim() !== '';
      const parsedEnv = hasEnv ? parseEnvFieldValue(field, rawEnv) : undefined;
      const envVal = parsedEnv ?? (hasEnv ? rawEnv.trim() : undefined);
      const envDiffers = hasEnv && !valuesEqual(envVal, persistedVal);
      const msg = envDiffers
        ? `Applied config override ${field.path}: ${formatBootValue(persistedVal)} (overrode ${field.envVar}=${formatBootValue(envVal)})`
        : `Applied config override ${field.path}: ${formatBootValue(persistedVal)}`;

      if (!this.applyToRuntimeConfig(field.path, persistedVal)) {
        skipped.push(field.path);
        continue;
      }
      applied.push(field.path);
      this.mirrorFieldToProcessEnv(field, persistedVal);

      this.bootLogger.info(
        {
          field: field.path,
          source: 'override',
          ...(field.envVar ? { envVar: field.envVar } : {}),
        },
        msg,
      );
    }

    this.bootLogger.info(
      { applied: applied.length, skipped: skipped.length },
      'Bootstrapped stored config overrides',
    );
    return { applied, skipped };
  }

  private applyToRuntimeConfig(path: string, val: unknown): boolean {
    const rt = this.runtimeConfig;
    if (!rt) return false;
    const binding = RUNTIME_BINDINGS[path];
    if (!binding) return false;
    binding.set(rt, val, { loggerLevelSetter: this.loggerLevelSetter });
    return true;
  }
}

export function bootstrapStoredConfig(
  options: ConfigManagerOptions = {},
): ConfigBootApplyResult {
  const dataDir = resolve(
    options.dataDir ?? (process.env.DATA_DIR || config.dataDir),
  );
  const manager = new ConfigManager({
    ...options,
    dataDir,
  });
  return manager.applyPersistedOverrides();
}
