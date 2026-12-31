# Server runtime

| Field | Value |
|-------|-------|
| Document | server.md |
| Audience | Operator, Administrator |
| Topic type | Concept, with Procedures in section 13 |
| Applies to | The current MemIndex release |
| Status | Current |

## 1. Purpose and scope

This document describes the MemIndex server runtime. The server stores the memory of a whole team in Postgres. It accepts events over HTTP and turns them into observations with background jobs. This document covers the parts of the server, its settings, its storage, its queue, its authentication and its limits. It also gives the steps to run and administer it. It does not list the HTTP routes. See [server-api.md](server-api.md) for the routes.

## 2. Terms used in this document

| Term | Meaning |
|------|---------|
| Server | The Node or Bun process in `src/server/`. It serves HTTP and stores data in Postgres. |
| Local worker | The per-user process that stores one person's memory in SQLite. |
| Team | The tenant. A team owns projects, members and keys. |
| Project | A container for the data of one codebase. It belongs to one team. |
| Member | A person in a team. A member has one role. |
| Role | `owner`, `admin`, `member` or `viewer`. |
| API key | A secret that starts with `mi_`. A client sends it as a bearer token. |
| Scope | `memories:read` or `memories:write`. A key with `*` has both. |
| Event | One raw record that an agent sends. |
| Session | One agent run. |
| Observation | A note in Postgres. A model writes most of them from events. |
| Generation job | One unit of model work. |
| Outbox row | The Postgres row that records a generation job. It is the source of truth for the job. |
| Lane | A queue for one kind of job: `event`, `summary` or `reindex`. |
| Provider | The model service that writes observations. |
| Hook key | The API key that hooks on a client machine use to write to the server. |
| Redis | The in-memory store that the queue uses. Valkey is compatible. |
| BullMQ | The queue library the server uses on Redis. |
| TLS | Transport Layer Security. |
| NDJSON | Newline-delimited JSON. |

## 3. What the server is

The server is one process. It accepts events from many people and keeps them in Postgres. A person reaches it with an API key. The server has no password login.

The server differs from the local worker. The local worker keeps one person's memory in SQLite on that person's machine. The server keeps a team's memory in Postgres. A client chooses between them with the setting `MEMINDEX_RUNTIME`. The value `worker` is the default. The value `server` selects this runtime.

## 4. Parts of the server

| Part | Role |
|------|------|
| HTTP server | An Express application. It serves `/v1/*`, two compatibility routes under `/api/sessions/`, the viewer at `/`, and the health routes. |
| Postgres | The only store. The server creates its own tables at start. |
| Queue | BullMQ on Redis. It has three lanes: `event`, `summary` and `reindex`. |
| Generation worker | Takes jobs from the queue, calls the provider, and writes observations. It runs inside the HTTP process or as its own process. |

The HTTP server sends these headers on every response: `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`, `Cross-Origin-Opener-Policy: same-origin` and `Cross-Origin-Resource-Policy: same-origin`.

At start the server does these steps in order:

1. It checks its environment.
2. It loads the observation mode `code`. If the mode does not load, the server stops.
3. It connects to Postgres and creates or upgrades the tables.
4. It builds the queue manager and the generation worker.
5. It runs the extension `migrate` hooks.
6. It starts listening.

### 4.1 Default address

The host is `127.0.0.1`. On POSIX, the default port is 38877 plus the process user id modulo 100. On Windows, the default comes from the user's profile folder, matching MemIndex's per-user server-port selection. `MEMINDEX_SERVER_PORT` sets a fixed port. Containers always set it.

### 4.2 State files

A foreground or daemon run writes three files in the data directory: `.server-beta.pid`, `.server-beta.port` and `.server-beta.runtime.json`. The last file holds the process id, port, host, start time, schema state, and queue and worker health. A clean stop removes them. The commands `status` and `stop` read them.

### 4.3 Client settings

A client uses the server when its settings hold these values.

| Setting | Meaning |
|---------|---------|
| `MEMINDEX_RUNTIME` | `server`. |
| `MEMINDEX_SERVER_URL` | The base URL. The default is `http://127.0.0.1:<port>`. |
| `MEMINDEX_SERVER_API_KEY` | The hook key. Hooks send it as a bearer token. |
| `MEMINDEX_SERVER_PROJECT_ID` | The project that hooks write to. |

`memindex install` MAY select the server runtime. For a local Postgres it makes a hook key. The key belongs to the actor `system:local-hook-bootstrap` in the team `local-hook-team`, limited to the project `local-hook-project`, with the role `owner` and the scopes `memories:read` and `memories:write`. It saves the key and the project id to `settings.json`, readable by the owner only.

## 5. Commands

Run these with `npx memindex ...`. They start the server script in the installed plugin directory.

