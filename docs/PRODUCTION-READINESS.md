# Production readiness for open source

Status: working plan, started 2026-11-22 from `web-ui` at `d442cb3`.
Owner: Tray. Execution: Aria (planning, review, verification), Agy / Gemini 4 Hydrogen (code and docs waves).

## Goal

A stranger can find the repo, run one command, and have a working install on their own box without
reading our logs or handing us their data. Existing operators can upgrade without losing state.
Nothing in the tree is specific to this machine.

"Open source ready" is not a feature gate. It is four separate bars, and all four have to pass:

1. **Runs** - clean clone plus documented prerequisites reaches a working chat surface.
2. **Honest** - the UI and the docs report the configuration that is actually in effect.
3. **Safe** - defaults do not expose the owner, their files, their tokens or their sandbox.
4. **Maintained** - license, contribution path, security contact, CI that a stranger can trust.

## What is already in place

- AGPL-3.0-or-later `LICENSE`, generic "Kamakura/Mochi authors" copyright line (2026-11-22).
- `CONTRIBUTING.md`, `SECURITY.md`, `SUPPORT.md`, `CODE_OF_CONDUCT.md` (CC 2.1), `CHANGELOG.md`.
- `.github/workflows/ci.yml`: `npm ci`, `npm run check`, full `npm test` (sqlite/temp TMPDIR), Docker build,
  gitleaks over full history with `.gitleaks.toml`; `.github/` issue and PR templates.
- `THIRD-PARTY-NOTICES.md`: Lenis MIT text, SIL OFL 1.1 text and the three bundled font copyright lines.
- Dockerfile and `compose.yaml` (core, sandbox, egress guard), `.env.example`, `.env.advanced.example`.
- SQLite-only storage, `DATA_DIR` separation, storage contract labels.
- First-run setup page, web auth manager, config schema + manager with hot reload, env manager with reveal.
- Sandbox images, egress guard, portable egress; extensive `docs/`.
- Test suite with its own bootstrap that forces a temporary `DATA_DIR`.

## Status 2026-11-22 (after the first readiness pass)

Landed on `web-ui`:

- `c4ed6f3` effective configuration: `resolveField`/`getConfigWithSources`, precedence
  override > env > default, provider route reports `providerSource`/`baseUrlSource`/`activeModelSource`,
  no vendor model ids as schema defaults, config page renders source pills and `not set`.
- `3ec1253` raw editor edits the override file only (env values are no longer frozen into
  `dashboard-config.json` on save).
- `10ddfcc` suite is green off `main`: removed branch/port/cherry-pick assertions from the web e2e suite,
  aligned group fixtures with the `Kamakura` identity, made the owner-profile reflection clock-relative.
- `3042b9a` GSAP removed, dashboard motion on the Web Animations API; Lenis (MIT) stays.
- `30452fe` stored overrides applied at boot before transports; `dcf2307` bootstrap mirrors them and the
  config UI no longer writes `.env`.
- `6d49e5b` gitleaks config with exact fixture allowlist, CI wired to it, example owner ids replaced.

Suite: 1247/1247. `npm run check`: clean. `gitleaks git --config .gitleaks.toml`: 0 findings over 675
commits. Full-history gitleaks before the allowlist: 27 hits, all fixtures/test identifiers, no
credential in any file now.

Still open before a public announcement:

- **Dashboard deployment.** The config UI is `DEBUG_WEBCHAT`, still a debug transport, loopback and
  token-gated; `compose.yaml` does not publish it and a fresh user must add the README override. A
  first-class authenticated web deployment (TLS guidance, session auth on port 47863, no debug name) is
  not built.
- **CI host.** `.github/workflows` assumes GitHub. The canonical remote is Forgejo at `git.operator.dev`;
  mirror it or add `.forgejo/workflows/ci.yml` before the public repo can rely on the badge.
