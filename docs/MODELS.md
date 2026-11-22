# Model providers

What Mochi is currently configured to use, and the switches that matter per provider.

## Current: commandcode (DeepSeek chat, GLM workers)

Every text role goes through one commandcode key:

```
OPENAI_BASE_URL=https://api.commandcode.ai/provider/v1
OPENAI_API_STYLE=chat
OPENAI_REASONING_EFFORT=low            # chat turns that are not casual quick replies
CHAT_CASUAL_REASONING_EFFORT=none      # default; casual quick replies
```

| role | model | reasoning |
|---|---|---|
| chat | `deepseek/deepseek-v4.1-flash` | `low`; casual quick replies `none` |
| quick worker | `z-ai/glm-5.3-flash` | `WORKER_QUICK_EFFORT=low` |
| deep worker | `zai-org/GLM-5.3` | `OPENAI_WORKER_EFFORT=high` |
| summary, learning, review, owner profile | `z-ai/glm-5.3-flash` | provider default |
| claim check | `deepseek/deepseek-v4.1-flash` | provider default |

All roles use `..._API_STYLE=chat`. Chat settings live in `.env`; everything else in
`.env.advanced`. Speech-to-text still uses MiMo (`mimo-v2.5-asr` on `api.xiaomimimo.com`) with its
own `OPENAI_TRANSCRIBE_API_KEY`, and web search uses commandcode's `gpt-5.6-luna`.

### Tool choice

`brain.ts` matches `deepseek` in the chat model name. A DeepSeek chat model that reasons answers in
text instead of calling a forced tool, so those turns ask for `toolChoice: 'auto'` with the guarded
fallback. A casual quick reply with `CHAT_CASUAL_REASONING_EFFORT=none` keeps the forced tool.

## Budgets

`budgetOptions` refuses a turn when `instructions + tool schemas + max output + 1024` does not fit
the context limit. DeepSeek and GLM have large windows, so the limits are not the constraint:

```
CHAT_CONTEXT_TOKENS=256000
WORKER_CONTEXT_TOKENS=256000
MAX_OUTPUT_TOKENS=2048
WORKER_MAX_OUTPUT_TOKENS=16384
REQUEST_TIMEOUT_MS=120000
```

Measured fixed cost on this build: chat instructions ~6.6k (persona 4.1k, rules 0.9k,
delegation 1.1k, safety/style 0.5k) plus **all** tool schemas — not just `chatTools`' four, but the
work, learning, web, reminder, fact, plugin and worker tools spread in `brain.ts`, which push the
total to roughly **23–24k**. Any chat limit at or below ~24k fails every turn; 40k is the floor
that leaves real history room. The worker's fixed cost is ~24k on its own.

`ContextBudgetError` reports `limit`, `reserve` and `immutable` in its message (log only), so the
next tune is measured rather than guessed.

## Previous: Xiaomi MiMo (hosted)

Used briefly in November 2026. To return to it, point the base URLs at
`https://api.xiaomimimo.com/v1` with `mimo-v2.6-flash` (chat, quick worker, summary, learning,
review) and `mimo-v2.6-pro` (deep worker), all `..._API_STYLE=chat` — MiMo's Responses API
mishandles multi-step tool calls. Use the 40k/52k context, 1024/4096 output and 240 s timeout
budgets above the floor.

### Reasoning off for chat

MiMo thinks before answering by default. That is the single biggest chat cost and latency:

| probe | reasoning on | reasoning off |
|---|---|---|
| tool-call ping | 26.9 s | 9.4 s |
| small logic question | ~7 s / 338 output tokens | 1.9 s / 63 tokens, same answer |

MiMo accepts `reasoning_effort` and values `none` zero out `reasoning_content`. `thinking: {type:
disabled}` and `chat_template_kwargs` also silence the separate reasoning field but the model then
just reasons inside `content`, so `OPENAI_REASONING_EFFORT=none` is the one to use. Mochi sends it
through `providerOptions.openai.reasoningEffort`.

`brain.ts` recognises `api.xiaomimimo.com` and always asks for `toolChoice: 'auto'` with the
guarded fallback. Same workaround as GLM, DeepSeek and a local LFM model.

## Fallbacks

- **Local LFM3** (free, no key): see [LOCAL-MODEL.md](LOCAL-MODEL.md). Doubles as the zero-cost
  fallback; point every `..._BASE_URL` back at `http://host.docker.internal:11435/v1`.
- **Previous provider configs** are saved as `.env.model-bak-<timestamp>` and
  `.env.advanced.model-bak-<timestamp>` before each switch. Restore **both** files: chat's model,
  URL and key are in `.env`, so restoring only `.env.advanced` leaves chat on the old provider.
- After editing either file, `docker compose up -d core` recreates the container with the new env.
