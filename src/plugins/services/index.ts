import {tool, type ToolSet} from 'ai';
import {z} from 'zod';
import {logger} from '../../logger.js';
import {definePlugin} from '../types.js';
import type {IncomingMessage} from '../../types.js';
import {loadServices, ServicesConfigError, type ServicesConfig} from './config.js';
import {probeAll, probeService, restartService, servicesRuntime, type ProbeResult, type ServicesRuntime} from './health.js';

/**
 * Tell people whether the owner's self-hosted services are up, and let a declared one be restarted when it is down.
 *
 * Safety shape: the operator declares every service in data/services.json (id, exact container, exact URL). The model
 * only ever passes an id. It cannot name a host, a port, a path or a command, so this cannot be steered into probing
 * or restarting something the operator did not list. A restart requires restart:true in that file, a container, a
 * fresh probe that says it is down, and a cooldown.
 */

export interface ServiceToolsOptions {
  config: ServicesConfig;
  runtime?: ServicesRuntime;
  /** Anyone in an authorized chat may check; only the owner may restart unless the service opts in. */
  allowRestart?: (incoming: IncomingMessage, serviceId: string) => boolean;
  cooldowns?: Map<string, number>;
}

const summary = (result: ProbeResult) => `${result.label}: ${result.health} (${result.detail})`;

/** Restart cooldowns persist across turns, so a fresh turn cannot restart the same service back to back. */
const sharedCooldowns = new Map<string, number>();

export function serviceTools(incoming: IncomingMessage, options: ServiceToolsOptions): ToolSet {
  const {config} = options;
  const runtime = options.runtime ?? servicesRuntime(config.timeoutMs);
  const cooldowns = options.cooldowns ?? sharedCooldowns;
  const owner = incoming.senderId;
  const isOwner = () => Boolean(owner) && incoming.authenticatedOwner === true;
  // A service may name specific people who can restart it too. Their stored sender id, never a display name.
  const isTrusted = (id: string) => {
    if (!owner) return false;
    return Boolean(config.services.find(service => service.id === id)?.trustedGuests?.includes(owner));
  };
  const mayRestart = (id: string) => options.allowRestart?.(incoming, id) ?? (isOwner() || isTrusted(id));

  const names = config.services.map(service => service.id);
  return {
    services_status: tool({
      description: `Check whether the owner's self-hosted services are actually up right now. Call this whenever anyone asks if something is down, working, broken, online or "still up", and before saying a service is up or down. It is a real check, not a guess. Available services: ${config.services.map(service => `${service.id} (${service.label})`).join(', ')}. Omit service to check them all. Answer in your own words with what it found; never say you cannot see them.`,
      inputSchema: z.object({
        service: z.string().max(40).optional().describe(`One service id. Known: ${names.join(', ')}. Omit to check every service.`),
      }),
      execute: async ({service}) => {
        if (!service) return {services: (await probeAll(config, runtime)).map(result => ({...result, summary: summary(result)}))};
        const entry = config.services.find(candidate => candidate.id === service.trim().toLowerCase());
        if (!entry) return {error: `There is no service called "${service}". Known services: ${names.join(', ')}. Say which ones you actually have.`};
        const result = await probeService(entry, runtime, config.timeoutMs);
        return {...result, summary: summary(result)};
      },
    }),
    restart_service: tool({
      description: `Restart one of the owner's self-hosted services after services_status shows it is actually down. Only works for services the owner has set up to be restarted; anything else tells you to hand it to the owner. Never call it for a service that is up, never twice in a row for the same one, and never as a guess about what might be wrong. After a restart, say plainly whether it came back.`,
      inputSchema: z.object({
        service: z.string().min(1).max(40).describe(`The service id to restart. Known: ${names.join(', ')}.`),
      }),
      execute: async ({service}) => {
        const id = service.trim().toLowerCase();
        if (!mayRestart(id)) {
          return {
            restarted: false,
            reason: `Only the owner can restart ${id}. Tell them it looks down, and that you can check it but not restart it.`,
          };
        }
        const result = await restartService(config, id, runtime, cooldowns);
        logger.info({event: 'service_restart', service: id, ok: result.ok, owner: Boolean(incoming.authenticatedOwner)}, 'Service restart requested');
        return {...result, restarted: result.ok};
      },
    }),
  };
}

/** Small advisory line so she knows what she can honestly answer without first reaching for a tool. */
export function servicesContext(config: ServicesConfig, owner: boolean, trusted = false): string {
  const list = config.services.map(service => `${service.label}${service.about ? ` (${service.about})` : ''}`).join('; ');
  const restartable = config.services.filter(service => service.restart).map(service => service.label);
  return `You look after the owner's self-hosted services for real: ${list}. When someone asks whether one is up or down, call services_status and tell them what it actually says, the way an associate would. ${restartable.length ? `You can restart ${restartable.join(', ')} if it is genuinely down.` : 'You can check them but the owner restarts them.'} ${owner || trusted ? '' : 'You are talking to a guest, not the owner: check freely, but leave the fixing to the owner unless they ask you directly.'}`.trim();
}

/**
 * Read once at startup. A malformed file is a config error worth a warning, never a boot failure.
 * SERVICES_FILE is a name, not a requirement: an absent file simply means there is nothing to watch.
 */
let config: ServicesConfig | undefined;
let configured = false;
function services(): ServicesConfig | undefined {
  if (configured) return config;
  configured = true;
  try { config = loadServices(); }
  catch (error) {
    if (!(error instanceof ServicesConfigError)) throw error;
    logger.warn({event: 'services_config_invalid', err: error.message}, 'services.json is invalid; the services plugin will stay off');
    config = undefined;
  }
  if (!config) logger.info({event: 'services_config_absent'}, 'No services.json; the services plugin has nothing to watch');
  else logger.info({event: 'services_configured', count: config.services.length, restartable: config.services.filter(service => service.restart).length}, 'Services plugin configured');
  return config;
}

export const servicesPlugin = definePlugin({
  name: 'services',
  version: '1.0.0',
  permissions: ['tools', 'context'],
  // Not workerOnly: chat has to answer "is forgejo down?" itself, at chat speed.
  // A guest may check status — they are the ones asking. restart_service is exposed to guest turns too, but
  // each call is guarded: only the owner or a services.json trustedGuest may actually restart.
  guestTools: ['services_status', 'restart_service'],
  tools: incoming => {
    const active = services();
    return active?.services.length ? serviceTools(incoming, {config: active}) : {};
  },
  context: incoming => {
    const active = services();
    if (!active?.services.length) return '';
    const owner = incoming.authenticatedOwner === true;
    const trusted = !owner && Boolean(incoming.senderId) && active.services.some(service => service.trustedGuests?.includes(incoming.senderId!));
    return servicesContext(active, owner, trusted);
  },
});
