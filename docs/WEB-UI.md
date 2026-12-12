# Web UI

Kamakura includes an optional browser dashboard and chat interface backed by `DebugWebTransport` (`src/transports/web.ts`), serving static assets from `static/`, a REST API under `/api/*`, and real-time streaming over WebSocket at `/ws`.

The Web UI is **disabled by default** (`DEBUG_WEBCHAT=0`) and is not published by the base `compose.yaml` without enabling it.

## Enabling the Web UI

### Docker Compose (recommended)

Use the opt-in [`compose.webui.yaml`](../compose.webui.yaml) overlay. Set `DEBUG_WEBCHAT_OWNER_ID` to your numeric owner ID in `.env`, generate a strong bearer token, and start the stack:

```sh
printf 'DEBUG_WEBCHAT_OWNER_ID=%s\n' "<your_numeric_owner_id>" >> .env
printf 'DEBUG_WEBCHAT_TOKEN=%s\n' "$(openssl rand -hex 32)" >> .env
docker compose -f compose.yaml -f compose.webui.yaml up -d --build
```

Then open:

```text
http://127.0.0.1:47863/?token=<your_token>
```

The overlay sets `DEBUG_WEBCHAT=1`, `DEBUG_WEBCHAT_TUNNEL=0`, binds `0.0.0.0` inside the container, and publishes the port on host loopback (`127.0.0.1`) only.

### Direct Node.js startup

Set the variables in `.env` (or the shell) before starting Kamakura:

```dotenv
DEBUG_WEBCHAT=1
DEBUG_WEBCHAT_HOST=127.0.0.1
DEBUG_WEBCHAT_PORT=47863
DEBUG_WEBCHAT_OWNER_ID=123456789
DEBUG_WEBCHAT_TOKEN=replace_with_random_hex_token
DEBUG_WEBCHAT_TUNNEL=0
```

If `DEBUG_WEBCHAT_TOKEN` is left blank on a loopback bind, Kamakura generates a random 32-byte hex token on startup and prints the full local URL (including `?token=...`) to stdout. Non-loopback binds (`DEBUG_WEBCHAT_HOST` other than `127.0.0.1` or `::1`) require an explicit `DEBUG_WEBCHAT_TOKEN`.

## Configuration

| Variable | Default | Description |
| --- | --- | --- |
| `DEBUG_WEBCHAT` | `0` | Set to `1` to enable the Web UI HTTP/WebSocket transport. |
| `DEBUG_WEBCHAT_HOST` | `127.0.0.1` | Bind address for the HTTP server. Use `127.0.0.1` when running directly on a host; `compose.webui.yaml` sets `0.0.0.0` inside the container and restricts host exposure to `127.0.0.1`. |
| `DEBUG_WEBCHAT_PORT` | `47863` | TCP listen port (`0`–`65535`). |
| `DEBUG_WEBCHAT_BIND_ADDRESS` | `127.0.0.1` | Host bind address used by `compose.yaml` for port publishing. |
| `DEBUG_WEBCHAT_OWNER_ID` | *(required)* | Numeric owner ID (`1`–`20` digits). Must also be in `SANDBOX_ALLOWED_USERS` to use owner-scoped sessions (`owner:<id>`) and sandbox tools. |
| `DEBUG_WEBCHAT_TOKEN` | *(auto-generated on loopback)* | Bearer/query authentication secret. Required for non-loopback binds. Never commit this value. |
| `DEBUG_WEBCHAT_TUNNEL` | `1` *(direct Node)* / `0` *(Compose overlay)* | When not `0`, spawns `cloudflared tunnel --url http://127.0.0.1:<port> --no-autoupdate` and logs a public `trycloudflare.com` URL containing the token. Keep `0` unless you intentionally want a temporary quick tunnel. |
| `DEBUG_WEBCHAT_STATIC_DIR` | `./static` | Advanced override for the directory of static Web UI assets. |
| `DEBUG_WEBCHAT_WORKSPACE_DIR` | current working directory | Advanced override for the root directory exposed in the read-only Workspace file browser. |

Changes to `DEBUG_WEBCHAT*` settings require a restart to take effect.

## Authentication & browser sessions

