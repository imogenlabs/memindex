# Server Beta Parity Map

This document enumerates every legacy worker HTTP route under `/api/` and
records its status in the **Server beta** runtime (Phase 9 onwards).

Each row uses one of four statuses:

- `native`     — Server beta has its own implementation under `/v1/*` (or
                another non-legacy path) and clients should migrate to it.
- `adapter`    — A compatibility adapter under `src/server/compat/*` translates
                the legacy payload into a `/v1/*`-equivalent code path. Adapter
                response shapes preserve the worker's so existing clients keep
                working unchanged.
- `n/a`        — The route does not apply to the server. The reason is in the
                row. Either the server has a different way to do the same job
                (named in the row), or the route only makes sense for the local
                worker (SQLite, Chroma, the viewer, a local settings file).
                Clients that need that surface keep using the legacy worker.
- `unsupported` — _(none left)_ Every row now says `native`, `adapter` or
                `n/a`. This status stays in the legend so old links still read.

The Server beta runtime is selected via `CLAUDE_MEM_RUNTIME=server-beta`. The
worker runtime remains the default for now.

## Session lifecycle (legacy `/api/sessions/*`)

| Legacy path                       | Native server-beta replacement              | Adapter                                              | Status   |
| --------------------------------- | ------------------------------------------- | ---------------------------------------------------- | -------- |
| `POST /api/sessions/init`         | `POST /v1/sessions/start`                   | _(no adapter — clients should call `/v1/sessions/start` directly)_ | native\* |
| `POST /api/sessions/observations` | `POST /v1/events`                           | `src/server/compat/SessionsObservationsAdapter.ts`   | adapter  |
| `POST /api/sessions/summarize`    | `POST /v1/sessions/:id/end`                 | `src/server/compat/SessionsSummarizeAdapter.ts`      | adapter  |

\* `native` rows above mark routes whose canonical replacement exists under
`/v1/*` but no automatic translation is provided. The legacy hook layer is
expected to use the new client (`ServerBetaClient`) directly. Old worker
clients that still POST `/api/sessions/init` against a Server beta port get a
404 — by design, since the contract differs (init implicitly created a
session DB id, sessions/start returns a project-scoped server_session UUID).

## Health and runtime info

| Legacy path        | Native server-beta replacement       | Adapter        | Status |
| ------------------ | ------------------------------------ | -------------- | ------ |
| `GET /api/health`  | `GET /api/health`                    | _(none — same path)_ | native |
| `GET /api/info`    | `GET /v1/info`                       | _(none)_       | native |
| `GET /healthz`     | `GET /healthz`                       | _(none — same path)_ | native |

`/api/health` is served by the shared `Server` class for both runtimes; the
JSON payload includes `runtime: "server-beta"` when the Server beta runtime
is active. `/api/info` is served by the worker runtime only and should be
replaced by `/v1/info` for Server beta clients.

## Search, context, and instructions

| Legacy path                        | Native server-beta replacement | Adapter | Status                                |
| ---------------------------------- | ------------------------------ | ------- | ------------------------------------- |
| `GET  /api/search` | `POST /v1/search` | _(none)_ | n/a — MCP `search` and hooks call `/v1/search`; the SQLite response shape is not rebuilt (note 1) |
| `GET  /api/timeline` | `POST /v1/context` (recency) / `POST /v1/search` | _(none)_ | n/a — anchor/depth timeline walks local SQLite rows; the server answers "recent" and "relevant" instead |
| `GET  /api/search/observations` | `POST /v1/search` | _(none)_ | n/a — legacy shape; new clients use `/v1/search` |
| `GET  /api/search/by-file` | _(none)_ | _(none)_ | n/a — file-context hook reads the local checkout; the server stores no file index |
| `GET  /api/context/recent` | `POST /v1/context` (no `query`) | _(none)_ | native — recency mode; the SessionStart hook uses it |
| `GET  /api/context/preview` | _(none)_ | _(none)_ | n/a — viewer settings preview; server settings are env vars |
| `GET  /api/context/inject` | `POST /v1/context` (no `query`) | _(none)_ | native — SessionStart hook reads it through `ServerContextRows` |
| `POST /api/context/semantic` | `POST /v1/context` (with `query`) | _(none)_ | native (AMEM-9) — the UserPromptSubmit hook calls it in server mode with no worker; ranked by Postgres full-text relevance, `format` is not applied |
| `GET  /api/onboarding/explainer` | _(none)_ | _(none)_ | n/a — static viewer onboarding text |
| `GET  /api/timeline/by-query` | `POST /v1/search` | _(none)_ | n/a — same as `/api/timeline` |

