import type { IncomingMessage as HttpIncomingMessage, ServerResponse } from 'node:http';
import type { ConfigManager } from '../config-manager.js';
import type { EnvManager } from '../env-manager.js';
import type { ProfilesStore } from '../profiles.js';
import type { SkillsStore } from '../skills.js';
import type { McpManager } from '../mcp.js';
import type { WebhooksManager } from '../webhooks.js';
import type { SessionsStore } from '../sessions.js';
import type { HistoryStore } from '../history.js';
import type { IncomingMessage } from '../types.js';
import type { LocalDevices } from '../local-devices.js';

/** Thrown by ctx.readJson; the mount layer converts it into an HTTP error reply. */
export class HttpError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

/** Services a route handler may use. Created once per DebugWebTransport instance. */
export interface WebRouteDeps {
  dataDir: string;
  envPath: string;
  advancedEnvPath: string;
  startedAt: number;
  owner: string;
  host: string;
  port: () => number;
  env: EnvManager;
  configManager: ConfigManager;
  profiles: ProfilesStore;
  skills: SkillsStore;
  mcp: McpManager;
  webhooks: WebhooksManager;
  sessions: SessionsStore;
  history?: HistoryStore;
  /** Process-wide LocalDevices singleton when enabled; null when explicitly disabled. */
  localDevices?: LocalDevices | null;
  /** Session scope string for the web owner (same as the transport's getScope()). */
  scope: () => string;
  getActiveSessionId: () => string;
  /** Make a session active (updates transport state + reloads entries). Returns false if unknown. */
  switchSession: (id: string) => Promise<boolean>;
  /** Called after sessions were removed/created behind the transport's back so it can resync. */
  resyncSessions: () => Promise<void>;
  /** In-memory entries of the active session (live chat). */
  getEntries: (sessionId?: string) => Array<{ id: string; role: 'user' | 'assistant'; text: string }>;
  /** Seed in-memory transcript entries for a session (dashboard import). */
  seedSession: (id: string, entries: Array<{ id: string; role: 'user' | 'assistant'; text: string }>) => void;
  /** Broadcast a JSON message to authenticated websocket clients. */
  broadcast: (message: Record<string, unknown>) => void;
  /** Hand a synthetic message (e.g. webhook-triggered agent run, cron trigger) to the runtime. */
  dispatchMessage: (message: IncomingMessage) => void;
  /** Append an assistant message to the live web chat (used by webhook/cron delivery targets). */
  sendToWebChat: (text: string) => Promise<void>;
  /** Names of transports available in this process (for channels page). */
  transportNames: () => string[];
}

export interface RouteContext {
  req: HttpIncomingMessage;
  res: ServerResponse;
  url: URL;
  method: string;
  /** Decoded-segment-safe raw pathname (not decoded). */
  path: string;
  deps: WebRouteDeps;
  reply: (status: number, value: unknown) => void;
  /** Parse JSON body (default max 256KiB). Throws HttpError(400/413/415). Empty body => {}. */
  readJson: (maxSize?: number) => Promise<any>;
  /** Raw body text (no content-type enforcement). Throws HttpError(413). */
  readRaw: (maxSize?: number) => Promise<string>;
}

/** Return true when the request was handled (a reply was sent). */
export type RouteHandler = (ctx: RouteContext) => Promise<boolean>;
