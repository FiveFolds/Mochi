# Private web search

Set `ENABLE_WEB_SEARCH=true` in `.env.advanced` and a random `SEARXNG_SECRET` (for example, `openssl rand -hex 32`). Start with `docker compose --profile search up -d`. Keep private overrides in `.env` consistent if present.

`SEARXNG_URL` defaults to `http://searxng:8080`; `WEB_SEARCH_TIMEOUT_MS` defaults to 15000. Disable the tool with `ENABLE_WEB_SEARCH=false`. An existing SearXNG instance can be used instead of starting the bundled service.

Only Bing and Mojeek are loaded; both returned real results from beta. JSON search is enabled, the limiter is off, and no host port is published. The internal core link is isolated; a second Docker network supplies outbound internet access, which search engines require. Do not publish this service without authentication and rate limiting. Results are untrusted excerpts, not full-page reads. Errors are reported rather than fabricated as empty results.

## DeepSeek Search & Fetch

Set `WEB_SEARCH_PROVIDER=deepseek` and `WEB_TOOLS_API_KEY` in `.env.advanced`, keeping `ENABLE_WEB_SEARCH=true`. No SearXNG service is needed. Chat and workers then get `web_search`, which returns titles, URLs, dates and summaries, and `web_read`, which returns a public page as plain text in `WEB_READ_PAGE_CHARS` pages (pass `nextOffset` to continue). Pages are cached for ten minutes so paging does not re-bill. Workers lose the raw sandbox `web_fetch` while `web_read` is available.

DeepSeek fetches pages from its own servers, so read URLs never touch this host's network, and queries and URLs are sent to DeepSeek. `WEB_TOOLS_API_KEY` is never inferred from the chat key. DeepSeek reports blocked and missing pages identically, so `web_read` says the page is blocked or missing. Some sites localize or block DeepSeek's fetcher.
