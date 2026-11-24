# AGENTS.md

Instructions for coding agents working in this repository (**Kamakura**).

## Project Overview

Kamakura is a self-hosted AI assistant ("AI cat") for Telegram, with optional WhatsApp and Discord owner DMs, optional Discord DM voice, private Linux sandboxes, and an optional paired computer-use CLI (`kamakura-cli`).

## Repository Layout

- `src/` — Main Node.js + TypeScript (ESM) application:
  - `src/index.ts` — Process entrypoint, storage recovery, transport registration, and reply batching.
  - `src/brain.ts` — Core turn reasoning, tool execution, reminders, and facts.
  - `src/worker.ts` — Background job execution, followups, and supervision.
  - `src/transports/` — Channel adapters (`telegram.ts`, `whatsapp.ts`, `discord.ts`, `discord-self.ts`).
  - `src/plugins/` — In-repo plugin runtime, types, and built-in plugins (`anime/`, `example/`, `services/`).
  - `src/sqlite.ts`, `src/storage*.ts`, `src/history*.ts` — SQLite persistence (`better-sqlite3` under `DATA_DIR/storage-sqlite`).
  - `src/sandbox*.ts`, `src/egress.ts` — Docker sandbox and egress-guard integration.
- `test/` — Automated test suite (`*.test.ts`) using Node's built-in `node:test` runner and `test/bootstrap.ts`. `test/eval/` holds agent behavior evals.
- `cli/` — Go module (`git.yuk1n0w.dev/yuk1n0w/Mochi/cli`) implementing `kamakura-cli`, the paired computer-use connector.
- `voice/` — Python Discord voice/text sidecar (`discord_sidecar.py`, `protocol.py`, `audio_only.py`, `test_*.py`).
- `deploy/` — Sandbox/egress Dockerfiles, provisioning/migration scripts, and `live-*.mjs` live verification scripts.
- `docs/` — Operator and architecture documentation (`CONFIGURATION.md`, `DETAILS.md`, `PLUGINS.md`, `COMMANDS.md`, `UPDATES.md`, etc.).

## Commands

### TypeScript / Node.js (`>= 24.0.0`)

- Type-check only: `npm run check` (`tsc --noEmit`)
- Build to `dist/`: `npm run build` (`tsc`)
- Run full test suite: `npm test` (`node --import tsx --import ./test/bootstrap.ts --test test/*.test.ts`)
- Run a single test file:
  `node --import tsx --import ./test/bootstrap.ts --test test/<name>.test.ts`
- Run agent behavior eval: `npm run eval:agent`

### Go CLI (`cli/`)

- Run Go tests from `cli/`: `go test ./...`
- Build CLI from `cli/`: `go build ./...`

### Docker Compose

- Validate Compose config: `docker compose config --quiet`
- Build sandbox/egress images: `docker compose --profile build build sandbox-image egress-image`

## Code & Testing Conventions

- **ESM + `NodeNext` imports:** `package.json` sets `"type": "module"`, and `tsconfig.json` uses `"module": "NodeNext"` and `"moduleResolution": "NodeNext"`. Always use `.js` extensions on relative TypeScript imports (e.g., `import { config } from './config.js';`).
- **Strict TypeScript:** `tsconfig.json` enables `"strict": true` and `"noUncheckedIndexedAccess": true`. Handle potentially `undefined` indexed/array lookups explicitly.
- **Offline test bootstrap:** `test/bootstrap.ts` sets `DOTENV_CONFIG_PATH` to a nonexistent path, configures synthetic provider env vars, starts an in-process embedding fixture, and isolates `DATA_DIR` in a temporary directory. Never depend on real `.env` files or external network calls in `test/*.test.ts`.
- **SQLite is canonical:** Storage lives in SQLite under `DATA_DIR/storage-sqlite` (MongoDB support has been removed).
- **Credentials & safety:** Never commit `.env`, `.env.advanced`, `persona.local.md`, or real tokens/keys. Respect existing credential redaction (`src/credentials.ts`), action safety (`src/action-safety.ts`), and sandbox/egress boundaries.
- **Documentation:** Keep changes aligned with `docs/` when modifying configuration keys (`.env.example`, `.env.advanced.example`, `docs/CONFIGURATION.md`), commands (`docs/COMMANDS.md`), or plugin APIs (`docs/PLUGINS.md`).