| Command | Result |
|---------|--------|
| `memindex server start` | Starts the server in the foreground. If a server runs, the command prints `{"status":"ready",...}` and returns. |
| `memindex server start --daemon` | Starts the server in the background. It prints `{"status":"starting",...}` with the process id and port. |
| `memindex server stop` | Sends SIGTERM and waits up to 15 seconds for the process to exit. |
| `memindex server restart` | Stops the server, then starts it as a daemon. |
| `memindex server status` | Prints process id, port, runtime and start time, or `Server is not running`. |
| `memindex server worker start` | Runs only the generation worker, with no HTTP. |
| `memindex server api-key create`, `list`, `revoke` | Manages keys in the SQLite store of the local worker. See section 8.6. |
| `memindex server keys rotate` | Makes a new hook key in Postgres, saves it, then revokes the old one. |
| `memindex server jobs status`, `failed`, `retry <id>`, `cancel <id>` | Shows and changes generation jobs in Postgres. |

The commands `keys rotate` and `jobs` MUST have `MEMINDEX_SERVER_DATABASE_URL` set. The `jobs` commands need `--team <id>` or `--project <id>`, unless `MEMINDEX_SERVER_ADMIN=1` is set. `jobs status` shows counts per status and the lane state. `jobs failed` accepts `--limit N` (default 20).

The server script `server-service.cjs` has its own commands. The Docker image and Compose use them. They run only when `MEMINDEX_SERVER_DATABASE_URL` is set and `MEMINDEX_RUNTIME` is empty, `server` or `server-beta`.

| Command | Result |
|---------|--------|
| `server api-key create` | Makes a key. See the flags below. |
| `server api-key list [--active] [--team <id>] [--limit N] [--offset N]` | Lists keys without hashes. `--limit` is 1 to 500, default 100. |
| `server api-key revoke <id>` | Revokes one key. |
| `server api-key migrate-scopes <id> [--scope a,b]` | Replaces the scopes of one key. The default is `memories:read,memories:write`. |
| `server keys` | The same as `api-key list --active`. |
| `server jobs list [--status S] [--limit N]` | Lists jobs. `--limit` is 1 to 500, default 50. |
| `server jobs inspect <id>` | Shows one job. |
| `worker start` | Runs the generation worker only. |

Flags of `server api-key create`:

| Flag | Default | Meaning |
|------|---------|---------|
| `--scope` or `--scopes` | `memories:read` | A comma list of scopes. |
| `--team` | none | The team of the key. Without it, the command finds or makes the local team and project, and limits the key to that project. |
| `--project` | none | Limits the key to one project. The command reads it only with `--team`. |
| `--team-wide` | off | Without `--team`, makes a key with no project limit. |
| `--actor` | `system:server-cli` | The member that owns the key. A new actor joins the team with `--role`. An existing member keeps their role. |
| `--role` | `owner` | `owner`, `admin`, `member` or `viewer`. |
| `--name` | `server-api-key` | A name that the command echoes. The server does not store it. |

The output is JSON with `id`, `key` (shown once), `teamId`, `projectId`, `actorId` and `scopes`. A key is `mi_` plus 48 hexadecimal characters.

## 6. Configuration

All settings are environment variables of the server process.

### 6.1 Core

| Variable | Default | Meaning |
|----------|---------|---------|
| `MEMINDEX_SERVER_DATABASE_URL` | none | The Postgres connection string. It is required. The server does not start without it. |
| `MEMINDEX_RUNTIME` | `server` | `server` or `server-beta`. Docker refuses any other value. |
| `MEMINDEX_AUTH_MODE` | `api-key` | `api-key`, `local-dev` or `disabled`. `disabled` acts as `api-key`. |
| `MEMINDEX_ALLOW_LOCAL_DEV_BYPASS` | off | `1` allows keyless loopback requests when the mode is `local-dev`. |
| `MEMINDEX_SERVER_HOST` | `127.0.0.1` | The bind address. |
| `MEMINDEX_SERVER_PORT` | per user | The listen port; see section 4 for platform defaults. |
| `MEMINDEX_PUBLIC_URL` | the request host | The base URL in connect commands. Set it behind a proxy. |
| `MEMINDEX_SERVER_EXTENSIONS` | empty | A comma list of absolute module paths. See section 12. |

### 6.2 Postgres pool

| Variable | Default |
|----------|---------|
| `MEMINDEX_POSTGRES_POOL_MAX` | 10 |
| `MEMINDEX_POSTGRES_IDLE_TIMEOUT_MS` | 30000 |
| `MEMINDEX_POSTGRES_CONNECTION_TIMEOUT_MS` | 5000 |
| `MEMINDEX_POSTGRES_STATEMENT_TIMEOUT_MS` | 30000 |
| `MEMINDEX_POSTGRES_SSL` | unset |

A value that is not a positive number gives the default. For TLS, `disable` turns encryption off; `allow`, `prefer`, and `require` encrypt without checking the server certificate; `verify-ca` and `verify-full` require a trusted certificate. The driver uses TLS directly for `allow` and `prefer`, without a plaintext fallback. `MEMINDEX_POSTGRES_SSL` takes precedence over the URL's `sslmode`, which takes precedence over `PGSSLMODE`. The selected policy is also normalized in the URL so the driver cannot replace it when reading certificate options; certificate paths are preserved. `verify-ca` checks the hostname too, like `verify-full`. With no mode or other URL TLS options set, TLS stays off and the URL is unchanged. Unknown modes produce a warning and leave URL TLS options to the driver.

### 6.3 Queue

