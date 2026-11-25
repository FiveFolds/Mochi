# Local Models

Mochi can run against any local OpenAI-compatible server (such as `llama-server` from `llama.cpp`, Ollama, vLLM, or LM Studio) instead of a hosted API.

## Running a Local Server

An OpenAI-compatible server listening on port `11435` (for example `llama-server` serving a quantized GGUF model):

- **Context window:** Set the server context size to at least `65536` (e.g. `-c 65536` with `-ctk q8_0 -ctv q8_0` for quantized KV cache) so Mochi's prompt and tool schemas fit with room for history.
- **Tool calling & latency:** Enable Jinja templates (`--jinja`) for tool calling, and disable thinking/reasoning on small local models when supported (e.g. `--chat-template-kwargs '{"enable_thinking": false}'`) to keep chat latency low.
- **macOS `launchd` example:** See `deploy/lfm3-server.plist` for an example `launchd` service definition.

## Context Budgets

Mochi checks that `instructions + tool schemas + max output + 1024` fits inside the configured context limit before each turn. Because system instructions plus active tool schemas take roughly **16k tokens for chat** and **~24k tokens for workers**, set budgets above that floor:

```env
CHAT_CONTEXT_TOKENS=40000
WORKER_CONTEXT_TOKENS=52000
REQUEST_TIMEOUT_MS=240000
```

Setting either budget below its fixed cost causes `ContextBudgetError`. Raise the local server's context window before raising these limits.

## Configuring Mochi

Point `.env` (for `chat`) and `.env.advanced` (for `worker`, `worker-quick`, `summary`, `learning`, `review`, etc.) at your local endpoint using Chat Completions style (`chat`) and a placeholder API key:

```env
OPENAI_BASE_URL=http://host.docker.internal:11435/v1
OPENAI_API_STYLE=chat
OPENAI_MODEL=your-local-model
OPENAI_API_KEY=local
```

Then recreate the container:

```sh
docker compose up -d core
```

## Limits of Small Local Models

- **Quality:** Small models (1B–7B) handle casual chat and simple tasks, but are less reliable than frontier models on long multi-step worker tasks or strict tool schemas.
- **Concurrency:** Single-slot servers (`-np 1`) serialize concurrent chat, summary, review, and worker requests, which increases wait times during busy turns.
