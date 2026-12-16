# Configuration
Copy `.env.example` to `.env`. Configure the main and embedding providers independently, plus at least one channel and its exact owner allowlist. Blank credentials are placeholders, not working API keys. History embeddings are required.

The normal file contains providers, channel access, owners, timezone and `STORAGE`. Most installations do not need `.env.advanced`. The optional `.env.advanced.example` documents tuning, paths, limits and separately authenticated optional providers. Learning writes are disabled with an empty learning-owner list; worker, summary and other optional roles need their own triplet when used. No role borrows main credentials.

Direct Node startup reads both files. Existing process environment wins, then `.env`, then optional `.env.advanced`. Put each key in one file. Keep both credential files private.

Docker Compose 2.24.4 or newer is required. Use standard `docker compose up -d --build`. The optional advanced env_file loads first, then normal .env wins conflicts, including explicit empty strings. Host-side ports, bind addresses, mount paths, resource substitutions and build arguments belong in the normal .env, not the advanced file. Compose interpolation reads normal .env and the shell; it does not read service env_file inputs. Shell values win for interpolated fields. Representative application overrides OPENAI_MODEL and DEFAULT_TIMEZONE are explicitly mapped too, preserving empty strings rather than substituting defaults. Arbitrary env_file-only settings are not automatically overridden by the host shell; put those overrides in normal .env. Direct Node startup retains shell > normal > advanced precedence. No wrapper or custom Compose loader is needed. Linux config and real-container behavior are tested; native macOS and WSL execution is untested.

SQLite is the only store; `STORAGE` needs no setting, and any value other than `sqlite` is refused at startup. MongoDB support was removed. An existing Mongo deployment keeps its data in `data/mongo`, which this version never reads: moving it to SQLite is a manual step.

`DOCKER_SOCKET_PATH` is the sandbox Docker socket inside core. When unset it defaults to Core's Docker socket (`/var/run/docker.sock`); the standard Compose stack sets it to the protected `/var/run/kamakura-sandbox.sock` mount. Set it explicitly only for a non-Compose deployment that provides a separate sandbox socket. `CORE_DOCKER_SOCKET_PATH` (default `/var/run/docker.sock`) is the daemon core uses for container-backed services and host-level checks.

The debug web chat starts only with `DEBUG_WEBCHAT=1`, and its public tunnel is off by default. `DEBUG_WEBCHAT_TUNNEL` is opt-in: only the exact value `1` enables the `trycloudflare.com` tunnel; unset or `0` keeps it off. Prefer the loopback-only `compose.webui.yaml` unless a public tunnel is intended.

SQLite uses `DATA_DIR/storage-sqlite/store.sqlite`, WAL and a native exclusive lifetime lock in `owner.sqlite`. Only one process may own this directory. Private directory mode is 0700 and database files are 0600. A new install starts empty; legacy facts, reminders and old pending history journals are never imported. No automatic migration or fallback. Keep the entire SQLite directory, including WAL, together for backup; stop the core before filesystem copying.

The updater preserves both configuration files, backend data, auth and pairings. Auto-update remains off. Optional file absence is protected too. Unsupported schema, corruption and unsafe paths fail explicitly; no destructive repair.


Habits use the existing learning model to classify actual successful executions against authenticated direct owner requests. No binary or action-pair allowlist is used. Three distinct hourly episodes within 30 days activate a bounded advisory pair. Receipts retain tool name, argument shapes, success, immutable owner/message provenance and artifact input/output relation, never stdout, shell code, secret values or replayable arguments. Legacy habits without these receipts are not imported. A model-inferred action goal is not proof or permission.

The usual model/tool pipeline may continue after a fresh successful X, using current artifact handles and normal safety checks. Failed executions and assistant-planned preparation do not train. List, disable or remove habits; disabled/removed entries remain suppressed. Recurring requests can offer reminders but cannot schedule without approval.

send_file uploads a nonsecret regular owner workspace file to the authenticated current-origin DM, capped at 8 MiB or MAX_MEDIA_BYTES. Telegram and WhatsApp use documents; Discord uses one attachment. Symlinks, nested mounts, recognizable credentials and unsafe paths are denied. Ambiguous deliveries are not retried. Current artifacts are hash/box/turn-bound, expire after two minutes and are consumed once.

The current-owner DM exception is general policy. Other tool adapters can skip ordinary transfer approval only with server-verified exact owner-used destination metadata and actual prior successful receipts. Danger always requires fresh same-DM approval. Generic shell has no verified semantic destination resolver; the model must request confirmation when it cannot establish an existing owner target. There is no Taildrop-specific recognition, binary parser, peer discovery, installation or enrollment. Existing short risk guards remain best-effort, not a universal shell or uploaded-code safety boundary.


Typed memory separates explicit semantic preferences, verified episodic execution receipts and short procedural how-to notes. Only current authenticated owner teaching and successful requested tool receipts enter the new notes store; old lessons are not migrated or injected wholesale. Procedures need three independent successful episodes within thirty days. Notes retain at most four prose steps, never executable arguments or approvals.

