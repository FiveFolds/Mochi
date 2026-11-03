# Model providers

What Mochi is currently configured to use, and the switches that matter per provider.

## Current: Xiaomi MiMo (hosted)

```
OPENAI_BASE_URL=https://api.xiaomimimo.com/v1
OPENAI_API_STYLE=chat          # MiMo's Responses API mishandles multi-step tool calls
OPENAI_REASONING_EFFORT=none   # chat only; see below
```

| role | model | reasoning |
|---|---|---|
| chat | `mimo-v2.6-flash` | off (`OPENAI_REASONING_EFFORT=none`) |
| quick worker | `mimo-v2.6-flash` | `OPENAI_WORKER_EFFORT` / `WORKER_QUICK_EFFORT=low` |
| deep worker | `mimo-v2.6-pro` | `OPENAI_WORKER_EFFORT=high` |
| summary, learning, review | `mimo-v2.6-flash` | provider default |

All roles use `..._API_STYLE=chat`.

### Why reasoning is off for chat

MiMo thinks before answering by default. That is the single biggest chat cost and latency:

| probe | reasoning on | reasoning off |
|---|---|---|
| tool-call ping | 26.9 s | 9.4 s |
| small logic question | ~7 s / 338 output tokens | 1.9 s / 63 tokens, same answer |

MiMo accepts `reasoning_effort` and values `none` zero out `reasoning_content`. `thinking: {type:
disabled}` and `chat_template_kwargs` also silence the separate reasoning field but the model then
just reasons inside `content`, so `reasoning_effort: none` is the one to use. Mochi sends it from
`OPENAI_REASONING_EFFORT` through `providerOptions.openai.reasoningEffort`.

### Tool choice

`brain.ts` recognises `api.xiaomimimo.com` and asks for `toolChoice: 'auto'` with the guarded
fallback, because MiMo answers in text instead of calling a forced tool. Same workaround as GLM,
DeepSeek-thinking and a local LFM model.

## Budgets

`budgetOptions` refuses a turn when `instructions + tool schemas + max output + 1024` does not fit
the context limit. Current values leave room above that fixed cost:

```
CHAT_CONTEXT_TOKENS=40000
WORKER_CONTEXT_TOKENS=52000
MAX_OUTPUT_TOKENS=1024
WORKER_MAX_OUTPUT_TOKENS=4096
REQUEST_TIMEOUT_MS=240000
```

Measured fixed cost on this build: chat instructions ~6.6k (persona 4.1k, rules 0.9k,
delegation 1.1k, safety/style 0.5k) plus **all** tool schemas — not just `chatTools`' four, but the
work, learning, web, reminder, fact, plugin and worker tools spread in `brain.ts`, which push the
total to roughly **23–24k**. A 24k limit therefore fails every chat turn; 40k leaves real history
room. The worker's fixed cost is ~24k on its own.

`ContextBudgetError` now reports `limit`, `reserve` and `immutable` in its message (log only), so
the next tune is measured rather than guessed.

## Fallbacks

- **Local LFM3** (free, no key): see [LOCAL-MODEL.md](LOCAL-MODEL.md). Doubles as the zero-cost
  fallback; point every `..._BASE_URL` back at `http://host.docker.internal:11435/v1`.
- **Previous provider configs** are saved as `.env.model-bak-<timestamp>` and
  `.env.advanced.model-bak-<timestamp>` before each switch.
