# Contributing

Kamakura (Mochi) is a self-hosted TypeScript assistant running on Node 24 with Telegram, optional WhatsApp and Discord transports, an optional local web UI, and isolated Docker sandboxes backed by SQLite. It is built for a single-owner, self-hosted install rather than multi-tenant hosting, so defaults favor explicit allowlists, loopback binding, and fail-closed boundaries.

## Development setup

1. Install **Node.js `>=24.0.0`** (matching `engines.node` in [package.json](package.json)).
2. Install dependencies:
   ```sh
   npm ci
   ```
3. Copy `.env.example` to `.env` if you plan to boot the server locally.
4. Run the typecheck and test suite:
   ```sh
   npm run check
   npm test
   ```

The test suite uses [test/bootstrap.ts](test/bootstrap.ts) to create a temporary `DATA_DIR` per run and stub provider/embedding endpoints on loopback. Tests must never require real provider API keys, real chat tokens, or outbound network access.

## Running locally against a fake or OpenAI-compatible endpoint

To run the core locally without a real OpenAI account, point `.env` at any local mock or OpenAI-compatible server for both main chat and embeddings:

```dotenv
LLM_PROVIDER=openai
OPENAI_BASE_URL=http://127.0.0.1:8080/v1
OPENAI_API_KEY=local-dev-key
OPENAI_MODEL=your-model-name

EMBEDDING_BASE_URL=http://127.0.0.1:8080/v1
EMBEDDING_API_KEY=local-dev-key
EMBEDDING_MODEL=your-embedding-model
```

Then build and start (`npm run build && node dist/index.js`).

If you enable `DEBUG_WEBCHAT=1` with a numeric `DEBUG_WEBCHAT_OWNER_ID`, treat it as a **debug surface, not a production interface**: keep `DEBUG_WEBCHAT_HOST=127.0.0.1` and put a TLS reverse proxy in front if you ever access it remotely.

## Pull request expectations

- **One concern per PR.** Keep changes focused and reviewable.
- **Bug fixes ship with a regression test** that fails without the fix.
- **No unrelated reformatting** of untouched files or blocks.
- **Commit subjects:** use conventional-ish prefixes such as `fix(...)`, `feat(...)`, or `docs(...)`.
- **AI-assisted contributions** are welcome, provided you disclose AI assistance in the PR description and can explain every changed line.
- **No CLA or DCO** is required. Maintainers squash-merge accepted PRs.

## Security reports

Do **not** open public issues or pull requests for security vulnerabilities. Follow [SECURITY.md](SECURITY.md) to report issues privately.

## License

Licensed under the GNU Affero General Public License v3.0 or later (see [LICENSE](LICENSE)). By submitting a
contribution you agree it may be distributed under that license. If you run a modified version as a network
service, the AGPL requires you to offer users the corresponding source.
