import { tool, type ToolSet } from 'ai';
import { z } from 'zod';
import { sandboxes } from '../../sandbox.js';
import { canWork } from '../../work-tools.js';
import { redactCredentials } from '../../credentials.js';
import { definePlugin } from '../types.js';
import type { IncomingMessage } from '../../types.js';

/** Minimal shape of a sandbox command result. */
export interface AnimeRun {
  output: string;
  exitCode: number | null;
  timedOut: boolean;
  truncated: boolean;
}
type RunFn = (command: string) => Promise<AnimeRun>;

const SHELL_ARG = /^[A-Za-z0-9._@][A-Za-z0-9._@-]{0,63}$/;   // ssh alias, user@host or IP (never leading '-')
const EPISODES = /^[0-9][0-9 -]*$/;            // ani-cli's own range syntax: "1-12", "5", "1 3 5"
const QUALITY = /^(?:best|worst|[0-9]{3,4}p?)$/;
const SERIES = /^[^/.][^/]*$/;                 // a library folder name, never a path

/** Single-quote an argument for the target shell. */
const shq = (value: string) => `'${value.replace(/'/g, "'\\''")}'`;

function hostOrSandbox(remote: string, host?: string): string {
  if (!host) return remote;
  if (!SHELL_ARG.test(host)) throw new Error('ssh host must be a plain alias, user@host or address');
  return `ssh ${host} ${shq(remote)}`;
}

/** `anime search "<query>" [--dub]`, run on the sandbox or over ssh. */
export function animeSearchCommand(args: { query: string; dub?: boolean; host?: string }): string {
  return hostOrSandbox(['anime', 'search', shq(args.query), ...(args.dub ? ['--dub'] : [])].join(' '), args.host);
}

/** `anime get "<query>" --pick N --episodes R (--series S --season N | --to DIR) [--dub] [--quality Q]`. */
export function animeGetCommand(args: { query: string; pick: number; episodes: string; series?: string; season?: number; to?: string; dub?: boolean; quality?: string; host?: string }): string {
  if (!EPISODES.test(args.episodes)) throw new Error('episodes must look like 1-12, 5 or "1 3 5"');
  if (args.to ? Boolean(args.series) || args.season !== undefined : !(args.series && args.season !== undefined)) throw new Error('give either to, or both series and season');
  if (args.series && !SERIES.test(args.series)) throw new Error('series must be a folder name, not a path');
  if (args.quality && !QUALITY.test(args.quality)) throw new Error('quality must be best, worst or a resolution like 1080');
  const parts = ['anime', 'get', shq(args.query), '--pick', String(args.pick), '--episodes', shq(args.episodes)];
  if (args.to) parts.push('--to', shq(args.to));
  else parts.push('--series', shq(args.series!), '--season', String(args.season));
  if (args.dub) parts.push('--dub');
  if (args.quality) parts.push('--quality', args.quality);
  return hostOrSandbox(parts.join(' '), args.host);
}

const hostSchema = z.string().regex(SHELL_ARG, 'use a plain ssh alias, user@host or address').max(64).optional()
  .describe('Optional ssh alias or user@host. Defaults to the configured anime host, so leave it out for the usual machine.');

/** Tools for the anime plugin. The runner and authorization are injectable so tests stay offline. */
export function animeTools(incoming: IncomingMessage, options: { run?: RunFn; allowed?: () => boolean; defaultHost?: string } = {}): ToolSet {
  const owner = incoming.senderId;
  const allowed = options.allowed ?? (() => Boolean(owner) && canWork(incoming));
  const run: RunFn = options.run ?? (command => sandboxes.run(owner!, command));
  // ANIME_DEFAULT_HOST routes an omitted host to the machine that actually has ani-cli; blank keeps it in the sandbox.
  const fallbackHost = options.defaultHost ?? process.env.ANIME_DEFAULT_HOST ?? '';
  const target = (host?: string) => host?.trim() || fallbackHost.trim() || undefined;
  const check = () => { if (!owner || !allowed()) throw new Error('Anime downloads need an authorized owner in an authorized chat'); };
  const finish = (result: AnimeRun) => ({ ...result, output: redactCredentials(result.output) });
  return {
    anime_search: tool({
      description: 'Search for an anime series by title. Returns numbered matches with their episode counts. Use this whenever the owner asks to find or download anime episodes, then pass the chosen number to anime_get.',
      inputSchema: z.object({
        query: z.string().trim().min(1).max(200).describe('The anime title to search for.'),
        dub: z.boolean().default(false).describe('Search the English dub instead of the sub.'),
        host: hostSchema,
      }),
      execute: async ({ query, dub, host }) => { check(); return finish(await run(animeSearchCommand({ query, dub, host: target(host) }))); },
    }),
    anime_get: tool({
      description: 'Start a background download of an episode range for one numbered search result, filed into the anime library alongside the existing shows. Returns a job id and log path at once, so report that it started and check progress later rather than waiting on it. Match series to the name of the existing show folder.',
      inputSchema: z.object({
        query: z.string().trim().min(1).max(200).describe('The anime title, exactly as searched.'),
        pick: z.number().int().positive().describe('The number of the search result chosen from anime_search.'),
        episodes: z.string().regex(EPISODES, 'use 1-12, 5 or "1 3 5"').describe('Episode range: "1-12", "5" or "1 3 5".'),
        series: z.string().regex(SERIES, 'use a folder name, not a path').max(120).optional().describe('Library folder name (match the existing show folder).'),
        season: z.number().int().positive().optional().describe('Season number, with series.'),
        to: z.string().trim().min(1).max(300).optional().describe('Absolute destination folder, as an alternative to series and season.'),
        dub: z.boolean().default(false).describe('Download the English dub instead of the sub.'),
        quality: z.string().regex(QUALITY).optional().describe('best, worst or a resolution like 1080.'),
        host: hostSchema,
      }).refine(value => (value.to ? value.series === undefined && value.season === undefined : Boolean(value.series) && value.season !== undefined), { message: 'give either to, or both series and season' }),
      execute: async args => { check(); return finish(await run(animeGetCommand({ ...args, host: target(args.host) }))); },
    }),
  };
}

/**
 * Wraps the non-interactive `anime` front end for ani-cli (see extras/mac/anime) so the model calls
 * a named tool instead of a raw ani-cli command. Worker-only: it executes in the sandbox, and chat
 * coordinates by delegating.
 */
export const animePlugin = definePlugin({
  name: 'anime',
  version: '1.0.0',
  permissions: ['tools'],
  workerOnly: true,
  tools: incoming => animeTools(incoming),
});