- **Image/ops.** No `HEALTHCHECK`, container runs as root, no published image, no SBOM/provenance.
- **History.** The tree is clean, but 675 commits of development history still contain the old example
  ids (and announce the private iteration). Either publish a squashed `0.1.0` history or run
  `git filter-repo` over the placeholders; do not assume "I replaced it in HEAD" is enough.
- **Copyright holder.** `README.md` says "the Kamakura/Mochi authors"; decide whether the LICENSE
  notice names Tray and the owner explicitly.
- **Third-party licences.** GSAP is gone; Lenis and the OFL fonts are recorded. Icon set and any
  remaining vendored files need the same line.
- **Rate limits/CSRF.** Session cookies are added, but pairing/login rate limiting and CSRF on the
  config mutations are not verified by a test yet.
- **No external-user test.** Nobody has run the quickstart on a clean machine. That is the acceptance
  gate for the quickstart, before it is described as production ready.

These are not the problem. The gaps are truthfulness, packaging and the paper trail.

## P0 - must land before the repo is public

### P0.1 Effective configuration is reported, not the schema default

The bug Tray hit: the config/provider view says `gpt-6-luna` on `api.openai.com` while the running
process is on a different provider and model. Cause is structural, not cosmetic:
`config-manager.buildDefaultsObject()` only copies each field's static `defaultValue`, so `getConfig()`
returns `gpt-6-luna` for every model field that has no persisted override, and the provider route tests
`cfg?.models?.chatModel` first, which is always truthy, so the env fallbacks on the line are dead code.

Required:

- One resolver, precedence **persisted override > environment > schema default**, returning value and
  source (`override` | `env` | `default`) plus the env var name.
- Every read used by UI or routes goes through the resolver. Runtime config may keep its own path, but
  the route that reports "what is in use" must read the same resolver the runtime reads.
- `/api/providers/models` reports the effective provider, base URL and model, with `activeModelSource`.
- `/api/config` gains `sources`; schema fields gain `effectiveValue` and `valueSource` (additive, no
  breaking field renames).
- Hot-swap only claims success if runtime actually re-reads it. If a restart is required, return
  `restartRequired: true` and no `hotReloaded: true`.
- Config UI shows source beside each value and renders env-sourced values read-only.
- Remove `gpt-6-luna` as a shipped default from schema, env manager, compose and `.env.example`. An
  unset model is an explicit "unset", not a guess at a vendor name.

Acceptance: boot with `OPENAI_BASE_URL=https://api.xiaomimimo.com/v1 OPENAI_MODEL=mimo-v2.6-flash` and no
config file; `/api/providers/models` returns those two strings and `activeModelSource: "env"`. Write an
override; they change. Delete the override; they return to the env values.

### P0.2 Secrets and personal state out of the tree and out of history

- `.gitignore`: `token`, `.env.advanced`, `test-workspace/`, `sandboxes/`, `data/`, `*.sqlite*`, the
  updater state, persona variants. Anything generated at first run must be ignored by default.
- Delete per-instance joke files (`.streak`) and any tracked copy of live state.
- Run gitleaks/trufflehog over the **full history**, not HEAD; rotate anything real that was ever
  committed. A file deleted later is still in the clone.
- `persona.md` and `identity.json` stay only if they are clearly the default template (no owner name,
  phone, email, hostnames, bot tokens). Otherwise ship `.example` files and create the real ones on boot.

### P0.3 Safe defaults

- Web UI binds loopback; non-loopback bind requires a token (already partially enforced, test it).
- Quick tunnel off unless explicitly requested; surface the fact that a tunnel is public.
- Sandbox and web tooling on loopback; owner allowlists required, `*` never accepted.
- Docker socket access is opt-in and documented as root-equivalent.
- Setup page does not leak the passphrase or the generated token into logs.
- Cookie auth: `HttpOnly`, `SameSite=Lax`, `Secure` behind TLS, CSRF token on state changes, rate limit
  on pairing and login.
- Log redaction covers keys, tokens, pairing codes; `/api/env/reveal` is owner-only and audited.