Static assets (`/`, `/index.html`, `/static/*`) are served without a token so the browser can render the login screen. All `/api/*` endpoints (except `/api/auth/status`, `/api/auth/login`, `/api/auth/logout`, and signed inbound webhooks under `/api/webhooks/in/*`), `/messages`, and `/ws` require authentication.

Three authentication methods are supported:

1. **URL token bootstrap:** Opening `http://127.0.0.1:47863/?token=<token>` stores the token in browser storage and immediately removes `?token=` from the address bar via `history.replaceState`.
2. **Bearer header:** Send `Authorization: Bearer <token>` on HTTP requests (or `?token=<token>` on HTTP/WebSocket).
3. **Login screen & signed session cookies:** Submit the access token (or a configured operator password) to `POST /api/auth/login`. On success, the server issues an HMAC-SHA256-signed `mochi_session` cookie (`HttpOnly; SameSite=Strict`, plus `Secure` over HTTPS / `X-Forwarded-Proto: https`).
   - Checking **Keep this browser paired for 30 days** sets a 30-day persistent cookie; unchecking it creates a 12-hour session cookie.
   - Up to 32 active browser sessions are tracked in `DATA_DIR/web-auth.json` (mode `0600`).
   - Failed logins are rate-limited to 10 attempts per IP per 60-second window (HTTP `429`).

Once signed in, you can set or clear an operator password (`PUT /api/auth/password`, 6–256 characters, `scrypt`-hashed), list or revoke browser sessions (`GET /api/auth/sessions`, `DELETE /api/auth/sessions/:id`), or rotate `DEBUG_WEBCHAT_TOKEN` (`POST /api/auth/rotate-token`, which updates the live token and writes it to `.env`).

## Dashboard pages

Navigation is hash-based (`#<page>`) and grouped into three sidebar sections, with paired modules accessible via top sub-navigation tabs. On narrow viewports (`< 1024px`), a 5-tab bottom bar provides quick access to Chat, Status, Sandbox, Config, and Logs.

### Workspace

- **Chat (`#chat`)** — Real-time conversation view over WebSocket (`/ws`) with streaming tokens, live tool-call/tool-result cards, an active model switcher in the top bar, conversation search, and session switching/creation.
  - **Slash commands:** Type `/` in the composer (or click **Commands**) for `/memories`, `/memories edit F1`, `/memories forget F1`, `/new`, `/sessions`, `/sandbox`, and `/clear`.
  - **Workspace file browser (right panel):** Read-only directory tree and file preview with line numbers, Markdown preview toggle, and copy-path/copy-content buttons. Files larger than 2 MiB are rejected (`413`), binary files show a placeholder, text output passes through credential redaction, and sensitive paths (`.git`, `node_modules`, `.agents`, `.gemini`, `.ssh`, `.update-state`, `sandboxes`, `data`, `.env*`, `persona.local.md`, and `.key`/`.pem`/`.pfx`/`.p12`/`.sqlite*`/`.db` files) are hidden and blocked.
- **Memories (`#memories`)** — Browse, add, edit, delete, and import owner facts, lessons, self-lessons, and profile fields. When `MEMORY_PROVIDER=hindsight` is enabled, also exposes Hindsight recall and retain controls.
- **Personas & Profiles (`#profiles`)** — Create, switch, edit, export, and delete named profiles, including per-profile persona/soul text and model selection. The sidebar footer also includes a quick profile switcher (or pass `?profile=<id>` in the URL).
- **Skills & MCP (`#skills`, `#mcp`)** — Manage Agent Skills, inspect toolsets, and configure or install MCP servers from the catalog.

### Runtime & Infra

- **Status (`#status`)** — Live overview of Kamakura version, transport/process uptime, SQLite storage health, active transports, active session count, and Node.js memory usage.
- **Sandbox (`#sandbox`)** — Inspect Docker daemon status, running sandbox containers, resource limits, and security settings; authorize or revoke sandbox owners; run container lifecycle actions (`probe`, `start`, `stop`, `pause`, `unpause`, `remove`, `cleanup`); and edit sandbox configuration.
- **Logs & Analytics (`#logs`, `#analytics`)** — View recent server logs and inspect token/model usage analytics.
- **Sessions & Cron (`#sessions`, `#cron`)** — Search across sessions, view session statistics, import or bulk-delete sessions, and manage scheduled cron routines and delivery targets.

### System

