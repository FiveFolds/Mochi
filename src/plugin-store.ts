import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { registry } from './plugins/index.js';
import type { PluginPermission } from './plugins/types.js';
import { scanContent } from './skills.js';

export const PLUGIN_NAME_RE = /^[a-z][a-z0-9-]{1,31}$/;
const ENV_KEY_RE = /^[A-Z][A-Z0-9_]{1,63}$/;
const VALID_PERMISSIONS: readonly PluginPermission[] = ['tools', 'context', 'hooks'];

export interface CustomToolSpec {
  name: string;
  description: string;
  parameters?: Array<{ name: string; type: 'string' | 'number' | 'boolean'; description: string; required?: boolean }>;
  commandTemplate?: string;
}

export interface PluginCatalogItem {
  name: string;
  displayName: string;
  version: string;
  category: 'media' | 'ops' | 'dev' | 'productivity' | 'custom';
  description: string;
  permissions: PluginPermission[];
  workerOnly: boolean;
  guestTools: string[];
  requires: string[];
  builtin: boolean;
  source: 'builtin' | 'store-template' | 'custom';
  tools?: CustomToolSpec[];
  code?: string;
  createdAt?: number;
}

const BUILTIN_META: Record<string, { displayName: string; category: PluginCatalogItem['category']; description: string }> = {
  anime: {
    displayName: 'Anime Library & Downloader',
    category: 'media',
    description: 'Search and download anime episodes via ani-cli in your sandbox or over an SSH media host.',
  },
  services: {
    displayName: 'Homelab Services Monitor',
    category: 'ops',
    description: 'Check service health from services.json and let the owner (or trusted guests) restart services safely.',
  },
  example: {
    displayName: 'Example Starter Plugin',
    category: 'dev',
    description: 'Minimal reference plugin demonstrating Kamakura tools, context, and lifecycle hooks.',
  },
};

export const PLUGIN_STORE_TEMPLATES: readonly PluginCatalogItem[] = [
  {
    name: 'homelab-monitor',
    displayName: 'Homelab Health Monitor',
    category: 'ops',
    version: '1.0.0',
    description: 'Inspect Docker containers, disk usage, and systemd service health on your server.',
    permissions: ['tools', 'context'],
    workerOnly: true,
    guestTools: [],
    requires: [],
    builtin: false,
    source: 'store-template',
    tools: [
      { name: 'homelab_status', description: 'Check disk usage, uptime, and container status.' },
    ],
  },
  {
    name: 'github-watcher',
    displayName: 'GitHub / Forgejo PR Watcher',
    category: 'dev',
    version: '1.0.0',
    description: 'List open pull requests, CI checks, and issues on your repositories.',
    permissions: ['tools'],
    workerOnly: true,
    guestTools: [],
    requires: ['GIT_FORGE_TOKEN'],
    builtin: false,
    source: 'store-template',
    tools: [
      {
        name: 'forge_list_prs',
        description: 'List open pull requests for a repository.',
        parameters: [{ name: 'repo', type: 'string', description: 'owner/repo slug', required: true }],
      },
    ],
  },
  {
    name: 'rss-digest',
    displayName: 'RSS & News Digest',
    category: 'productivity',
    version: '1.0.0',
    description: 'Fetch and summarize configured RSS/Atom feeds on demand or in a daily routine.',
    permissions: ['tools', 'context'],
    workerOnly: false,
    guestTools: ['rss_latest'],
    requires: [],
    builtin: false,
    source: 'store-template',
    tools: [
      {
        name: 'rss_latest',
        description: 'Read latest headlines from configured feeds.',
        parameters: [{ name: 'limit', type: 'number', description: 'Max items to return', required: false }],
      },
    ],
  },
  {
    name: 'media-organizer',
    displayName: 'Media Library Organizer',
    category: 'media',
    version: '1.0.0',
    description: 'Inspect and organize movies, TV shows, and music folders in your media library.',
    permissions: ['tools'],
    workerOnly: true,
    guestTools: [],
    requires: [],
    builtin: false,
    source: 'store-template',
    tools: [
      {
        name: 'media_scan',
        description: 'List recently added files in the media directory.',
        parameters: [{ name: 'folder', type: 'string', description: 'Subfolder name', required: false }],
      },
    ],
  },
];