| Variable | Default | Meaning |
|----------|---------|---------|
| `MEMINDEX_QUEUE_ENGINE` | `sqlite` | `bullmq` turns on the queue and the generation worker. With `sqlite` the server serves routes, but no worker runs and jobs stay queued. Docker requires `bullmq`. |
| `MEMINDEX_REDIS_URL` | empty | A `redis://` or `rediss://` URL. It is required with `bullmq`. It overrides host and port. |
| `MEMINDEX_REDIS_HOST` | `127.0.0.1` | Used when no URL is set. |
| `MEMINDEX_REDIS_PORT` | 6379 | Used when no URL is set. |
| `MEMINDEX_REDIS_MODE` | `external` | `external`, `managed` or `docker`. Health output reports it. |
| `MEMINDEX_QUEUE_REDIS_PREFIX` | `memindex` | The key prefix. A character that is not a letter, digit, `_` or `-` becomes `_`. |
| `MEMINDEX_GENERATION_DISABLED` | off | `1` or `true`: this process serves HTTP and runs no generation worker. |
| `MEMINDEX_SERVER_GENERATION_CONCURRENCY` | 1 | Jobs in parallel per lane. The maximum is 64. A higher value is reduced to 64 with a warning. |

### 6.4 Provider

| Variable | Default | Meaning |
|----------|---------|---------|
| `MEMINDEX_SERVER_PROVIDER` | empty | `claude` (or `anthropic`), `gemini`, `openrouter` or `custom`. When empty, only the reindex lane runs and the server logs a warning. |
| `MEMINDEX_SERVER_MODEL` | by provider | `claude-sonnet-5` for Claude, `gemini-flash-latest` for Gemini, `openai/gpt-6-luna` for OpenRouter. |
| `ANTHROPIC_API_KEY` or `MEMINDEX_ANTHROPIC_API_KEY` | none | The Claude key. |
| `GEMINI_API_KEY` or `MEMINDEX_GEMINI_API_KEY` | none | The Gemini key. |
| `OPENROUTER_API_KEY` or `MEMINDEX_OPENROUTER_API_KEY` | none | The OpenRouter key. |
| `MEMINDEX_OPENROUTER_BASE_URL` or `OPENROUTER_BASE_URL` | OpenRouter | Any OpenAI-compatible base URL. |
| `MEMINDEX_OPENROUTER_EXTRA_BODY` | none | JSON merged into each OpenRouter request body. |
| `MEMINDEX_SERVER_MAX_OUTPUT_TOKENS` | 4096 | A positive integer. A truncated reply that cannot be parsed fails without another job attempt; an empty reasoning-truncated reply may use the one correction described below. |
| `MEMINDEX_OBSERVER_THINKING` | `disabled` | Built-in Claude provider only: `disabled`, `adaptive`, `enabled`, `enabled:<tokens>`, or `omit`. Enabled thinking adds at least 1024 tokens to the output allowance. |
| `MEMINDEX_CUSTOM_PROVIDER_MODULE` | none | With provider `custom`: the absolute path of a module that exports `createProvider(helpers)`. Only the environment sets it. The server logs the path and the SHA-256 of the module at start. |
| `MEMINDEX_SUMMARY_INPUT_BUDGET_BYTES` | 600000 | The most event bytes sent for one summary. A larger session keeps the first and last events, about half the budget each, and drops the middle. |

The server aborts one provider call after 10 minutes. Claude requests omit temperature for model compatibility. OpenRouter requests disable reasoning unless an explicit policy is configured; the default hosted model retains its low-effort policy. An empty reply cut off by reasoning may be retried once with reasoning disabled, within the job's two-paid-send limit. Both replies' reported usage is retained.

### 6.5 Limits and metering

See section 9.

### 6.6 Checks in Docker

The process is "in Docker" when `MEMINDEX_DOCKER` is `1` or `true`, or when `/.dockerenv` exists. In Docker, the server refuses to start and lists all problems when any of these is true:

1. `MEMINDEX_SERVER_DATABASE_URL` is missing.
2. `MEMINDEX_QUEUE_ENGINE` is missing or is not `bullmq`.
3. `MEMINDEX_REDIS_URL` is missing.
4. `MEMINDEX_AUTH_MODE=local-dev`, or `MEMINDEX_ALLOW_LOCAL_DEV_BYPASS` is `1` or `true`.
5. `MEMINDEX_RUNTIME` is set to a value other than `server` or `server-beta`.

Outside Docker, only the database URL, and the Redis URL with `bullmq`, are required.

## 7. Docker files in the repository

| File | Purpose |
|------|---------|
| `docker-compose.yml` | The deployable stack. Services: `postgres` (postgres:17-alpine), `valkey` (valkey/valkey:8-alpine, append-only, `noeviction`), `memindex-server` (HTTP only, port 38877) and `memindex-worker` (generation only). Every service has `restart: unless-stopped`. |
| `docker/memindex/Dockerfile` | The image. It has node:20, Bun 1.3.12, uv 0.11.7 and the Claude Code CLI. It copies the built `plugin/` to `/opt/memindex`. It runs as the user `node`. |
| `docker/memindex/entrypoint.sh` | Chooses what the container runs. |
| `docker/memindex/build.sh` | Runs `npm run build`, then `docker build`. The tag is `memindex:basic`. `TAG` overrides it. |
| `docker/memindex/run.sh` | Opens an interactive shell in the image with Claude credentials mounted. |
| `docker/docker-compose.e2e.yml` | Adds a one-shot Node container that runs `docker/e2e/server-e2e.mjs` against the stack. |
| `scripts/e2e-server-docker.sh` | Starts the stack under a temporary project name, runs the end-to-end checks, and stops the stack. |

