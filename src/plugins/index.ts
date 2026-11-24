import { config } from '../config.js';
import { logger } from '../logger.js';
import { examplePlugin } from './example/index.js';
import { animePlugin } from './anime/index.js';
import { servicesPlugin } from './services/index.js';
import type { KamakuraPlugin } from './types.js';

/** Every plugin shipped in the build. Add new plugins here. */
export const registry: readonly KamakuraPlugin[] = [examplePlugin, animePlugin, servicesPlugin];

const namePattern = /^[a-z][a-z0-9-]{1,31}$/;

/** Throws on a malformed manifest. A plugin that declares a surface must implement it, and vice versa. */
export function validatePlugin(plugin: KamakuraPlugin): void {
  if (!namePattern.test(plugin.name)) throw new Error(`Plugin name "${plugin.name}" must match ${namePattern}`);
  if (!plugin.version.trim()) throw new Error(`Plugin "${plugin.name}" needs a version`);
  if (!plugin.permissions.length) throw new Error(`Plugin "${plugin.name}" declares no permissions`);
  const declares = (surface: string) => (plugin.permissions as readonly string[]).includes(surface);
  if (plugin.tools && !declares('tools')) throw new Error(`Plugin "${plugin.name}" provides tools without the tools permission`);
  if (plugin.context && !declares('context')) throw new Error(`Plugin "${plugin.name}" provides context without the context permission`);
  if (plugin.hooks && !declares('hooks')) throw new Error(`Plugin "${plugin.name}" provides hooks without the hooks permission`);
  if (declares('tools') && !plugin.tools) throw new Error(`Plugin "${plugin.name}" declares the tools permission but provides no tools`);
  if (declares('context') && !plugin.context) throw new Error(`Plugin "${plugin.name}" declares the context permission but provides no context`);
  if (declares('hooks') && !plugin.hooks) throw new Error(`Plugin "${plugin.name}" declares the hooks permission but provides no hooks`);
}

for (const plugin of registry) validatePlugin(plugin);

export interface PluginSelection {
  /** Enabled plugins whose requires are all satisfied, in the requested order. */
  selected: KamakuraPlugin[];
  /** Requested names with no matching plugin. */
  unknown: string[];
  /** Known plugins skipped because a required config key is missing. */
  skipped: KamakuraPlugin[];
}

/** Resolve enabled plugin names against a registry. Pure so it can be tested without config. */
export function selectPlugins(
  plugins: readonly KamakuraPlugin[],
  names: Iterable<string>,
  available: (key: string) => boolean = key => Boolean(process.env[key]),
): PluginSelection {
  const byName = new Map(plugins.map(plugin => [plugin.name, plugin]));
  const selected: KamakuraPlugin[] = [], unknown: string[] = [], skipped: KamakuraPlugin[] = [];
  for (const name of names) {
    const plugin = byName.get(name);
    if (!plugin) { unknown.push(name); continue; }
    if (!(plugin.requires ?? []).every(available)) { skipped.push(plugin); continue; }
    selected.push(plugin);
  }
  return { selected, unknown, skipped };
}

const selection = selectPlugins(registry, config.plugins.names);

/** Boot-time check: fail fast on a config typo. Missing requires only warns and skips. */
export function assertPlugins(): void {
  if (selection.unknown.length) throw new Error(`ENABLED_PLUGINS names unknown plugin(s): ${selection.unknown.join(', ')}`);
}

/** Enabled and satisfied plugins, in ENABLED_PLUGINS order. Empty unless ENABLE_PLUGINS is set. */
export const activePlugins: readonly KamakuraPlugin[] = config.plugins.enabled ? selection.selected : [];

if (config.plugins.enabled) for (const plugin of selection.skipped) {
  logger.warn({ event: 'plugin_skipped', plugin: plugin.name, requires: plugin.requires }, 'Plugin enabled but required config is missing; skipping');
}
