import { randomUUID } from 'node:crypto';
import {
  chmodSync,
  closeSync,
  constants,
  fchmodSync,
  fstatSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { z } from 'zod';
import { config, expandPath } from './config.js';
import { hasCredentials } from './credentials.js';

export const PROFILE_ID_REGEX = /^[a-z0-9][a-z0-9_-]{0,63}$/;
export const DEFAULT_PROFILE_ID = 'default' as const;
export const REASONING_EFFORTS = ['none', 'low', 'medium', 'high', 'xhigh', 'max'] as const;
export type ReasoningEffort = (typeof REASONING_EFFORTS)[number];

export const MAX_SOUL_BYTES = 256 * 1024;
const MAX_SYSTEM_PROMPT_BYTES = 256 * 1024;
const MAX_PROFILE_FILE_BYTES = 1024 * 1024;

export type ProfileErrorCode =
  | 'INVALID_PROFILE_ID'
  | 'VALIDATION_ERROR'
  | 'RESERVED_PROFILE'
  | 'PROFILE_NOT_FOUND'
  | 'PROFILE_ALREADY_EXISTS'
  | 'INVALID_BUNDLE'
  | 'UNSAFE_PATH';

export class ProfileError extends Error {
  readonly status: 400 | 404 | 409;
  readonly code: ProfileErrorCode;

  constructor(status: 400 | 404 | 409, code: ProfileErrorCode, message: string) {
    super(message);
    this.name = 'ProfileError';
    this.status = status;
    this.code = code;
  }
}

export interface Profile {
  id: string;
  displayName: string;
  description: string;
  model?: string;
  provider?: string;
  systemPrompt?: string;
  soul?: string;
  reasoningEffort?: ReasoningEffort;
  enabledSkills?: string[];
  disabledSkills?: string[];
  mcpServers?: string[];
  config?: Record<string, unknown>;
  env?: Record<string, string>;
  isDefault: boolean;
  createdAt: number;
  updatedAt: number;
}

export interface ProfileInput {
  id: string;
  displayName?: string;
  description?: string;
  model?: string;
  provider?: string;
  systemPrompt?: string;
  soul?: string;
  reasoningEffort?: ReasoningEffort;
  enabledSkills?: string[];
  disabledSkills?: string[];
  mcpServers?: string[];
  config?: Record<string, unknown>;
  env?: Record<string, string>;
  cloneFrom?: string;
  cloneConfig?: boolean;
  cloneAll?: boolean;
}

export interface ProfilePatch {
  id?: string;
  newId?: string;
  displayName?: string;
  description?: string;
  model?: string | null;
  provider?: string | null;
  systemPrompt?: string | null;
  soul?: string | null;
  reasoningEffort?: ReasoningEffort | null;
  enabledSkills?: string[] | null;
  disabledSkills?: string[] | null;
  mcpServers?: string[] | null;
  config?: Record<string, unknown> | null;
  env?: Record<string, string> | null;
}

export interface ProfileBundle {
  format: 'mochi-profile-bundle';
  version: 1;
  exportedAt: number;
  profile: {
    id: string;
    displayName: string;
    description: string;
    model?: string;
    provider?: string;
    systemPrompt?: string;
    soul?: string;
    reasoningEffort?: ReasoningEffort;
    enabledSkills?: string[];
    disabledSkills?: string[];
    mcpServers?: string[];
    config?: Record<string, unknown>;
  };
}

export interface ImportProfileOptions {
  id?: string;
  onConflict?: 'error' | 'overwrite' | 'rename';
  overwrite?: boolean;
}

interface ActivePointer {
  version: 1;
  activeId: string;
  updatedAt: number;
}

interface StoredProfileRecord {
  id: string;
  displayName: string;
  description: string;
  model?: string;
  provider?: string;
  systemPrompt?: string;
  reasoningEffort?: ReasoningEffort;
  enabledSkills?: string[];
  disabledSkills?: string[];
  mcpServers?: string[];
  config?: Record<string, unknown>;
  env?: Record<string, string>;
  isDefault: boolean;
  createdAt: number;
  updatedAt: number;
}

const ENV_KEY_REGEX = /^[A-Z][A-Z0-9_]*$/;

const ENV_DENYLIST = new Set([
  'LD_PRELOAD',
  'LD_LIBRARY_PATH',
  'LD_AUDIT',
  'LD_DEBUG',
  'DYLD_INSERT_LIBRARIES',
  'DYLD_LIBRARY_PATH',
  'DYLD_FRAMEWORK_PATH',
  'PATH',
  'PYTHONPATH',
  'PYTHONHOME',
  'PYTHONSTARTUP',
  'NODE_OPTIONS',
  'NODE_EXTRA_CA_CERTS',
  'NODE_PATH',
  'HOME',
  'SHELL',
  'USER',
  'LOGNAME',
  'TMPDIR',
  'TEMP',
  'TMP',
  'STORAGE',
  'DATA_DIR',
  'DOTENV_CONFIG_PATH',
  'MONGODB_URI',
  'SANDBOX_ROOT',
  'IFS',
  'ENV',
  'BASH_ENV',
  'ZDOTDIR',
  'RUBYOPT',
  'PERL5OPT',
  'CLASSPATH',
  'JAVA_TOOL_OPTIONS',
]);

const REDACTED_SENTINEL_PATTERNS = [
  /^(?:«redacted|\*{3,})/i,
  /^.{4}\.\.\..{4}$/,
  /^\[credential redacted\]$/i,
  /^\[desktop access redacted\]$/i,
  /^\[result access redacted\]$/i,
];

const SENSITIVE_CONFIG_KEYS = new Set([
  'platforms',
  'channels',
  'telegram',
  'telegramtoken',
  'telegramallowed',
  'groupmode',
  'discord',
  'whatsapp',
  'multiplex_profiles',
  'multiplexprofiles',
  'gateway',
  'oauth',
  'auth',
  'credentials',
  'credential',
  'tokens',
  'token',
  'bottoken',
  'bot_token',
  'apikey',
  'api_key',
  'secret',
  'secrets',
  'password',
  'passwd',
  'privatekey',
  'private_key',
  'accesstoken',
  'access_token',
  'refreshtoken',
  'refresh_token',
  'allowlist',
  'allowedusers',
  'allowed_users',
  'allowedchats',
  'allowed_chats',
  'allowednumbers',
  'allowed_numbers',
  'ownerids',
  'owner_ids',
  'ownernumbers',
  'owner_numbers',
  'lidbindings',
  'lid_bindings',
  'groupmuteprotected',
  'group_mute_protected',
  'sandboxallowed',
  'localdevices',
]);

const SENSITIVE_CONFIG_KEY_PATTERN =
  /^(?:telegram|discord|whatsapp|slack|signal|matrix|mattermost|imessage|bluebubbles|dingtalk|feishu|wecom|wechat|qq|twilio|webhook)|(?:token|secret|password|passwd|credential|api[_-]?key|private[_-]?key|oauth|allowlist|allowed[_-]?(?:users|chats|numbers)|owner[_-]?(?:ids|numbers)|lid[_-]?bindings)/i;

const CHANNEL_ENV_KEY_PATTERN =
  /^(?:TELEGRAM|DISCORD|WHATSAPP|SLACK|SIGNAL|MATRIX|MATTERMOST|IMESSAGE|BLUEBUBBLES|DINGTALK|FEISHU|WECOM|WECHAT|QQ|TWILIO|WEBHOOK|DEBUG_WEBCHAT|LOCAL_DEVICES|NOVNC|DESKTOP)_/i;

const CHANNEL_EXACT_ENV_KEYS = new Set([
  'SANDBOX_ALLOWED_USERS',
  'LEARNING_OWNER_IDS',
  'OWNER_TIMEZONES',
  'GROUP_MUTE_PROTECTED',
  'SEARXNG_SECRET',
]);

const CHANNEL_SUFFIX_ENV_PATTERN =
  /(?:_BOT_TOKEN|_ALLOWED_|_OWNER_IDS|_OWNER_NUMBERS|_LID_BINDINGS|_OAUTH_|_REFRESH_TOKEN|_USER_TOKEN|_AUTH_DIR)$/i;

const SECRET_ENV_KEY_PATTERN =
  /(?:API_KEY|TOKEN|SECRET|PASSWORD|PASSWD|PRIVATE_KEY|CREDENTIAL|AUTH|OAUTH|SESSION|MONGODB_URI|WEBHOOK_SECRET)/i;

const bundleSchema = z
  .object({
    format: z.literal('mochi-profile-bundle'),
    version: z.literal(1),
    exportedAt: z.number().finite().nonnegative(),
    profile: z
      .object({
        id: z.string().regex(PROFILE_ID_REGEX),
        displayName: z
          .string()
          .trim()
          .min(1)
          .max(128)
          .refine((s) => !s.includes('\0'), 'Null bytes are not allowed'),
        description: z
          .string()
          .max(2000)
          .refine((s) => !s.includes('\0'), 'Null bytes are not allowed')
          .optional(),
        model: z
          .string()
          .max(256)
          .refine((s) => !s.includes('\0'), 'Null bytes are not allowed')
          .optional(),
        provider: z
          .string()
          .max(256)
          .refine((s) => !s.includes('\0'), 'Null bytes are not allowed')
          .optional(),
        systemPrompt: z
          .string()
          .refine(
            (s) => !s.includes('\0') && Buffer.byteLength(s, 'utf8') <= MAX_SYSTEM_PROMPT_BYTES,
            'Invalid systemPrompt',
          )
          .optional(),
        soul: z
          .string()
          .refine((s) => !s.includes('\0') && Buffer.byteLength(s, 'utf8') <= MAX_SOUL_BYTES, 'Invalid soul')
          .optional(),
        reasoningEffort: z.enum(REASONING_EFFORTS).optional(),
        enabledSkills: z
          .array(
            z
              .string()
              .trim()
              .min(1)
              .max(128)
              .refine((s) => !s.includes('\0'), 'Null bytes are not allowed'),
          )
          .max(512)
          .optional(),
        disabledSkills: z
          .array(
            z
              .string()
              .trim()
              .min(1)
              .max(128)
              .refine((s) => !s.includes('\0'), 'Null bytes are not allowed'),
          )
          .max(512)
          .optional(),
        mcpServers: z
          .array(
            z
              .string()
              .trim()
              .min(1)
              .max(128)
              .refine((s) => !s.includes('\0'), 'Null bytes are not allowed'),
          )
          .max(256)
          .optional(),
        config: z.record(z.string(), z.unknown()).optional(),
      })
      .strict(),
  })
  .strict();

function pathExists(targetPath: string): boolean {
  try {
    lstatSync(targetPath);
    return true;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw err;
  }
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function assertNoNullBytes(value: string, field: string, code: ProfileErrorCode = 'VALIDATION_ERROR'): void {
  if (value.includes('\0')) {
    throw new ProfileError(400, code, `${field} must not contain null bytes`);
  }
}

function validateProfileId(id: unknown, label = 'profile ID'): string {
  if (typeof id !== 'string' || !PROFILE_ID_REGEX.test(id)) {
    throw new ProfileError(
      400,
      'INVALID_PROFILE_ID',
      `Invalid ${label}: must match ${PROFILE_ID_REGEX.source}`,
    );
  }
  return id;
}

function validateDisplayName(value: unknown): string {
  if (typeof value !== 'string') {
    throw new ProfileError(400, 'VALIDATION_ERROR', 'displayName must be a string');
  }
  assertNoNullBytes(value, 'displayName');
  const trimmed = value.trim();
  if (!trimmed) {
    throw new ProfileError(400, 'VALIDATION_ERROR', 'displayName must not be empty');
  }
  if (trimmed.length > 128) {
    throw new ProfileError(400, 'VALIDATION_ERROR', 'displayName must be at most 128 characters');
  }
  return trimmed;
}

function validateDescription(value: unknown): string {
  if (typeof value !== 'string') {
    throw new ProfileError(400, 'VALIDATION_ERROR', 'description must be a string');
  }
  assertNoNullBytes(value, 'description');
  if (value.length > 2000) {
    throw new ProfileError(400, 'VALIDATION_ERROR', 'description must be at most 2000 characters');
  }
  return value;
}

function validateOptionalShortString(value: unknown, field: string, maxLen = 256): string | undefined {
  if (value === undefined || value === null || value === '') return undefined;
  if (typeof value !== 'string') {
    throw new ProfileError(400, 'VALIDATION_ERROR', `${field} must be a string`);
  }
  assertNoNullBytes(value, field);
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  if (trimmed.length > maxLen) {
    throw new ProfileError(400, 'VALIDATION_ERROR', `${field} must be at most ${maxLen} characters`);
  }
  return trimmed;
}

function validateSystemPrompt(value: unknown): string | undefined {
  if (value === undefined || value === null || value === '') return undefined;
  if (typeof value !== 'string') {
    throw new ProfileError(400, 'VALIDATION_ERROR', 'systemPrompt must be a string');
  }
  assertNoNullBytes(value, 'systemPrompt');
  if (Buffer.byteLength(value, 'utf8') > MAX_SYSTEM_PROMPT_BYTES) {
    throw new ProfileError(400, 'VALIDATION_ERROR', 'systemPrompt exceeds 256 KiB limit');
  }
  return value;
}

function validateSoul(value: unknown, code: ProfileErrorCode = 'VALIDATION_ERROR'): string {
  if (typeof value !== 'string') {
    throw new ProfileError(400, code, 'soul must be a string');
  }
  assertNoNullBytes(value, 'soul', code);
  if (Buffer.byteLength(value, 'utf8') > MAX_SOUL_BYTES) {
    throw new ProfileError(400, code, 'soul exceeds 256 KiB limit');
  }
  return value;
}

function validateReasoningEffort(value: unknown): ReasoningEffort | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'string' || !(REASONING_EFFORTS as readonly string[]).includes(value)) {
    throw new ProfileError(
      400,
      'VALIDATION_ERROR',
      `reasoningEffort must be one of: ${REASONING_EFFORTS.join(', ')}`,
    );
  }
  return value as ReasoningEffort;
}