In `docker-compose.yml` the server service sets `MEMINDEX_GENERATION_DISABLED=true`, `MEMINDEX_QUEUE_ENGINE=bullmq` and `MEMINDEX_AUTH_MODE=api-key`. It builds `MEMINDEX_SERVER_DATABASE_URL` from `POSTGRES_USER`, `POSTGRES_PASSWORD` and `POSTGRES_DB`. These three have no defaults. `MEMINDEX_REDIS_URL` defaults to `redis://valkey:6379`. The worker service sets `MEMINDEX_SERVER_PROVIDER` (default `claude`) and passes `ANTHROPIC_API_KEY`, `MEMINDEX_ANTHROPIC_API_KEY`, `GEMINI_API_KEY` and `OPENROUTER_API_KEY`. The volumes are `memindex-data`, `postgres-data` and `valkey-data`.

The container mode comes from `MEMINDEX_CONTAINER_MODE`:

| Mode | The container runs |
|------|--------------------|
| `server` (default) | The HTTP server, `server-service.cjs --daemon`. |
| `worker` | Only the generation worker. The entrypoint clears `MEMINDEX_GENERATION_DISABLED` for it. |
| `shell` or `tooling` | The command you pass, or `bash`. |

The entrypoint sets `MEMINDEX_DOCKER=1` and defaults `MEMINDEX_RUNTIME` to `server-beta`. It copies the file named by `MEMINDEX_CREDENTIALS_FILE` to `~/.claude/.credentials.json`.

**WARNING:** The Compose file has no TLS and no proxy. Put a TLS proxy in front before you expose it to the internet. Set `MEMINDEX_PUBLIC_URL` to the public address.

## 8. Authentication

### 8.1 API keys

A client sends the key as `Authorization: Bearer <key>` or as `X-Api-Key: <key>`. New Postgres keys are stored as salted scrypt hashes. The key is shown once, at creation. Existing SHA-256 keys still authenticate and their hashes are never rewritten on use, so a server rollback preserves their sign-in.

A key row holds the team, an optional project, the member that owns the key, the scopes, an optional expiry, a revoke time and a last-used time. The last-used time updates at most once a minute.

A key works only while the key is not revoked, has not expired, and its member is still in the team. Removing a member disables their keys at once.

### 8.2 Scopes

A key carries `memories:read` or `memories:write`, or both. `memories:read` covers actions that only look. `memories:write` covers actions that change data. `*` covers both. A read key held by an owner stays a read key.

### 8.3 Roles and permissions

The roles are `owner`, `admin`, `member` and `viewer`. The server reads the role from `team_members` on every request. A role change applies to the next request.

A request passes only when the key scope covers the action and the role is listed for it. The full table is in [server-api.md](server-api.md), section 3.2. In short:

- All roles read, export and see usage.
- `owner`, `admin` and `member` write and delete single observations.
- `owner` and `admin` purge a project, create keys, list and revoke keys, and manage members.
- Listing keys, revoking keys, and member actions need a team-wide key. A project-limited key is refused.

### 8.4 People rules

1. A caller MUST NOT grant, change or remove a role above their own. An admin cannot invite, promote to, demote or remove an owner, and cannot revoke an owner's key.
2. A team MUST keep at least one owner. The last owner cannot be demoted or removed.
3. A membership change locks the team row. Two admins who act at the same time cannot both pass the checks.
4. Removing a member deletes the membership. It revokes all keys of that member in the team. It revokes the invites addressed to the member and the invites the member sent.

### 8.5 Invites

An admin creates an invite for an email address and a role. The invite is a single-use token that starts with `inv_`. The server stores only its hash. The token expires after 7 days. The creator MAY set 1 to 30 days.

The invitee redeems the token with `POST /v1/invites/accept`. That route needs no key. The server adds the person as a member. It makes their first key with both scopes. It returns a connect command. If the inviter has been removed or demoted below the right to invite, the token is refused. Every failure gives the same 404 answer.

### 8.6 Auth modes and key stores

| Mode | Behavior |
|------|----------|
| `api-key` | Every authenticated route needs a key. This is the default. |
| `local-dev` | A request with no key also passes, when `MEMINDEX_ALLOW_LOCAL_DEV_BYPASS=1`, the connection is from loopback, the `Host` header is `127.0.0.1`, `localhost` or `::1`, and none of the headers `Forwarded`, `X-Forwarded-For`, `X-Forwarded-Host`, `X-Real-IP` is present. That caller acts as owner. Docker refuses this mode. |
| `disabled` | Acts as `api-key`. |

There are two key stores:

- The Postgres server keeps new keys in `api_keys` as salted scrypt hashes, with roles. Existing SHA-256 rows remain unchanged for rollback compatibility. Manage them with `server-service.cjs server api-key ...`, with the invite flow and with `POST /v1/keys`.
- The local worker keeps keys in SQLite. It stores a salted scrypt hash and matches by the first 10 characters of the key. It has no roles. `memindex server api-key ...` manages this store.

