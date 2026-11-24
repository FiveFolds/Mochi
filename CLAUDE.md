# CLAUDE.md

@AGENTS.md

## Quick Reference

- **Runtime:** Node.js `>= 24.0.0` (ESM, `"module": "NodeNext"`), TypeScript (`strict`, `noUncheckedIndexedAccess`), SQLite (`better-sqlite3`), plus Go (`cli/`) and Python (`voice/`).
- **Verify changes:**
  - Type-check: `npm run check`
  - Build: `npm run build`
  - Full test suite: `npm test`
  - Single test: `node --import tsx --import ./test/bootstrap.ts --test test/<name>.test.ts`
  - Go CLI tests: `cd cli && go test ./...`
- **Key rules:**
  - Use `.js` extensions on relative imports in `src/` and `test/`.
  - Keep unit/integration tests offline; `test/bootstrap.ts` mocks providers, embeddings, and `DATA_DIR`.
  - See [AGENTS.md](AGENTS.md) for the full repository layout and conventions.