- **Config & API Keys (`#config`, `#keys`)** — Schema-driven editor for Kamakura configuration (including raw JSON editing and reset to defaults), `.env` / `.env.advanced` secret management (values masked by default with explicit reveal), and provider credential validation / model discovery.
- **Channels & Webhooks (`#channels`, `#webhooks`)** — View and configure messaging channels, manage webhook subscriptions, inspect recent deliveries, and send test events.
- **Pairing & System (`#system`, `#pairing`)** — Host and runtime diagnostics (`storage-check`, `disk-check`, `runtime-check`), disk/memory stats, WhatsApp pairing status, and local-device (`kamakura-cli`) pairing code generation and revocation.

### First-Time Setup (`#setup`)

If `OPENAI_API_KEY` is not yet set and setup has not been marked complete, the Web UI automatically routes to `#setup` to walk through initial configuration.

## Keyboard shortcuts

| Shortcut | Action |
| --- | --- |
| `⌘K` / `Ctrl+K` | Open Command Palette (quick navigation & commands) |
| `⌘B` / `Ctrl+B` | Collapse or expand the left sidebar |
| `⌘\` / `Ctrl+\` | Toggle the right-hand Workspace files panel |
| `⌘/` / `Ctrl+/` or `?` | Open Keyboard Shortcuts modal (`?` when not typing in a field) |
| `Esc` | Close active modal |
| `Enter` / `Shift+Enter` | Send chat message / insert newline in composer |

Theme preference (dark by default, toggleable to light in the sidebar footer), sidebar collapse state, and workspace panel state are saved in browser `localStorage`.

## HTTP & WebSocket API summary

- **WebSocket (`/ws`)** — Authenticate via `?token=`, `Authorization: Bearer`, `mochi_session` cookie, or an initial `{ "type": "auth", "token": "..." }` frame within 10 seconds (otherwise closed with code `4401`). Supports client frames `chat` (`{ type: "chat", text, sessionId? }`, max 8000 chars) and `switch_session` (`{ type: "switch_session", sessionId }`). Emits `auth_ok`, `message`, `token`, `tool_call`, `tool_result`, `switch_ok`, and `error`, with a 30-second ping/pong heartbeat.
- **Chat & sessions:** `GET/POST /messages`, `GET/POST /api/sessions`, `POST /api/sessions/:id/switch`, `DELETE /api/sessions/:id`, plus `/api/sessions/search`, `/api/sessions/stats`, `/api/sessions/import`, and `/api/sessions/bulk-delete`.
- **Workspace:** `GET /api/workspace/files?path=...`, `GET /api/workspace/file?path=...`.
- **Dashboard modules:** `/api/status`, `/api/system`, `/api/system/actions`, `/api/config*`, `/api/env*`, `/api/providers/*`, `/api/profiles*`, `/api/skills*`, `/api/tools/toolsets`, `/api/mcp/*`, `/api/webhooks*`, `/api/logs`, `/api/analytics/*`, `/api/cron/*`, `/api/pairing*`, `/api/channels*`, `/api/memories*`, `/api/sandbox*`.
- **Inbound webhooks (`/api/webhooks/in/:name`)** — Public prefix verified by each webhook subscription's own signature rather than the Web UI bearer token.

## Security & remote access

- **Loopback by default:** Keep the dashboard bound to `127.0.0.1` and place a TLS-terminating reverse proxy (Nginx, Caddy, Traefik, or Tailscale Serve) in front of it if you need remote access. Ensure the proxy forwards WebSocket upgrades for `/ws` and sets `X-Forwarded-Proto: https` so `mochi_session` cookies include the `Secure` flag.
- **Host & Origin checks:** Requests with mismatched `Host` or `Origin` headers are rejected with HTTP `403`. Static HTML responses include a Content Security Policy with `frame-ancestors 'none'`, `Referrer-Policy: no-referrer`, and `X-Content-Type-Options: nosniff`.
- **Keep tunnels off in production:** Leave `DEBUG_WEBCHAT_TUNNEL=0` unless you explicitly want a temporary `cloudflared` quick tunnel; the tunnel prints a secret-bearing public URL to logs.
- **Chat privilege boundaries:** Messages sent from the Web UI run with `authenticatedOwner: true`, `credentialEligible: false`, and `learningEligible: false`. Sensitive credentials are redacted from workspace previews and API error responses.