The additive `key_prefix` column narrows salted-key verification by the first 10
characters. A bounded asynchronous crypto queue keeps the request loop free;
verified proofs are cached per database pool, while every request still reads
current membership, scope, expiry and revocation. Standalone key commands apply
the additive schema upgrade before issuing keys.

On rollback, the previous SHA-256-only server continues accepting keys that
existed before this change. Keys issued as scrypt hashes after the upgrade need
the new verifier and will not authenticate on the previous server. No legacy
hash is rehashed, dropped or copied elsewhere by this upgrade. Private hosting
issuers that pass ready hashes to `createApiKey` retain that API; to issue salted
keys they must supply a scrypt hash and prefix to `createApiKeyWithPrefix`.

### 8.7 Better Auth

The local worker mounts `ALL /api/auth/*splat` and hands it to Better Auth. The instance has base path `/api/auth`, the API-key plugin with key prefix `mi_`, and the organization plugin with teams on. The Postgres server does not mount it.

## 9. Rate limits, quotas and usage

All guards are off until the operator sets the variable. All guards let the request through if their own store fails.

| Variable | Effect |
|----------|--------|
| `MEMINDEX_RATE_LIMIT_PER_MIN` | A value above 0 limits each key to that many requests in a fixed 60-second window. Postgres holds the counters, so the limit holds across servers. Over the limit, the server answers 429 `rate_limited`. Every response carries `X-RateLimit-Limit`, `X-RateLimit-Remaining` and `X-RateLimit-Reset` (Unix seconds). A 429 adds `Retry-After`. |
| `MEMINDEX_MONTHLY_REQUEST_CAP` | A value above 0 caps `request` usage per team per UTC month. At the cap, the server answers 402 `quota_exceeded` with `used` and `cap`. |
| `MEMINDEX_MONTHLY_TOKEN_CAP` | A value above 0 caps `tokens` usage per team per UTC month. It applies to write-scope routes only. A team over the cap still reads. |
| `MEMINDEX_USAGE_METERING` | `1` records one `request` usage event per authenticated request, with method, path and key id. Request counts exist only while this is on. |

The order for a request is: key and permission check, rate limit, quotas, metering. The guards cover the canonical routes and both `/api/sessions/*` compatibility routes. The viewer's data routes (`/stream` and the `/api/*` reads) use the rate limit only, so viewing does not use up monthly requests. `POST /v1/invites/accept` has no key permission check and does not use these guards. Rejected writes are not metered as admitted requests.

`GET /v1/usage` returns the totals per kind for the current UTC month. The server writes the kinds `request`, `tokens` and `observation`.

## 10. Audit log

The server writes a row to `audit_log` for every authenticated action that reads or changes team data. A row holds the team, project, actor, key id, action name, resource type, resource id and JSON details, including the request id. If an audit write fails, the server logs it and the request goes on. Member and key changes write their audit row in the same transaction as the change.

Each request has an id. The server keeps an inbound `X-Request-Id` if it uses only letters, digits, `-` and `_`, and has at most 64 characters. Otherwise it makes a UUID. It returns the id in `X-Request-Id`. It stores the id on audit rows and queue payloads.

| Area | Actions |
|------|---------|
| Capture | `event.received`, `event.batch_received`, `session.write`, `session.end`, `memory.write` |
| Reads | `observation.read`. The details name the mode: `search`, `context`, `recent`, `event_observations`, `jobs_list`, `team_jobs`, `project_jobs`. The MCP route adds `via: mcp`. |
| Deletes | `observation.deleted`, `project.memory_purged` |
| Export | `memory.exported` |
| Reindex | `observation.reindex_requested` |
| Jobs | `generation_job.retried_by_operator`, `generation_job.cancelled_by_operator`, `generation_job.processing`, `generation_job.stalled`, `generation_job.scope_violation`, `generation_job.revoked_key` |
| Keys | `api_key.created`, `api_key.revoked` |
| Members | `member.invited`, `member.joined`, `member.role_changed`, `member.removed` |

The Postgres server has no route that reads the audit log. The local worker has `GET /v1/audit`.

## 11. Storage

All tables are in Postgres. The server creates them with `IF NOT EXISTS` at every start. It does this in one transaction under an advisory lock, so two servers that start together take turns. The recorded schema version is 2. The version table is `server_beta_schema_migrations`.

| Area | Tables | Content |
|------|--------|---------|
| Tenancy | `teams`, `projects` | A team owns projects. Child tables carry both ids and a composite foreign key, so a row cannot point at another team's project. |
| People and keys | `team_members`, `team_invites`, `api_keys` | Members with a role. Invite tokens (hash only). Keys (hash only) with scopes, optional project, revoke time, expiry and last-used time. |
| Capture | `server_sessions`, `agent_events` | One row per session and one row per raw event. |
| Notes | `observations`, `observation_sources` | Observations with `kind`, `content`, JSON `metadata`, a `generation_key` that is unique per team and project, and a full-text column with a GIN index. Source rows link a note to its event, summary or manual write. |
| Queue ledger | `observation_generation_jobs`, `observation_generation_job_events` | One row per job (status, attempts, lock owner, last error, queue payload) and a log of its lifecycle. |
| Audit | `audit_log` | Who did what, and when. |
| Limits | `usage_events`, `rate_limit_counters` | Append-only usage records and per-key request counters. |

