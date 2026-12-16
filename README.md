# Kamakura

A self-hosted AI cat for Telegram, with optional WhatsApp and Discord owner DMs.

## Features

- Conversation history, facts and reminders.
- WhatsApp groups and Discord group DMs/channels on the owner's `/join`: everyone can chat with her, only the owner gets work done. See [WhatsApp](deploy/WHATSAPP-INTEGRATION.md#groups) and [Discord](voice/DISCORD-DMS.md).
- Replies with a picture or reaction GIF from the web now and then. See [search setup](docs/web-search.md#pictures-and-gifs).
- Owner commands: `/new`, `/resume` and `/memories`. See [commands](docs/COMMANDS.md).
- Images, voice notes and bounded video inspection with separately configured providers.
- Optional Discord DM voice with GPT Live or xAI Grok Voice 3.0, configured separately. See [voice setup](docs/DISCORD-VOICE.md).
- Private Linux boxes and an optional paired computer-use CLI.
- Optional in-repo code plugins that add tools, prompt context and lifecycle hooks. See [plugins](docs/PLUGINS.md).
- SQLite storage under `DATA_DIR`, with no database service to run.

## Prerequisites

Git, Docker Compose 2.24.4 or newer, and credentials for both chat and embeddings. Docker builds the runtime dependencies. The guided installer also uses Bash, curl and OpenSSL. Telegram is optional.

Use Docker Engine on Linux, OrbStack on macOS, or Docker Desktop with WSL2 on Windows. Follow the [platform storage setup](docs/DETAILS.md#setup) before starting; on WSL, keep the checkout in the Linux filesystem.

## Quick start

### Guided install

Run this on the machine that will host Mochi. The [installer](install.sh) clones the `main` branch into a new `~/Mochi` directory, prompts for provider settings, and starts the dashboard. Review the script before running it. The core service mounts the Docker socket and has host-level privileges.

**Windows PowerShell 5.1 or PowerShell 7** with [WSL2 and Docker Desktop integration](docs/INSTALL.md#windows-powershell)

```powershell
irm https://git.yuk1n0w.dev/yuk1n0w/Mochi/raw/branch/main/install.ps1 | iex
```

The [PowerShell installer](install.ps1) uses your default WSL2 distribution. Mochi and its data stay in your Linux home directory.

**Linux, macOS or a WSL2 shell**

```sh
curl -fsSL https://git.yuk1n0w.dev/yuk1n0w/Mochi/raw/branch/main/install.sh | bash
```

For Telegram too, use [`-Telegram` in PowerShell](docs/INSTALL.md#windows-powershell) or append `-s -- --telegram` after `bash`. Enter your numeric Telegram user ID and bot token when prompted. Only your private chat is allowlisted.

After the health check passes, open [the local dashboard](http://127.0.0.1:47863/) and sign in with `DEBUG_WEBCHAT_TOKEN` from `~/Mochi/.env`. Keep that file and the core logs private. For a remote host, forward the port with `ssh -L 47863:127.0.0.1:47863 user@host`.

The installer leaves owner sandboxes disabled. Follow the [storage and sandbox instructions](docs/DETAILS.md#setup) before enabling them. See [installer options and troubleshooting](docs/INSTALL.md) for other providers, unattended installs and recovery.

### Manual install

```sh
git clone https://git.yuk1n0w.dev/yuk1n0w/Mochi.git
cd Mochi
cp .env.example .env
# Add credentials and owner IDs; prepare storage using the setup guide.
docker compose --profile build build sandbox-image egress-image
docker compose config --quiet
docker compose up -d --build
```

### First run: file ownership

```sh
mkdir -p data sandboxes
sudo chown -R 1000:1000 data sandboxes
```

The `core` container runs as `node` (UID/GID `1000`). If your host user differs, set `KAMAKURA_UID` and `KAMAKURA_GID` in `.env` and rechown `data` and `sandboxes` to match.

Canonical repository: <https://git.yuk1n0w.dev/yuk1n0w/Mochi> (GitHub mirror: <https://github.com/FiveFolds/Mochi>).

## Configuration

Channel access in `.env`: tokens for enabled channels and their owner IDs or allowlists.
Main model in `.env`: model, base URL and API key.
Embeddings in `.env`: independent model, base URL and API key.
Timezone in `.env`: `DEFAULT_TIMEZONE`.

For optional tuning, copy the root `.env.advanced.example` to `.env.advanced`. Tuning has sensible defaults; optional features may require their own credentials. See [CONFIGURATION.md](docs/CONFIGURATION.md) for all settings and precedence.

Storage is SQLite in `DATA_DIR/storage-sqlite`; there is nothing to choose or run. MongoDB support was removed: an install still on Mongo starts empty, and the updater refuses to update one in place.

## Updates

Server updates for standard Linux Compose installs use `./update.sh`. Update the stopped CLI connector with `kamakura-cli update`. Auto-updates stay off.

Releases are cut from a tagged commit; a pushed commit alone is not a release. See [update and rollback details](docs/UPDATES.md).

## Web UI (optional)

The browser dashboard is the opt-in debug web transport (`DEBUG_WEBCHAT=1` / `DebugWebTransport`). The default Compose stack does not publish it. To enable it with the opt-in overlay [`compose.webui.yaml`](compose.webui.yaml), set `DEBUG_WEBCHAT_OWNER_ID` to your numeric owner ID in `.env`, generate a token, and start the stack:

```sh
printf 'DEBUG_WEBCHAT_TOKEN=%s\n' "$(openssl rand -hex 32)" >> .env
docker compose -f compose.yaml -f compose.webui.yaml up -d --build
```

Then open `http://127.0.0.1:47863/?token=<token>`. The dashboard port is published on loopback (`127.0.0.1`) only; put a TLS reverse proxy in front of it if it must be reached from another machine. `DEBUG_WEBCHAT_TOKEN` is a bearer secret and must not be committed. See [Web UI](docs/WEB-UI.md) for pages, authentication, keyboard shortcuts, and API details.

## Documentation

- [Setup, storage, boxes and security](docs/DETAILS.md)
- [Configuration reference](docs/CONFIGURATION.md)
- [Model providers](docs/MODELS.md)
- [Plugins](docs/PLUGINS.md)
- [Discord owner DMs](docs/DISCORD.md)
- [Discord DM voice](docs/DISCORD-VOICE.md)
- [Storage recovery and reminders](docs/STORAGE-RECOVERY.md)
- [Images](docs/VISION.md) and [media settings](docs/MEDIA-SETTINGS.md)
- [Computer-use CLI](cli/README.md)
- [Web UI](docs/WEB-UI.md)
- [Commands](docs/COMMANDS.md)

Optional private SearXNG search (web and images) works with every LLM provider. See [search setup](docs/web-search.md).

## Security

The Docker Compose deployment publishes the web surfaces on loopback (`127.0.0.1`) by default, and the dashboard is not published at all unless you pass `-f compose.webui.yaml`. Place a TLS-terminating reverse proxy in front of them if accessed over a network, and keep `DEBUG_WEBCHAT_TUNNEL=0` unless you intentionally need a public tunnel. When running outside Compose, set `LOCAL_DEVICES_HOST`, `NOVNC_HOST` and `DEBUG_WEBCHAT_HOST` to `127.0.0.1` explicitly, because those listeners otherwise bind all interfaces.

Do not report security vulnerabilities in public issues. Use the private "Report a security issue" / advisory feature on <https://git.yuk1n0w.dev/yuk1n0w/Mochi> — see [SECURITY.md](SECURITY.md) for scope and details.

## Contributing

Contributions are welcome. See [CONTRIBUTING.md](CONTRIBUTING.md) for development setup and PR expectations, and [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md) for community standards.

## License

GNU Affero General Public License v3.0 or later. See [LICENSE](LICENSE).

Copyright (C) 2026 FiveFolds.
