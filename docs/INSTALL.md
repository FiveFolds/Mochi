# Installing Mochi

Use the [guided installer](../install.sh) for a fresh checkout. It requires Bash, Git, OpenSSL, and a running local Docker daemon with Linux containers and Compose 2.24.4 or newer. Use Linux, OrbStack on macOS, or a WSL2 Linux shell with Docker Desktop integration. Keep WSL checkouts in the Linux filesystem.

## Windows PowerShell

Use Windows PowerShell 5.1 or PowerShell 7. If WSL is missing, run `wsl.exe --install` from an administrator PowerShell, restart if prompted, then open your Linux distribution to create a user. Run `wsl.exe --list --verbose` to check the distribution name and version. In Docker Desktop, select Linux containers and enable WSL integration for that distribution. Git and OpenSSL must be installed **inside Linux**.

From a regular PowerShell window, download and inspect both scripts in a fresh folder. The [Windows launcher](../install.ps1) runs the adjacent [Bash installer](../install.sh) when present. The one-liner in the README downloads that installer to a temporary file and removes it afterward.

```powershell
$base = 'https://git.yuk1n0w.dev/yuk1n0w/Mochi/raw/branch/main'
Invoke-WebRequest -UseBasicParsing "$base/install.ps1" -OutFile install.ps1
Invoke-WebRequest -UseBasicParsing "$base/install.sh" -OutFile install.sh
Get-Content .\install.ps1, .\install.sh
powershell -ExecutionPolicy Bypass -File .\install.ps1 -Distribution Ubuntu
```

Replace `Ubuntu` with your distribution name or omit `-Distribution` to use the default. Add `-Telegram` for a private Telegram chat, `-NoStart` to prepare files only, or `-NonInteractive` to use the [environment variables below](#configuration). Use `-Dir '/home/me/Mochi test'` for a custom Linux directory. The default is `~/Mochi` in WSL.

After startup, open [Mochi](http://127.0.0.1:47863/) in your Windows browser. Open your Linux distribution to read `DEBUG_WEBCHAT_TOKEN` in `~/Mochi/.env` and run the Compose commands below. Keep this file private.

To try the installer before publication, run the following from the root of a local Mochi checkout in a fresh PowerShell session. Git clones the committed `main` branch into WSL. Uncommitted changes stay in the Windows checkout.

```powershell
$env:MOCHI_REPO = $PWD.Path
.\install.ps1 -NoStart
```

## Linux, macOS and WSL shells

Download and inspect the installer from the same repository you trust to build the service. The core container mounts the Docker socket, which grants host-level access.

```sh
curl -fsSL https://git.yuk1n0w.dev/yuk1n0w/Mochi/raw/branch/main/install.sh -o install.sh
less install.sh
bash install.sh --help
bash install.sh --dir "$HOME/Mochi"
```

From an existing local clone, you can test the installer before publication. The new checkout uses the committed local `main` branch and records the local repository as its Git remote.

```sh
MOCHI_REPO="$PWD" bash install.sh --dir "$HOME/Mochi-test" --no-start
```

## Configuration

The installer reads interactive answers from the terminal, even when invoked through a pipe, and re-prompts on invalid values. Key and token prompts hide input. Enter full base URLs including `http://` or `https://` (for example, `http://127.0.0.1:1234/v1` for a local server; use a placeholder key such as `local` if your server does not require authentication). `EMBEDDING_BASE_URL` defaults to `OPENAI_BASE_URL`. Choose a chat model ID supported by your provider. The chat protocol defaults to `responses` and also accepts `chat` or `anthropic`. The embedding model and output dimension must match your embedding provider. Both URLs must be reachable from inside the core container.

Web access uses a randomly generated token, with the tunnel disabled and the host port bound to loopback. The default web owner ID is `1`. If you plan to connect Telegram later, enter your numeric Telegram user ID now to keep the same identity. Pass `--telegram` during installation to connect the bot immediately.

For automation, supply the following environment variables through a secret manager and run `bash install.sh --non-interactive`. Avoid placing keys in command arguments or shell history.

| Variable | Default |
| --- | --- |
| `OPENAI_MODEL`, `OPENAI_API_KEY`, `EMBEDDING_API_KEY` | Required |
| `OPENAI_BASE_URL`, `EMBEDDING_BASE_URL` | `https://api.openai.com/v1` |
| `OPENAI_API_STYLE` | `responses` |
| `EMBEDDING_MODEL` | `text-embedding-3-small` |
| `EMBEDDING_DIMENSIONS` | `1536` |
| `DEBUG_WEBCHAT_OWNER_ID` | `1` for web only, required with `--telegram` |
| `TELEGRAM_BOT_TOKEN` | Required with `--telegram` |

Use `--no-start` to create the checkout and private `.env` without invoking Docker. Check the host socket group and storage ownership before starting on another machine. For Builder or advanced deployments, use the [manual configuration guide](CONFIGURATION.md).

## Start, stop and recover

From the installation directory, run these commands to validate the configuration, start the service and inspect its status.

```sh
docker compose config --quiet
docker compose up -d --build --wait
docker compose ps
```

Open [Mochi](http://127.0.0.1:47863/) and sign in with the value of `DEBUG_WEBCHAT_TOKEN` in `.env`. A healthy container confirms startup. Send a chat message to verify your provider credentials. If startup fails, inspect `docker compose logs --tail 80 core` privately, correct `.env`, and repeat the start command. Logs can contain a sign-in URL.

Use `docker compose down` to stop the stack. Data remains under `data/`. The installer refuses existing paths and checks for existing Compose containers before starting. If Docker reports `permission denied` on `/var/run/docker.sock` right after adding your user to the `docker` group, run `newgrp docker` (or open a new shell) and retry. Use the [update guide](UPDATES.md) for an existing installation.
