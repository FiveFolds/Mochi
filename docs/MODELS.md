# Model Providers

Mochi works with OpenAI and OpenAI-compatible providers (hosted APIs, aggregators, or local servers). Primary chat settings live in `.env`; per-role overrides live in `.env.advanced`.

## Roles

| Role | Purpose | Where configured |
|---|---|---|
| `chat` | Main conversation and tool coordination | `.env` (`OPENAI_API_KEY`, `OPENAI_BASE_URL`, `OPENAI_MODEL`) |
| `worker-quick` | Fast background tasks and simple tool runs | `.env.advanced` (`OPENAI_WORKER_QUICK_MODEL`, `WORKER_QUICK_EFFORT`) |
| `worker` | Deep background tasks, debugging, and multi-step work | `.env.advanced` (`OPENAI_WORKER_MODEL`, `OPENAI_WORKER_EFFORT`) |
| `summary` / `learning` / `review` / `profile` / `claim_check` | Compaction, memory extraction, reply review, and checks | `.env.advanced` (inherits primary provider if unset) |
| Speech-to-text / web search | Voice note transcription and web search | `.env` / `.env.advanced` (`OPENAI_TRANSCRIBE_*`, `OPENAI_WEB_*`) |

For a single-provider setup, set `OPENAI_API_KEY`, `OPENAI_BASE_URL`, and `OPENAI_MODEL` in `.env` and leave role overrides unset or pointed at your preferred fast/capable models.

## API Style & Reasoning

- **`OPENAI_API_STYLE`**: `responses` (OpenAI Responses API) or `chat` (Chat Completions API). Most OpenAI-compatible third-party endpoints and local servers work best with `chat`.
- **`OPENAI_REASONING_EFFORT`**: Controls reasoning effort (`none`, `minimal`, `low`, `medium`, `high`). For reasoning-capable models used in chat, `none` or `low` keeps replies fast and avoids excessive latency.
- **`CHAT_CASUAL_REASONING_EFFORT`**: Separate reasoning effort used for casual quick replies (defaults to `none`).

## Tool Choice & Compatibility

Some OpenAI-compatible models and providers do not support forced tool choice (`toolChoice: { type: 'tool', ... }`) or `verbosity` parameters. Mochi handles this automatically in `src/model-provider.ts` and `src/brain.ts` by falling back to `toolChoice: 'auto'` with guarded retries when needed.

## Context & Output Budgets

Mochi checks that `instructions + tool schemas + max output + 1024` fits inside the configured context window before each call:

```env
CHAT_CONTEXT_TOKENS=256000
WORKER_CONTEXT_TOKENS=256000
MAX_OUTPUT_TOKENS=2048
WORKER_MAX_OUTPUT_TOKENS=16384
REQUEST_TIMEOUT_MS=120000
```

- **Fixed prompt overhead:** System instructions plus all active tool schemas take roughly **23k–24k tokens** in chat and worker turns. Keep `CHAT_CONTEXT_TOKENS` and `WORKER_CONTEXT_TOKENS` well above that floor (40k+ minimum, 128k–256k recommended when supported).
- **`ContextBudgetError`:** If a limit is too small, logs report `limit`, `reserve`, and `immutable` token counts so you can adjust the budget.

## Local Models & Applying Changes

- **Local / self-hosted models:** See [LOCAL-MODEL.md](LOCAL-MODEL.md) for running an OpenAI-compatible local server (e.g. `http://host.docker.internal:11435/v1`).
- **Applying `.env` / `.env.advanced` edits:** Recreate the container with `docker compose up -d core`.
