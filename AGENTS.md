# Codex instructions for ecommerce_backend

## Backend conventions

- This project is the Hono API written in TypeScript. Keep routes, controllers, validation, database access, and shared utilities in their existing `src/` areas.
- Validate request input with the existing Zod schemas and `@hono/zod-validator` patterns. Keep response shapes and status codes consistent with neighboring routes.
- Use Drizzle for PostgreSQL access and schema changes. Add a new ordered migration under `drizzle/` for schema changes; do not rewrite migrations that may already have run.
- Keep business rules in the owning backend service/controller layer. Enforce validation and authorization on the server; never trust client-supplied prices, ownership, or privileged state.
- Preserve authentication, authorization, rate limiting, and error-handling middleware on affected routes.
- PostgreSQL is the source of truth. User-facing catalog text search goes through Meilisearch; do not add new SQL `LIKE`/`ILIKE` search endpoints. Existing `ILIKE` in `getProducts` is fallback-only when Meilisearch is unavailable. Normalize indexed searchable fields and user queries with the same `normalizePersianText` helper, without changing PostgreSQL values. New searchable entities need indexing, write-time upsert/delete, and a reindex path. Product writes must succeed if indexing fails; log the indexing error and continue.
- Use existing Redis and Meilisearch integrations where relevant, and account for cache/index invalidation when changing persisted data.
- Add or update focused tests under `src/tests/` for behavior changes, using Bun test conventions.
- Use `bun` scripts from `package.json`; avoid unrelated dependency or lockfile changes.

## Cross-project behavior and tests

- For user-visible or API behavior changes relied on by the apps, add or update matching Playwright coverage in `../ecommerce_e2e/tests/` during the same work session. Follow that project's scenario and README conventions.
- Fix application bugs in the owning project, not with test-only workarounds. E2E may be skipped for changes with no observable behavior or when the user explicitly scopes it out; state the reason briefly.

## Workspace review

- When asked to review, inspect only uncommitted changes made in the current session across `ecommerce_admin`, `ecommerce_backend`, and `ecommerce_frontend`.
- Check each project's status and diff. Report bugs before cleanup findings, and apply focused fixes unless the user requested review only.
- Do not expand a review to unrelated pre-existing code.

## Safety and project hygiene

- Never update Git configuration, use destructive Git commands, skip hooks, or force-push. Do not commit secrets or `.env` files.
- Do not edit `.env` or put credentials in source. Update `.env.example` when configuration variables change.
- Keep changes focused and preserve existing project conventions.
