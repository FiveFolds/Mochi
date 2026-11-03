# Local LFM3 model

> **Currently inactive.** Mochi runs on the hosted MiMo API
> (`https://api.xiaomimimo.com/v1`, `mimo-v2.6-flash` for chat/quick/summary/review and
> `mimo-v2.6-pro` for the deep worker, all with `..._API_STYLE=chat`). The launchd job below is
> stopped; `launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/ai.mochi.lfm3.plist` brings the
> local model back as a zero-cost fallback, and the env keys in "How Mochi uses it" must be pointed
> back at it.

Running Mochi on a local Liquid LFM3 model costs nothing per token. This was the setup in use while
no paid provider was configured.

## What runs

`llama-server` (Homebrew `llama.cpp` 0.8.0+) serves **LFM3-1.7B Q8_0** as an OpenAI-compatible
endpoint on `127.0.0.1:11435`, managed by a launchd agent so it starts at login and restarts on exit:

- Job: `ai.mochi.lfm3` — versioned at `deploy/lfm3-server.plist`, installed at
  `~/Library/LaunchAgents/ai.mochi.lfm3.plist`
- Weights: the Ollama blob `sha256-8f6b2418…` (pulled with `ollama pull hf.co/LiquidAI/LFM3-1.7B-GGUF:Q8_0`;
  Ollama itself cannot run LFM3 yet, but the blob is a plain GGUF llama.cpp can load)
- Flags: `-ngl 999` (full Metal offload), `-fa on`, `-np 1` (one request at a time), `-c 65536`
  with `-ctk q8_0 -ctv q8_0` (quantized KV cache keeps the bigger window cheap), `--jinja`,
  `--chat-template-kwargs '{"enable_thinking": false}'` (thinking off is the biggest latency win:
  30–90 s replies become 3–12 s)
- Log: `~/Library/Logs/mochi-lfm3.log`

## Context budgets must exceed the fixed prompt

`budgetOptions` refuses a turn when `instructions + tool schemas + max output + 1024` does not fit
the configured context limit. On this deployment that fixed cost is roughly **24k tokens for a
worker** (26 tool schemas alone are ~9.3k) and ~16k for chat, so:

- `CHAT_CONTEXT_TOKENS=40000`
- `WORKER_CONTEXT_TOKENS=52000`
- `REQUEST_TIMEOUT_MS=240000` (a cold 25k-token prefill alone takes ~65 s on this Mac)

Setting either budget below its fixed cost fails every turn with `ContextBudgetError` — the bot
answers "something broke on my end". Raise the server's `-c` before raising the budgets.

## Check, stop, restart

```sh
launchctl print gui/$(id -u)/ai.mochi.lfm3 | grep -E 'state|pid'
curl -s http://127.0.0.1:11435/v1/models
launchctl kickstart -k gui/$(id -u)/ai.mochi.lfm3      # restart
launchctl bootout gui/$(id -u)/ai.mochi.lfm3           # stop
```

## How Mochi uses it

Every model role points at the same endpoint with `..._API_STYLE=chat` and a throwaway key:

```
OPENAI_BASE_URL=http://host.docker.internal:11435/v1
OPENAI_MODEL=lfm3
OPENAI_API_KEY=local
```

and the same trio for `OPENAI_WORKER_*`, `OPENAI_SUMMARY_*`, `OPENAI_LEARNING_*`, `OPENAI_REVIEW_*`,
plus `WORKER_QUICK_MODEL=lfm3`.

## Restoring a paid provider

Backups were taken before switching: `.env.model-bak-<timestamp>` and
`.env.advanced.model-bak-<timestamp>`. Copy them back over `.env` / `.env.advanced` and recreate:

```sh
cp .env.model-bak-<ts> .env && cp .env.advanced.model-bak-<ts> .env.advanced
env -u COMPOSE_FILE -u OPENAI_MODEL -u DEFAULT_TIMEZONE docker compose up -d core
```

## Limits

- 1.7B quality: fine for conversation and simple tasks, weaker than a frontier model at long
  multi-step work and at exact CLI contracts.
- One slot: concurrent requests queue (chat, summaries and claim checks serialize).
- 32k context: enough for Mochi's prompts, but long histories compact sooner than with a 256k model.
- Chat, summary, review and learning all share this one model, so a busy turn is slower than a paid tier.
