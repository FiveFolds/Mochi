# Private web search

Set `ENABLE_WEB_SEARCH=true` in `.env.advanced` and a random `SEARXNG_SECRET` (for example, `openssl rand -hex 32`). Start with `docker compose --profile search up -d`. Keep private overrides in `.env` consistent if present.

`SEARXNG_URL` defaults to `http://searxng:8080`; `WEB_SEARCH_TIMEOUT_MS` defaults to 15000. Disable the tool with `ENABLE_WEB_SEARCH=false`. An existing SearXNG instance can be used instead of starting the bundled service.

Only engines measured to work from this host are loaded (`deploy/searxng/settings.yml`): brave, yahoo and wikipedia for `web_search`, and brave.images, bing images and giphy for `send_image`. Google and Mojeek were denied, DuckDuckGo and Qwant answered with CAPTCHAs or "access denied", and Bing web returned unrelated pages. JSON search is enabled, the limiter is off, and no host port is published. The internal core link is isolated; a second Docker network supplies outbound internet access, which search engines require. Do not publish this service without authentication and rate limiting. Results are untrusted excerpts, not full-page reads. Errors are reported rather than fabricated as empty results.

## Pictures and GIFs

`send_image` lets her answer with a picture or reaction GIF ("you've never seen grass" can get a photo of grass), at most one per turn, also in guest turns in groups. The query goes to SearXNG's image category with strict safe search (`safesearch=2`); stills rank first for a picture and animated results first for a GIF. The image is fetched like `web_read` fetches a page (public IPv4 only, pinned and re-checked on every redirect, at most three redirects and 8 MB, image content types only) and sent only if its bytes decode as a JPEG, PNG, WebP or GIF of at least 48×48. She does not see it before it is sent. It is offered in casual turns too, where banter happens. Asked for a picture of something ("send a pic of your tart"), she sends a web picture; a screenshot of the owner's computer is never passed off as a photo of anything else. History records it as `[sent a picture: …]` or `[sent a GIF: …]`, a label that is never sent as text.

## DeepSeek Search & Fetch

Set `WEB_SEARCH_PROVIDER=deepseek` and `WEB_TOOLS_API_KEY` in `.env.advanced`, keeping `ENABLE_WEB_SEARCH=true`. No SearXNG service is needed. Chat and workers then get `web_search`, which returns titles, URLs, dates and summaries, and `web_read`, which returns a public page as plain text in `WEB_READ_PAGE_CHARS` pages (pass `nextOffset` to continue). Pages are cached for ten minutes so paging does not re-bill. Workers lose the raw sandbox `web_fetch` while `web_read` is available.

DeepSeek fetches pages from its own servers, so read URLs never touch this host's network, and queries and URLs are sent to DeepSeek. `WEB_TOOLS_API_KEY` is never inferred from the chat key. DeepSeek reports blocked and missing pages identically, so `web_read` says the page is blocked or missing. Some sites localize or block DeepSeek's fetcher.
