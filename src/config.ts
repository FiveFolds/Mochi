import './env.js';
import {readGenerationProfiles,generationOutputConfig} from './generation-config.js';
import {readProvider} from './provider-settings.js';
import {discordConfig} from './discord-config.js';
import { parseOwnerTimeZones, validateTimeZone } from './time-context.js';
import { homedir } from 'node:os';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

function number(name: string, fallback: number, min: number, max: number): number {
  const value = Number(process.env[name] ?? fallback);
  if (!Number.isInteger(value) || value < min || value > max) throw new Error(`${name} must be an integer between ${min} and ${max}`);
  return value;
}
function flag(name: string, fallback = false): boolean {
  const value = process.env[name]?.toLowerCase() ?? String(fallback);
  if (value !== 'true' && value !== 'false') throw new Error(`${name} must be true or false`);
  return value === 'true';
}
export function expandPath(path: string): string {
  return resolve(path.startsWith('~/') ? `${homedir()}/${path.slice(2)}` : path);
}
export function allowed(allowlist: Set<string>, chatId: string): boolean { return allowlist.has('*') || allowlist.has(chatId); }
function list(name: string): Set<string> { return new Set((process.env[name] ?? '').split(',').map(s => s.trim()).filter(Boolean)); }
export function sizeBytes(value: string): number {
  const match = value.match(/^(\d+(?:\.\d+)?)\s*([kmgt])?(?:i?b)?$/i);
  if (!match) throw new Error('Invalid byte size');
  const bytes = Number(match[1]) * 1024 ** ({ k: 1, m: 2, g: 3, t: 4 }[match[2]?.toLowerCase() ?? ''] ?? 0);
  if (!Number.isSafeInteger(bytes) || bytes < 1) throw new Error('Invalid byte size');
  return bytes;
}
const cpus = Number(process.env.SANDBOX_CPUS ?? 2);
if (!Number.isFinite(cpus) || cpus < 0.1 || cpus > 32) throw new Error('SANDBOX_CPUS must be 0.1-32');
const groupMode = process.env.TELEGRAM_GROUP_MODE || 'ambient';
if (!['ambient', 'mentions'].includes(groupMode)) throw new Error('TELEGRAM_GROUP_MODE must be ambient or mentions');
const reasoningEfforts = ['none', 'low', 'medium', 'high', 'xhigh', 'max'] as const;
export function parseReasoningEffort(value = 'low', name = 'OPENAI_REASONING_EFFORT'): typeof reasoningEfforts[number] {
  if (!(reasoningEfforts as readonly string[]).includes(value)) throw new Error(`${name} must be none, low, medium, high, xhigh or max`);
  return value as typeof reasoningEfforts[number];
}
function webSearchProvider(value: string): 'searxng' | 'deepseek' | 'commandcode' {
  if (value !== 'searxng' && value !== 'deepseek' && value !== 'commandcode') throw new Error('WEB_SEARCH_PROVIDER must be searxng, deepseek or commandcode');
  return value;
}
function memoryProvider(value: string): 'local' | 'hindsight' {
  if (value !== 'local' && value !== 'hindsight') throw new Error('MEMORY_PROVIDER must be local or hindsight');
  return value;
}
function hindsightBudget(value: string): 'low' | 'mid' | 'high' {
  if (value !== 'low' && value !== 'mid' && value !== 'high') throw new Error('HINDSIGHT_RECALL_BUDGET must be low, mid or high');
  return value;
}
export function endpoint(value: string, name: string): string {
  let url: URL;
  try { url = new URL(value); } catch { throw new Error(name + ' must be an HTTP(S) URL'); }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash)
    throw new Error(name + ' must be an HTTP(S) URL without credentials, query or fragment');
  return value.replace(/\/$/, '');
}
const generation=readGenerationProfiles();
const model = process.env.OPENAI_MODEL ?? '';
const customPersona = Boolean(process.env.SYSTEM_PROMPT || process.env.SYSTEM_PROMPT_PATH || process.env.PERSONA_TEXT || (process.env.PERSONA_PATH && !['./persona.md', '/app/persona.md'].includes(process.env.PERSONA_PATH)) || (process.env.PERSONA_FILE && process.env.PERSONA_FILE !== './persona.md') || process.env.BOT_NAME || process.env.BOT_PERSONALITY);
const styleMode = process.env.CHAT_STYLE_MODE || (customPersona ? 'persona' : 'default');
if (!['default', 'persona', 'custom'].includes(styleMode)) throw new Error('CHAT_STYLE_MODE must be default, persona or custom');
if (styleMode === 'custom' && !process.env.CHAT_STYLE_TEXT && !process.env.CHAT_STYLE_PATH) throw new Error('Custom style requires CHAT_STYLE_TEXT or CHAT_STYLE_PATH');
export const config = {
  generation,
  botName: process.env.BOT_NAME || JSON.parse(readFileSync(new URL('../identity.json', import.meta.url), 'utf8')).name as string,
  personality: process.env.BOT_PERSONALITY || '',
  systemPrompt: process.env.SYSTEM_PROMPT || '',
  systemPromptPath: process.env.SYSTEM_PROMPT_PATH ? expandPath(process.env.SYSTEM_PROMPT_PATH) : '',
  personaText: process.env.PERSONA_TEXT || '',
  chatStyleMode: styleMode,
  chatStyleText: process.env.CHAT_STYLE_TEXT || '',
  chatStylePath: process.env.CHAT_STYLE_PATH ? expandPath(process.env.CHAT_STYLE_PATH) : '',
  provider: {
    baseUrl: process.env.OPENAI_BASE_URL ?? '',
    apiKey: process.env.OPENAI_API_KEY ?? '',
    // The chat role must honor the wire-API selector too (e.g. MiMo needs chat).
    ...(process.env.OPENAI_API_STYLE?.trim() ? {apiStyle: process.env.OPENAI_API_STYLE.trim()} : {}),
  },
  workerProvider: readProvider('worker'),
  workerModel: process.env.OPENAI_WORKER_MODEL ?? '',
  summaryProvider: readProvider('summary'),
  summaryModel: process.env.OPENAI_SUMMARY_MODEL ?? '',
  learningProvider: readProvider('learning'),
  learningModel: process.env.OPENAI_LEARNING_MODEL ?? '',
  reviewProvider: readProvider('review'),
  reviewModel: process.env.OPENAI_REVIEW_MODEL ?? '',
  time: {
    defaultTimeZone: validateTimeZone(process.env.DEFAULT_TIMEZONE ?? process.env.TZ ?? 'UTC'),
    ownerTimeZones: parseOwnerTimeZones(process.env.OWNER_TIMEZONES),
  },
  learning: {
    enabled: flag('ENABLE_LEARNING', true),
    owners: list('LEARNING_OWNER_IDS'),
    maxBytes: number('LEARNING_MAX_BYTES', 16384, 2048, 32768),
    maxLessons: number('LEARNING_MAX_LESSONS', 32, 1, 64),
    revisions: number('LEARNING_REVISIONS', 10, 1, 20),
    debounceMs: number('LEARNING_DEBOUNCE_MS', 15000, 100, 300000),
    intervalMs: number('LEARNING_INTERVAL_MS', 60000, 100, 3600000),
    timeoutMs: number('LEARNING_TIMEOUT_MS', 30000, 1000, 120000),
  },
  plugins: {
    // In-repo code plugins, off by default. ENABLED_PLUGINS lists registry names to activate.
    enabled: flag('ENABLE_PLUGINS', false),
    names: list('ENABLED_PLUGINS'),
  },
  profile: {
    enabled: flag('OWNER_PROFILE', true),
    initiative: flag('OWNER_PROFILE_INITIATIVE', true),
    /** Look at the owner's chats on their paired computer (read-only) to learn schedules. */
    observe: flag('OWNER_OBSERVE', true),
    model: process.env.OWNER_PROFILE_MODEL ?? '',
  },
  people: {
    // Her read on the people in her group chats (details, a nickname, how they treat her), rebuilt in the background.
    enabled: flag('PEOPLE_PROFILES', true),
    model: process.env.PEOPLE_MODEL ?? process.env.OWNER_PROFILE_MODEL ?? '',
  },
  mood: {
    // She carries a mood that drifts back to baseline over hours and tints her tone; advisory, never changes behaviour.
    enabled: flag('ENABLE_MOOD', true),
    halfLifeMs: number('MOOD_HALF_LIFE_MS', 4 * 3600000, 600000, 86400000),
  },
  claimCheck: {
    // One cheap model call per bubble: blocks an unsupported "I can't / no status / unavailable" claim
    // and makes the model check its tools before delivering. Fails open.
    enabled: flag('ENABLE_CLAIM_CHECK', false),
    timeoutMs: number('CLAIM_CHECK_TIMEOUT_MS', 8000, 1000, 30000),
    // A fast model on the review provider; the review model itself may be slow. Empty uses the review model.
    model: (process.env.CLAIM_CHECK_MODEL ?? '').trim(),
  },
  replyReview: {
    enabled: flag('ENABLE_REPLY_REVIEW', false),
    timeoutMs: number('REPLY_REVIEW_TIMEOUT_MS', 12000, 1000, 30000),
  },
  model,
  visionEnabled: flag('VISION_ENABLED', true),
  fastProvider: readProvider('fast'),
  fastModel: process.env.FAST_MODEL ?? '',
  elideToolOutputs: flag('ELIDE_TOOL_OUTPUTS', true),
  latencyMetrics: flag('LATENCY_METRICS', false),
  reasoningEffort: parseReasoningEffort(process.env.OPENAI_REASONING_EFFORT ?? 'low'),
  /** Plain conversation turns (no request in them): thinking off by default for speed. */
  casualReasoningEffort: parseReasoningEffort(process.env.CHAT_CASUAL_REASONING_EFFORT ?? 'none', 'CHAT_CASUAL_REASONING_EFFORT'),
  chatMaxSteps: number('CHAT_MAX_STEPS', 12, 2, 30),
  chatContextTokens: number('CHAT_CONTEXT_TOKENS', generation.chat.provider==='builder'?200000:256000, 4096, 2000000),
  workerContextTokens: number('WORKER_CONTEXT_TOKENS', generation.worker.provider==='builder'?200000:256000, 4096, 2000000),
  workerEffort: parseReasoningEffort(process.env.OPENAI_WORKER_EFFORT ?? 'high', 'OPENAI_WORKER_EFFORT'),
  // Quick workers: a faster, cheaper model on the worker's own provider for well-defined tasks. Blank uses the worker model.
  workerQuickModel: process.env.WORKER_QUICK_MODEL?.trim() ?? '',
  workerQuickEffort: parseReasoningEffort(process.env.WORKER_QUICK_EFFORT ?? 'low', 'WORKER_QUICK_EFFORT'),
  // Supervisor: checks finished worker reports against their evidence and decides whether a cut-off run continues.
  workerSupervisor: (process.env.WORKER_SUPERVISOR ?? 'on').trim().toLowerCase() !== 'off',
  workerSupervisorModel: process.env.WORKER_SUPERVISOR_MODEL?.trim() ?? '',
  workerAutoContinue: number('WORKER_AUTO_CONTINUE', 2, 0, 5),
  /** Rewrite long or report-formatted worker results into a short chat message (WORKER_REPORT_CONDENSE=off disables). */
  workerReportCondense: (process.env.WORKER_REPORT_CONDENSE ?? 'on').trim().toLowerCase() !== 'off',
  /** identify_song: Shazam recognition of clips and /work files (SONG_ID=off disables). */
  songId: (process.env.SONG_ID ?? 'on').trim().toLowerCase() !== 'off',
  /** Takes image steps when the worker model is text-only; defaults to the quick model. */
  workerVisionModel: process.env.WORKER_VISION_MODEL?.trim() ?? '',
  workerTimeoutMs: number('WORKER_TIMEOUT_MS', 600000, 1000, 1800000),
  // Reasoning models count thinking toward this per-step cap; a step that hits it ends the job without a result.
  workerMaxOutputTokens: generationOutputConfig(generation.worker.provider,process.env.WORKER_MAX_OUTPUT_TOKENS,4096,512,65536,'WORKER_MAX_OUTPUT_TOKENS'),
  // Long delegated tasks (installs, downloads, multi-stage research) need many tool steps; WORKER_TIMEOUT_MS still bounds the job.
  workerMaxSteps: number('WORKER_MAX_STEPS', 24, 2, 200),
  workerConcurrency: number('WORKER_MAX_CONCURRENT', 2, 1, 10),
  workerPerOwner: number('WORKER_MAX_PER_OWNER', 3, 1, 10),
  discord: discordConfig(),
  telegramToken: process.env.TELEGRAM_BOT_TOKEN || '',
  telegramAllowed: (() => {
    const allowed = list('TELEGRAM_ALLOWED_CHATS');
    if (allowed.has('*')) throw new Error('TELEGRAM_ALLOWED_CHATS cannot contain wildcard "*"');
    return allowed;
  })(),
  groupMode,
  reactions: flag('ENABLE_REACTIONS', true),
  dataDir: expandPath(process.env.DATA_DIR || './data'),
  persona: expandPath(process.env.PERSONA_PATH || './persona.md'),
  historyLimit: number('HISTORY_LIMIT', 40, 2, 200),
  historyContextMessages: number('HISTORY_CONTEXT_MESSAGES', 3, 0, 10),
  debounceMs: number('DEBOUNCE_MS', 1500, 100, 60000),
  /** Slightly longer burst window for group guests so rapid 2-bubble bursts merge; owner messages stay at debounceMs. */
  groupDebounceMs: number('GROUP_DEBOUNCE_MS', 1100, 100, 60000),
  /** Realistic reading + typing pacing for casual group chat bubbles (never affects DMs or tasks). */
  casualGroupDelay: flag('CASUAL_GROUP_DELAY', true),
  /** A chat turn whose line carries a feeling gets a reply mix and a note of how people here show it (expression.ts). */
  expressionNotes: flag('EXPRESSION_NOTES', true),
  messageDelayMs: number('MESSAGE_DELAY_MS', 800, 0, 10000),
  maxReplyMessages: number('MAX_REPLY_MESSAGES', 3, 1, 10),
  maxReplyChars: number('MAX_REPLY_CHARS', 1200, 100, 4000),
  chatOneThought: flag('CHAT_ONE_THOUGHT', true),
  maxInputChars: number('MAX_INPUT_CHARS', 8000, 100, 50000),
  maxOutputTokens: generationOutputConfig(generation.chat.provider,process.env.MAX_OUTPUT_TOKENS,2048,64,4096,'MAX_OUTPUT_TOKENS'),
  concurrency: number('MAX_CONCURRENT_REQUESTS', 2, 1, 10),
  timeoutMs: number('REQUEST_TIMEOUT_MS', 120000, 1000, 300000),
  logLevel: process.env.LOG_LEVEL || 'info',
  webSearch: flag('ENABLE_WEB_SEARCH', false),
  // A guard against a spam loop in a WhatsApp or Discord group, not a budget: each guest turn costs a fraction of a cent.
  whatsappGroupGuestTurnsPerHour: number('WHATSAPP_GROUP_GUEST_TURNS_PER_HOUR', 60, 1, 1000),
  /** Non-owner Discord user IDs, WhatsApp +E.164 numbers/JIDs, or canonical guest senderIds the agent is not allowed to mute. */
  groupMuteProtected: list('GROUP_MUTE_PROTECTED'),
  searxngUrl: process.env.SEARXNG_URL || 'http://searxng:8080',
  // Measured from the owner's host: brave is current and relevant, yahoo a working backup (deploy/searxng/settings.yml).
  searxngEngines: (process.env.SEARXNG_ENGINES || 'brave,yahoo,wikipedia').split(',').map(e => e.trim()).filter(e => /^[a-z0-9_ -]{1,40}$/.test(e)).join(','),
  webSearchTimeoutMs: number('WEB_SEARCH_TIMEOUT_MS',15000,1000,60000),
  // Web tool backend. deepseek uses the hosted Search & Fetch APIs with their own key, never the chat key.
  webSearchProvider: webSearchProvider(process.env.WEB_SEARCH_PROVIDER || 'searxng'),
  /** commandcode web search: a model whose upstream runs the built-in web_search tool. */
  webSearchModel: process.env.WEB_SEARCH_MODEL?.trim() || '',
  webTools: {
    baseUrl: endpoint(process.env.WEB_TOOLS_BASE_URL || 'https://api.deepseek.com', 'WEB_TOOLS_BASE_URL'),
    apiKey: process.env.WEB_TOOLS_API_KEY?.trim() ?? '',
    pageChars: number('WEB_READ_PAGE_CHARS', 6000, 1000, 20000),
  },
  memoryProvider: memoryProvider((process.env.MEMORY_PROVIDER || 'local').trim().toLowerCase()),
  hindsight: {
    apiUrl: process.env.HINDSIGHT_API_URL?.trim() ? endpoint(process.env.HINDSIGHT_API_URL.trim(), 'HINDSIGHT_API_URL') : '',
    apiToken: process.env.HINDSIGHT_API_TOKEN?.trim() ?? '',
    bankId: (process.env.HINDSIGHT_BANK_ID?.trim() || 'mochi').replace(/[^a-zA-Z0-9._:-]/g, '_'),
    timeoutMs: number('HINDSIGHT_TIMEOUT_MS', 5000, 1000, 30000),
    recallBudget: hindsightBudget((process.env.HINDSIGHT_RECALL_BUDGET || 'low').trim().toLowerCase()),
    recallMaxTokens: number('HINDSIGHT_RECALL_MAX_TOKENS', 1024, 128, 8192),
    autoRetain: flag('HINDSIGHT_AUTO_RETAIN', true),
  },
  localDevices: {
    enabled: flag('LOCAL_DEVICES_ENABLED'),
    host: process.env.LOCAL_DEVICES_HOST ?? '0.0.0.0',
    port: number('LOCAL_DEVICES_PORT', 47943, 1024, 65535),
    publicUrl: process.env.LOCAL_DEVICES_PUBLIC_URL ?? '',
  },
  desktopPublicBaseUrl: process.env.NOVNC_PUBLIC_URL ?? process.env.DESKTOP_PUBLIC_BASE_URL ?? '',
  desktopPort: process.env.NOVNC_PORT !== undefined ? number('NOVNC_PORT', 47831, 1024, 65535) : number('DESKTOP_PORT', 47831, 1024, 65535),
  desktopHost: process.env.NOVNC_HOST ?? process.env.DESKTOP_HOST ?? '0.0.0.0',
  desktopTrustedProxies: list('NOVNC_TRUSTED_PROXIES'),
  desktopTtlMs: number('DESKTOP_TOKEN_TTL_MS', 3600000, 1000, 86400000),
  speech: {...readProvider('speech'),voice:process.env.SPEECH_TTS_VOICE??''},
  transcriptionModel: process.env.OPENAI_TRANSCRIBE_MODEL ?? '',
  transcriptionBaseUrl: process.env.OPENAI_TRANSCRIBE_BASE_URL ?? '',
  transcriptionApiKey: process.env.OPENAI_TRANSCRIBE_API_KEY ?? '',
  maxMediaBytes: number('MAX_MEDIA_BYTES', 20971520, 1024, 20971520),
  mediaTimeoutMs: number('MEDIA_TIMEOUT_MS', 90000, 1000, 300000),
  videoSeconds: number('VIDEO_MAX_SECONDS', 20, 1, 20),
  audioSeconds: number('AUDIO_MAX_SECONDS', 300, 1, 1200),
  sandbox: {
    allowed: list('SANDBOX_ALLOWED_USERS'),
    image: process.env.SANDBOX_IMAGE || 'kamakura-sandbox:local',
    socketPath: process.env.DOCKER_SOCKET_PATH || '/var/run/docker.sock',
    coreSocketPath: process.env.CORE_DOCKER_SOCKET_PATH || '/var/run/docker.sock',
    egressImage: process.env.SANDBOX_EGRESS_IMAGE || 'kamakura-egress:local',
    instance: process.env.SANDBOX_INSTANCE || 'default',
    cpus, memory: sizeBytes(process.env.SANDBOX_MEMORY || '3g'),
    disk: sizeBytes(process.env.SANDBOX_DISK || '35G'),
    pids: number('SANDBOX_PIDS', 256, 16, 1024),
    idleMs: number('SANDBOX_IDLE_SECONDS', 1800, 0, 2592000) * 1000,
    stopIdleMs: number('SANDBOX_STOP_IDLE_SECONDS', 21600, 0, 2592000) * 1000,
    commandMs: number('SANDBOX_COMMAND_TIMEOUT_SECONDS', 30, 1, 120) * 1000,
    maxOutput: number('SANDBOX_MAX_OUTPUT_BYTES', 16000, 1024, 100000),
    root: expandPath(process.env.SANDBOX_ROOT || './sandboxes'),
    rootView: process.env.SANDBOX_ROOT_VIEW ? expandPath(process.env.SANDBOX_ROOT_VIEW) : undefined,
    allowSoftQuota: flag('SANDBOX_ALLOW_SOFT_QUOTA'),
  },
};
if (!/^[a-z0-9-]{1,32}$/.test(config.sandbox.instance)) throw new Error('SANDBOX_INSTANCE must be 1-32 lowercase letters, numbers or hyphens');
