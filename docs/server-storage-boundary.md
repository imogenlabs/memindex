# Server Storage Boundary

The embedded worker `/v1` API has its own SQLite contracts and tables. These are additive: worker routes, providers, existing search, and legacy observation writes still use `sdk_sessions`, `observations`, `session_summaries` and `user_prompts`. The retained `pending_messages` table is not the current processing queue.

The standalone server is separate: `src/server/runtime/create-server-service.ts` requires `MEMINDEX_SERVER_DATABASE_URL` and `ServerService` mounts the repositories under `src/storage/postgres/`. It does not backfill the worker database automatically.

## Tables

Embedded tables are created by `ensureServerStorageSchema()` in `src/storage/sqlite/schema.ts`:

- `projects`
- `server_sessions`
- `agent_events`
- `memory_items`
- `memory_sources`
- `teams`
- `team_members`
- `api_keys`
- `audit_log`

`MigrationRunner` records these tables as schema version 33. Repositories also call the same helper independently of worker initialization. The standalone server bootstraps its separate schema through `bootstrapServerPostgresSchema()`.

## Contracts

Shared Zod contracts live under `src/core/schemas/`. Repository methods parse inputs and outputs through these schemas and store structured fields as JSON `TEXT`, matching the existing Bun SQLite style.

## Observation To Memory Translation

This translation describes an intended worker-history backfill, not a shipped automatic migration. Embedded `memory_items` have their own search index; worker observation search continues to use legacy observation rows.

Decision: legacy `observations` remain the source of truth until a later migration explicitly backfills and switches readers. A future translator should create one `memory_items` row per legacy `observations` row with:

- `memory_items.kind = 'observation'`
- `memory_items.type = observations.type`
- `memory_items.project_id` resolved from the canonical `projects` row for `observations.project`
- `memory_items.server_session_id` resolved through `server_sessions.memory_session_id = observations.memory_session_id`
- `memory_items.legacy_observation_id = observations.id`
- `title`, `subtitle`, `text`, `narrative`, `facts`, `concepts`, `files_read`, and `files_modified` copied from the legacy row
- one `memory_sources` row with `source_type = 'observation'`, `legacy_table = 'observations'`, and `legacy_id = observations.id`

The schema enforces this as an idempotent backfill target with partial unique
indexes on `memory_items.legacy_observation_id` and
`memory_sources(source_type, legacy_table, legacy_id)` when legacy source IDs are
present.

Until that backfill exists, new repositories may write `memory_items` directly for embedded `/v1` workflows, but no worker path should read from `memory_items` as a replacement for `observations`.

Rows that reference `server_sessions` must stay inside the same `project_id`.
SQLite triggers reject cross-project `agent_events` and `memory_items` links so
project-scoped reads cannot accidentally mix memories from another project.

## Authentication boundary

`api_keys` stores MemIndex key hashes, prefixes, scopes and status. It is part
of the storage contract used by MemIndex's API-key authentication middleware.

Better Auth is also a current runtime dependency, together with
`@better-auth/api-key`. `src/server/auth/auth.ts` configures its API-key and
organization plugins, and `BetterAuthRoutes` registers `/api/auth/*` on the
worker service. That route integration does not make the MemIndex `api_keys`
table a Better Auth-managed table; their schemas and authentication paths must
be considered separately.
