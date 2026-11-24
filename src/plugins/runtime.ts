import type { ToolSet } from 'ai';
import { logger, errorType } from '../logger.js';
import { activePlugins } from './index.js';
import type { IncomingMessage } from '../types.js';
import type { KamakuraPlugin } from './types.js';

function hookFailed(name: string, hook: string, error: unknown): void {
  logger.warn({ event: 'plugin_hook_failed', plugin: name, hook, err: errorType(error) }, 'Plugin hook failed');
}

/** Build the per-turn surfaces for a set of plugins. Every call is isolated from plugin errors. */
export function pluginRuntime(plugins: readonly KamakuraPlugin[]) {
  // Chat turns skip workerOnly plugins; worker turns include everything.
  const visible = (worker: boolean) => plugins.filter(plugin => worker || !plugin.workerOnly);

  const tools = (incoming: IncomingMessage, worker = false): ToolSet => {
    const merged: ToolSet = {};
    const owners = new Map<string, string>();
    for (const plugin of visible(worker)) {
      if (!plugin.permissions.includes('tools') || !plugin.tools) continue;
      try {
        // A second plugin must not silently replace a tool another plugin already provides.
        for (const [name, definition] of Object.entries(plugin.tools(incoming))) {
          const holder = owners.get(name);
          if (holder) { logger.warn({ event: 'plugin_tool_conflict', plugin: plugin.name, tool: name, keptFrom: holder }, 'Plugin tool name already taken; skipped'); continue; }
          owners.set(name, plugin.name); merged[name] = definition;
        }
      } catch (error) { hookFailed(plugin.name, 'tools', error); }
    }
    // Callers spread this FIRST, so a core tool with the same name always wins over a plugin.
    return merged;
  };

  const context = async (incoming: IncomingMessage, worker = false): Promise<string> => {
    const parts = await Promise.all(visible(worker).map(async plugin => {
      if (!plugin.permissions.includes('context') || !plugin.context) return '';
      try { return await plugin.context(incoming); }
      catch (error) { hookFailed(plugin.name, 'context', error); return ''; }
    }));
    return parts.filter(Boolean).join('\n');
  };

  const each = (hook: string, run: (plugin: KamakuraPlugin) => void) => {
    for (const plugin of plugins) { try { run(plugin); } catch (error) { hookFailed(plugin.name, hook, error); } }
  };

  const hooks = {
    message: (message: IncomingMessage): void => each('onMessage', plugin => plugin.hooks?.onMessage?.(message)),
    toolStart: (name: string, callId: string): void => each('onToolStart', plugin => plugin.hooks?.onToolStart?.(name, callId)),
    toolEnd: (name: string, callId: string, ok: boolean): void => each('onToolEnd', plugin => plugin.hooks?.onToolEnd?.(name, callId, ok)),
    step: (info: { tools: string[] }): void => each('onTurnStep', plugin => plugin.hooks?.onTurnStep?.(info)),
    startup: async (): Promise<void> => { for (const plugin of plugins) { try { await plugin.hooks?.onStartup?.(); } catch (error) { hookFailed(plugin.name, 'onStartup', error); } } },
    shutdown: async (): Promise<void> => { for (const plugin of plugins) { try { await plugin.hooks?.onShutdown?.(); } catch (error) { hookFailed(plugin.name, 'onShutdown', error); } } },
  };

  return { tools, context, hooks };
}

const runtime = pluginRuntime(activePlugins);

/** Tools contributed by active plugins, merged in registry order. Guards are applied by the caller. */
export const pluginTools = runtime.tools;
/** Advisory context contributed by active plugins, joined in registry order. */
export const pluginContext = runtime.context;
/** Lifecycle hooks for active plugins; a throwing plugin cannot break a turn or boot. */
export const pluginHooks = runtime.hooks;
/**
 * Plugin tools a guest turn may keep. Guest turns are trimmed to a fixed set, so without this a read-only
 * lookup a guest is meant to get ("is the git up?") is silently unreachable and she says she cannot look it up.
 */
export const pluginGuestTools: ReadonlySet<string> = new Set(
  activePlugins.flatMap(plugin => plugin.workerOnly ? [] : [...(plugin.guestTools ?? [])]),
);
/** The advisory context for a guest turn: only the plugins whose tools a guest can actually use. */
export const pluginGuestContext = async (incoming: IncomingMessage): Promise<string> => {
  const usable = activePlugins.filter(plugin => !plugin.workerOnly && plugin.context && (plugin.guestTools?.length ?? 0) > 0);
  if (!usable.length) return '';
  const parts = await Promise.all(usable.map(async plugin => {
    try { return await plugin.context!(incoming); } catch { return ''; }
  }));
  return parts.filter(Boolean).join('\n');
};