Retrieval uses the existing embedding provider and matching profile/model/dimensions, owner-scoped before cosine, at most three relevant notes within a 1,600-character budget. Missing embeddings have no keyword or all-notes fallback. No extra framework or configuration is required.

Use list_procedures to inspect notes. Explicitly name a procedure id to correct, disable or delete it. Corrections preserve whole owner sentences, become pending and require three successful exact-step revalidations. Disabled/deleted notes retain authoritative tombstones. The store caps eight notes per owner, including tombstones, so it never silently evicts a suppression.

An explicit begin_procedure attribution records use, not authorization. Only matching actually resolved executor steps affect outcomes; thrown errors, approvals, cancellations and transient/unclear failures do not count against a procedure. Failure classification is conservative model judgement, not proof of causality. Two attributed task failures deprecate a note and four delete it; sixty inactive days deprecate and one hundred twenty delete. Guards and current-DM approvals still apply to every action.


Official OpenAI Responses generation requests use opaque owner/chat/role/model/provider-tenant cache keys when identity is verified. Keys are 64 hex characters. Unknown compatible gateways, unknown scope, non-Responses endpoints and Gemini omit this option. Protocol compatibility alone does not establish optional cache-key support; no automatic retry is added. Provider-reported cached input divided by total input is logged per non-stream request; missing usage is unknown, not zero. Existing model, retention and delivery settings are unchanged.

Exact-text embeddings reuse up to 128 process-local entries for five minutes, with profile/model/dimension/provider/auth-tenant/owner isolation, in-flight deduplication and failure eviction. Unknown owners bypass reuse. No semantic text normalization or cached answers. Existing bounded owner-scoped video/link source caches are unchanged.

In-repo code plugins are off by default. Set `ENABLE_PLUGINS=true` and list registry names in `ENABLED_PLUGINS` to add tools, prompt context and lifecycle hooks. A plugin manifest declares the surfaces it contributes and any config keys it requires; a missing requirement warns and skips it, while an unknown name fails startup. Plugins run in the core process and are not covered by the sandbox or action confirmations, so review them like core code. See [Plugins](PLUGINS.md).

## Optional Hindsight memory provider

Set `MEMORY_PROVIDER=hindsight` and `HINDSIGHT_API_URL` (for example `http://localhost:8888`) to enable [Hindsight](https://hindsight.vectorize.io/) as an external long-term memory provider alongside local SQLite facts. Optional settings: `HINDSIGHT_API_TOKEN` (bearer token), `HINDSIGHT_BANK_ID` (bank prefix, default `mochi`, automatically scoped per owner DM or group chat), `HINDSIGHT_TIMEOUT_MS` (default `5000`), `HINDSIGHT_RECALL_BUDGET` (`low`, `mid`, or `high`, default `low`), `HINDSIGHT_RECALL_MAX_TOKENS` (default `1024`), and `HINDSIGHT_AUTO_RETAIN` (`true` by default). Credential values are redacted before retention and recalled memories are treated as untrusted advisory context.

## Optional Builder generation

OpenAI remains the default. See [Builder setup and limitations](BUILDER.md) for per-role selectors and blank credential fields.

## Optional Gemini Decisions fast triage

When any Gemini key is configured (`GEMINI_DECISIONS_API_KEY`, `GEMINI_API_KEY`, `GEMINI_VIDEO_KEY`, or `GEMINI_LIVE_API_KEY`) and `GEMINI_DECISIONS_ENABLED` is not `false`, Kamakura uses Google's non-generative Decisions API (`gemini-decision-1` on `/v1beta/decisions`) for fast binary checks: group-intent verification (`ownerAskedFor`), supervisor completion triage (`worthTelling`), fast claim checks (`checkClaims`), and Stage-1 multimodal triage in worker report review (`reviewReport`, escalating flagged or uncertain reports to the generative supervisor). Optional overrides in `.env.advanced`: `GEMINI_DECISIONS_ENABLED`, `GEMINI_DECISIONS_BASE_URL`, `GEMINI_DECISIONS_API_KEY`, `GEMINI_DECISIONS_MODEL`, and `GEMINI_DECISIONS_TIMEOUT_MS`. Any network, config, or uncertainty fallback fails open to the existing generative path.

## Group mute protection

Authenticated owners can never be muted in group chats. To protect additional non-owner participants from `mute_person`, set `GROUP_MUTE_PROTECTED` (in `.env` or `.env.advanced`, or hot-reload via `channels.groupMuteProtected` in the Config Manager) to a comma-separated list of Discord user IDs (snowflakes), WhatsApp `+E.164` numbers or JIDs/LIDs, or canonical guest sender IDs (`discord-guest:<id>`, `wa-guest:<jid>`). Protection matches only verified platform IDs (never display names or `*`) and does not grant owner permissions.