> Note 1: legacy `GET /api/search` accepts query-string parameters and
> returns a denormalized SQLite-shaped result. The Server beta `/v1/search`
> POST API takes a JSON body `{projectId, query, limit}` and returns a
> normalized observation array. We deliberately do not adapt the legacy
> shape because (a) legacy callers are already in a phased migration to
> the MCP search tool which goes through `/v1/search`, (b) supporting the
> SQLite shape would require shimming a SQLite read layer back into the
> Postgres runtime, which contradicts the Phase 9 anti-pattern guard.

## Memory write paths

| Legacy path             | Native server-beta replacement | Adapter | Status        |
| ----------------------- | ------------------------------ | ------- | ------------- |
| `POST /api/memory/save` | `POST /v1/memories` | _(none)_ | native — MCP `observation_add` and `/v1/memories`; legacy schema is not rebuilt |

## Settings and runtime control

| Legacy path                  | Native server-beta replacement | Adapter | Status |
| ---------------------------- | ------------------------------ | ------- | ------ |
| `GET  /api/settings` | _(none — settings are env vars in server-beta)_ | _(none)_ | n/a — settings are env vars on the server; there is no mutable settings file |
| `POST /api/settings` | _(none — settings are env vars in server-beta)_ | _(none)_ | n/a — settings are env vars on the server; there is no mutable settings file |
| `GET  /api/mcp/status` | `GET /v1/info` | _(none)_ | n/a — the MCP endpoint is `/v1/mcp` and is always on; `/v1/info` reports it |
| `POST /api/mcp/toggle` | _(none — server-beta MCP is always on)_ | _(none)_ | n/a — the server MCP endpoint cannot be switched off from a client (authorisation is the API key scope) |

Settings in Server beta are environment variables and the API key surface in
`api_keys`; there is no mutable user-settings JSON file.

## Logs

| Legacy path             | Native server-beta replacement      | Adapter | Status                    |
| ----------------------- | ----------------------------------- | ------- | ------------------------- |
| `GET  /api/logs` | _(none — server-beta logs to stdout)_ | _(none)_ | n/a — the server logs to stdout for the container/host to collect |
| `POST /api/logs/clear` | _(none — log is append-only stream)_ | _(none)_ | n/a — there is no log file to clear |

## Data viewer (read-only legacy data)

| Legacy path                       | Native server-beta replacement | Adapter | Status                       |
| --------------------------------- | ------------------------------ | ------- | ---------------------------- |
| `GET  /api/observations` | `POST /v1/search` / `/v1/context` | _(none)_ | n/a — viewer table shape (note 2); reads go through `/v1/search` and `/v1/context` |
| `GET  /api/summaries` | `POST /v1/context` (`summaryLimit`) | _(none)_ | n/a — viewer table shape (note 2); summaries are `kind=summary` observations returned by `/v1/context` |
| `GET  /api/prompts` | _(none)_ | _(none)_ | n/a — viewer only (note 2); prompts are stored as session metadata and events |
| `GET  /api/observation/:id` | `GET /v1/events/:id/observations` | _(none)_ | n/a — viewer detail view (note 2) |
| `GET  /api/observations/by-file` | _(none)_ | _(none)_ | n/a — no file index on the server |
| `POST /api/observations/batch` | `POST /v1/events/batch` | _(none)_ | n/a — server ingestion is events; observations are generated on the queue |
| `GET  /api/session/:id` | `GET /v1/sessions/:id` | _(none)_ | native — different payload shape; no adapter |
| `POST /api/sdk-sessions/batch` | _(none)_ | _(none)_ | n/a — viewer batch lookup of worker session rows |
| `GET  /api/prompt/:id` | _(none)_ | _(none)_ | n/a — viewer only (note 2) |
| `GET  /api/stats` | `GET /v1/usage` | _(none)_ | n/a — viewer dashboard counts; usage and quota are `/v1/usage` |
| `GET  /api/projects` | `GET /v1/connect` | _(none)_ | n/a — an API key sees its own team and project only; there is no cross-tenant project list |
| `GET  /api/processing-status` | `GET /v1/jobs`, `GET /api/health` (queue lane counts) | _(none)_ | native — job state and per-lane counts replace the worker spinner flag |
| `POST /api/processing` | _(none)_ | _(none)_ | n/a — sets the viewer spinner flag on the worker |
| `POST /api/import` | `POST /v1/events/batch` | _(none)_ | n/a — server import is event ingestion; there is no SQLite dump to load |