Rules that the storage layer enforces:

1. **Events are deduplicated.** The idempotency key combines team, project, source, platform, the agent's session id, event type, time and payload. A repeated event returns the stored row.
2. **Private text is removed on write.** The server strips `<private>` sections from event payloads, event metadata, session metadata and manually saved and generated memories before storage, including nested metadata. Captured payloads and metadata and memory content and metadata also follow the configured secret filtering rules. A manually saved memory with no content left after filtering is rejected. Write-only capture keys receive identifiers and lifecycle status without saved prompts or event content.
3. **Sessions are unique per platform.** The same external session id exists once per project and platform. A repeated start returns the existing row.
4. **Keyword search** uses Postgres full-text search with `websearch_to_tsquery('english', ...)`, ranked by `ts_rank` and recency. Plain queries containing Chinese, Japanese, Korean or another unsegmented script also match each script term as a literal substring, so `连接池` finds `修改了连接池配置`. Each query term must match; English stop words are ignored. These substring results sort newest updated first. Quoted phrases, exclusions and `OR` keep full-text matching. All project, team, platform, folder, date and mode filters still apply. Search by meaning keeps its existing combination with keyword results. Without a query, results sort newest first.
5. **Deletes cascade.** Deleting a project deletes its sessions, events, observations and jobs. Deleting an observation deletes its source links. Deleting a session only clears the link on its observations and events.
6. **Older databases upgrade in place.** The version 2 step adds `team_invites`. It also makes the member of every working key an owner of the key's team, once.

## 12. Queue and jobs

Every unit of generation is a row in `observation_generation_jobs` first and a queue message second. The server writes the row in the same transaction as the event or session change. It publishes the message after the commit. Postgres is the record. Redis is the transport.

### 12.1 Lanes

| Lane | Queue name | Source type | Work |
|------|-----------|-------------|------|
| `event` | `server_beta_generate_event` | `agent_event` | Turn one event into observations. |
| `summary` | `server_beta_generate_summary` | `session_summary` | Write one summary when a session ends. |
| `reindex` | `server_beta_reindex` | `observation_reindex` | Refresh the search entry of one observation. It calls no model. |

The queue job id is a deterministic hash (`evt_`, `sum_` or `rdx_` plus SHA-256). Publishing the same work twice gives one message. A session has one summary job, however often it ends. Each reindex request makes a new job.

### 12.2 Statuses and transport

A job has the status `queued`, `processing`, `completed`, `failed` or `cancelled`. Each change appends a row to `observation_generation_job_events` with one of these types: `queued`, `enqueued`, `processing`, `retry_scheduled`, `completed`, `failed`, `cancelled`.

`transport` in a response tells what happened at publish time. `enqueued` means the message is on the queue. `queued_only` means the row is stored and the publish did not happen. `skipped` means no job was wanted, for example with `?generate=false`. With BullMQ enabled, the worker checks queued rows at startup and every 5 minutes, publishing any missing messages. A queue outage leaves those rows queued for the next sweep.

### 12.3 Worker behavior

1. The worker checks each message against its stored row. Team and project MUST match. The job MUST NOT be finished or cancelled. The key that created it MUST NOT be revoked. A mismatch fails the job without retry and writes an audit row.
2. Each message has 3 attempts, with exponential backoff that starts at 5 seconds. The queue keeps finished messages for 7 days (up to 1000) and failed messages for 30 days (up to 1000). The lock lasts 5 minutes.
3. A provider reply of "rate limited" is retried, up to `max_attempts` (3). A network error, timeout or server error may have been billed. It is retried at most once, so a job makes at most 2 paid calls. An unusable reply, an authentication failure or a quota failure is final. The stored retry delays are 5 seconds, 25 seconds and 125 seconds, capped at 10 minutes.
4. A stalled message is counted and writes the audit action `generation_job.stalled`. At start, and every 5 minutes after, the worker reclaims rows that stay in `processing` with a lock older than 15 minutes, or older than one provider call plus the lock time if that is longer. A reclaimed row returns to `queued` and is republished. If it cannot be republished, it becomes `failed`.
5. After a job commits, the worker records the tokens used as usage kind `tokens` and the number of observations as kind `observation`.

The queued-job sweep covers all three lanes and reuses each stored queue id. It
leaves existing messages alone, including delayed, active and finished messages.
Future retries wait until their scheduled time, and jobs with no attempts left
are not republished. A Postgres transaction advisory lock allows only one queued-job
sweep at a time across server processes. The scan reads every page, so existing
messages cannot hide missing ones further down the backlog.

Hosting's allowance and spending-cap release sweep selects explicitly held jobs
only. Recovery of ordinary unpublished jobs runs in the server and does not
depend on that hosting sweep. A held job still passes the allowance check before
any provider call.

Each generation attempt may write notes or report a failure only while it owns the
Postgres processing lock. Late replies from reclaimed attempts are discarded,
including session summaries. The ownership check locks the row through the write
transaction, without holding a database lock during the provider call. Recovery
may still require another paid provider call; provider execution is not exactly once.