function validateStringList(value: unknown, field: string, maxItems = 512): string[] | undefined {
  if (value === undefined || value === null) return undefined;
  if (!Array.isArray(value)) {
    throw new ProfileError(400, 'VALIDATION_ERROR', `${field} must be an array of strings`);
  }
  if (value.length > maxItems) {
    throw new ProfileError(400, 'VALIDATION_ERROR', `${field} exceeds ${maxItems} items`);
  }
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of value) {
    if (typeof item !== 'string') {
      throw new ProfileError(400, 'VALIDATION_ERROR', `${field} entries must be strings`);
    }
    assertNoNullBytes(item, field);
    const trimmed = item.trim();
    if (!trimmed || trimmed.length > 128) {
      throw new ProfileError(400, 'VALIDATION_ERROR', `${field} entries must be 1-128 characters`);
    }
    if (!seen.has(trimmed)) {
      seen.add(trimmed);
      out.push(trimmed);
    }
  }
  return out;
}

function cloneJsonValue(value: unknown, depth = 0): unknown {
  if (depth > 32) {
    throw new ProfileError(400, 'VALIDATION_ERROR', 'config nesting depth exceeds limit');
  }
  if (value === null || typeof value === 'string' || typeof value === 'boolean') {
    if (typeof value === 'string') assertNoNullBytes(value, 'config');
    return value;
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) {
      throw new ProfileError(400, 'VALIDATION_ERROR', 'config must not contain non-finite numbers');
    }
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => cloneJsonValue(item, depth + 1));
  }
  if (isPlainObject(value)) {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      if (v === undefined) continue;
      assertNoNullBytes(k, 'config key');
      out[k] = cloneJsonValue(v, depth + 1);
    }
    return out;
  }
  throw new ProfileError(400, 'VALIDATION_ERROR', 'config must contain only JSON-serializable values');
}