export function generatePluginCode(spec: {
  name: string;
  displayName: string;
  version: string;
  description: string;
  permissions: PluginPermission[];
  workerOnly: boolean;
  guestTools: string[];
  requires: string[];
  tools: CustomToolSpec[];
}): string {
  const camel = spec.name.replace(/-([a-z0-9])/g, (_, c: string) => c.toUpperCase()) + 'Plugin';
  const toolEntries = spec.tools.map((t) => {
    const safeName = t.name.replace(/[^a-zA-Z0-9_]/g, '_');
    const schemaFields = (t.parameters ?? [])
      .map((p) => {
        const zType = p.type === 'number' ? 'z.number()' : p.type === 'boolean' ? 'z.boolean()' : 'z.string()';
        const opt = p.required === false ? '.optional()' : '';
        return `        ${p.name.replace(/[^a-zA-Z0-9_]/g, '_')}: ${zType}${opt}.describe(${JSON.stringify(p.description || p.name)}),`;
      })
      .join('\n');
    return `      ${safeName}: tool({
        description: ${JSON.stringify(t.description || t.name)},
        inputSchema: z.object({
${schemaFields || '        // Add parameters here'}
        }),
        execute: async (args) => {
          return { ok: true, plugin: ${JSON.stringify(spec.name)}, tool: ${JSON.stringify(safeName)}, args };
        },
      }),`;
  });

  const sections: string[] = [];
  if (spec.permissions.includes('tools')) {
    sections.push(`  tools: (_incoming) => ({\n${toolEntries.join('\n')}\n  }),`);
  }
  if (spec.permissions.includes('context')) {
    sections.push(`  context: () => ${JSON.stringify(`${spec.displayName}: ${spec.description}`)},`);
  }
  if (spec.permissions.includes('hooks')) {
    sections.push(`  hooks: {\n    onStartup: () => {},\n  },`);
  }

  const safeDoc = (s: string) => s.replace(/\*\//g, '* /').replace(/[\r\n]+/g, ' ').trim();
  return `import { tool } from 'ai';
import { z } from 'zod';
import { definePlugin } from '../types.js';

/**
 * ${safeDoc(spec.displayName)} — ${safeDoc(spec.description)}
 */
export const ${camel} = definePlugin({
  name: ${JSON.stringify(spec.name)},
  version: ${JSON.stringify(spec.version)},
  permissions: ${JSON.stringify(spec.permissions)},
  workerOnly: ${spec.workerOnly},
  ${spec.requires.length ? `requires: ${JSON.stringify(spec.requires)},` : ''}
  ${spec.guestTools.length ? `guestTools: ${JSON.stringify(spec.guestTools)},` : ''}
${sections.join('\n')}
});
`;
}

export class CustomPluginStore {
  private readonly dir: string;

  constructor(dataDir: string) {
    this.dir = join(dataDir, 'custom-plugins');
  }

  listBuiltin(): PluginCatalogItem[] {
    return registry.map((p) => {
      const meta = BUILTIN_META[p.name];
      return {
        name: p.name,
        displayName: meta?.displayName ?? p.name,
        version: p.version,
        category: meta?.category ?? 'dev',
        description: meta?.description ?? `Built-in Kamakura plugin (${p.name})`,
        permissions: [...p.permissions],
        workerOnly: Boolean(p.workerOnly),
        guestTools: [...(p.guestTools ?? [])],
        requires: [...(p.requires ?? [])],
        builtin: true,
        source: 'builtin',
      };
    });
  }

  listCustom(): PluginCatalogItem[] {
    if (!existsSync(this.dir)) return [];
    const out: PluginCatalogItem[] = [];
    for (const entry of readdirSync(this.dir, { withFileTypes: true })) {
      if (!entry.isDirectory() || !PLUGIN_NAME_RE.test(entry.name)) continue;
      const manifestPath = join(this.dir, entry.name, 'manifest.json');
      if (!existsSync(manifestPath)) continue;
      try {
        const parsed = JSON.parse(readFileSync(manifestPath, 'utf8')) as PluginCatalogItem;
        const codePath = join(this.dir, entry.name, 'index.ts');
        const code = existsSync(codePath) ? readFileSync(codePath, 'utf8') : undefined;
        out.push({ ...parsed, builtin: false, source: 'custom', ...(code ? { code } : {}) });
      } catch {
        /* ignore corrupt custom plugin manifest */
      }
    }
    return out.sort((a, b) => a.name.localeCompare(b.name));
  }

  create(input: {
    name: string;
    displayName?: string;
    version?: string;
    category?: PluginCatalogItem['category'];
    description?: string;
    permissions?: string[];
    workerOnly?: boolean;
    guestTools?: string[];
    requires?: string[];
    tools?: CustomToolSpec[];
  }): PluginCatalogItem {
    const name = String(input.name ?? '').trim().toLowerCase();
    if (!PLUGIN_NAME_RE.test(name)) {
      throw new Error('Plugin name must match /^[a-z][a-z0-9-]{1,31}$/ (lowercase letters, numbers, hyphens)');
    }
    if (registry.some((p) => p.name === name)) {
      throw new Error(`Cannot overwrite built-in plugin "${name}"`);
    }
    const displayName = String(input.displayName || name).trim().slice(0, 80);
    const version = String(input.version || '1.0.0').trim().slice(0, 24);
    const description = String(input.description || '').trim().slice(0, 400);
    const category: PluginCatalogItem['category'] =
      input.category && ['media', 'ops', 'dev', 'productivity', 'custom'].includes(input.category)
        ? input.category
        : 'custom';
    const permissions = (Array.isArray(input.permissions) && input.permissions.length ? input.permissions : ['tools'])
      .filter((p): p is PluginPermission => VALID_PERMISSIONS.includes(p as PluginPermission));
    if (!permissions.length) {
      throw new Error('At least one valid permission (tools, context, hooks) is required');
    }
    const workerOnly = input.workerOnly !== false;
    const guestTools = (Array.isArray(input.guestTools) ? input.guestTools : [])
      .map((t) => String(t).trim())
      .filter((t) => /^[a-zA-Z0-9_-]{1,64}$/.test(t));
    const requires = (Array.isArray(input.requires) ? input.requires : [])
      .map((k) => String(k).trim().toUpperCase())
      .filter((k) => ENV_KEY_RE.test(k));
    const tools: CustomToolSpec[] = (Array.isArray(input.tools) ? input.tools : [])
      .filter((t) => t && typeof t.name === 'string' && /^[a-zA-Z0-9_-]{1,64}$/.test(t.name.trim()))
      .slice(0, 12)
      .map((t) => ({
        name: t.name.trim(),
        description: String(t.description || '').trim().slice(0, 240),
        ...(Array.isArray(t.parameters) ? { parameters: t.parameters.slice(0, 8) } : {}),
      }));

    if (permissions.includes('tools') && tools.length === 0) {
      tools.push({ name: `${name.replace(/-/g, '_')}_run`, description: description || `Run ${displayName}` });
    }

    // Security scan all user-authored text before persisting
    const scanTarget = [displayName, description, ...tools.map((t) => `${t.name} ${t.description}`)].join('\n');
    const scan = scanContent(scanTarget);
    if (!scan.safe || scan.findings.some((f) => f.severity === 'high' || f.severity === 'critical')) {
      throw new Error('Plugin metadata rejected by security content scanner');
    }

    const code = generatePluginCode({
      name,
      displayName,
      version,
      description,
      permissions,
      workerOnly,
      guestTools,
      requires,
      tools,
    });

    const pluginDir = join(this.dir, name);
    mkdirSync(pluginDir, { recursive: true, mode: 0o700 });
    const item: PluginCatalogItem = {
      name,
      displayName,
      version,
      category,
      description,
      permissions,
      workerOnly,
      guestTools,
      requires,
      builtin: false,
      source: 'custom',
      tools,
      createdAt: Date.now(),
    };
    writeFileSync(join(pluginDir, 'manifest.json'), JSON.stringify(item, null, 2), { mode: 0o600 });
    writeFileSync(join(pluginDir, 'index.ts'), code, { mode: 0o600 });
    return { ...item, code };
  }

  delete(name: string): boolean {
    if (!PLUGIN_NAME_RE.test(name)) return false;
    if (registry.some((p) => p.name === name)) {
      throw new Error(`Cannot delete built-in plugin "${name}"`);
    }
    const pluginDir = join(this.dir, name);
    if (!existsSync(pluginDir)) return false;
    rmSync(pluginDir, { recursive: true, force: true });
    return true;
  }
}