### 12.4 Retry and cancel

| Job state | Retry | Cancel |
|-----------|-------|--------|
| `queued` | Checks the queue. An existing message gives `alreadyQueued: true`; a missing message is republished with the same id and gives `alreadyQueued: false`. Attempts and retry counts stay unchanged. An unavailable queue gives 503 and leaves the job saved. | Cancelled. |
| `processing` | Refused with 409. | Cancelled in the database. The running attempt finishes, but the worker re-checks the status and writes nothing. |
| `completed` | Refused with 409, because a second run would add a parallel set of observations. | Refused with 409. |
| `failed` or `cancelled` | Back to `queued`. Locks and times are cleared. Attempts are kept, never above `max_attempts - 1`. `retried_count` grows by 1. The message is republished. | `cancelled` is a no-op. The answer has `alreadyCancelled: true`. |

The routes are `POST /v1/jobs/:id/retry` and `POST /v1/jobs/:id/cancel`. See [server-api.md](server-api.md). The command `memindex server jobs` does the same.

## 13. Procedures

### 13.1 Start the stack with Docker Compose

Preconditions:

- Docker and Docker Compose are installed.
- You have a model key for the provider you choose.

Steps:

1. Set the three Postgres variables and the model key in the shell.

   ```bash
   export POSTGRES_USER=memindex POSTGRES_PASSWORD=change-me POSTGRES_DB=memindex
   export ANTHROPIC_API_KEY=sk-ant-...
   ```

2. Run `docker compose up -d` in the repository root. Expected result: four containers start.
3. Run `curl -fsS http://127.0.0.1:38877/healthz`. Expected result: `{"status":"ok","runtime":"server-beta"}`.

Postconditions: the HTTP server, one generation worker, Postgres and Valkey run. The server has no keys yet. Go to 13.2.

To add generation capacity, run `docker compose up -d --scale memindex-worker=3`.

### 13.2 Make the first API key

Preconditions: the stack from 13.1 runs.

Steps:

1. Run the key command in the server container.

   ```bash
   docker compose exec memindex-server bun /opt/memindex/scripts/server-service.cjs \
     server api-key create --team-wide --scope memories:read,memories:write
   ```

2. Copy the `key` value from the JSON output. Expected result: a string that starts with `mi_`. The server cannot show it again.
3. Store the key in a secret manager.

Postconditions: one owner key with no project limit exists. A team-wide key MUST exist before you invite members (13.4).

### 13.3 Connect a client

Preconditions: you have a key and the server URL.

Steps:

1. Run `curl -s -H "Authorization: Bearer $KEY" $URL/v1/connect`. Expected result: JSON with `mcpUrl` and `connectCommand`.
2. For an MCP client, run the `connectCommand` with your key in place of `<YOUR_API_KEY>`.
3. For hooks, set `MEMINDEX_RUNTIME=server`, `MEMINDEX_SERVER_URL`, `MEMINDEX_SERVER_API_KEY` and `MEMINDEX_SERVER_PROJECT_ID` in the client settings.

Postconditions: the client reads from, or writes to, the server.

### 13.4 Invite a member

Preconditions: you hold a team-wide key of an owner or admin, with write scope.

Steps:

1. Run `POST /v1/members/invites` with the email and the role.

   ```bash
   curl -s -X POST $URL/v1/members/invites -H "Authorization: Bearer $KEY" \
     -H "Content-Type: application/json" -d '{"email":"dev@example.com","role":"member"}'
   ```

   Expected result: status 201 with `invite` and `token`.
2. Send the `token` to the invitee by a private channel.
3. Ask the invitee to run `POST /v1/invites/accept` with the token. Expected result: status 201 with `apiKey` and `connectCommand`.

Postconditions: the person is a member, and holds one key.

### 13.5 Retry a failed job

Preconditions: you hold a key with write scope. The job has the status `failed` or `cancelled`.

Steps:

1. Run `GET /v1/jobs?status=failed` to find the job id.
2. Run `POST /v1/jobs/<id>/retry`. Expected result: status 200 with `alreadyQueued: false`.
3. Run `GET /v1/jobs/<id>`. Expected result: the status moves from `queued` to `processing` to `completed`.

Postconditions: the job ran again. If the status is `processing` or `completed`, the retry is refused with 409.

### 13.6 Run generation as a separate process

Preconditions: Postgres and Redis run. The HTTP process has `MEMINDEX_GENERATION_DISABLED=true`.

Steps:

1. On the worker host, set `MEMINDEX_SERVER_DATABASE_URL`, `MEMINDEX_QUEUE_ENGINE=bullmq`, `MEMINDEX_REDIS_URL`, `MEMINDEX_SERVER_PROVIDER` and the provider key.
2. Run `npx memindex server worker start`. In Docker, use `MEMINDEX_CONTAINER_MODE=worker`.
3. Run `GET /v1/info` on the HTTP server. Expected result: the lane counts change as the worker takes jobs.

Postconditions: the worker takes jobs from the shared queue. You MAY run more than one worker.

### 13.7 Rotate the hook key

Preconditions: `MEMINDEX_SERVER_DATABASE_URL` is set on the client machine.

Steps:

1. Run `npx memindex server keys rotate`. Expected result: the command makes a key and saves it to `settings.json`.
2. The command revokes the previous key.

Postconditions: hooks use the new key. **CAUTION:** Another machine that uses the old key loses access.

### 13.8 Export the memory of a team

Preconditions: you hold a key with read scope.

Steps:

1. Run the export.

   ```bash
   curl -s -OJ -H "Authorization: Bearer $KEY" "$URL/v1/export"
   ```

   Expected result: a file named `memindex-export-all-<date>.memindex.jsonl`.
2. Compare the line counts with the header `X-MemIndex-Export-Counts`.

Postconditions: the file holds sessions, prompts, observations and summaries in the NDJSON format that `memindex import` reads.

## 14. Health and info

| Route | Key | Result |
|-------|-----|--------|
| `GET /healthz` | None | `{"status":"ok","runtime":"server-beta"}`. |
| `GET /v1/info` | None | Name, runtime, schema readiness, boundary state and lane counts. Deployment configuration stays private. A Redis problem shows as `unavailable` on the lane; reads have a one-second deadline and share pending requests. |
| `GET /api/health` | None | Status, version, uptime, platform, start-up state and queue health. It answers 503 with status `degraded` if the queue reports a Redis error. |
| `GET /api/readiness` | None | 200 `ready` after the schema setup, otherwise 503 `initializing`. |
| `GET /api/ready` | None | The same state as a server-sent event stream. |
| `GET /api/version` | None | `{"version": "..."}`. |
| `GET /api/instructions` | None | Search instructions. Query parameters: `topic`, `operation`. |
| `POST /api/admin/restart`, `POST /api/admin/promote`, `POST /api/admin/shutdown`, `GET /api/admin/doctor` | Loopback only | Operator controls. The server refuses them unless the request comes from loopback, has a loopback `Host`, and carries no forwarding header. A proxy on the same machine cannot reach them. |

The viewer is at `GET /`. The server reads `viewer.html` once at start from `ui/` or `plugin/ui/` in the install. If the page is missing, the route answers 503 `ViewerUnavailable`. The page is public. Its feeds, project catalog, sessions and processing status require read permission and stay within the key's team and project scope. Feed pages contain at most 100 items and accept offsets through 10,000; the final allowed page marks the cap instead of offering an unreachable next page. Shared server logs are unavailable through the viewer.

The browser's fetch and event-stream requests do not attach a key. To use this page in a browser, an authenticated reverse proxy must supply a read credential; every visitor behind that proxy shares its team and project scope. The stream sends an opening catalog and processing snapshot followed by keepalives. Reloading or reconnecting refreshes the snapshot; it does not broadcast ongoing memory changes.

## 15. Extensions

A server loads extra code when `MEMINDEX_SERVER_EXTENSIONS` lists absolute module paths. A module exports `extension` or a default export. The export is an object with a `name`, or a function that returns one. A relative path, a module that does not load, or a bad export stops the server at start.

| Hook | When it runs |
|------|--------------|
| `migrate(context)` | Once at start, after the server tables exist and before listening. It MUST be safe to run at every start. |
| `preBodyParserRoutes(context)` | Routes that mount before the JSON body parser, for endpoints that need raw request bytes. |
| `routes(context)` | Extra routes that mount with the server routes. |
| `startBackground(context)` | After the server listens. It MAY return a handle with `stop()`. The server calls it on shutdown. If the hook throws, the server stops what it started and does not run. |

The `context` has the Postgres `pool`, the environment `env` and a clock `now()`.

## 16. Source

| Section | Repository paths |
|---------|------------------|
| 3, 4, 14, 15 | `src/server/runtime/ServerService.ts`, `src/server/runtime/create-server-service.ts`, `src/server/runtime/ServerViewerRoutes.ts`, `src/server/runtime/types.ts`, `src/server/extensions.ts`, `src/services/server/Server.ts` |
| 4.3, 5 | `src/npx-cli/commands/server.ts`, `src/npx-cli/commands/server-jobs.ts`, `src/npx-cli/commands/runtime.ts`, `src/services/hooks/server-bootstrap.ts` |
| 6 | `src/storage/postgres/config.ts`, `src/storage/postgres/pool.ts`, `src/server/runtime/ActiveServerQueueManager.ts`, `src/server/runtime/ActiveServerGenerationWorkerManager.ts`, `src/server/generation/` |
| 7 | `docker-compose.yml`, `docker/docker-compose.e2e.yml`, `docker/memindex/`, `scripts/e2e-server-docker.sh` |
| 8 | `src/server/auth/`, `src/server/middleware/postgres-auth.ts`, `src/server/middleware/request-auth-helpers.ts`, `src/storage/postgres/members.ts`, `src/storage/postgres/auth.ts` |
| 9, 10 | `src/server/middleware/rate-limit.ts`, `src/server/middleware/usage-metering.ts`, `src/server/middleware/request-id.ts`, `src/storage/postgres/usage.ts`, `src/storage/postgres/rate-limit.ts` |
| 11 | `src/storage/postgres/` |
| 12 | `src/server/jobs/`, `src/server/generation/`, `src/server/services/`, `src/server/routes/v1/ServerV1PostgresRoutes.ts` |
