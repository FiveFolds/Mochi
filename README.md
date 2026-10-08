# Kamakura

A self-hosted AI cat for Telegram, with optional WhatsApp and Discord owner DMs.

## Features

- Conversation history, facts and reminders.
- Owner commands: `/new`, `/resume` and `/memories`. See [commands](docs/COMMANDS.md).
- Images, voice notes and bounded video inspection with separately configured providers.
- Optional Discord DM voice with GPT Live or xAI Grok Voice 3.0, configured separately. See [voice setup](docs/DISCORD-VOICE.md).
- Private Linux boxes and an optional paired computer-use CLI.
- Optional in-repo code plugins that add tools, prompt context and lifecycle hooks. See [plugins](docs/PLUGINS.md).
- Mongo storage by default, or SQLite without Mongo.

## Prerequisites

Git and Docker Compose 2.24.4 or newer, a Telegram bot token, and independent main-model and embedding-provider credentials. Docker builds the runtime dependencies.

Use Docker Engine on Linux, OrbStack on macOS, or Docker Desktop with WSL2 on Windows. Follow the [platform storage setup](docs/DETAILS.md#setup) before starting; on WSL, keep the checkout in the Linux filesystem.

## Quick start

```sh
git clone https://github.com/koboshcom/kamakura.git
cd kamakura
cp .env.example .env
# Add credentials and owner IDs; prepare storage using the setup guide.
docker compose --profile build build sandbox-image egress-image
docker compose config --quiet
docker compose up -d --build
```

[Forgejo mirror](https://git.operator.dev/operator/Mochi).

## Configuration

Channel access in `.env`: tokens for enabled channels and their owner IDs or allowlists.
Main model in `.env`: model, base URL and API key.
Embeddings in `.env`: independent model, base URL and API key.
Storage and timezone in `.env`: `STORAGE` and `DEFAULT_TIMEZONE`.

For optional tuning, copy the root `.env.advanced.example` to `.env.advanced`. Tuning has sensible defaults; optional features may require their own credentials. See [CONFIGURATION.md](docs/CONFIGURATION.md) for all settings and precedence.

Mongo is the default. For SQLite, set `STORAGE=sqlite` in `.env`, then run

```sh
docker compose -f compose.yaml -f compose.sqlite.yaml up -d --build
```

This runs without Mongo. SQLite starts empty; existing data is not migrated.

## Updates

Server updates for standard Linux Compose installs use `./update.sh`. Update the stopped CLI connector with `kamakura-cli update`. Auto-updates stay off.

Wait for the chosen commit's CI to publish its GHCR image and CLI release before updating; a pushed commit alone does not mean either artifact is available. See [update and rollback details](docs/UPDATES.md).

## Documentation

- [Setup, storage, boxes and security](docs/DETAILS.md)
- [Configuration reference](docs/CONFIGURATION.md)
- [Discord owner DMs](docs/DISCORD.md)
- [Images](docs/VISION.md) and [media settings](docs/MEDIA-SETTINGS.md)
- [Computer-use CLI](cli/README.md)
- [Plugins](docs/PLUGINS.md)
- [Commands](docs/COMMANDS.md)

Optional Bing and Mojeek search works with every LLM provider. See [search setup](docs/web-search.md).

### Debug browser chat

Enabled only with DEBUG_WEBCHAT=1. For an isolated test instance use separate DATA_DIR and MONGODB_DATABASE, with Mongo/embedding and OPENAI_API_KEY configured as usual. DEBUG_WEBCHAT_OWNER_ID must be a numeric owner ID; include it in SANDBOX_ALLOWED_USERS for sandbox tools. Web history has its own web:<owner> scope, separate from Telegram/WhatsApp. The configured owner's sandbox is shared. Learning, credential intake and reminders are disabled for this debug channel.

Run DEBUG_WEBCHAT=1 DEBUG_WEBCHAT_OWNER_ID=123 DEBUG_WEBCHAT_PORT=47863 npm run dev, then open http://127.0.0.1:47863. TELEGRAM_BOT_TOKEN may be omitted for web-only debugging; if present Telegram still starts, so never reuse a live token in a second instance.

DEBUG_WEBCHAT_HOST defaults to 127.0.0.1. A cloudflared quick tunnel starts automatically when debug chat is enabled (cloudflared must be installed). DEBUG_WEBCHAT_TOKEN is always required and is generated randomly if unset. Startup prints local and public URLs with ?token=; the page reads it, then removes it from the address bar and uses Bearer API authorization. Treat these URLs as owner-access secrets. The tunnel stops with the transport. GET/POST /messages use Bearer authorization when a token is set; POST accepts JSON {"text":"hello"}. Replies poll once per second. HTTP(S) image/file URLs in text become links. The existing messaging pipeline has no binary file sending interface; no upload/binary delivery API is added here. The display retains 500 entries in memory, clearing on restart; canonical pipeline history remains in the configured store. Do not publicly expose this owner-capable endpoint without access controls.