function validateConfigOverlay(value: unknown): Record<string, unknown> | undefined {
  if (value === undefined || value === null) return undefined;
  if (!isPlainObject(value)) {
    throw new ProfileError(400, 'VALIDATION_ERROR', 'config must be a plain object');
  }
  return cloneJsonValue(value) as Record<string, unknown>;
}

function isRedactedSentinel(value: string): boolean {
  return REDACTED_SENTINEL_PATTERNS.some((pattern) => pattern.test(value));
}

function validateEnvOverlay(value: unknown): Record<string, string> | undefined {
  if (value === undefined || value === null) return undefined;
  if (!isPlainObject(value)) {
    throw new ProfileError(400, 'VALIDATION_ERROR', 'env must be a plain string record');
  }
  const out: Record<string, string> = {};
  for (const [key, raw] of Object.entries(value)) {
    if (!ENV_KEY_REGEX.test(key)) {
      throw new ProfileError(400, 'VALIDATION_ERROR', `Invalid env key: ${key}`);
    }
    if (ENV_DENYLIST.has(key)) {
      throw new ProfileError(400, 'VALIDATION_ERROR', `Disallowed env key: ${key}`);
    }
    if (typeof raw !== 'string') {
      throw new ProfileError(400, 'VALIDATION_ERROR', `env value for ${key} must be a string`);
    }
    assertNoNullBytes(raw, `env.${key}`);
    if (isRedactedSentinel(raw)) {
      throw new ProfileError(400, 'VALIDATION_ERROR', `env value for ${key} looks like a redacted placeholder`);
    }
    out[key] = raw;
  }
  return out;
}

function isSensitiveConfigKey(key: string): boolean {
  const normalized = key.toLowerCase();
  return SENSITIVE_CONFIG_KEYS.has(normalized) || SENSITIVE_CONFIG_KEY_PATTERN.test(key);
}

function stripSensitiveValue(value: unknown): unknown {
  if (typeof value === 'string') {
    return hasCredentials(value) ? undefined : value;
  }
  if (Array.isArray(value)) {
    const cleaned: unknown[] = [];
    for (const item of value) {
      const stripped = stripSensitiveValue(item);
      if (stripped !== undefined) cleaned.push(stripped);
    }
    return cleaned;
  }
  if (isPlainObject(value)) {
    const entries = Object.entries(value);
    const out: Record<string, unknown> = {};
    for (const [k, v] of entries) {
      if (isSensitiveConfigKey(k)) continue;
      const stripped = stripSensitiveValue(v);
      if (stripped !== undefined) out[k] = stripped;
    }
    if (entries.length > 0 && Object.keys(out).length === 0) {
      return undefined;
    }
    return out;
  }
  return value;
}

