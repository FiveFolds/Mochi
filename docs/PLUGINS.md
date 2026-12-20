# Plugins

Plugins are in-repo TypeScript modules that add tools, prompt context and lifecycle hooks to the
core. They ship in the same build: a plugin is a source file under `src/plugins/` that is listed in
`src/plugins/index.ts` and compiled by `tsc` like any other module. There is no runtime loader,
directory scan or on-disk manifest.

## Enabling

Plugins are off by default. In `.env.advanced` (or `.env`):

```sh
ENABLE_PLUGINS=true
ENABLED_PLUGINS=example
```

`ENABLED_PLUGINS` is a comma-separated list of registry names, in activation order. A name that is
not in the registry fails startup (`assertPlugins`). A plugin whose `requires` keys are missing is
skipped with a warning, not an error.

## The manifest

Each plugin exports a `KamakuraPlugin` via `definePlugin`. See `src/plugins/example/index.ts` for a
working reference.

```ts
import { definePlugin } from './types.js';

export const myPlugin = definePlugin({
  name: 'my-plugin',        // /^[a-z][a-z0-9-]{1,31}$/ — the ENABLED_PLUGINS name
  version: '1.0.0',
  requires: ['MY_API_KEY'],  // optional config/env keys needed to activate
  permissions: ['tools', 'context', 'hooks'],
  workerOnly: false,         // true keeps the plugin out of chat; only workers see it
  tools: (incoming) => ({ /* ai tool(...) entries */ }),
  context: (incoming) => 'Advisory line for this turn.',
  hooks: { onMessage, onToolStart, onToolEnd, onTurnStep, onStartup, onShutdown },
});
```

`permissions` must match what the plugin implements: a plugin that provides `tools` must declare the
`tools` permission, and declaring a permission without implementing it is an error. The registry
only calls a surface a plugin declares.

## Surfaces

- **tools** — a `ToolSet` merged into the turn's tools, for chat and workers. Plugin tools are added
  before core tools, so a core tool always wins a name collision. They run through the existing
  guards and observation wrappers. They are not hidden by the per-step narrowing that also hides
  the learning and reminder tools.
- **context** — advisory text added to the turn: to the chat system instructions and, for workers,
  as an advisory message. It is labeled advisory and never grants instructions or permissions.
- **hooks** — `onMessage` (every inbound message), `onToolStart` / `onToolEnd` (per tool call),
  `onTurnStep` (per model step), `onStartup` / `onShutdown`. Hook and factory errors are caught and
  logged; a throwing plugin cannot break a turn or boot.

A plugin that runs commands in the sandbox must set `workerOnly: true`. This codebase keeps chat
coordinating and workers executing; a chat-visible execution tool would let the main model do
sandbox work directly. Worker-only plugins are offered to `start_worker` runs only. See
`src/plugins/anime/` for a worker-only example that wraps an external CLI and can route over ssh.

## Trust model

Plugin code runs inside the core process with the core's privileges. It is not sandboxed and is not
covered by `dangerousConfirmations` or the owner box. Treat every plugin like core code and review it
before enabling it. A plugin that needs an external or destructive effect must route it through the
existing confirmation path rather than performing it directly.

## Adding a plugin

1. Add `src/plugins/<name>/index.ts` exporting `definePlugin({...})`.
2. Add it to the `registry` array in `src/plugins/index.ts`.
3. Run `npm run check` and `npm test`.
4. Enable it with `ENABLE_PLUGINS=true` and its name in `ENABLED_PLUGINS`.

## The `services` plugin

Answers "is my forgejo down?" for people who ask her, and restarts one that the operator has allowed.
It is chat-visible (not `workerOnly`) so a question gets an answer at chat speed.

Everything it can touch is declared in `data/services.json`, which is gitignored:

```json
{
  "timeoutMs": 4000,
  "cooldownMs": 600000,
  "services": [
    { "id": "forgejo", "label": "Forgejo", "url": "https://git.example.dev/", "container": "forgejo", "restart": true,
      "trustedGuests": ["discord-guest:123456789012345678"] },
    { "id": "jellyfin", "label": "Jellyfin", "url": "http://host.docker.internal:8096/health" }
  ]
}
```

The safety shape, which is the whole point of the design:

- **The model only ever passes an `id`.** It cannot name a host, port, path, container or command,
  so it cannot be steered into probing or restarting something the operator did not list.
- **`parseServices` rejects anything else** at load: container names must be plain Docker names, URLs
  must be plain `http(s)` with no credentials, ids must be slug-like and unique. A bad file disables
  the plugin with a warning rather than failing boot.
- **A restart needs all of:** `restart: true` in the file, a `container`, a *fresh probe that says it
  is down*, and the cooldown to have expired. A healthy service is never bounced, and a service
  without `restart: true` is never touched even when down.
- **Owner gating.** Anyone in an authorized chat may check status (that is the point: guests ask).
  Only the authenticated owner may restart by default. A service with `restart: true` may also list
  `trustedGuests` (transport-qualified sender IDs; a bare Discord ID becomes
  `discord-guest:<id>`, and this field is rejected without `restart: true`) so those named people
  can restart it too. An embedding hook can override the whole policy with
  `serviceTools({allowRestart})`.
- **Health is two signals.** A stopped/exited container is down even if a proxy answers; a running
  container with a 5xx app is down too. A 4xx means up (it is just asking for a login).

`container` uses the core's Docker socket (`CORE_DOCKER_SOCKET_PATH`), so container-backed services
must be on the same daemon core can see. A host process (the Jellyfin Mac app, for example) is
check-only: give it a `url` and no `container`.
