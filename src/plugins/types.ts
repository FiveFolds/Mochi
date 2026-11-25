import type { ToolSet } from 'ai';
import type { IncomingMessage } from '../types.js';

/** Surfaces a plugin can contribute. The registry calls only what a plugin declares. */
export type PluginPermission = 'tools' | 'context' | 'hooks';

export interface PluginHooks {
  /** Every inbound message, before it is queued for a turn. */
  onMessage?: (message: IncomingMessage) => void;
  /** Before a tool's execute runs. */
  onToolStart?: (name: string, callId: string) => void;
  /** After a tool's execute settles. ok is false for a tool error. */
  onToolEnd?: (name: string, callId: string, ok: boolean) => void;
  /** Once per model step, with the tool names that step called. */
  onTurnStep?: (info: { tools: string[] }) => void;
  onStartup?: () => void | Promise<void>;
  onShutdown?: () => void | Promise<void>;
}

export interface KamakuraPlugin {
  /** Registry name used in ENABLED_PLUGINS. Must match /^[a-z][a-z0-9-]{1,31}$/. */
  name: string;
  /** Informational version, e.g. "1.0.0". */
  version: string;
  /** Config/env keys that must be set for the plugin to activate. */
  requires?: string[];
  /** Surfaces this plugin contributes. Enforced by the registry. */
  permissions: PluginPermission[];
  /**
   * Keep this plugin's tools and context out of the main chat turn and offer them only to
   * background workers. Use it for anything that executes in the sandbox: chat coordinates and
   * delegates, workers execute.
   */
  workerOnly?: boolean;
  /**
   * Tool names a guest in a group may also use. A guest turn is trimmed to a fixed tool set, so a
   * read-only lookup a guest is meant to get ("is the git up?") has to be named here. Only list
   * tools that cannot change anything on the owner's behalf: a restart is not guest-safe.
   */
  guestTools?: readonly string[];
  tools?: (incoming: IncomingMessage) => ToolSet;
  context?: (incoming: IncomingMessage) => string | Promise<string>;
  hooks?: PluginHooks;
}

/** Identity helper: declares a plugin with a checked shape and a single normalization seam. */
export function definePlugin(plugin: KamakuraPlugin): KamakuraPlugin {
  return plugin;
}