export function stripSensitiveConfig(configObj: Record<string, unknown> | undefined): Record<string, unknown> | undefined {
  if (!configObj) return undefined;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(configObj)) {
    if (isSensitiveConfigKey(k)) continue;
    const stripped = stripSensitiveValue(v);
    if (stripped !== undefined) out[k] = stripped;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

function isSensitiveEnvKey(key: string): boolean {
  return (
    ENV_DENYLIST.has(key) ||
    CHANNEL_EXACT_ENV_KEYS.has(key) ||
    CHANNEL_ENV_KEY_PATTERN.test(key) ||
    CHANNEL_SUFFIX_ENV_PATTERN.test(key) ||
    SECRET_ENV_KEY_PATTERN.test(key)
  );
}

export function stripSensitiveEnv(envObj: Record<string, string> | undefined): Record<string, string> | undefined {
  if (!envObj) return undefined;
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(envObj)) {
    if (!ENV_KEY_REGEX.test(k)) continue;
    if (isSensitiveEnvKey(k)) continue;
    if (hasCredentials(v) || isRedactedSentinel(v)) continue;
    out[k] = v;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

function cloneProfile(profile: Profile): Profile {
  return {
    id: profile.id,
    displayName: profile.displayName,
    description: profile.description,
    ...(profile.model !== undefined ? { model: profile.model } : {}),
    ...(profile.provider !== undefined ? { provider: profile.provider } : {}),
    ...(profile.systemPrompt !== undefined ? { systemPrompt: profile.systemPrompt } : {}),
    ...(profile.soul !== undefined ? { soul: profile.soul } : {}),
    ...(profile.reasoningEffort !== undefined ? { reasoningEffort: profile.reasoningEffort } : {}),
    ...(profile.enabledSkills !== undefined ? { enabledSkills: [...profile.enabledSkills] } : {}),
    ...(profile.disabledSkills !== undefined ? { disabledSkills: [...profile.disabledSkills] } : {}),
    ...(profile.mcpServers !== undefined ? { mcpServers: [...profile.mcpServers] } : {}),
    ...(profile.config !== undefined ? { config: cloneJsonValue(profile.config) as Record<string, unknown> } : {}),
    ...(profile.env !== undefined ? { env: { ...profile.env } } : {}),
    isDefault: profile.isDefault,
    createdAt: profile.createdAt,
    updatedAt: profile.updatedAt,
  };
}

function fsyncDirBestEffort(dirPath: string): void {
  try {
    const fd = openSync(dirPath, constants.O_RDONLY | constants.O_NOFOLLOW);
    try {
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
  } catch {
    // Best-effort directory sync; ignore filesystems that disallow directory fsync.
  }
}

function atomicWritePrivate(targetPath: string, content: string): void {
  const dir = dirname(targetPath);
  const name = basename(targetPath);
  if (pathExists(targetPath)) {
    const st = lstatSync(targetPath);
    if (st.isSymbolicLink() || !st.isFile()) {
      throw new ProfileError(400, 'UNSAFE_PATH', `Unsafe target file: ${name}`);
    }
  }
  const tmpPath = join(dir, `.${name}.${process.pid}.${randomUUID()}.tmp`);
  try {
    const fd = openSync(
      tmpPath,
      constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW,
      0o600,
    );
    try {
      fchmodSync(fd, 0o600);
      writeFileSync(fd, content, 'utf8');
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    renameSync(tmpPath, targetPath);
    fsyncDirBestEffort(dir);
  } finally {
    try {
      rmSync(tmpPath, { force: true });
    } catch {
      // Ignore cleanup errors.
    }
  }
}

function safeReadPrivate(filePath: string, maxBytes = MAX_PROFILE_FILE_BYTES): string | undefined {
  // On Windows, fs.constants.O_NOFOLLOW is undefined; always lstat first to refuse symlinks.
  let lst: ReturnType<typeof lstatSync>;
  try {
    lst = lstatSync(filePath);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === 'ENOENT') return undefined;
    throw err;
  }
  if (lst.isSymbolicLink()) {
    throw new ProfileError(400, 'UNSAFE_PATH', 'Refusing to read symbolic link');
  }
  if (!lst.isFile()) {
    throw new ProfileError(400, 'UNSAFE_PATH', 'Expected regular file');
  }
  let fd: number;
  try {
    fd = openSync(filePath, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === 'ENOENT') return undefined;
    if (code === 'ELOOP') {
      throw new ProfileError(400, 'UNSAFE_PATH', 'Refusing to read symbolic link');
    }
    throw err;
  }
  try {
    const st = fstatSync(fd);
    if (!st.isFile()) {
      throw new ProfileError(400, 'UNSAFE_PATH', 'Expected regular file');
    }
    if (st.size > maxBytes) {
      throw new ProfileError(400, 'VALIDATION_ERROR', 'File exceeds maximum allowed size');
    }
    return readFileSync(fd, 'utf8');
  } finally {
    closeSync(fd);
  }
}

function readDefaultPersonaSeed(): string | undefined {
  try {
    const raw = readFileSync(config.persona, 'utf8');
    if (!raw || !raw.trim()) return undefined;
    if (raw.includes('\0') || Buffer.byteLength(raw, 'utf8') > MAX_SOUL_BYTES) return undefined;
    return raw;
  } catch {
    return undefined;
  }
}

export class ProfilesStore {
  private readonly explicitDataDir?: string;

  constructor(dataDir?: string) {
    this.explicitDataDir = dataDir ? expandPath(dataDir) : undefined;
  }

  private resolveDataDir(): string {
    if (this.explicitDataDir) return this.explicitDataDir;
    return process.env.DATA_DIR ? expandPath(process.env.DATA_DIR) : config.dataDir;
  }

  private profilesRoot(): string {
    return join(this.resolveDataDir(), 'profiles');
  }

  private ensureRoot(): { profilesDir: string; realRoot: string } {
    const dataDir = this.resolveDataDir();
    if (pathExists(dataDir)) {
      const st = lstatSync(dataDir);
      if (st.isSymbolicLink() || !st.isDirectory()) {
        throw new ProfileError(400, 'UNSAFE_PATH', 'DATA_DIR must be a regular directory');
      }
    }
    const profilesDir = join(dataDir, 'profiles');
    if (!pathExists(profilesDir)) {
      mkdirSync(profilesDir, { recursive: true, mode: 0o700 });
    }
    const st = lstatSync(profilesDir);
    if (st.isSymbolicLink() || !st.isDirectory()) {
      throw new ProfileError(400, 'UNSAFE_PATH', 'Profiles root must be a regular directory');
    }
    chmodSync(profilesDir, 0o700);
    const realRoot = realpathSync(profilesDir);
    return { profilesDir, realRoot };
  }

  private assertContained(root: string, realRoot: string, id: string, mustExist = false): string {
    const targetDir = resolve(root, id);
    const rel = relative(root, targetDir);
    if (!rel || rel.startsWith('..') || isAbsolute(rel) || rel !== id) {
      throw new ProfileError(400, 'UNSAFE_PATH', 'Profile directory escapes profiles root');
    }
    if (pathExists(targetDir)) {
      const st = lstatSync(targetDir);
      if (st.isSymbolicLink() || !st.isDirectory()) {
        throw new ProfileError(400, 'UNSAFE_PATH', `Profile directory for "${id}" is not a regular directory`);
      }
      const realTarget = realpathSync(targetDir);
      const expectedReal = join(realRoot, id);
      if (realTarget !== expectedReal || !realTarget.startsWith(realRoot + sep)) {
        throw new ProfileError(400, 'UNSAFE_PATH', `Profile directory for "${id}" escapes profiles root`);
      }
    } else if (mustExist) {
      throw new ProfileError(404, 'PROFILE_NOT_FOUND', `Profile "${id}" not found`);
    }
    return targetDir;
  }

  private ensureInitialized(): { profilesDir: string; realRoot: string } {
    const { profilesDir, realRoot } = this.ensureRoot();
    const defaultDir = this.assertContained(profilesDir, realRoot, DEFAULT_PROFILE_ID, false);
    const defaultMetaPath = join(defaultDir, 'profile.json');
    const defaultSoulPath = join(defaultDir, 'SOUL.md');

    if (!pathExists(defaultMetaPath)) {
      if (!pathExists(defaultDir)) {
        mkdirSync(defaultDir, { recursive: true, mode: 0o700 });
      }
      const dirSt = lstatSync(defaultDir);
      if (dirSt.isSymbolicLink() || !dirSt.isDirectory()) {
        throw new ProfileError(400, 'UNSAFE_PATH', 'Default profile path is unsafe');
      }
      chmodSync(defaultDir, 0o700);

      const now = Date.now();
      const seededSoul = readDefaultPersonaSeed();
      if (seededSoul !== undefined && !pathExists(defaultSoulPath)) {
        atomicWritePrivate(defaultSoulPath, seededSoul);
      }

      const record: StoredProfileRecord = {
        id: DEFAULT_PROFILE_ID,
        displayName: 'Default',
        description: 'Default profile',
        isDefault: true,
        createdAt: now,
        updatedAt: now,
      };
      atomicWritePrivate(defaultMetaPath, JSON.stringify(record, null, 2));
    }

    const activePath = join(profilesDir, 'active.json');
    if (!pathExists(activePath)) {
      const pointer: ActivePointer = {
        version: 1,
        activeId: DEFAULT_PROFILE_ID,
        updatedAt: Date.now(),
      };
      atomicWritePrivate(activePath, JSON.stringify(pointer, null, 2));
    }

    return { profilesDir, realRoot };
  }

  private readProfileFromDir(
    profilesDir: string,
    realRoot: string,
    id: string,
  ): Profile | undefined {
    const profileDir = this.assertContained(profilesDir, realRoot, id, false);
    if (!pathExists(profileDir)) return undefined;
    const metaPath = join(profileDir, 'profile.json');
    const rawMeta = safeReadPrivate(metaPath, MAX_PROFILE_FILE_BYTES);
    if (rawMeta === undefined) return undefined;

    let parsed: unknown;
    try {
      parsed = JSON.parse(rawMeta);
    } catch {
      throw new ProfileError(400, 'VALIDATION_ERROR', `Corrupt profile metadata for "${id}"`);
    }
    if (!isPlainObject(parsed)) {
      throw new ProfileError(400, 'VALIDATION_ERROR', `Invalid profile metadata for "${id}"`);
    }

    const soulPath = join(profileDir, 'SOUL.md');
    const soulFromFile = safeReadPrivate(soulPath, MAX_SOUL_BYTES);
    const legacySoul = typeof parsed.soul === 'string' ? parsed.soul : undefined;
    const soul = soulFromFile !== undefined ? soulFromFile : legacySoul;

    const now = Date.now();
    const createdAt = typeof parsed.createdAt === 'number' && Number.isFinite(parsed.createdAt) ? parsed.createdAt : now;
    const updatedAt = typeof parsed.updatedAt === 'number' && Number.isFinite(parsed.updatedAt) ? parsed.updatedAt : createdAt;

    const profile: Profile = {
      id,
      displayName: typeof parsed.displayName === 'string' && parsed.displayName.trim() ? parsed.displayName : (id === DEFAULT_PROFILE_ID ? 'Default' : id),
      description: typeof parsed.description === 'string' ? parsed.description : '',
      ...(typeof parsed.model === 'string' && parsed.model ? { model: parsed.model } : {}),
      ...(typeof parsed.provider === 'string' && parsed.provider ? { provider: parsed.provider } : {}),
      ...(typeof parsed.systemPrompt === 'string' && parsed.systemPrompt ? { systemPrompt: parsed.systemPrompt } : {}),
      ...(soul !== undefined ? { soul } : {}),
      ...(typeof parsed.reasoningEffort === 'string' && (REASONING_EFFORTS as readonly string[]).includes(parsed.reasoningEffort)
        ? { reasoningEffort: parsed.reasoningEffort as ReasoningEffort }
        : {}),
      ...(Array.isArray(parsed.enabledSkills)
        ? { enabledSkills: parsed.enabledSkills.filter((v): v is string => typeof v === 'string') }
        : {}),
      ...(Array.isArray(parsed.disabledSkills)
        ? { disabledSkills: parsed.disabledSkills.filter((v): v is string => typeof v === 'string') }
        : {}),
      ...(Array.isArray(parsed.mcpServers)
        ? { mcpServers: parsed.mcpServers.filter((v): v is string => typeof v === 'string') }
        : {}),
      ...(isPlainObject(parsed.config) ? { config: cloneJsonValue(parsed.config) as Record<string, unknown> } : {}),
      ...(isPlainObject(parsed.env)
        ? {
            env: Object.fromEntries(
              Object.entries(parsed.env).filter((entry): entry is [string, string] => typeof entry[1] === 'string'),
            ),
          }
        : {}),
      isDefault: id === DEFAULT_PROFILE_ID,
      createdAt,
      updatedAt,
    };

    return profile;
  }

  private writeProfileRecord(profileDir: string, profile: Profile, writeSoul: boolean, soulValue?: string | null): void {
    if (!pathExists(profileDir)) {
      mkdirSync(profileDir, { recursive: true, mode: 0o700 });
    }
    const dirSt = lstatSync(profileDir);
    if (dirSt.isSymbolicLink() || !dirSt.isDirectory()) {
      throw new ProfileError(400, 'UNSAFE_PATH', 'Profile directory is unsafe');
    }
    chmodSync(profileDir, 0o700);

    const soulPath = join(profileDir, 'SOUL.md');
    if (writeSoul) {
      if (soulValue === null || soulValue === undefined) {
        if (pathExists(soulPath)) {
          const st = lstatSync(soulPath);
          if (st.isSymbolicLink()) {
            throw new ProfileError(400, 'UNSAFE_PATH', 'Refusing to remove symlinked SOUL.md');
          }
          rmSync(soulPath, { force: true });
        }
      } else {
        atomicWritePrivate(soulPath, soulValue);
      }
    }

    const stored: StoredProfileRecord = {
      id: profile.id,
      displayName: profile.displayName,
      description: profile.description,
      ...(profile.model !== undefined ? { model: profile.model } : {}),
      ...(profile.provider !== undefined ? { provider: profile.provider } : {}),
      ...(profile.systemPrompt !== undefined ? { systemPrompt: profile.systemPrompt } : {}),
      ...(profile.reasoningEffort !== undefined ? { reasoningEffort: profile.reasoningEffort } : {}),
      ...(profile.enabledSkills !== undefined ? { enabledSkills: profile.enabledSkills } : {}),
      ...(profile.disabledSkills !== undefined ? { disabledSkills: profile.disabledSkills } : {}),
      ...(profile.mcpServers !== undefined ? { mcpServers: profile.mcpServers } : {}),
      ...(profile.config !== undefined ? { config: profile.config } : {}),
      ...(profile.env !== undefined ? { env: profile.env } : {}),
      isDefault: profile.id === DEFAULT_PROFILE_ID,
      createdAt: profile.createdAt,
      updatedAt: profile.updatedAt,
    };
    atomicWritePrivate(join(profileDir, 'profile.json'), JSON.stringify(stored, null, 2));
  }

  private readActivePointer(profilesDir: string): string {
    const activePath = join(profilesDir, 'active.json');
    const raw = safeReadPrivate(activePath, 64 * 1024);
    if (raw === undefined) return DEFAULT_PROFILE_ID;
    try {
      const parsed: unknown = JSON.parse(raw);
      if (
        isPlainObject(parsed) &&
        typeof parsed.activeId === 'string' &&
        PROFILE_ID_REGEX.test(parsed.activeId)
      ) {
        return parsed.activeId;
      }
    } catch {
      // Fall back to default on corrupt active.json.
    }
    return DEFAULT_PROFILE_ID;
  }

  private writeActivePointer(profilesDir: string, activeId: string): void {
    const pointer: ActivePointer = {
      version: 1,
      activeId,
      updatedAt: Date.now(),
    };
    atomicWritePrivate(join(profilesDir, 'active.json'), JSON.stringify(pointer, null, 2));
  }

  list(): Profile[] {
    const { profilesDir, realRoot } = this.ensureInitialized();
    const entries = readdirSync(profilesDir, { withFileTypes: true });
    const result: Profile[] = [];

    for (const entry of entries) {
      if (entry.name.startsWith('.') || entry.name === 'active.json') continue;
      if (!PROFILE_ID_REGEX.test(entry.name)) continue;
      const fullPath = join(profilesDir, entry.name);
      const st = lstatSync(fullPath);
      if (st.isSymbolicLink()) {
        throw new ProfileError(400, 'UNSAFE_PATH', `Profile directory "${entry.name}" cannot be a symlink`);
      }
      if (!st.isDirectory()) continue;
      const profile = this.readProfileFromDir(profilesDir, realRoot, entry.name);
      if (profile) result.push(profile);
    }

    result.sort((a, b) => {
      if (a.id === DEFAULT_PROFILE_ID && b.id !== DEFAULT_PROFILE_ID) return -1;
      if (b.id === DEFAULT_PROFILE_ID && a.id !== DEFAULT_PROFILE_ID) return 1;
      return a.createdAt - b.createdAt || a.id.localeCompare(b.id);
    });

    return result.map(cloneProfile);
  }

  get(id: string): Profile | undefined {
    const validId = validateProfileId(id);
    const { profilesDir, realRoot } = this.ensureInitialized();
    const profile = this.readProfileFromDir(profilesDir, realRoot, validId);
    return profile ? cloneProfile(profile) : undefined;
  }

  private getOrThrow(id: string): Profile {
    const profile = this.get(id);
    if (!profile) {
      throw new ProfileError(404, 'PROFILE_NOT_FOUND', `Profile "${id}" not found`);
    }
    return profile;
  }

  getActiveId(): string {
    const { profilesDir, realRoot } = this.ensureInitialized();
    const candidate = this.readActivePointer(profilesDir);
    if (candidate !== DEFAULT_PROFILE_ID) {
      const existing = this.readProfileFromDir(profilesDir, realRoot, candidate);
      if (existing) return candidate;
      this.writeActivePointer(profilesDir, DEFAULT_PROFILE_ID);
      return DEFAULT_PROFILE_ID;
    }
    return DEFAULT_PROFILE_ID;
  }

  getActive(): Profile {
    const activeId = this.getActiveId();
    return this.getOrThrow(activeId);
  }

  setActive(id: string): Profile {
    const validId = validateProfileId(id);
    const { profilesDir } = this.ensureInitialized();
    const profile = this.getOrThrow(validId);
    this.writeActivePointer(profilesDir, validId);
    return profile;
  }

  create(input: ProfileInput): Profile {
    if (!isPlainObject(input)) {
      throw new ProfileError(400, 'VALIDATION_ERROR', 'Profile input must be an object');
    }
    const id = validateProfileId(input.id);
    const { profilesDir, realRoot } = this.ensureInitialized();

    const targetDir = this.assertContained(profilesDir, realRoot, id, false);
    if (pathExists(targetDir)) {
      throw new ProfileError(409, 'PROFILE_ALREADY_EXISTS', `Profile "${id}" already exists`);
    }

    let source: Profile | undefined;
    const shouldClone =
      input.cloneFrom !== undefined || Boolean(input.cloneConfig) || Boolean(input.cloneAll);
    if (shouldClone) {
      const cloneSourceId = validateProfileId(input.cloneFrom ?? DEFAULT_PROFILE_ID, 'cloneFrom');
      source = this.readProfileFromDir(profilesDir, realRoot, cloneSourceId);
      if (!source) {
        throw new ProfileError(404, 'PROFILE_NOT_FOUND', `Source profile "${cloneSourceId}" not found`);
      }
    }

    const copyAll = Boolean(input.cloneAll);
    const copyConfig = copyAll || (shouldClone && (input.cloneConfig ?? true));

    const displayName =
      input.displayName !== undefined
        ? validateDisplayName(input.displayName)
        : id === DEFAULT_PROFILE_ID
          ? 'Default'
          : id;

    const description =
      input.description !== undefined
        ? validateDescription(input.description)
        : copyConfig && source
          ? source.description
          : '';

    const model =
      input.model !== undefined
        ? validateOptionalShortString(input.model, 'model')
        : copyConfig && source
          ? source.model
          : undefined;

    const provider =
      input.provider !== undefined
        ? validateOptionalShortString(input.provider, 'provider')
        : copyConfig && source
          ? source.provider
          : undefined;

    const systemPrompt =
      input.systemPrompt !== undefined
        ? validateSystemPrompt(input.systemPrompt)
        : copyConfig && source
          ? source.systemPrompt
          : undefined;

    const soul =
      input.soul !== undefined
        ? validateSoul(input.soul)
        : copyAll && source
          ? source.soul
          : undefined;

    const reasoningEffort =
      input.reasoningEffort !== undefined
        ? validateReasoningEffort(input.reasoningEffort)
        : copyConfig && source
          ? source.reasoningEffort
          : undefined;

    const enabledSkills =
      input.enabledSkills !== undefined
        ? validateStringList(input.enabledSkills, 'enabledSkills')
        : copyConfig && source?.enabledSkills
          ? [...source.enabledSkills]
          : undefined;

    const disabledSkills =
      input.disabledSkills !== undefined
        ? validateStringList(input.disabledSkills, 'disabledSkills')
        : copyConfig && source?.disabledSkills
          ? [...source.disabledSkills]
          : undefined;

    const mcpServers =
      input.mcpServers !== undefined
        ? validateStringList(input.mcpServers, 'mcpServers', 256)
        : copyConfig && source?.mcpServers
          ? [...source.mcpServers]
          : undefined;

    const configOverlay =
      input.config !== undefined
        ? validateConfigOverlay(input.config)
        : copyConfig && source?.config
          ? stripSensitiveConfig(source.config)
          : undefined;

    const envOverlay =
      input.env !== undefined
        ? validateEnvOverlay(input.env)
        : copyAll && source?.env
          ? stripSensitiveEnv(source.env)
          : undefined;

    const now = Date.now();
    const created: Profile = {
      id,
      displayName,
      description,
      ...(model !== undefined ? { model } : {}),
      ...(provider !== undefined ? { provider } : {}),
      ...(systemPrompt !== undefined ? { systemPrompt } : {}),
      ...(soul !== undefined ? { soul } : {}),
      ...(reasoningEffort !== undefined ? { reasoningEffort } : {}),
      ...(enabledSkills !== undefined ? { enabledSkills } : {}),
      ...(disabledSkills !== undefined ? { disabledSkills } : {}),
      ...(mcpServers !== undefined ? { mcpServers } : {}),
      ...(configOverlay !== undefined ? { config: configOverlay } : {}),
      ...(envOverlay !== undefined ? { env: envOverlay } : {}),
      isDefault: false,
      createdAt: now,
      updatedAt: now,
    };

    this.writeProfileRecord(targetDir, created, soul !== undefined, soul);
    return cloneProfile(created);
  }

  update(id: string, patch: ProfilePatch): Profile {
    const validId = validateProfileId(id);
    if (!isPlainObject(patch)) {
      throw new ProfileError(400, 'VALIDATION_ERROR', 'Update patch must be an object');
    }

    const { profilesDir, realRoot } = this.ensureInitialized();
    const existing = this.readProfileFromDir(profilesDir, realRoot, validId);
    if (!existing) {
      throw new ProfileError(404, 'PROFILE_NOT_FOUND', `Profile "${validId}" not found`);
    }

    if (patch.id !== undefined && patch.newId !== undefined && patch.id !== patch.newId) {
      throw new ProfileError(400, 'VALIDATION_ERROR', 'Conflicting id and newId in update patch');
    }

    const requestedTarget = patch.newId !== undefined ? patch.newId : patch.id;
    let targetId = validId;
    if (requestedTarget !== undefined && requestedTarget !== validId) {
      if (validId === DEFAULT_PROFILE_ID) {
        throw new ProfileError(400, 'RESERVED_PROFILE', 'Cannot rename the built-in default profile');
      }
      targetId = validateProfileId(requestedTarget, 'newId');
    }

    const displayName =
      patch.displayName !== undefined ? validateDisplayName(patch.displayName) : existing.displayName;
    const description =
      patch.description !== undefined ? validateDescription(patch.description) : existing.description;

    const model =
      patch.model !== undefined ? validateOptionalShortString(patch.model, 'model') : existing.model;
    const provider =
      patch.provider !== undefined ? validateOptionalShortString(patch.provider, 'provider') : existing.provider;
    const systemPrompt =
      patch.systemPrompt !== undefined
        ? validateSystemPrompt(patch.systemPrompt)
        : existing.systemPrompt;

    let nextSoul = existing.soul;
    let shouldWriteSoul = false;
    let soulToWrite: string | null | undefined = undefined;
    if (patch.soul !== undefined) {
      shouldWriteSoul = true;
      if (patch.soul === null) {
        nextSoul = undefined;
        soulToWrite = null;
      } else {
        nextSoul = validateSoul(patch.soul);
        soulToWrite = nextSoul;
      }
    }

    const reasoningEffort =
      patch.reasoningEffort !== undefined
        ? validateReasoningEffort(patch.reasoningEffort)
        : existing.reasoningEffort;

    const enabledSkills =
      patch.enabledSkills !== undefined
        ? validateStringList(patch.enabledSkills, 'enabledSkills')
        : existing.enabledSkills;
    const disabledSkills =
      patch.disabledSkills !== undefined
        ? validateStringList(patch.disabledSkills, 'disabledSkills')
        : existing.disabledSkills;
    const mcpServers =
      patch.mcpServers !== undefined
        ? validateStringList(patch.mcpServers, 'mcpServers', 256)
        : existing.mcpServers;

    const configOverlay =
      patch.config !== undefined ? validateConfigOverlay(patch.config) : existing.config;
    const envOverlay =
      patch.env !== undefined ? validateEnvOverlay(patch.env) : existing.env;

    const updated: Profile = {
      id: targetId,
      displayName,
      description,
      ...(model !== undefined ? { model } : {}),
      ...(provider !== undefined ? { provider } : {}),
      ...(systemPrompt !== undefined ? { systemPrompt } : {}),
      ...(nextSoul !== undefined ? { soul: nextSoul } : {}),
      ...(reasoningEffort !== undefined ? { reasoningEffort } : {}),
      ...(enabledSkills !== undefined ? { enabledSkills } : {}),
      ...(disabledSkills !== undefined ? { disabledSkills } : {}),
      ...(mcpServers !== undefined ? { mcpServers } : {}),
      ...(configOverlay !== undefined ? { config: configOverlay } : {}),
      ...(envOverlay !== undefined ? { env: envOverlay } : {}),
      isDefault: targetId === DEFAULT_PROFILE_ID,
      createdAt: existing.createdAt,
      updatedAt: Date.now(),
    };

    const oldDir = this.assertContained(profilesDir, realRoot, validId, true);
    if (targetId === validId) {
      this.writeProfileRecord(oldDir, updated, shouldWriteSoul, soulToWrite);
      return cloneProfile(updated);
    }

    const newDir = this.assertContained(profilesDir, realRoot, targetId, false);
    if (pathExists(newDir)) {
      throw new ProfileError(409, 'PROFILE_ALREADY_EXISTS', `Profile "${targetId}" already exists`);
    }

    const wasActive = this.readActivePointer(profilesDir) === validId;
    renameSync(oldDir, newDir);
    try {
      this.writeProfileRecord(newDir, updated, shouldWriteSoul, soulToWrite);
      if (wasActive) {
        this.writeActivePointer(profilesDir, targetId);
      }
    } catch (err) {
      try {
        if (wasActive) {
          this.writeActivePointer(profilesDir, validId);
        }
      } catch {
        // Best-effort rollback of active pointer.
      }
      try {
        renameSync(newDir, oldDir);
      } catch {
        // Best-effort directory rollback.
      }
      throw err;
    }

    return cloneProfile(updated);
  }

  rename(id: string, newId: string): Profile {
    return this.update(id, { newId });
  }

  delete(id: string): void {
    const validId = validateProfileId(id);
    if (validId === DEFAULT_PROFILE_ID) {
      throw new ProfileError(400, 'RESERVED_PROFILE', 'Cannot delete the built-in default profile');
    }
    const { profilesDir, realRoot } = this.ensureInitialized();
    const existing = this.readProfileFromDir(profilesDir, realRoot, validId);
    if (!existing) {
      throw new ProfileError(404, 'PROFILE_NOT_FOUND', `Profile "${validId}" not found`);
    }
    const targetDir = this.assertContained(profilesDir, realRoot, validId, true);
    if (this.readActivePointer(profilesDir) === validId) {
      this.writeActivePointer(profilesDir, DEFAULT_PROFILE_ID);
    }
    rmSync(targetDir, { recursive: true, force: true });
    fsyncDirBestEffort(profilesDir);
  }

  getSoul(id: string): string {
    const validId = validateProfileId(id);
    const { profilesDir, realRoot } = this.ensureInitialized();
    const profile = this.readProfileFromDir(profilesDir, realRoot, validId);
    if (!profile) {
      throw new ProfileError(404, 'PROFILE_NOT_FOUND', `Profile "${validId}" not found`);
    }
    return profile.soul ?? '';
  }

  setSoul(id: string, content: string): Profile {
    const validId = validateProfileId(id);
    const validSoul = validateSoul(content);
    const { profilesDir, realRoot } = this.ensureInitialized();
    const existing = this.readProfileFromDir(profilesDir, realRoot, validId);
    if (!existing) {
      throw new ProfileError(404, 'PROFILE_NOT_FOUND', `Profile "${validId}" not found`);
    }
    const profileDir = this.assertContained(profilesDir, realRoot, validId, true);
    const updated: Profile = {
      ...existing,
      soul: validSoul,
      updatedAt: Date.now(),
    };
    this.writeProfileRecord(profileDir, updated, true, validSoul);
    return cloneProfile(updated);
  }

  exportProfile(id: string): ProfileBundle {
    const profile = this.getOrThrow(id);
    const sanitizedConfig = stripSensitiveConfig(profile.config);
    return {
      format: 'mochi-profile-bundle',
      version: 1,
      exportedAt: Date.now(),
      profile: {
        id: profile.id,
        displayName: profile.displayName,
        description: profile.description,
        ...(profile.model !== undefined ? { model: profile.model } : {}),
        ...(profile.provider !== undefined ? { provider: profile.provider } : {}),
        ...(profile.systemPrompt !== undefined ? { systemPrompt: profile.systemPrompt } : {}),
        ...(profile.soul !== undefined ? { soul: profile.soul } : {}),
        ...(profile.reasoningEffort !== undefined ? { reasoningEffort: profile.reasoningEffort } : {}),
        ...(profile.enabledSkills !== undefined ? { enabledSkills: [...profile.enabledSkills] } : {}),
        ...(profile.disabledSkills !== undefined ? { disabledSkills: [...profile.disabledSkills] } : {}),
        ...(profile.mcpServers !== undefined ? { mcpServers: [...profile.mcpServers] } : {}),
        ...(sanitizedConfig !== undefined ? { config: sanitizedConfig } : {}),
      },
    };
  }

  importProfile(bundle: unknown, options?: ImportProfileOptions): Profile {
    const parsed = bundleSchema.safeParse(bundle);
    if (!parsed.success) {
      throw new ProfileError(400, 'INVALID_BUNDLE', 'Invalid profile bundle format');
    }

    const bProfile = parsed.data.profile;
    const displayName = validateDisplayName(bProfile.displayName);
    const description = validateDescription(bProfile.description ?? '');
    const model = validateOptionalShortString(bProfile.model, 'model');
    const provider = validateOptionalShortString(bProfile.provider, 'provider');
    const systemPrompt = validateSystemPrompt(bProfile.systemPrompt);
    const soul = bProfile.soul !== undefined ? validateSoul(bProfile.soul, 'INVALID_BUNDLE') : undefined;
    const enabledSkills = validateStringList(bProfile.enabledSkills, 'enabledSkills');
    const disabledSkills = validateStringList(bProfile.disabledSkills, 'disabledSkills');
    const mcpServers = validateStringList(bProfile.mcpServers, 'mcpServers', 256);
    const rawConfig = bProfile.config !== undefined ? validateConfigOverlay(bProfile.config) : undefined;
    const sanitizedConfig = stripSensitiveConfig(rawConfig);

    const requestedId = options?.id !== undefined ? validateProfileId(options.id, 'options.id') : bProfile.id;
    const conflictPolicy = options?.onConflict ?? (options?.overwrite ? 'overwrite' : 'error');
    if (!['error', 'overwrite', 'rename'].includes(conflictPolicy)) {
      throw new ProfileError(400, 'VALIDATION_ERROR', `Invalid onConflict policy: ${String(conflictPolicy)}`);
    }

    const { profilesDir, realRoot } = this.ensureInitialized();

    const allocateRenamedId = (baseId: string): string => {
      for (let i = 1; i < 10_000; i++) {
        const suffix = `-${i}`;
        const prefix = baseId.slice(0, 64 - suffix.length);
        const candidate = `${prefix}${suffix}`;
        if (PROFILE_ID_REGEX.test(candidate) && !pathExists(join(profilesDir, candidate))) {
          return candidate;
        }
      }
      throw new ProfileError(409, 'PROFILE_ALREADY_EXISTS', `Unable to allocate unique ID for "${baseId}"`);
    };

    this.assertContained(profilesDir, realRoot, requestedId, false);
    const exists = pathExists(join(profilesDir, requestedId));
    let targetId = requestedId;
    if (exists) {
      if (conflictPolicy === 'error') {
        throw new ProfileError(409, 'PROFILE_ALREADY_EXISTS', `Profile "${requestedId}" already exists`);
      }
      if (conflictPolicy === 'rename') {
        targetId = allocateRenamedId(requestedId);
      }
    }

    const existing = exists && conflictPolicy === 'overwrite'
      ? this.readProfileFromDir(profilesDir, realRoot, targetId)
      : undefined;

    const now = Date.now();
    const record: Profile = {
      id: targetId,
      displayName,
      description,
      ...(model !== undefined ? { model } : {}),
      ...(provider !== undefined ? { provider } : {}),
      ...(systemPrompt !== undefined ? { systemPrompt } : {}),
      ...(soul !== undefined ? { soul } : {}),
      ...(bProfile.reasoningEffort !== undefined ? { reasoningEffort: bProfile.reasoningEffort } : {}),
      ...(enabledSkills !== undefined ? { enabledSkills } : {}),
      ...(disabledSkills !== undefined ? { disabledSkills } : {}),
      ...(mcpServers !== undefined ? { mcpServers } : {}),
      ...(sanitizedConfig !== undefined ? { config: sanitizedConfig } : {}),
      isDefault: targetId === DEFAULT_PROFILE_ID,
      createdAt: existing ? existing.createdAt : now,
      updatedAt: now,
    };

    const targetDir = this.assertContained(profilesDir, realRoot, targetId, false);
    this.writeProfileRecord(targetDir, record, true, soul ?? null);
    return cloneProfile(record);
  }
}

export const profiles: ProfilesStore = new ProfilesStore();

export function profilesStore(): ProfilesStore {
  return profiles;
}
