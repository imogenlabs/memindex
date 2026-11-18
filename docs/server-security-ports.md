# AMEM-385 server security ports

Scope: seven ordered local commits in the public server worktree. No push, merge, deployment or private hosting edit. Existing protected exports and method signatures are preserved; new repository methods supply locking reads and prefixed-key insertion.

## 1. Generation attempts

Ported. Upstream `1b2b5788d`.

The original CI change targeted another workflow. This port uses the requested remote checks. Existing locking-read signature is preserved; a new method provides the transaction lock.

Files:

- `changes/generation-attempt-fencing.fixed.md`
- `docs/server.md`
- `src/server/generation/ProviderObservationGenerator.ts`
- `src/server/generation/processGeneratedResponse.ts`
- `src/storage/postgres/generation-jobs.ts`
- `tests/server/generation/generation-attempt-fencing.test.ts`
- `tests/server/generation/team-server-generation-main-paths.test.ts`
- `tests/server/generation/team-server-pool-fixture.ts`
- `tests/server/runtime/server-session-runtime.test.ts`

## 2. SQLite content privacy

Ported. Upstream `0b8c0e807`.

Sanitization precedes storage/indexing and searchable-content validation. Private tags are always stripped; recognized-secret redaction follows the existing setting, enabled by default.

Files:

- `changes/sqlite-memory-privacy.security.md`
- `src/server/routes/v1/ServerV1Routes.ts`
- `src/storage/sqlite/memory-items.ts`
- `tests/server/sqlite-memory-privacy.test.ts`

## 3. SQLite nonblocking authentication

Ported. Upstream `df0b8530f`.

The shared bounded crypto helper was absent and is introduced here as a prerequisite. Existing SQLite crypto exports remain available.

Files:

- `changes/sqlite-auth-nonblocking.fixed.md`
- `src/server/auth/api-key-hash.ts`
- `src/server/auth/sqlite-api-key-service.ts`
- `src/server/middleware/auth.ts`
- `tests/server/auth-api-key.test.ts`
- `tests/server/sqlite-auth-nonblocking.test.ts`

## 4. Recall-key delegation

Ported. Upstream `59eb54ef1`.

The fork uses centralized permissions. Both read and write scopes are now required there; owner/admin restrictions remain. The upstream read probe targets the fork's /v1/search because its observations/batch endpoint is absent.

Files:

- `changes/recall-key-delegation.security.md`
- `docs/server-api.md`
- `src/server/auth/permissions.ts`
- `src/server/middleware/postgres-auth.ts`
- `src/server/routes/v1/ServerV1PostgresRoutes.ts`
- `tests/server/connect-keys.test.ts`

## 5. Advertised MCP Host

Ported. Upstream `23c10f67d`.

The fork also advertises an MCP command after invite acceptance. Validate before consuming that invite; preserve the hosted sign-in-only policy. Configured MEMINDEX_PUBLIC_URL remains operator-trusted.

Files:

- `changes/mcp-advertised-host.security.md`
- `docs/server-api.md`
- `src/server/middleware/request-auth-helpers.ts`
- `src/server/routes/v1/ServerV1MembersRoutes.ts`
- `src/server/routes/v1/ServerV1PostgresRoutes.ts`
- `tests/server/advertised-host.test.ts`
- `tests/server/connect-keys.test.ts`
- `tests/server/team-members.test.ts`

## 6. Public server info

Partly ported. Upstream `d9d889244`.

The fork does not expose vectorSearch on /v1/info, so the vector-specific source change and assertions do not apply. Runtime/initialization/boundary checks are ported. Raw lane errors and the SQLite route's authentication mode are also omitted.

Files:

- `changes/public-server-info.security.md`
- `docs/server-api.md`
- `src/server/routes/v1/ServerV1Routes.ts`
- `src/server/runtime/ServerService.ts`
- `tests/server/server-service.test.ts`
- `tests/server/server-runtime-smoke.test.ts`
- `tests/server/tenant-isolation.test.ts`
- `tests/server/v1-routes.test.ts`

## 7. Postgres salted key storage

Ported with the required rollback adaptation. Upstream `8d5df5cef`.

The original verifier rewrites a legacy SHA-256 `key_hash` to scrypt on first successful use. That rewrite is deliberately omitted. Existing keys keep signing in and their SHA-256 digests remain unchanged; they are not rehashed on use. The previous verifier can still find and accept them after rollback. Legacy keys retain SHA-256 storage strength. New keys use salted scrypt and a non-secret prefix; they need the new verifier and do not work on the previous SHA-only server.

The additive migration and standalone command upgrade do not backfill, rewrite or drop any existing hash. Prefix verification is bounded; successful crypto proofs are cached per pool and shared in flight, while every caller gets fresh membership, scopes, expiry, revocation and hash validation after derivation. OAuth identity and challenge behavior remain in the permission middleware.

All four issuance paths in this fork are changed: API delegation, standalone server CLI, hook bootstrap/rotation, and invite redemption. The upstream npx plaintext-to-id rotation helper is absent here; this fork rotates by stored id and its npx key command delegates to the worker command, so that upstream-only hunk is omitted.

Files:

- `changes/postgres-key-scrypt.security.md`
- `docs/server-api.md`
- `docs/server-security-ports.md`
- `docs/server.md`
- `src/server/middleware/postgres-auth.ts`
- `src/server/routes/v1/ServerV1PostgresRoutes.ts`
- `src/server/runtime/ServerService.ts`
- `src/services/hooks/server-bootstrap.ts`
- `src/storage/postgres/auth.ts`
- `src/storage/postgres/members.ts`
- `src/storage/postgres/schema.ts`
- `tests/server/connect-keys.test.ts`
- `tests/server/fixtures/postgres-auth-before-scrypt.ts`
- `tests/server/postgres-api-key-rollback.test.ts`
- `tests/server/postgres-api-key-salted.test.ts`
- `tests/server/team-members.test.ts`

## Review before hosting deployment

- Carry applicable files into the private hosting vendor copy and run its integration checks. No private layer was changed in this task.
- Private issuers passing ready SHA hashes into `createApiKey` remain compatible. To issue salted keys, use `createApiKeyWithPrefix` with a salted hash and its prefix after the additive schema upgrade.
- Decide how newly issued salted keys will be handled if deploying the previous SHA-only server. Existing customer keys need no action and retain their old lookup.
- The executable previous-verifier fixture is a snapshot of the middleware before the salted-key commit with import paths adapted, not a deployment of the whole previous server.
- Reindex attempt ownership is unchanged and outside the upstream provider/summary fencing fix. This port makes no claim about fencing that separate processor.

## Verification

All test and typecheck execution uses the authorized test box and disposable PostgreSQL; no tests, build or worker lifecycle commands ran on the local Mac. The existing worker on the test box was not touched.

Focused runs: generation 185/185; SQLite privacy/routes/session 42/42; SQLite auth/routes 60/60; delegation/members 55/55; Host/connect/members 64/64; info/routes 40/40; key storage/rollback/connect/members/middleware 100/100. Both required typechecks passed. The final required four-suite run passed: 931 tests, 0 failures, 0 skips, 4,812 assertions across 86 files. Both typechecks also passed in that same remote command.

Independent read-only source review found no Critical or Important issues. Existing persistence, tenancy and authentication assertions are preserved. Fixtures now supply claimed leases; public-info assertions require absent configuration and exact allowed fields. Legacy-rehash assertions are explicitly changed to enforce the user-required rollback contract.
