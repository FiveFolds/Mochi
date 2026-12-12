import type { RouteContext, RouteHandler } from './types.js';
import { HttpError } from './types.js';
import { CustomPluginStore, PLUGIN_STORE_TEMPLATES, PLUGIN_NAME_RE } from '../plugin-store.js';

function parseEnabledPlugins(raw: string): string[] {
  return raw
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

export const routes: RouteHandler = async (ctx: RouteContext) => {
  const { path, method, deps, reply } = ctx;
  if (path !== '/api/plugins' && !path.startsWith('/api/plugins/')) return false;

  const store = new CustomPluginStore(deps.dataDir);
  const envEntries = deps.env.listEnv({ includeAdvanced: true }).keys;
  const envByKey = new Map(envEntries.map((e) => [e.key, e]));
  const enabledRaw = envByKey.get('ENABLED_PLUGINS')?.value || process.env.ENABLED_PLUGINS || '';
  const enabledSet = new Set(parseEnabledPlugins(enabledRaw));

  try {
    // GET /api/plugins
    if (path === '/api/plugins' && method === 'GET') {
      const builtin = store.listBuiltin().map((p) => ({
        ...p,
        enabled: enabledSet.has(p.name),
        missingRequires: p.requires.filter((k) => !envByKey.get(k)?.isSet && !process.env[k]),
      }));
      const custom = store.listCustom().map((p) => ({
        ...p,
        enabled: enabledSet.has(p.name),
        missingRequires: p.requires.filter((k) => !envByKey.get(k)?.isSet && !process.env[k]),
      }));
      const installedNames = new Set([...builtin.map((p) => p.name), ...custom.map((p) => p.name)]);
      const templates = PLUGIN_STORE_TEMPLATES.map((t) => ({
        ...t,
        installed: installedNames.has(t.name),
      }));
      reply(200, {
        enabledPlugins: [...enabledSet],
        installed: [...builtin, ...custom],
        store: templates,
      });
      return true;
    }

    // POST /api/plugins/create
    if (path === '/api/plugins/create' && method === 'POST') {
      const body = await ctx.readJson(65536);
      if (!body || typeof body !== 'object' || Array.isArray(body)) {
        throw new HttpError(400, 'JSON object required');
      }
      // Support creating from a store template ID
      let input = body;
      if (typeof body.template === 'string' && body.template.trim()) {
        const tpl = PLUGIN_STORE_TEMPLATES.find((t) => t.name === body.template.trim());
        if (!tpl) throw new HttpError(404, `Unknown store template: ${body.template}`);
        input = { ...tpl, ...body, name: body.name || tpl.name };
      }
      try {
        const created = store.create(input);
        reply(201, { ok: true, plugin: created });
      } catch (err: any) {
        throw new HttpError(400, err?.message || 'Invalid plugin specification');
      }
      return true;
    }

    // POST /api/plugins/:name/toggle
    const toggleMatch = /^\/api\/plugins\/([^/]+)\/toggle$/.exec(path);
    if (toggleMatch && method === 'POST') {
      const name = decodeURIComponent(toggleMatch[1]!);
      if (!PLUGIN_NAME_RE.test(name)) throw new HttpError(400, 'Invalid plugin name');
      const builtinNames = new Set(store.listBuiltin().map((p) => p.name));
      const customNames = new Set(store.listCustom().map((p) => p.name));
      if (!builtinNames.has(name)) {
        if (customNames.has(name)) {
          throw new HttpError(
            400,
            `Custom scaffolded plugin "${name}" must be registered in src/plugins/index.ts and rebuilt before enabling in ENABLED_PLUGINS`,
          );
        }
        throw new HttpError(404, `Plugin not found: ${name}`);
      }

      const body = await ctx.readJson().catch(() => ({}));
      const nextEnabled = typeof body?.enabled === 'boolean' ? body.enabled : !enabledSet.has(name);
      if (nextEnabled) enabledSet.add(name);
      else enabledSet.delete(name);

      const nextVal = [...enabledSet].join(',');
      if (nextVal) deps.env.setEnv('ENABLED_PLUGINS', nextVal);
      else deps.env.deleteEnv('ENABLED_PLUGINS');

      reply(200, {
        ok: true,
        name,
        enabled: nextEnabled,
        enabledPlugins: [...enabledSet],
        restartRequired: true,
      });
      return true;
    }

    // DELETE /api/plugins/:name
    const delMatch = /^\/api\/plugins\/([^/]+)$/.exec(path);
    if (delMatch && method === 'DELETE') {
      const name = decodeURIComponent(delMatch[1]!);
      try {
        const deleted = store.delete(name);
        if (!deleted) {
          reply(404, { error: `Custom plugin not found: ${name}` });
          return true;
        }
      } catch (err: any) {
        throw new HttpError(400, err?.message || 'Cannot delete plugin');
      }
      if (enabledSet.has(name)) {
        enabledSet.delete(name);
        const nextVal = [...enabledSet].join(',');
        if (nextVal) deps.env.setEnv('ENABLED_PLUGINS', nextVal);
        else deps.env.deleteEnv('ENABLED_PLUGINS');
      }
      reply(200, { ok: true, name, enabledPlugins: [...enabledSet] });
      return true;
    }

    return false;
  } catch (e) {
    if (e instanceof HttpError) {
      reply(e.status, { error: e.message });
      return true;
    }
    throw e;
  }
};