> Note 2: the legacy data viewer routes return SQLite-shaped rows joined
> across worker-specific tables (e.g. `sdk_sessions.message_id`). Server
> beta stores data in Postgres with a different normalized shape. Reproducing
> the legacy join shapes would require a translation layer that competes
> with the canonical `/v1/*` API. **Out of scope for Phase 9.** The viewer
> UI continues to use the worker's `/api/*` data routes for now; in Server
> beta-only deployments the viewer is expected to call `/v1/*` directly
> (planned for a follow-up phase). Listed as `n/a` so that callers
> know they MUST run the worker runtime if they need the legacy SQLite
> data viewer.

## Corpus and skills

| Legacy path                         | Native server-beta replacement | Adapter | Status        |
| ----------------------------------- | ------------------------------ | ------- | ------------- |
| `POST /api/corpus` | _(none)_ | _(none)_ | n/a — corpora are a Chroma-backed worker feature; the server is Postgres-only |
| `GET  /api/corpus` | _(none)_ | _(none)_ | n/a — corpora are a Chroma-backed worker feature; the server is Postgres-only |
| `GET  /api/corpus/:name` | _(none)_ | _(none)_ | n/a — corpora are a Chroma-backed worker feature; the server is Postgres-only |
| `DELETE /api/corpus/:name` | _(none)_ | _(none)_ | n/a — corpora are a Chroma-backed worker feature; the server is Postgres-only |
| `POST /api/corpus/:name/rebuild` | _(none)_ | _(none)_ | n/a — corpora are a Chroma-backed worker feature; the server is Postgres-only |
| `POST /api/corpus/:name/prime` | _(none)_ | _(none)_ | n/a — corpora are a Chroma-backed worker feature; the server is Postgres-only |
| `POST /api/corpus/:name/query` | _(none)_ | _(none)_ | n/a — corpora are a Chroma-backed worker feature; the server is Postgres-only |
| `POST /api/corpus/:name/reprime` | _(none)_ | _(none)_ | n/a — corpora are a Chroma-backed worker feature; the server is Postgres-only |

Corpora are a Chroma-backed worker feature. The Server beta storage layer is
Postgres-only. Migration of the corpus subsystem to Server beta is out of
scope for Phase 9.

## Chroma vector status

| Legacy path                | Native server-beta replacement | Adapter | Status      |
| -------------------------- | ------------------------------ | ------- | ----------- |
| `GET /api/chroma/status` | _(none — server-beta is Postgres-only)_ | _(none)_ | n/a — the server has no Chroma; search is Postgres full-text |

## Server-only routes (no legacy equivalent)

| Route | What it does | Queue lane |
| ----- | ------------ | ---------- |
| `POST /v1/sessions/:id/end` | Ends a session and queues its summary | `summary` (`server_beta_generate_summary`) |
| `POST /v1/events` | Stores an event and queues observation generation | `event` (`server_beta_generate_event`) |
| `POST /v1/observations/:id/reindex` (AMEM-9) | Refreshes one observation's search index entry in place; `202` with a `generationJob` to poll on `GET /v1/jobs/:id` | `reindex` (`server_beta_reindex`) |

Reindex needs no model: its worker rewrites the observation's own content so
Postgres recomputes the generated `content_search` column. It has its own lane
so a reindex never waits behind a provider call. Like every `/v1` route it is
scoped by the API key's team and project; another team's observation id answers
404, a project key aimed at a sibling project answers 403.

## Anti-pattern guards (referenced in Phase 9)

The following grep MUST return zero matches:

```
rg -n "services/worker/http/routes|WorkerService" src/server/compat src/server/runtime
rg -n "from '.*services/worker" src/server/compat
```

Compat adapters live in `src/server/compat/` and call only:

- `src/server/services/IngestEventsService.ts`
- `src/server/services/EndSessionService.ts`
- `src/storage/postgres/*`
- `src/server/middleware/postgres-auth.ts`

They never reach into worker route classes, the worker DatabaseManager, or
the WorkerService — which is the load-bearing decoupling Phase 9 enforces.