### P0.4 One command that actually works

- `docker compose up` from a clean clone with only `.env` from `.env.example` reaches setup, then chat.
- Healthcheck on core; `depends_on` ordering; named volumes with correct ownership; non-root runtime
  user (or a documented reason why root is required).
- Apple Silicon and x86_64 builds; no `:latest` drift inside the compose file for releases.
- Backup/restore and upgrade documented and tested: stop, copy `DATA_DIR`, start; migrations run once.

### P0.5 CI and release engineering

- CI on every PR: `npm ci`, `npm run check`, `npm test` with temp `DATA_DIR`, docker build, gitleaks.
- Version and changelog policy; tag `v0.x.y`; container image published from tags.
- SBOM and provenance for the image (optional but cheap with buildx).
- Branch protection and a required review on `main`.

### P0.6 Paper trail

- `LICENSE` (decided: AGPL-3.0-or-later, 2026-11-22).
- `CONTRIBUTING.md`, `CODE_OF_CONDUCT.md`, `SECURITY.md` with a real contact and a disclosure window.
- Issue/PR templates, `SUPPORT.md`, `CHANGELOG.md`, `docs/ARCHITECTURE.md` and a threat model.
- README: what it is, screenshots, 5-minute quickstart, configuration table generated from the schema,
  provider matrix onward links, explicit "what leaves your box" section.

### P0.7 Third-party licences

Vendored Lenis, self-hosted fonts and icon sets are redistributed in `static/`. Record their
licences and required notices in `THIRD-PARTY-NOTICES.md`. A repo that ships fonts without their licence
is not open source ready.

## P1 - quality, before calling it 1.0

- Full suite green on Linux and macOS, Node 24, from a clean clone, with no network and no real keys.
- Coverage baseline and the rule that a bug fix ships a test that fails without it.
- `eslint` flat config in CI (today it is ad hoc), no warnings gate.
- Playwright smoke for the web UI: setup, chat send, config save, provider switcher, workspace browse.
- Accessibility pass on the dashboard (focus order, labels, contrast, keyboard-only).
- Performance: boot under 2 s, idle RSS budget, WS reconnect with backoff, no unbounded history arrays.
- Structured logs with request ids; `GET /healthz` and `GET /readyz`; graceful SIGTERM (close WS, flush
  SQLite, stop workers).
- Error budget: no `process.exit` on a transport error; one bad provider must not take down chat.
- Data lifecycle: export, delete-all, retention per thread; documented what memory persists and where.
- Dependency policy: pinned lockfile, `npm audit` triage, Dependabot/Renovate.

## P2 - community and long-term

- Public roadmap and "good first issue" labels.
- Onboarding docs for a second transport (Discord, WhatsApp), plugin authoring guide.
- Release notes written for operators, not just commit titles.
- A pinned issue for known limitations (sandbox needs Docker, voice needs sidecar, mobile app is separate).
- Governance: who merges, how decisions are made, how a maintainer is added.

## Sequence

1. Truth pass: P0.1 + P0.2 (config bug, secret/PII scan, ignore rules). Small, reviewable, unblocks demos.
2. Packaging pass: P0.4 + P0.5 (compose, healthcheck, CI, image publish).
3. Paper pass: P0.6 + P0.7 (license decision, community files, third-party notices).
4. P1 hardening in separate focused PRs; do not let it block the first public push.
5. Publish as `0.1.0` with an explicit "early, self-hosted, single-owner" support statement.

## Definition of done for the first public release

- Fresh clone + documented command reaches a working chat, verified on a machine that has never seen
  this repo.
- No personal identifiers in `git log -p` or `git grep`.
- `/api/providers/models` and the config page agree with the running process, proven with two different
  providers in one session.
- LICENSE, SECURITY, CONTRIBUTING, CODE_OF_CONDUCT present and linked from README.
- CI green on the release commit and on a PR from a fork.
- Tagged image runs from a clean host with only `.env` and a volume.
