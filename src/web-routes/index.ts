import type { RouteContext, RouteHandler } from './types.js';
import { routes as statusSystem } from './status-system.js';
import { routes as configEnv } from './config-env.js';
import { routes as profiles } from './profiles.js';
import { routes as skills } from './skills.js';
import { routes as mcp } from './mcp.js';
import { routes as webhooks } from './webhooks.js';
import { routes as sessionsExtra } from './sessions-extra.js';
import { routes as logsAnalytics } from './logs-analytics.js';
import { routes as cronPairingChannels } from './cron-pairing-channels.js';
import { routes as memories } from './memories.js';
import { routes as sandbox } from './sandbox.js';
import { routes as plugins } from './plugins.js';

export * from './types.js';

/** Unauthenticated routes (own verification, e.g. webhook signature). Only matched for /api/webhooks/in/. */
export const PUBLIC_PREFIXES = ['/api/webhooks/in/'];

const HANDLERS: RouteHandler[] = [
  statusSystem, configEnv, profiles, skills, mcp, webhooks, sessionsExtra, logsAnalytics, cronPairingChannels, memories, sandbox, plugins,
];

export async function handleDashboardRoute(ctx: RouteContext): Promise<boolean> {
  for (const handler of HANDLERS) {
    if (await handler(ctx)) return true;
  }
  return false;
}
