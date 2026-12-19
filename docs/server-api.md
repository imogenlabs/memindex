# Server HTTP API reference

| Field | Value |
|-------|-------|
| Document | server-api.md |
| Audience | Developer, Administrator |
| Topic type | Reference |
| Applies to | The current MemIndex release |
| Status | Current |

## 1. Purpose and scope

This document lists all 44 HTTP routes of the MemIndex server. Each route has one entry in the same template. The document gives the permission, the parameters, the output and the errors of each route. It does not explain how to install or run the server. See [server.md](server.md) for that. Worker-only routes are in [worker-api.md](worker-api.md).

## 2. Terms used in this document

| Term | Meaning |
|------|---------|
| API key | A secret string that starts with `mi_`. A client sends it to prove who it is. |
| Team | The tenant. Every key, member, project and record belongs to one team. |
| Project | A named container for the data of one codebase or folder. It belongs to one team. |
| Member | A person in a team. A member has one role. |
| Role | One of `owner`, `admin`, `member`, `viewer`. The role decides which actions a key may do. |
| Scope | A permission class on a key. `memories:read` is for actions that only read. `memories:write` is for actions that change data. `*` grants both. |
| Team-wide key | A key with no project limit. |
| Project-limited key | A key that works only for one project. |
| Event | One raw record that an agent sends, for example one tool use. |
| Session | One agent run. The server stores it as a server session. |
| Observation | A note that the server stores in Postgres. A model writes most observations from events. A client writes the others with `POST /v1/memories`. |
| Memory item | The record type of the SQLite store. The response key is `memory`. |
| Generation job | One unit of model work. It turns an event into observations, writes a session summary, or reindexes one observation. |
| Lane | A queue for one kind of generation job: `event`, `summary` or `reindex`. |
| Transport | The state of the queue publish for a job: `enqueued`, `queued_only` or `skipped`. |
| Postgres server | The server process described in [server.md](server.md). It stores data in Postgres. |
| Local worker | The per-user process that stores data in SQLite. It also serves a part of this API. |
| JSON | JavaScript Object Notation. |
| NDJSON | Newline-delimited JSON. One JSON value per line. |
| MCP | Model Context Protocol. |

## 3. Conventions

### 3.1 Runtimes that serve the routes

Two processes serve this API. A route that both processes serve behaves differently in each. The entry states the difference.

| Process | Store | Routes it serves |
|---------|-------|------------------|
| Postgres server | Postgres | All routes except those marked "Local worker only". |
| Local worker | SQLite | `GET /healthz`, `GET /v1/info`, `GET /v1/projects`, `POST /v1/projects`, `GET /v1/projects/:id`, `POST /v1/sessions/start`, `POST /v1/sessions/:id/end`, `GET /v1/sessions/:id`, `POST /v1/events`, `POST /v1/events/batch`, `GET /v1/events/:id`, `POST /v1/memories`, `GET /v1/memories/:id`, `PATCH /v1/memories/:id`, `POST /v1/search`, `POST /v1/context`, `GET /v1/audit`, `ALL /api/auth/*splat`. |

Local worker only: `GET /v1/projects`, `POST /v1/projects`, `GET /v1/projects/:id`, `GET /v1/memories/:id`, `PATCH /v1/memories/:id`, `GET /v1/audit`, `ALL /api/auth/*splat`.

### 3.2 Authentication

A client MUST send an API key on every route except the ones marked "No key". The client MUST use one of these headers:

- `Authorization: Bearer <key>`
- `X-Api-Key: <key>`

If both are present, the `Authorization` header wins.

**Postgres server.** The server verifies new keys against salted scrypt hashes using their non-secret prefix. Legacy SHA-256 keys keep their deterministic lookup and stored hash unchanged, including after successful sign-in, so the previous server can still accept them after rollback. The key works only while all of these are true:

1. The key is not revoked.
2. The key has not expired.
3. The member that owns the key is still in the key's team.
4. The key holds the scope that the action needs.

The server reads the member role on every request. The route then checks the permission table below. A request passes only when the role is listed for the action and the key holds the scope.

| Action | Scope | Roles | Team-wide key required |
|--------|-------|-------|------------------------|
| `memory.read` | `memories:read` | owner, admin, member, viewer | No |
| `memory.export` | `memories:read` | owner, admin, member, viewer | No |
| `usage.read` | `memories:read` | owner, admin, member, viewer | No |
| `memory.write` | `memories:write` | owner, admin, member | No |
| `memory.delete` | `memories:write` | owner, admin, member | No |
| `project.purge` | `memories:write` | owner, admin | No |
| `key.create` | `memories:read` and `memories:write` | owner, admin | No |
| `key.read` | `memories:read` | owner, admin | Yes |
| `key.revoke` | `memories:write` | owner, admin | Yes |
| `member.read` | `memories:read` | owner, admin | Yes |
| `member.manage` | `memories:write` | owner, admin | Yes |
| `billing.manage` | `memories:write` | owner | Yes |
| `team.delete` | `memories:write` | owner | Yes |

No route uses `billing.manage` or `team.delete`.

**Local worker.** The worker checks the key scope only (`memories:read` or `memories:write`). The SQLite key store has no roles. Every POST, PATCH and DELETE request to the local worker MUST also carry the installation secret in the `X-Memindex-Secret` header, and its `Host` and `Origin` MUST be trusted by the worker.

**Local-dev mode.** If `MEMINDEX_AUTH_MODE=local-dev` and `MEMINDEX_ALLOW_LOCAL_DEV_BYPASS=1`, a request with no key passes when it comes from loopback, has a loopback `Host`, and has none of the forwarded-client headers. The Postgres server treats that caller as an owner and skips the permission table. Docker deployments MUST NOT use this mode. The server refuses to start in Docker with it on.

### 3.3 Standard errors

Every error body is JSON with the field `error` (a short code) and usually `message`. A validation error has `error: "ValidationError"` and `issues`, the array of schema issues.

| Condition | Status | Body |
|-----------|--------|------|
| No key sent | 401 | `Unauthorized`, `Missing API key (Authorization: Bearer <key> or X-Api-Key: <key>)` |
| Key unknown, revoked, expired, owner removed, or scope missing | 403 | `Forbidden`, `Invalid API key or insufficient scope` |
| Role not allowed for the action | 403 | `Forbidden`, `Your role does not allow this action` |
| Project-limited key on a team-wide action | 403 | `Forbidden`, `This needs a team-wide API key, not one limited to a project` |
| Key has no team (Postgres server) | 403 | `Forbidden`, `API key is not bound to a team` |
| Key limited to another project | 403 | `Forbidden`, `API key is scoped to a different project` |
| Per-key rate limit reached | 429 | `rate_limited`. Headers `Retry-After`, `X-RateLimit-*`. |
| Monthly request or token cap reached | 402 | `quota_exceeded`, with `used` and `cap`. |
| Local worker write without the secret | 401 | `Unauthorized`, `Worker write secret required` |
| Local worker write from an untrusted page | 403 | `Forbidden`, `Worker writes require the viewer origin` |
| Body does not match the schema | 400 | `ValidationError`, `issues` |
| Database refuses a cross-team reference | 403 | `Forbidden`, with the database message |
| Other database failure | 500 | `InternalError`, `Failed to persist event` |

The entries below say "Standard errors" for the first eight rows. The rate-limit and quota rows apply only when the operator sets the matching variables. See [server.md](server.md).

### 3.4 Guards that run on Postgres server routes

A route that names a permission runs these steps in order:

1. Authentication and permission check.
2. The per-key rate limit, if `MEMINDEX_RATE_LIMIT_PER_MIN` is above 0.
3. The monthly request cap, if `MEMINDEX_MONTHLY_REQUEST_CAP` is above 0.
4. The monthly token cap, if `MEMINDEX_MONTHLY_TOKEN_CAP` is above 0. This step runs only for write-scope actions.
5. Usage metering, if `MEMINDEX_USAGE_METERING=1` or `MEMINDEX_MONTHLY_REQUEST_CAP` is above 0.

Every guard lets the request through if its own store fails. The two compatibility routes (`/api/sessions/*`) use the same guards. Every `/v1` route also gets a request id. The server keeps a safe inbound `X-Request-Id` or makes a UUID. It returns the id in the `X-Request-Id` header.

### 3.5 Shared object shapes

| Object | Fields |
|--------|--------|
| Event (Postgres) | `id`, `projectId`, `teamId`, `serverSessionId`, `sourceAdapter`, `sourceEventId`, `eventType`, `platformSource`, `payload`, `metadata`, `occurredAtEpoch`, `receivedAtEpoch`, `createdAtEpoch` |
| Session (Postgres) | `id`, `projectId`, `teamId`, `externalSessionId`, `contentSessionId`, `agentId`, `agentType`, `platformSource`, `generationStatus`, `metadata`, `startedAtEpoch`, `endedAtEpoch`, `lastGeneratedAtEpoch`, `createdAtEpoch`, `updatedAtEpoch` |
| Observation (Postgres) | `id`, `projectId`, `teamId`, `serverSessionId`, `kind`, `content`, `metadata`, `branch`, `createdAtEpoch`, `updatedAtEpoch`. `branch` is the git branch the note was written on, or null. `contentSessionId` and `platformSource` appear when the store returns them. |
| Generation job, short | `id`, `status`, `bullmqJobId`, `sourceType`, `sourceId`, `transport`, `createdAtEpoch`, `updatedAtEpoch` |
| Generation job, status | `id`, `projectId`, `teamId`, `sourceType`, `sourceId`, `agentEventId`, `serverSessionId`, `jobType`, `status`, `bullmqJobId`, `attempts`, `maxAttempts`, `nextAttemptAtEpoch`, `completedAtEpoch`, `failedAtEpoch`, `cancelledAtEpoch`, `lastError`, `createdAtEpoch`, `updatedAtEpoch` |
| Generation job, waited | The short shape plus `attempts` and `maxAttempts`. |
| Job list entry | `id`, `projectId`, `teamId`, `sourceType`, `sourceId`, `status`, `attempts`, `maxAttempts`, `createdAtEpoch`, `completedAtEpoch`, `failedAtEpoch`, `lastError`. `payload` appears only on request. |
| Member | `userId`, `role`, `joinedAt`, `updatedAt` |

Job status values are `queued`, `processing`, `completed`, `failed`, `cancelled`. Job source types are `agent_event`, `session_summary`, `observation_reindex`.

### 3.6 Event body

Both processes read this body for `POST /v1/events` and each item of `POST /v1/events/batch`.

| Name | Type | Required | Default | Constraints |
|------|------|----------|---------|-------------|
| `projectId` | string | Yes | none | At least 1 character. |
| `sourceType` | string | Yes | none | One of `hook`, `worker`, `provider`, `server`, `api`. |
| `eventType` | string | Yes | none | At least 1 character. |
| `occurredAtEpoch` | integer | Yes | none | 0 or more. Milliseconds since the Unix epoch. |
| `serverSessionId` | string or null | No | null | The id of a server session. |
| `contentSessionId` | string or null | No | null | The agent's own session id. |
| `memorySessionId` | string or null | No | null | Read and ignored by the Postgres server. |
| `platformSource` | string or null | No | null | The platform that made the event. |
| `payload` | any | No | `{}` | Stored as JSON. |

The Postgres server also validates and retains `sourceEventId` (a nonempty string or null) and `metadata` (object) when present, for single and batch writes. A replay with the same native receipt returns its original event. It stores `sourceType` in the column `sourceAdapter`.

Mutation responses require read scope to include saved event payloads or metadata. Write-only keys receive event identifiers and timestamps. Session start and end receipts likewise omit saved session metadata for write-only keys, including replays; authorized GET responses remain complete.

The Postgres server reads an optional top-level `branch` (string, the git branch the event happened on). It trims the value and stores it as `metadata.branch`. A value that is not a string, is blank or is longer than 255 characters is ignored without an error. The notes generated from the event carry the same branch; when the event has none, they use `metadata.branch` of its session, then the branch of the latest event of the session that had one.

## 4. Route index

| # | Route | Process | Permission (Postgres) | Section |
|---|-------|---------|-----------------------|---------|
| 1 | `GET /healthz` | Both | None | 5.1.1 |
| 2 | `GET /v1/info` | Both | None | 5.1.2 |
| 3 | `GET /` | Postgres server | None | 5.1.3 |
| 4 | `GET /v1/connect` | Postgres server | `memory.read` | 5.1.4 |
| 5 | `GET /v1/usage` | Postgres server | `usage.read` | 5.1.5 |
| 6 | `POST /v1/sessions/start` | Both | `memory.write` | 5.2.1 |
| 7 | `GET /v1/sessions/:id` | Both | `memory.read` | 5.2.2 |
| 8 | `POST /v1/sessions/:id/end` | Both | `memory.write` | 5.2.3 |
| 9 | `POST /v1/events` | Both | `memory.write` | 5.3.1 |
| 10 | `POST /v1/events/batch` | Both | `memory.write` | 5.3.2 |
| 11 | `GET /v1/events/:id` | Both | `memory.read` | 5.3.3 |
| 12 | `GET /v1/events/:id/observations` | Postgres server | `memory.read` | 5.3.4 |
| 13 | `POST /v1/memories` | Both | `memory.write` | 5.4.1 |
| 14 | `GET /v1/memories/:id` | Local worker only | scope `memories:read` | 5.4.2 |
| 15 | `PATCH /v1/memories/:id` | Local worker only | scope `memories:write` | 5.4.3 |
| 16 | `DELETE /v1/memories/:id` | Postgres server | `memory.delete` | 5.4.4 |
| 17 | `DELETE /v1/projects/:projectId/memory` | Postgres server | `project.purge` | 5.4.5 |
| 18 | `POST /v1/observations/:id/reindex` | Postgres server | `memory.write` | 5.4.6 |
| 19 | `POST /v1/search` | Both | `memory.read` | 5.5.1 |
| 20 | `POST /v1/context` | Both | `memory.read` | 5.5.2 |
| 21 | `POST /v1/mcp` | Postgres server | `memory.read` | 5.5.3 |
| 22 | `GET /v1/mcp` | Postgres server | `memory.read` | 5.5.4 |
| 23 | `GET /v1/export` | Postgres server | `memory.export` | 5.5.5 |
| 24 | `GET /v1/jobs` | Postgres server | `memory.read` | 5.6.1 |
| 25 | `GET /v1/jobs/:id` | Postgres server | `memory.read` | 5.6.2 |
| 26 | `POST /v1/jobs/:id/retry` | Postgres server | `memory.write` | 5.6.3 |
| 27 | `POST /v1/jobs/:id/cancel` | Postgres server | `memory.write` | 5.6.4 |
| 28 | `GET /v1/teams/:teamId/jobs` | Postgres server | `memory.read` | 5.6.5 |
| 29 | `GET /v1/projects/:projectId/jobs` | Postgres server | `memory.read` | 5.6.6 |
| 30 | `GET /v1/members` | Postgres server | `member.read` | 5.7.1 |
| 31 | `POST /v1/members/invites` | Postgres server | `member.manage` | 5.7.2 |
| 32 | `PATCH /v1/members/:userId` | Postgres server | `member.manage` | 5.7.3 |
| 33 | `DELETE /v1/members/:userId` | Postgres server | `member.manage` | 5.7.4 |
| 34 | `POST /v1/invites/accept` | Postgres server | None (the token) | 5.7.5 |
| 35 | `GET /v1/keys` | Postgres server | `key.read` | 5.7.6 |
| 36 | `POST /v1/keys` | Postgres server | `key.create` | 5.7.7 |
| 37 | `DELETE /v1/keys/:id` | Postgres server | `key.revoke` | 5.7.8 |
| 38 | `POST /api/sessions/observations` | Postgres server | `memory.write` | 5.8.1 |
| 39 | `POST /api/sessions/summarize` | Postgres server | `memory.write` | 5.8.2 |
| 40 | `GET /v1/projects` | Local worker only | scope `memories:read` | 5.9.1 |
| 41 | `POST /v1/projects` | Local worker only | scope `memories:write` | 5.9.2 |
| 42 | `GET /v1/projects/:id` | Local worker only | scope `memories:read` | 5.9.3 |
| 43 | `GET /v1/audit` | Local worker only | scope `memories:read` | 5.9.4 |
| 44 | `ALL /api/auth/*splat` | Local worker only | Better Auth | 5.9.5 |

## 5. Route reference

### 5.1 Health, info, viewer, connect and usage

#### 5.1.1 GET /healthz

- **Name:** `GET /healthz`
- **Synopsis:** Returns a liveness answer.
- **Syntax:** `GET /healthz`
- **Parameters:** None.
- **Behavior:**
  1. The route answers with no authentication and no database access.
- **Output:** Postgres server: `{"status":"ok","runtime":"server-beta"}`. Local worker: `{"status":"ok"}`.
- **Errors:**

| Condition | Result |
|-----------|--------|
| None. | The route has no error path. |

- **Side effects:** None.
- **Security:** No key. The route exposes the runtime name only.
- **Example:** `curl -fsS http://127.0.0.1:38877/healthz` prints `{"status":"ok","runtime":"server-beta"}`. The Docker health check uses this route.
- **Related:** 5.1.2.

#### 5.1.2 GET /v1/info

- **Name:** `GET /v1/info`
- **Synopsis:** Returns server identity, schema state and queue health.
- **Syntax:** `GET /v1/info`
- **Parameters:** None.
- **Behavior:**
  1. The Postgres server reads the schema bootstrap state.
  2. It reads the health of the queue manager and the generation worker.
  3. It reads each queue lane concurrently, with a one-second deadline. Unresponsive or failed lanes are marked `unavailable`; healthy lanes retain their counts. Repeated polls share a pending read until it settles.
  4. The local worker returns only its name, version and runtime (when set).
- **Output:** Postgres server: `name` (`memindex-server`), `runtime`, `postgres` (`initialized`), `boundaries` (`queueManager` and `generationWorkerManager`, each containing only `status`), `queueLanes` (per lane: `kind`, `name`, `waiting`, `active`, `completed`, `failed`, `delayed`, `stalled`, `unavailable`). Local worker: `name`, `version`, `runtime` (when set).
- **Errors:**

| Condition | Result |
|-----------|--------|
| Queue unreachable. | 200. The `queueLanes` array is empty or marks a lane `unavailable`. |

- **Side effects:** None.
- **Security:** No key. The route exposes readiness and queue counts. Authentication mode, schema version, connection details and raw driver errors are omitted.
- **Example:** `curl -s http://127.0.0.1:38877/v1/info` returns a JSON object that starts `{"name":"memindex-server","runtime":"server-beta",...}`.
- **Related:** 5.1.1.

#### 5.1.3 GET /

- **Name:** `GET /`
- **Synopsis:** Serves the viewer page.
- **Syntax:** `GET /`
- **Parameters:** None.
- **Behavior:**
  1. The server reads `viewer.html` once at start from `ui/` or `plugin/ui/` in the install.
  2. The route returns those bytes. The server also serves the other static files of both directories.
- **Output:** The HTML page with `Content-Type: text/html; charset=utf-8`.
- **Errors:**

| Condition | Result |
|-----------|--------|
| `viewer.html` was not found at start. | 503. `ViewerUnavailable`, `Viewer UI not found at any expected location`. |

- **Side effects:** None at request time.
- **Security:** No key. The page holds no data. The data calls that the page makes need a key.
- **Example:** `curl -s http://127.0.0.1:38877/` returns the HTML of the viewer.
- **Related:** 5.1.1.

#### 5.1.4 GET /v1/connect

- **Name:** `GET /v1/connect`
- **Synopsis:** Returns the command that connects an MCP client to this server.
- **Syntax:** `GET /v1/connect`
- **Parameters:** None.
- **Behavior:**
  1. The route builds the MCP URL. The base is `MEMINDEX_PUBLIC_URL`, or the request protocol and host. It appends `/v1/mcp`.
  2. It builds the command with the placeholder `<YOUR_API_KEY>`. The route never makes a key.
- **Output:** `mcpUrl`, `connectCommand`, `hint`. An unusable Host returns 400 `InvalidHost` unless `MEMINDEX_PUBLIC_URL` supplies the address.
- **Errors:**

| Condition | Result |
|-----------|--------|
| Standard errors. | See section 3.3. |

- **Side effects:** None.
- **Security:** Needs `memory.read`. The response holds no secret.
- **Example:** The command is `claude mcp add --transport http memindex https://mem.example.com/v1/mcp --header "Authorization: Bearer <YOUR_API_KEY>"`.
- **Related:** 5.7.7, 5.5.3.

#### 5.1.5 GET /v1/usage

- **Name:** `GET /v1/usage`
- **Synopsis:** Returns the usage totals of the team for the current UTC month.
- **Syntax:** `GET /v1/usage`
- **Parameters:** None.
- **Behavior:**
  1. The route computes the first instant of the current UTC month.
  2. It sums usage events of the key's team since then, per kind.
- **Output:** `since` (ISO 8601 timestamp), `usage` (the totals per kind). The server writes the kinds `request`, `tokens` and `observation`. The kind `request` has data while `MEMINDEX_USAGE_METERING=1` or `MEMINDEX_MONTHLY_REQUEST_CAP` is above 0.
- **Errors:**

| Condition | Result |
|-----------|--------|
| Standard errors. | See section 3.3. |

- **Side effects:** None.
- **Security:** Needs `usage.read`. The data covers the key's team only.
- **Example:** `curl -s -H "Authorization: Bearer $KEY" http://127.0.0.1:38877/v1/usage`.
- **Related:** `MEMINDEX_USAGE_METERING` in [server.md](server.md).

#### 5.1.6 Viewer data endpoints

The Postgres runtime serves the viewer through these endpoints. Each requires `memory.read` and uses the authenticated key's team and optional project scope.

| Route | Response |
|-------|----------|
| `GET /api/projects` | Project labels and platform sources in scope. |
| `GET /api/observations`, `GET /api/summaries` | Paginated memory feeds. |
| `GET /api/sessions` | Paginated session catalog. |
| `GET /api/processing-status` | In-scope generation status. |
| `GET /stream` | An initial scoped snapshot and keepalive events. |
| `GET /api/prompts`, `GET /api/settings`, `GET /api/backup/status` | Empty or unconfigured compatibility responses. |
| `GET /api/logs`, `POST /api/logs/clear` | 501: shared server logs are unavailable to the viewer. |

Feed and session pages accept `offset` from 0 to 10000 and `limit` from 1 to 100; invalid values return 400. Browser use requires a trusted proxy that supplies the read key to the viewer's data and stream requests. Everyone using that proxy shares the key's scope.

### 5.2 Sessions

#### 5.2.1 POST /v1/sessions/start

- **Name:** `POST /v1/sessions/start`
- **Synopsis:** Creates a session, or returns the existing one.
- **Syntax:** `POST /v1/sessions/start` with a JSON body.
- **Parameters:** Postgres server:

| Name | Type | Required | Default | Constraints |
|------|------|----------|---------|-------------|
| `projectId` | string | Yes | none | At least 1 character. |
| `externalSessionId` | string | No | none | The agent's own id. At least 1 character. |
| `contentSessionId` | string or null | No | null | At least 1 character. |
| `agentId` | string or null | No | null | At least 1 character. |
| `agentType` | string or null | No | null | At least 1 character. |
| `platformSource` | string or null | No | null | Normalized by the server. |
| `metadata` | object | No | `{}` | Any JSON object. |

Local worker: `projectId` (required), `contentSessionId`, `memorySessionId`, `platformSource` (default `claude`), `title`, `metadata`. All except `projectId` are optional.

- **Behavior:**
  1. The route refuses a project-limited key that names another project.
  2. Postgres server: if `externalSessionId` is set and a session with it exists for the team, project and platform, the route returns that session with status 200.
  3. Otherwise the route creates the session. If two requests race, the loser returns the winner's session with status 200.
  4. The route writes the audit action `session.write`.
  5. The local worker always creates a new session and writes the audit action `session.start`.
- **Output:** 201 or 200 with `{"session": <Session>}`. The local worker returns its own session record.
- **Errors:**

| Condition | Result |
|-----------|--------|
| Standard errors. | See section 3.3. |
| `projectId` is not a project of the team. | 403. The database message. |

- **Side effects:** One row in `server_sessions`. One audit row.
- **Security:** Needs `memory.write`.
- **Example:** `curl -s -X POST $URL/v1/sessions/start -H "Authorization: Bearer $KEY" -H "Content-Type: application/json" -d '{"projectId":"<id>","externalSessionId":"abc-1","platformSource":"claude-code"}'`.
- **Related:** 5.2.2, 5.2.3.

#### 5.2.2 GET /v1/sessions/:id

- **Name:** `GET /v1/sessions/:id`
- **Synopsis:** Returns one session.
- **Syntax:** `GET /v1/sessions/<id>`
- **Parameters:** `id` (path, string, required): the server session id.
- **Behavior:**
  1. Postgres server: the route finds the session in the key's team. A session of another team gives 404.
  2. The route refuses a project-limited key that does not own the session's project.
  3. The local worker reads the session and writes the audit action `session.read`.
- **Output:** `{"session": <Session>}`.
- **Errors:**

| Condition | Result |
|-----------|--------|
| Session not found, or in another team. | 404. `NotFound`, `Session not found`. |
| Standard errors. | See section 3.3. |

- **Side effects:** None on the Postgres server. One audit row on the local worker.
- **Security:** Needs `memory.read`.
- **Example:** `curl -s -H "Authorization: Bearer $KEY" $URL/v1/sessions/<id>`.
- **Related:** 5.2.1.

#### 5.2.3 POST /v1/sessions/:id/end

- **Name:** `POST /v1/sessions/:id/end`
- **Synopsis:** Ends a session and queues one summary job.
- **Syntax:** `POST /v1/sessions/<id>/end`
- **Parameters:** `id` (path, string, required). No body.
- **Behavior:**
  1. The route finds the session in the key's team and checks the project limit.
  2. It sets the end time. A second call keeps the first end time.
  3. It writes one `session_summary` job row and publishes it to the `summary` lane. One session has at most one such job. A repeated call returns the same job.
  4. It writes the audit action `session.end`.
  5. The local worker marks the session completed and writes `session.end`. It creates no job.
- **Output:** `{"session": <Session>, "generationJob": <short job>}`. `generationJob` is absent when no job exists.
- **Errors:**

| Condition | Result |
|-----------|--------|
| Session not found, or in another team. | 404. `NotFound`, `Session not found`. |
| Standard errors. | See section 3.3. |

- **Side effects:** One update to `server_sessions`. One job row and one queue message. One audit row.
- **Security:** Needs `memory.write`.
- **Example:** `curl -s -X POST -H "Authorization: Bearer $KEY" $URL/v1/sessions/<id>/end`.
- **Related:** 5.2.1, 5.6.2, 5.8.2.

### 5.3 Events

#### 5.3.1 POST /v1/events

- **Name:** `POST /v1/events`
- **Synopsis:** Stores one event and queues generation.
- **Syntax:** `POST /v1/events[?generate=true|false][&wait=true|false]`
- **Parameters:** The body is the event body in section 3.6. Query parameters:

| Name | Type | Required | Default | Constraints |
|------|------|----------|---------|-------------|
| `generate` | string | No | `true` | `true` or `false`. `false` stores the event and queues no job. |
| `wait` | string | No | `false` | `true` or `false`. `true` waits for the job to finish. |

- **Behavior:**
  1. The route validates the query and the body.
  2. It checks the project limit of the key.
  3. If `contentSessionId` is set and `serverSessionId` is not, it looks up the matching server session and links the event. A failed lookup stores the event unlinked.
  4. It stores the event and, unless `generate=false`, one `agent_event` job. The same event sent again returns the stored event. Private text and secrets are removed before storage.
  5. It publishes the job to the `event` lane and writes the audit action `event.received`.
  6. With `wait=true`, it polls the job every 100 milliseconds until it is `completed`, `failed` or `cancelled`, for at most 30 seconds. Disconnecting stops response polling; the accepted generation job continues.
  7. The local worker stores the event and writes `event.write`. It queues no job.
- **Output:** 201. `{"event": <Event>, "generationJob": <short job>}`. `generationJob` is absent when no job exists. With `wait=true`, `generationJob` has the waited shape, and `waitTimedOut: true` appears if the 30 seconds passed.
- **Errors:**

| Condition | Result |
|-----------|--------|
| Query value is not `true` or `false`. | 400. `ValidationError`. |
| Body fails the schema. | 400. `ValidationError`. |
| Standard errors. | See section 3.3. |

- **Side effects:** One row in `agent_events`, one job row, one queue message, one audit row.
- **Security:** Needs `memory.write`. Audit rows hold ids, not payloads.
- **Example:** `curl -s -X POST "$URL/v1/events?wait=true" -H "Authorization: Bearer $KEY" -H "Content-Type: application/json" -d '{"projectId":"<id>","sourceType":"api","eventType":"tool_use","occurredAtEpoch":1760000000000,"payload":{"tool":"Read"}}'`.
- **Related:** 5.3.2, 5.6.2.

#### 5.3.2 POST /v1/events/batch

- **Name:** `POST /v1/events/batch`
- **Synopsis:** Stores 1 to 500 events in one request.
- **Syntax:** `POST /v1/events/batch[?generate=...][&wait=...]` with a JSON array.
- **Parameters:** The body is an array of 1 to 500 event bodies (section 3.6). The query parameters are the same as in 5.3.1.
- **Behavior:**
  1. The route validates the array. An empty array or more than 500 items fails.
  2. A project-limited key MUST use its own project in every item. One bad item rejects the whole batch.
  3. It links sessions as in 5.3.1.
  4. It stores all events and jobs in one transaction. A mixed batch keeps each event's own adapter.
  5. It publishes the jobs and writes the audit action `event.batch_received`.
  6. With `wait=true`, the 30 second limit covers the whole batch. Disconnecting stops response polling; accepted jobs continue.
  7. The local worker inserts all events in one transaction and writes `event.batch_write`.
- **Output:** 201. `{"events": [{"event": <Event>, "generationJob": ...}, ...]}`. With `wait=true`, an item that timed out carries `waitTimedOut`, and the top level carries it if any item timed out.
- **Errors:**

| Condition | Result |
|-----------|--------|
| Array is empty, too long, or an item is invalid. | 400. `ValidationError`. |
| A project-limited key names another project. | 403. `API key is scoped to a different project`. |
| Standard errors. | See section 3.3. |

- **Side effects:** As in 5.3.1, for each item.
- **Security:** Needs `memory.write`.
- **Example:** `curl -s -X POST $URL/v1/events/batch -H "Authorization: Bearer $KEY" -H "Content-Type: application/json" -d '[{"projectId":"<id>","sourceType":"hook","eventType":"prompt","occurredAtEpoch":1760000000000}]'`.
- **Related:** 5.3.1.

#### 5.3.3 GET /v1/events/:id

- **Name:** `GET /v1/events/:id`
- **Synopsis:** Returns one event.
- **Syntax:** `GET /v1/events/<id>`
- **Parameters:** `id` (path, string, required).
- **Behavior:**
  1. The route finds the event in the key's team and checks the project limit.
  2. The local worker also writes the audit action `event.read`.
- **Output:** `{"event": <Event>}`.
- **Errors:**

| Condition | Result |
|-----------|--------|
| Event not found, or in another team. | 404. `NotFound`, `Event not found`. |
| Standard errors. | See section 3.3. |

- **Side effects:** None on the Postgres server.
- **Security:** Needs `memory.read`. The response includes the full payload.
- **Example:** `curl -s -H "Authorization: Bearer $KEY" $URL/v1/events/<id>`.
- **Related:** 5.3.4.

#### 5.3.4 GET /v1/events/:id/observations

- **Name:** `GET /v1/events/:id/observations`
- **Synopsis:** Lists the observations that one event produced.
- **Syntax:** `GET /v1/events/<id>/observations`
- **Parameters:** `id` (path, string, required).
- **Behavior:**
  1. The route finds the event in the key's team. Another team gives 404.
  2. It checks the project limit.
  3. It lists the observations linked to the event, oldest first.
  4. It writes the audit action `observation.read` with mode `event_observations`.
- **Output:** `eventId`, `observations`. Each item has the observation fields, plus `generationKey`, `createdByJobId` and `source` (`id`, `sourceType`, `sourceId`, `generationJobId`, `createdAtEpoch`).
- **Errors:**

| Condition | Result |
|-----------|--------|
| Event not found, or in another team. | 404. `NotFound`, `Event not found`. |
| Standard errors. | See section 3.3. |

- **Side effects:** One audit row.
- **Security:** Needs `memory.read`.
- **Example:** `curl -s -H "Authorization: Bearer $KEY" $URL/v1/events/<id>/observations`.
- **Related:** 5.3.3.

### 5.4 Observations and memory items

#### 5.4.1 POST /v1/memories

- **Name:** `POST /v1/memories`
- **Synopsis:** Writes one note directly. No model runs.
- **Syntax:** `POST /v1/memories` with a JSON body.
- **Parameters:** Postgres server:

| Name | Type | Required | Default | Constraints |
|------|------|----------|---------|-------------|
| `projectId` | string | Yes | none | At least 1 character. |
| `content` | string | Yes | none | At least 1 character. |
| `serverSessionId` | string or null | No | null | Wins over `contentSessionId`. |
| `contentSessionId` | string or null | No | null | The route finds the linked session. |
| `platformSource` | string or null | No | none | Limits the session lookup to one platform; also retained on a manual note when no matching session exists. |
| `kind` | string | No | `manual` | At least 1 character. |
| `generationKey` | string | No | none | 1 to 200 characters. MUST NOT start with `generation:`. |
| `metadata` | object | No | `{}` | Any JSON object. |
| `branch` | string | No | none | The git branch of the note. Stored as `metadata.branch`. Ignored when blank, longer than 255 characters or not a string. |
| `createdAtEpoch` | integer | No | now | Milliseconds since 1970 when the note was written. At least 1 Jan 2000, at most one day ahead. Sets `createdAtEpoch` and `updatedAtEpoch` of the stored note. |

Local worker: `projectId`, `kind` (`observation`, `summary`, `prompt` or `manual`) and `type` are required. Optional: `serverSessionId`, `legacyObservationId`, `title`, `subtitle`, `text`, `narrative`, `facts`, `concepts`, `filesRead`, `filesModified`, `metadata`. At least one of `title`, `subtitle`, `text`, `narrative`, `facts` or `concepts` MUST hold non-blank text.

- **Behavior:**
  1. The route checks the project limit.
  2. Postgres server: it resolves the session link, removes private sections and applies the configured secret filtering rules to content and nested metadata, then stores the observation. It makes no job.
  3. If `generationKey` already exists, it returns the existing row with status 200 and `existing: true`. A key that lacks the read scope gets only `id` and `projectId` of that row.
  4. It writes the audit action `memory.write`.
- **Output:** 201 with `{"memory": <Observation>}`. Repeat: 200 with `{"memory": ..., "existing": true}`. The local worker returns `{"memory": <memory item>}`.
- **Errors:**

| Condition | Result |
|-----------|--------|
| Body fails the schema. | 400. `ValidationError`. |
| Postgres server: content is blank after privacy filtering. | 400. `ValidationError`. No memory is stored. |
| Local worker: no searchable text. | 400. `ValidationError`, `memory_items requires at least one searchable text field ...`. |
| Standard errors. | See section 3.3. |

- **Side effects:** One row in `observations` (Postgres) or the memory item table (SQLite). One audit row.
- **Security:** Needs `memory.write`.
- **Example:** `curl -s -X POST $URL/v1/memories -H "Authorization: Bearer $KEY" -H "Content-Type: application/json" -d '{"projectId":"<id>","content":"Use port 38877 for the server.","generationKey":"note-port-1"}'`.
- **Related:** 5.4.4, 5.5.1.

#### 5.4.2 GET /v1/memories/:id

- **Name:** `GET /v1/memories/:id`
- **Synopsis:** Returns one memory item. Local worker only.
- **Syntax:** `GET /v1/memories/<id>`
- **Parameters:** `id` (path, string, required).
- **Behavior:**
  1. The route reads the memory item and checks the project limit.
  2. It writes the audit action `memory.read`.
- **Output:** `{"memory": <memory item>}`.
- **Errors:**

| Condition | Result |
|-----------|--------|
| Not found. | 404. `NotFound`, `Memory not found`. |
| Key limited to another project. | 403. |
| The Postgres server receives this request. | 404. The server has no such route. |

- **Side effects:** One audit row.
- **Security:** Needs scope `memories:read`.
- **Example:** `curl -s -H "Authorization: Bearer $KEY" $URL/v1/memories/<id>`.
- **Related:** 5.4.3.

#### 5.4.3 PATCH /v1/memories/:id

- **Name:** `PATCH /v1/memories/:id`
- **Synopsis:** Changes fields of one memory item. Local worker only.
- **Syntax:** `PATCH /v1/memories/<id>` with a JSON body.
- **Parameters:** `id` (path). Body fields, all optional: `projectId`, `kind`, `type`, `serverSessionId`, `legacyObservationId`, `title`, `subtitle`, `text`, `narrative`, `facts`, `concepts`, `filesRead`, `filesModified`, `metadata`. An omitted field keeps its value. A `null` or `[]` clears it.
- **Behavior:**
  1. The route reads the item and checks the project limit.
  2. It refuses a change of `projectId`.
  3. It refuses a change that would clear the last searchable field of an item that has one.
  4. It updates the item and writes the audit action `memory.update`.
- **Output:** `{"memory": <memory item>}`.
- **Errors:**

| Condition | Result |
|-----------|--------|
| Not found. | 404. `NotFound`, `Memory not found`. |
| `projectId` differs from the stored one. | 400. `ValidationError`, `projectId cannot be changed`. |
| The change clears the last searchable field. | 400. `ValidationError`. |
| Body fails the schema. | 400. `ValidationError`. |

- **Side effects:** One update and one audit row.
- **Security:** Needs scope `memories:write` and the worker secret (section 3.2).
- **Example:** `curl -s -X PATCH $URL/v1/memories/<id> -H "X-Memindex-Secret: $SECRET" -H "Authorization: Bearer $KEY" -H "Content-Type: application/json" -d '{"title":"Server port"}'`.
- **Related:** 5.4.2.

#### 5.4.4 DELETE /v1/memories/:id

- **Name:** `DELETE /v1/memories/:id`
- **Synopsis:** Deletes one observation.
- **Syntax:** `DELETE /v1/memories/<id>`
- **Parameters:** `id` (path, string, required).
- **Behavior:**
  1. A project-limited key deletes only inside its project. A team-wide key matches by id and team.
  2. The delete removes the source links of the observation.
  3. The route writes the audit action `observation.deleted`.
- **Output:** 200. `{"deleted": true, "id": "<id>"}`.
- **Errors:**

| Condition | Result |
|-----------|--------|
| No such observation in scope. | 404. `{"error":"not_found"}`. |
| Standard errors. | See section 3.3. |

- **Side effects:** Rows removed from `observations` and `observation_sources`. One audit row.
- **Security:** Needs `memory.delete`. **WARNING:** The delete cannot be undone.
- **Example:** `curl -s -X DELETE -H "Authorization: Bearer $KEY" $URL/v1/memories/<id>`.
- **Related:** 5.4.5.

#### 5.4.5 DELETE /v1/projects/:projectId/memory

- **Name:** `DELETE /v1/projects/:projectId/memory`
- **Synopsis:** Deletes all captured data of one project. The project stays.
- **Syntax:** `DELETE /v1/projects/<projectId>/memory`
- **Parameters:** `projectId` (path, string, required).
- **Behavior:**
  1. The route checks the project limit of the key.
  2. It confirms that the project belongs to the key's team.
  3. It deletes observations, events, sessions and jobs of the project.
  4. It writes the audit action `project.memory_purged` with the counts.
- **Output:** 200. `{"purged": true, "projectId": "<id>", "counts": {...}}`.
- **Errors:**

| Condition | Result |
|-----------|--------|
| Project not in the team. | 404. `{"error":"not_found"}`. |
| Standard errors. | See section 3.3. |

- **Side effects:** Rows removed from many tables. One audit row.
- **Security:** Needs `project.purge` (owner or admin, write scope). **WARNING:** The delete cannot be undone. Export first with 5.5.5.
- **Example:** `curl -s -X DELETE -H "Authorization: Bearer $KEY" $URL/v1/projects/<projectId>/memory`.
- **Related:** 5.4.4, 5.5.5.

#### 5.4.6 POST /v1/observations/:id/reindex

- **Name:** `POST /v1/observations/:id/reindex`
- **Synopsis:** Queues a refresh of the search entry of one observation.
- **Syntax:** `POST /v1/observations/<id>/reindex`
- **Parameters:** `id` (path, string, required). No body.
- **Behavior:**
  1. The route finds the observation by id in the key's team.
  2. A project-limited key MUST own the observation's project.
  3. It writes one `observation_reindex` job and publishes it to the `reindex` lane. Each call makes a new job.
  4. It writes the audit action `observation.reindex_requested`.
- **Output:** 202. `{"generationJob": <short job>}`. Read the job with 5.6.2.
- **Errors:**

| Condition | Result |
|-----------|--------|
| Observation not found in the team. | 404. `NotFound`, `Observation not found`. |
| Key limited to another project. | 403. `API key is scoped to a different project`. |
| Standard errors. | See section 3.3. |

- **Side effects:** One job row, one queue message, one audit row.
- **Security:** Needs `memory.write`.
- **Example:** `curl -s -X POST -H "Authorization: Bearer $KEY" $URL/v1/observations/<id>/reindex`.
- **Related:** 5.6.2.

### 5.5 Search, context, MCP and export

#### 5.5.1 POST /v1/search

- **Name:** `POST /v1/search`
- **Synopsis:** Searches the notes of one project.
- **Syntax:** `POST /v1/search` with a JSON body.
- **Parameters:**

| Name | Type | Required | Default | Constraints |
|------|------|----------|---------|-------------|
| `projectId` | string | Yes | none | At least 1 character. |
| `query` | string | Yes | none | At least 1 character. Local worker: at most 64 distinct terms. |
| `limit` | integer | No | 20 | 1 to 100. |
| `platformSource` | string or null | No | none | Postgres server only. Limits results to one platform. |
| `branch` | string | No | none | Postgres server only. The git branch you are on. Ignored when blank, longer than 255 characters or not a string. |

- **Behavior:**
  1. The route checks the project limit.
  2. Postgres server: it runs `websearch_to_tsquery('english', query)` against the observations of the team and project. It sorts by relevance, then by update time. With `branch`, it reads the best 100 matches (or `limit` if that is larger), re-ranks them so that a note from the branch gains a bonus worth a few places near the top, then notes from other branches, then notes with no branch, and cuts back to `limit`. No match is dropped before the cut.
  3. It writes the audit action `observation.read` with mode `search`.
  4. The local worker searches its memory items and writes `memory.search`.
- **Output:** Postgres server: `{"observations": [<Observation>, ...]}`. Local worker: `{"memories": [<memory item>, ...]}`.
- **Errors:**

| Condition | Result |
|-----------|--------|
| Body fails the schema. | 400. `ValidationError`. |
| Standard errors. | See section 3.3. |

- **Side effects:** One audit row.
- **Security:** Needs `memory.read`. The audit row stores the query text.
- **Example:** `curl -s -X POST $URL/v1/search -H "Authorization: Bearer $KEY" -H "Content-Type: application/json" -d '{"projectId":"<id>","query":"server port","limit":5}'`.
- **Related:** 5.5.2.

#### 5.5.2 POST /v1/context

- **Name:** `POST /v1/context`
- **Synopsis:** Returns notes and one joined text for a prompt.
- **Syntax:** `POST /v1/context` with a JSON body.
- **Parameters:** Postgres server:

| Name | Type | Required | Default | Constraints |
|------|------|----------|---------|-------------|
| `projectId` | string | Yes | none | At least 1 character. |
| `query` | string | No | none | At least 1 character. No query means "most recent". |
| `limit` | integer | No | 10 with a query, 50 without | 1 to 200. |
| `summaryLimit` | integer | No | none | 0 to 200. Recent mode only. MUST NOT exceed `limit` (or 50 if `limit` is not set). |
| `platformSource` | string or null | No | none | One platform. |
| `folderProjects` | string array | No | none | 1 to 20 folder labels. ASCII case-insensitive. |
| `excludeSubagents` | boolean | No | false | Leaves out rows from subagent events. |
| `observationTypes` | string array | No | all types | Ordinary observations must match one type. An empty array excludes them. |
| `observationConcepts` | string array | No | all concepts | Ordinary observations must match at least one concept in their concepts array. An empty array excludes them. |
| `branch` | string | No | none | The git branch you are on. Ignored when blank, longer than 255 characters or not a string. |

Local worker: `projectId` (required), `query` (optional), `limit` (1 to 50, default 10).

- **Behavior:**
  1. The route checks the project limit.
  2. With a query, it runs the search of 5.5.1. Without a query, it lists the newest notes.
  3. Type and concept filters apply before limits in recent, keyword, and meaning search. Summaries remain eligible independently of these observation filters. With `summaryLimit`, it reads that many summaries and the rest as ordinary observations. It sorts the union by creation time, newest first.
  4. With `branch`, it reads up to three times the wanted number of observation rows (at most 200), puts notes from the branch first, then other branches, then notes with no branch, each group newest first, and cuts back to the wanted number. Summary rows keep their place.
  5. It joins the `content` of all results with a blank line.
  6. It writes the audit action `observation.read` with mode `context`.
- **Output:** Postgres server: `{"observations": [...], "branchCounts": {"onBranch": <n>, "onProject": <n>}, "context": "<text>"}`. `branchCounts` counts the observation rows (summaries excluded) in the same project, platform and folder scope: `onProject` all of them, `onBranch` those written on `branch` (0 when no branch is sent). Local worker: `{"memories": [...], "context": "<text>"}`.
- **Errors:**

| Condition | Result |
|-----------|--------|
| `summaryLimit` set with a query, or above `limit`. | 400. `ValidationError`, `summaryLimit requires recency mode and must not exceed limit`. |
| Body fails the schema. | 400. `ValidationError`. |
| Standard errors. | See section 3.3. |

- **Side effects:** One audit row.
- **Security:** Needs `memory.read`.
- **Example:** `curl -s -X POST $URL/v1/context -H "Authorization: Bearer $KEY" -H "Content-Type: application/json" -d '{"projectId":"<id>"}'` returns the newest notes.
- **Related:** 5.5.1.

#### 5.5.3 POST /v1/mcp

- **Name:** `POST /v1/mcp`
- **Synopsis:** Accepts MCP JSON-RPC calls over streamable HTTP.
- **Syntax:** `POST /v1/mcp` with a JSON-RPC body.
- **Parameters:** A JSON-RPC 2.0 request. The server offers five read-only tools:

| Tool | Arguments | Limit (default, maximum) |
|------|-----------|--------------------------|
| `search` | `query` (required), `projectId`, `limit`, `branch`, `since`, `until` | 20, 100 |
| `context` | `query` (required), `projectId`, `limit`, `branch` | 10, 50 |
| `recent` | `projectId`, `limit`, `offset`, `since`, `until` | 20, 100 |
| `projects` | none; the key decides which projects are listed | n/a |
| `fetch` | `id` (required), `projectId` | n/a |

- **Behavior:**
  1. The route builds one MCP server and one transport for each request. It keeps no session.
  2. `projectId` is optional. Without it a tool reads every project the key can read. A project-limited key stays in its own project and gets an error if it names another.
  3. Each tool call reads observations of the key's team and writes an `observation.read` audit row with `via: mcp`.
  4. A tool failure returns an MCP result with `isError: true` and the message text.
- **Output:** The MCP response. `search`, `context` and `recent` return JSON text with `observations` (`context` adds `context`, `recent` adds `hasMore` and `nextOffset`). `projects` returns `projects`, a list. `fetch` returns one memory object, or an error result when the memory is not found.
- **Errors:**

| Condition | Result |
|-----------|--------|
| Missing argument. | MCP tool error: `"<name>" is required`. |
| Key limited to another project. | MCP tool error: `API key is scoped to a different project`. |
| Standard errors. | See section 3.3 (HTTP level). |

- **Side effects:** One audit row for each tool call.
- **Security:** Needs `memory.read`. The tools cannot write.
- **Example:** `claude mcp add --transport http memindex https://mem.example.com/v1/mcp --header "Authorization: Bearer mi_..."`.
- **Related:** 5.1.4, 5.5.4, [mcp-tools.md](mcp-tools.md).

#### 5.5.4 GET /v1/mcp

- **Name:** `GET /v1/mcp`
- **Synopsis:** Opens the server-sent event side of the MCP transport.
- **Syntax:** `GET /v1/mcp`
- **Parameters:** None beyond the MCP headers.
- **Behavior:**
  1. The route uses the same handler as 5.5.3.
- **Output:** The MCP transport response.
- **Errors:**

| Condition | Result |
|-----------|--------|
| Standard errors. | See section 3.3. |
| Other methods (`PUT`, `PATCH`, `DELETE`) on this path. | The server answers with its default 404. |

- **Side effects:** As in 5.5.3.
- **Security:** Needs `memory.read`.
- **Example:** Used by MCP clients. No manual example applies.
- **Related:** 5.5.3.

#### 5.5.5 GET /v1/export

- **Name:** `GET /v1/export`
- **Synopsis:** Streams the readable memory of the team as an export file.
- **Syntax:** `GET /v1/export[?projectId=<id>][&project=<folder>]`
- **Parameters:**

| Name | Type | Required | Default | Constraints |
|------|------|----------|---------|-------------|
| `projectId` | string | No | all projects the key may read | 1 to 200 characters. Must be a project of the team. |
| `project` | string | No | all folders | 1 to 500 characters. A folder label. |

- **Behavior:**
  1. The route checks the project limit. A project-limited key exports only its project.
  2. It opens one read-only, repeatable-read transaction. The header counts and the rows describe one moment.
  3. It streams NDJSON in pages of 500 rows. The file is the same format that `memindex import` reads.
  4. It writes the audit action `memory.exported` with the counts and `finished`.
- **Output:** 200 with `Content-Type: application/x-ndjson; charset=utf-8` and `Cache-Control: no-store`. The header `Content-Disposition` names the file `memindex-export-<project or all>-<YYYY-MM-DD>.memindex.jsonl`. The header `X-MemIndex-Export-Counts` is JSON with `sessions`, `prompts`, `observations`, `summaries`. A client compares these counts with the rows received to detect a cut-off download.
- **Errors:**

| Condition | Result |
|-----------|--------|
| Query fails the schema. | 400. `ValidationError`. |
| `projectId` is not in the team. | 404. `{"error":"not_found"}`. |
| Failure before streaming starts. | 500. `InternalError`, `Export failed`. |
| Failure during streaming. | The server destroys the connection. |
| Standard errors. | See section 3.3. |

- **Side effects:** One audit row.
- **Security:** Needs `memory.export`. The file holds full notes. Handle it as sensitive data.
- **Example:** `curl -s -OJ -H "Authorization: Bearer $KEY" "$URL/v1/export?projectId=<id>"`.
- **Related:** 5.4.5.

### 5.6 Generation jobs

#### 5.6.1 GET /v1/jobs

- **Name:** `GET /v1/jobs`
- **Synopsis:** Lists generation jobs in the scope of the key.
- **Syntax:** `GET /v1/jobs[?status=...][&source_type=...][&limit=...][&offset=...][&since=...][&include=payload]`
- **Parameters:**

| Name | Type | Required | Default | Constraints |
|------|------|----------|---------|-------------|
| `status` | string | No | all | One of the five job statuses (`queued`, `processing`, `completed`, `failed`, `cancelled`). Unknown or repeated values return 400 `INVALID_FILTER`. |
| `source_type` | string | No | all | One of the three source types (`agent_event`, `session_summary`, `observation_reindex`). Unknown or repeated values return 400 `INVALID_FILTER`. |
| `limit` | integer | No | 50 | 1 to 200. |
| `offset` | integer | No | 0 | 0 through 10,000. Invalid or excessive offsets return 400 `INVALID_PAGINATION`. |
| `since` | string | No | none | An ISO 8601 time or epoch milliseconds. Filters on creation time. An invalid value returns 400 `INVALID_DATE`. |
| `include` | string | No | none | `payload` adds the queue payload. Needs the scope `*`, `admin` or `memories:admin`. |

- **Behavior:**
  1. A team-wide key sees the team's jobs. A project-limited key sees its project's jobs.
  2. The route sorts by creation time, newest first.
  3. It writes the audit action `observation.read` with mode `jobs_list`.
- **Output:** `jobs` (list entries), `total`, `limit`, `offset`, `requestId`.
- **Errors:**

| Condition | Result |
|-----------|--------|
| Invalid `status` or `source_type` value. | 400. `error: "AppError"`, `code: "INVALID_FILTER"`, `<name> must be one of ...`. |
| Invalid `since` value. | 400. `error: "AppError"`, `code: "INVALID_DATE"`, `Invalid date for the start of the range: ...`. |
| `include=payload` without admin scope. | 403. `Forbidden`, `` `include=payload` requires admin scope ``. |
| Standard errors. | See section 3.3. |

- **Side effects:** One audit row.
- **Security:** Needs `memory.read`. The payload holds full event data. The server never returns it by default.
- **Example:** `curl -s -H "Authorization: Bearer $KEY" "$URL/v1/jobs?status=failed&limit=10"`.
- **Related:** 5.6.2, 5.6.5, 5.6.6.

#### 5.6.2 GET /v1/jobs/:id

- **Name:** `GET /v1/jobs/:id`
- **Synopsis:** Returns the status of one generation job.
- **Syntax:** `GET /v1/jobs/<id>`
- **Parameters:** `id` (path, string, required).
- **Behavior:**
  1. The route finds the job in the key's team.
  2. A project-limited key that does not own the job's project gets 404, not 403.
- **Output:** `{"generationJob": <status job>}`.
- **Errors:**

| Condition | Result |
|-----------|--------|
| Job not found, in another team, or in another project. | 404. `NotFound`, `Generation job not found`. |
| Standard errors. | See section 3.3. |

- **Side effects:** None.
- **Security:** Needs `memory.read`.
- **Example:** `curl -s -H "Authorization: Bearer $KEY" $URL/v1/jobs/<id>`.
- **Related:** 5.6.3, 5.6.4.

#### 5.6.3 POST /v1/jobs/:id/retry

- **Name:** `POST /v1/jobs/:id/retry`
- **Synopsis:** Repairs a missing queued message or puts a failed or cancelled job back on its lane.
- **Syntax:** `POST /v1/jobs/<id>/retry`
- **Parameters:** `id` (path, string, required). No body.
- **Behavior:**
  1. The route finds the job as in 5.6.2.
  2. For a `queued` job, the server checks its lane for the stored queue id. An existing message gives `alreadyQueued: true`. A missing message is republished with that id and the stored payload, and gives `alreadyQueued: false`. The stored status, attempts and retry count stay unchanged. If the queue is unavailable, the route gives 503 and leaves the job saved for automatic recovery.
  3. A `processing` or `completed` job gives 409.
  4. A `failed` or `cancelled` job returns to `queued`. The server clears locks, times and the last error. It keeps `attempts` but never above `maxAttempts - 1`. It adds 1 to `retried_count` in the stored payload.
  5. For a failed or cancelled job, it appends a `queued` lifecycle event and republishes the message to the lane of the job.
  6. It writes the audit action `generation_job.retried_by_operator`.
- **Output:** 200. `generationJob` (status shape), `retriedCount`, `alreadyQueued`, `requestId`.
- **Errors:**

| Condition | Result |
|-----------|--------|
| Job not found. | 404. `NotFound`. |
| Job is `processing`. | 409. `Conflict`, `Generation job is currently processing; cancel or wait for completion before retrying`. |
| Job is `completed`. | 409. `Conflict`, `Generation job already completed; retrying would duplicate observations`. |
| A queued job's message cannot be checked or published. | 503. `ServiceUnavailable`. The saved job remains queued for automatic recovery. |
| Standard errors. | See section 3.3. |

- **Side effects:** A successful queued-job check writes an audit row and publishes only if the message is missing. A failed or cancelled job also gets a status update and a lifecycle event.
- **Security:** Needs `memory.write`.
- **Example:** `curl -s -X POST -H "Authorization: Bearer $KEY" $URL/v1/jobs/<id>/retry`.
- **Related:** 5.6.4.

#### 5.6.4 POST /v1/jobs/:id/cancel

- **Name:** `POST /v1/jobs/:id/cancel`
- **Synopsis:** Cancels a job that has not completed.
- **Syntax:** `POST /v1/jobs/<id>/cancel`
- **Parameters:** `id` (path, string, required). No body.
- **Behavior:**
  1. The route finds the job as in 5.6.2.
  2. A `cancelled` job stays as it is. The answer has `alreadyCancelled: true`.
  3. A `completed` job gives 409.
  4. Otherwise the route sets the status `cancelled` and the cancel time, and appends a `cancelled` lifecycle event.
  5. It tries to remove the queue message. A running attempt cannot be removed. The worker re-checks the status before it writes anything, so a cancelled job makes no observation.
  6. It writes the audit action `generation_job.cancelled_by_operator`.
- **Output:** 200. `generationJob` (status shape), `alreadyCancelled`, `requestId`.
- **Errors:**

| Condition | Result |
|-----------|--------|
| Job not found. | 404. `NotFound`. |
| Job is `completed`. | 409. `Conflict`, `Generation job already completed; cannot cancel`. |
| Standard errors. | See section 3.3. |

- **Side effects:** One update, one lifecycle event, one audit row.
- **Security:** Needs `memory.write`.
- **Example:** `curl -s -X POST -H "Authorization: Bearer $KEY" $URL/v1/jobs/<id>/cancel`.
- **Related:** 5.6.3.

#### 5.6.5 GET /v1/teams/:teamId/jobs

- **Name:** `GET /v1/teams/:teamId/jobs`
- **Synopsis:** Lists the jobs of the key's team.
- **Syntax:** `GET /v1/teams/<teamId>/jobs[?status=...][&limit=...][&offset=...]`
- **Parameters:** `teamId` (path, string, required): MUST equal the key's team. Query: `status` (one of the five statuses), `limit` (1 to 200, default 50), `offset` (0 through 10,000, default 0).
- **Behavior:**
  1. The route returns 404 if `teamId` is not the key's team.
  2. It lists the team's jobs. A project-limited key sees only its project's jobs.
  3. It writes the audit action `observation.read` with mode `team_jobs`.
- **Output:** `jobs` (list entries without payload), `total`, `limit`, `offset`.
- **Errors:**

| Condition | Result |
|-----------|--------|
| Invalid `status` value. | 400. `error: "AppError"`, `code: "INVALID_FILTER"`, `status must be one of ...`. |
| `teamId` is another team. | 404. `NotFound`, `Team not found`. |
| Standard errors. | See section 3.3. |

- **Side effects:** One audit row.
- **Security:** Needs `memory.read`. The route never returns the payload.
- **Example:** `curl -s -H "Authorization: Bearer $KEY" "$URL/v1/teams/<teamId>/jobs?status=queued"`.
- **Related:** 5.6.1.

#### 5.6.6 GET /v1/projects/:projectId/jobs

- **Name:** `GET /v1/projects/:projectId/jobs`
- **Synopsis:** Lists the jobs of one project.
- **Syntax:** `GET /v1/projects/<projectId>/jobs[?status=...][&limit=...][&offset=...]`
- **Parameters:** `projectId` (path, string, required). Query as in 5.6.5.
- **Behavior:**
  1. The route returns 404 if the project is not in the key's team, or if a project-limited key names another project.
  2. It lists the jobs of the project.
  3. It writes the audit action `observation.read` with mode `project_jobs`.
- **Output:** `jobs`, `total`, `limit`, `offset`.
- **Errors:**

| Condition | Result |
|-----------|--------|
| Invalid `status` value. | 400. `error: "AppError"`, `code: "INVALID_FILTER"`, `status must be one of ...`. |
| Project not in the team, or outside the key's limit. | 404. `NotFound`, `Project not found`. |
| Standard errors. | See section 3.3. |

- **Side effects:** One audit row.
- **Security:** Needs `memory.read`.
- **Example:** `curl -s -H "Authorization: Bearer $KEY" $URL/v1/projects/<projectId>/jobs`.
- **Related:** 5.6.1.

### 5.7 Members, invites and keys

All routes in this section take the team from the key. No route reads a team id from the URL or the body. Changes to members and keys write their audit row in the same transaction as the change.

#### 5.7.1 GET /v1/members

- **Name:** `GET /v1/members`
- **Synopsis:** Lists the members of the team.
- **Syntax:** `GET /v1/members`
- **Parameters:** None.
- **Behavior:**
  1. The route lists all members of the key's team.
- **Output:** `{"members": [<Member>, ...]}`.
- **Errors:**

| Condition | Result |
|-----------|--------|
| Standard errors. | See section 3.3. |

- **Side effects:** None.
- **Security:** Needs `member.read` and a team-wide key.
- **Example:** `curl -s -H "Authorization: Bearer $KEY" $URL/v1/members`.
- **Related:** 5.7.2.

#### 5.7.2 POST /v1/members/invites

- **Name:** `POST /v1/members/invites`
- **Synopsis:** Creates an invite token for an email address.
- **Syntax:** `POST /v1/members/invites` with a JSON body.
- **Parameters:**

| Name | Type | Required | Default | Constraints |
|------|------|----------|---------|-------------|
| `email` | string | Yes | none | A valid email, at most 254 characters. The server lowercases it. |
| `role` | string | No | `member` | `owner`, `admin`, `member` or `viewer`. |
| `expiresInDays` | integer | No | 7 | 1 to 30. |

- **Behavior:**
  1. The route checks that the caller's role may grant the requested role. An admin MUST NOT invite an owner.
  2. It refuses an address that is already a member.
  3. It stores the invite. It keeps only the SHA-256 of the token.
  4. It writes the audit action `member.invited`.
- **Output:** 201. `invite` (`id`, `email`, `role`, `expiresAt`), `token` (starts `inv_`, shown once).
- **Errors:**

| Condition | Result |
|-----------|--------|
| Role not allowed. | 403. `Your role does not allow this action`. |
| Requested role above the caller's role. | 403. `You can only grant or change roles up to your own`. |
| Already a member. | 409. `Conflict`, `That person is already a member of this team`. |
| Body fails the schema. | 400. `ValidationError`. |
| Standard errors. | See section 3.3. |

- **Side effects:** One row in `team_invites`. One audit row.
- **Security:** Needs `member.manage` and a team-wide key. The caller MUST pass the token to the invitee by a private channel. The server cannot show it again.
- **Example:** `curl -s -X POST $URL/v1/members/invites -H "Authorization: Bearer $KEY" -H "Content-Type: application/json" -d '{"email":"dev@example.com","role":"member"}'`.
- **Related:** 5.7.5.

#### 5.7.3 PATCH /v1/members/:userId

- **Name:** `PATCH /v1/members/:userId`
- **Synopsis:** Changes the role of a member.
- **Syntax:** `PATCH /v1/members/<userId>` with `{"role": "..."}`.
- **Parameters:** `userId` (path, string, required). Body: `role` (required): `owner`, `admin`, `member` or `viewer`.
- **Behavior:**
  1. The route locks the team row so two changes cannot race.
  2. It refuses a role change that outranks the caller, or that touches a member who outranks the caller.
  3. It refuses to demote the last owner.
  4. It updates the role and writes the audit action `member.role_changed`.
- **Output:** 200. `{"member": <Member>, "previousRole": "<role>"}`.
- **Errors:**

| Condition | Result |
|-----------|--------|
| Member not found. | 404. `NotFound`, `Not found`. |
| Role not allowed. | 403. `Your role does not allow this action`. |
| Outranked. | 403. `You can only grant or change roles up to your own`. |
| Last owner. | 409. `Conflict`, `A team must keep at least one owner`. |
| Body fails the schema. | 400. `ValidationError`. |

- **Side effects:** One update and one audit row.
- **Security:** Needs `member.manage` and a team-wide key. The new role applies to the next request of that member's keys.
- **Example:** `curl -s -X PATCH $URL/v1/members/<userId> -H "Authorization: Bearer $KEY" -H "Content-Type: application/json" -d '{"role":"viewer"}'`.
- **Related:** 5.7.4.

#### 5.7.4 DELETE /v1/members/:userId

- **Name:** `DELETE /v1/members/:userId`
- **Synopsis:** Removes a member and revokes their keys.
- **Syntax:** `DELETE /v1/members/<userId>`
- **Parameters:** `userId` (path, string, required).
- **Behavior:**
  1. The route locks the team row.
  2. It applies the outrank and last-owner checks of 5.7.3.
  3. It removes the membership.
  4. It revokes every key of the member in the team. It revokes the invites addressed to the member or sent by the member.
  5. It writes the audit action `member.removed`.
- **Output:** 200. `{"removed": true, "userId": "<id>", "revokedKeyIds": [...]}`.
- **Errors:**

| Condition | Result |
|-----------|--------|
| Member not found. | 404. `NotFound`. |
| Role not allowed, or outranked. | 403. |
| Last owner. | 409. `A team must keep at least one owner`. |

- **Side effects:** Membership, key and invite rows change. One audit row.
- **Security:** Needs `member.manage` and a team-wide key. **WARNING:** The revoked keys stop working at once.
- **Example:** `curl -s -X DELETE -H "Authorization: Bearer $KEY" $URL/v1/members/<userId>`.
- **Related:** 5.7.3, 5.7.8.

#### 5.7.5 POST /v1/invites/accept

- **Name:** `POST /v1/invites/accept`
- **Synopsis:** Redeems an invite token and makes the first key.
- **Syntax:** `POST /v1/invites/accept` with `{"token": "inv_..."}`.
- **Parameters:** `token` (string, required, 1 to 200 characters).
- **Behavior:**
  1. The route needs no key. The token is the credential.
  2. It claims the token in one statement, so a token works once.
  3. It refuses the token if it is expired, used, revoked, or if its inviter no longer has the right to invite.
  4. It adds the person as a member. The user id is the email.
  5. It makes a key with both scopes. The role decides what the key may do.
  6. It writes the audit action `member.joined`.
- **Output:** 201. `member`, `keyId`, `apiKey` (shown once), `mcpUrl`, `connectCommand`.
- **Errors:**

| Condition | Result |
|-----------|--------|
| Host is present but unusable and `MEMINDEX_PUBLIC_URL` is unset. | 400. `InvalidHost`; the invite is not consumed. |
| Token invalid, expired, used or revoked. | 404. `NotFound`, `This invite is not valid. It may have expired or already been used.` Every cause gives the same answer. |
| The person is already a member. | 409. `Conflict`, `You are already a member of this team`. |
| Body fails the schema. | 400. `ValidationError`. |

- **Side effects:** A member row, a key row and an audit row.
- **Security:** No key. The rate limit and quotas do not apply to this route. The answer never reveals which tokens exist.
- **Example:** `curl -s -X POST $URL/v1/invites/accept -H "Content-Type: application/json" -d '{"token":"inv_..."}'`.
- **Related:** 5.7.2.

#### 5.7.6 GET /v1/keys

- **Name:** `GET /v1/keys`
- **Synopsis:** Lists the keys of the team. It never returns secrets.
- **Syntax:** `GET /v1/keys`
- **Parameters:** None.
- **Behavior:**
  1. The route lists all keys of the key's team.
  2. It computes `status`: `revoked`, `expired` or `active`.
- **Output:** `{"keys": [{"id", "member", "projectId", "scopes", "status", "lastUsedAt", "expiresAt", "createdAt"}, ...]}`. Times are ISO 8601 strings or null.
- **Errors:**

| Condition | Result |
|-----------|--------|
| Standard errors. | See section 3.3. |

- **Side effects:** None.
- **Security:** Needs `key.read` and a team-wide key. The server stores only key hashes, so no list shows a key.
- **Example:** `curl -s -H "Authorization: Bearer $KEY" $URL/v1/keys`.
- **Related:** 5.7.7, 5.7.8.

#### 5.7.7 POST /v1/keys

- **Name:** `POST /v1/keys`
- **Synopsis:** Makes a read-only key for the caller.
- **Syntax:** `POST /v1/keys` with a JSON body.
- **Parameters:**

| Name | Type | Required | Default | Constraints |
|------|------|----------|---------|-------------|
| `label` | string | No | none | At most 120 characters. The server accepts it and does not store it. |
| `expiresInDays` | integer | No | no expiry | 1 to 365. |

- **Behavior:**
  1. The route generates `mi_` plus 48 hex characters and stores a salted scrypt hash and the first 10 characters as a non-secret lookup prefix.
  2. The key belongs to the caller's member. It inherits the caller's project limit. Its scope is `memories:read` only.
  3. The member check and the insert run in one transaction, so a concurrent removal revokes the key.
  4. It writes the audit action `api_key.created`.
- **Output:** 201. `id`, `apiKey` (shown once), `scopes` (`["memories:read"]`), `expiresAt`, `mcpUrl`, `connectCommand`.
- **Errors:**

| Condition | Result |
|-----------|--------|
| Host is present but unusable and `MEMINDEX_PUBLIC_URL` is unset. | 400. `InvalidHost`; no key is created. |
| The key has no member. | 403. `Forbidden`, `A key must belong to a team member; sign in with your API key`. |
| The member left the team. | 403. `Your role does not allow this action`. |
| Body fails the schema. | 400. `ValidationError`. |
| Standard errors. | See section 3.3. |

- **Side effects:** One row in `api_keys`. One audit row.
- **Security:** Needs `key.create` (owner or admin, read and write scopes). The key is shown once.
- **Example:** `curl -s -X POST $URL/v1/keys -H "Authorization: Bearer $KEY" -H "Content-Type: application/json" -d '{"expiresInDays":30}'`.
- **Related:** 5.1.4, 5.7.8.

#### 5.7.8 DELETE /v1/keys/:id

- **Name:** `DELETE /v1/keys/:id`
- **Synopsis:** Revokes one key.
- **Syntax:** `DELETE /v1/keys/<id>`
- **Parameters:** `id` (path, string, required).
- **Behavior:**
  1. The route finds the key in the caller's team.
  2. It refuses to revoke the key of a member who outranks the caller.
  3. It sets the revoke time and writes the audit action `api_key.revoked`.
- **Output:** 200. `{"revoked": true, "id": "<id>"}`.
- **Errors:**

| Condition | Result |
|-----------|--------|
| Key not found in the team. | 404. `NotFound`, `Not found`. |
| Role not allowed. | 403. `Your role does not allow this action`. |
| Key of a higher role. | 403. `You can only grant or change roles up to your own`. |

- **Side effects:** One update and one audit row.
- **Security:** Needs `key.revoke` and a team-wide key.
- **Example:** `curl -s -X DELETE -H "Authorization: Bearer $KEY" $URL/v1/keys/<id>`.
- **Related:** 5.7.6.

### 5.8 Compatibility routes

These two routes accept the payloads of the older worker routes. New clients SHOULD use `POST /v1/events` and `POST /v1/sessions/:id/end`. Both routes need a project-limited key and use the same rate limits, quotas, and admitted-request metering as canonical capture. Session summarization preserves a nonblank final assistant answer as idempotent session evidence before queuing the summary.

#### 5.8.1 POST /api/sessions/observations

- **Name:** `POST /api/sessions/observations`
- **Synopsis:** Stores one tool use as an event.
- **Syntax:** `POST /api/sessions/observations` with a JSON body.
- **Parameters:**

| Name | Type | Required | Default | Constraints |
|------|------|----------|---------|-------------|
| `contentSessionId` | string | Yes | none | At least 1 character. |
| `tool_name` | string | Yes | none | At least 1 character. |
| `tool_input` | any | No | null | Stored in the payload. |
| `tool_response` | any | No | null | Stored in the payload. |
| `cwd` | string | No | null | |
| `agentId` | string | No | null | |
| `agentType` | string | No | null | |
| `platformSource` | string | No | the default platform | Normalized. |
| `tool_use_id` or `toolUseId` | string | No | null | Used as the source event id. The first one wins. |

The route allows extra fields and ignores them.

- **Behavior:**
  1. The route requires a project-limited key.
  2. It finds or creates the server session with the external session id equal to `contentSessionId`.
  3. It stores one event with adapter `claude-code-compat`, event type `tool_use` and the fields above in the payload.
  4. It queues one generation job.
- **Output:** 200. `status` (`queued`), `observationCount` (1), `sessionId`, `serverSessionId`, `eventId`, `generationJobId`, `transport`.
- **Errors:**

| Condition | Result |
|-----------|--------|
| Body fails the schema. | 400. `ValidationError`. |
| Key has no team. | 403. `API key is not bound to a team`. |
| Key has no project limit. | 400. `BadRequest`. The message ends `requires a project-scoped API key`. |
| Internal failure. | 500. `{"stored": false, "reason": "internal_error"}`. |
| Standard errors. | See section 3.3. |

- **Side effects:** A session row (if new), an event row, a job row, a queue message.
- **Security:** Needs `memory.write`.
- **Example:** `curl -s -X POST $URL/api/sessions/observations -H "Authorization: Bearer $PROJECT_KEY" -H "Content-Type: application/json" -d '{"contentSessionId":"abc-1","tool_name":"Read","tool_input":{"file_path":"a.ts"}}'`.
- **Related:** 5.3.1, 5.8.2.

#### 5.8.2 POST /api/sessions/summarize

- **Name:** `POST /api/sessions/summarize`
- **Synopsis:** Ends a session and queues its summary.
- **Syntax:** `POST /api/sessions/summarize` with a JSON body.
- **Parameters:**

| Name | Type | Required | Default | Constraints |
|------|------|----------|---------|-------------|
| `contentSessionId` | string | Yes | none | At least 1 character. |
| `last_assistant_message` | string | No | none | Read and not stored by this route. |
| `agentId` | string | No | none | If set, the route skips the request. |
| `platformSource` | string | No | the default platform | Normalized. |

- **Behavior:**
  1. The route requires a project-limited key.
  2. If `agentId` is set, it answers `skipped` and does nothing else.
  3. It finds or creates the session for `contentSessionId`.
  4. It ends the session as in 5.2.3.
- **Output:** 200. `status` (`queued`), `sessionId`, `serverSessionId`, `generationJobId`, `transport`. A skip returns `{"status":"skipped","reason":"subagent_context"}`.
- **Errors:**

| Condition | Result |
|-----------|--------|
| Body fails the schema. | 400. `ValidationError`. |
| Key has no team. | 403. |
| Key has no project limit. | 400. `BadRequest`. The message ends `requires a project-scoped API key`. |
| Session cannot be ended. | 404. `{"status":"not_found","reason":"session_not_found"}`. |
| Internal failure. | 500. `{"status":"error","reason":"internal_error"}`. |

- **Side effects:** As in 5.2.3.
- **Security:** Needs `memory.write`.
- **Example:** `curl -s -X POST $URL/api/sessions/summarize -H "Authorization: Bearer $PROJECT_KEY" -H "Content-Type: application/json" -d '{"contentSessionId":"abc-1"}'`.
- **Related:** 5.2.3, 5.8.1.

### 5.9 Local worker routes

These routes exist only on the local worker (SQLite). The Postgres server does not mount them.

#### 5.9.1 GET /v1/projects

- **Name:** `GET /v1/projects`
- **Synopsis:** Lists projects.
- **Syntax:** `GET /v1/projects`
- **Parameters:** None.
- **Behavior:**
  1. A project-limited key gets its own project only. Other keys get all projects.
  2. The route writes the audit action `projects.list`.
- **Output:** `{"projects": [<project>, ...]}`. A project has `id`, `name`, `slug`, `rootPath`, `metadata`, `createdAtEpoch`, `updatedAtEpoch`.
- **Errors:**

| Condition | Result |
|-----------|--------|
| Standard errors. | See section 3.3. |

- **Side effects:** One audit row.
- **Security:** Needs scope `memories:read`.
- **Example:** `curl -s -H "Authorization: Bearer $KEY" $URL/v1/projects`.
- **Related:** 5.9.2.

#### 5.9.2 POST /v1/projects

- **Name:** `POST /v1/projects`
- **Synopsis:** Creates a project.
- **Syntax:** `POST /v1/projects` with a JSON body.
- **Parameters:**

| Name | Type | Required | Default | Constraints |
|------|------|----------|---------|-------------|
| `name` | string | Yes | none | At least 1 character. |
| `slug` | string or null | No | null | At least 1 character. |
| `rootPath` | string or null | No | null | At least 1 character. |
| `metadata` | object | No | `{}` | Any JSON object. |

- **Behavior:**
  1. The route refuses a project-limited key.
  2. It creates the project and writes the audit action `project.create`.
- **Output:** 201. `{"project": <project>}`.
- **Errors:**

| Condition | Result |
|-----------|--------|
| Project-limited key. | 403. `Forbidden`, `Project-scoped API keys cannot create projects`. |
| Body fails the schema. | 400. `ValidationError`. |

- **Side effects:** One project row and one audit row.
- **Security:** Needs scope `memories:write` and the worker secret.
- **Example:** `curl -s -X POST $URL/v1/projects -H "X-Memindex-Secret: $SECRET" -H "Authorization: Bearer $KEY" -H "Content-Type: application/json" -d '{"name":"my-app"}'`.
- **Related:** 5.9.3.

#### 5.9.3 GET /v1/projects/:id

- **Name:** `GET /v1/projects/:id`
- **Synopsis:** Returns one project.
- **Syntax:** `GET /v1/projects/<id>`
- **Parameters:** `id` (path, string, required).
- **Behavior:**
  1. The route checks the project limit of the key.
  2. It reads the project and writes the audit action `project.read`.
- **Output:** `{"project": <project>}`.
- **Errors:**

| Condition | Result |
|-----------|--------|
| Not found. | 404. `NotFound`, `Project not found`. |
| Key limited to another project. | 403. |

- **Side effects:** One audit row.
- **Security:** Needs scope `memories:read`.
- **Example:** `curl -s -H "Authorization: Bearer $KEY" $URL/v1/projects/<id>`.
- **Related:** 5.9.1.

#### 5.9.4 GET /v1/audit

- **Name:** `GET /v1/audit`
- **Synopsis:** Lists the audit rows of one project.
- **Syntax:** `GET /v1/audit?projectId=<id>`
- **Parameters:** `projectId` (query, string, required).
- **Behavior:**
  1. The route refuses a missing `projectId`.
  2. It checks the project limit.
  3. It returns the audit rows of that project.
- **Output:** `{"audit": [<row>, ...]}`.
- **Errors:**

| Condition | Result |
|-----------|--------|
| `projectId` missing. | 400. `ValidationError`, `projectId query parameter is required`. |
| Key limited to another project. | 403. |

- **Side effects:** None.
- **Security:** Needs scope `memories:read`. Rows name actions and ids.
- **Example:** `curl -s -H "Authorization: Bearer $KEY" "$URL/v1/audit?projectId=<id>"`.
- **Related:** the audit table in [server.md](server.md).

#### 5.9.5 ALL /api/auth/*splat

- **Name:** `ALL /api/auth/*splat`
- **Synopsis:** Hands every request under `/api/auth/` to Better Auth.
- **Syntax:** Any method on `/api/auth/<path>`.
- **Parameters:** Defined by Better Auth. The instance has base path `/api/auth`, the API-key plugin with key prefix `mi_`, and the organization plugin with teams on.
- **Behavior:**
  1. The route loads Better Auth on the first request and caches it.
  2. It forwards the request to the Better Auth handler.
  3. The base URL is `BETTER_AUTH_URL`, then `MEMINDEX_SERVER_URL`, then the `MEMINDEX_SERVER_URL` setting.
- **Output:** The Better Auth response.
- **Errors:**

| Condition | Result |
|-----------|--------|
| The handler fails. | The server passes the error to its error handler. |
| POST, PATCH or DELETE without the worker secret. | 401 or 403 as in section 3.3. |

- **Side effects:** Better Auth writes its own tables in the worker database.
- **Security:** Better Auth defines its own authentication. The route mounts before the JSON body parser.
- **Example:** The code names no example request. The code does not specify the Better Auth paths. See the Better Auth documentation.
- **Related:** Section 3.2.

## 6. Source

| Section | Repository paths |
|---------|------------------|
| 3.2, 3.3, 3.4 | `src/server/auth/permissions.ts`, `src/server/middleware/postgres-auth.ts`, `src/server/middleware/auth.ts`, `src/server/middleware/rate-limit.ts`, `src/server/middleware/usage-metering.ts`, `src/server/middleware/request-id.ts`, `src/services/worker/http/worker-write-auth.ts`, `src/shared/worker-auth.ts` |
| 3.5, 3.6 | `src/server/routes/v1/ServerV1PostgresRoutes.ts`, `src/core/schemas/agent-event.ts` |
| 5.1.1, 5.1.2 | `src/server/runtime/ServerService.ts`, `src/server/routes/v1/ServerV1Routes.ts` |
| 5.1.3 | `src/server/runtime/ServerViewerRoutes.ts` |
| 5.1.4, 5.1.5 | `src/server/routes/v1/ServerV1PostgresRoutes.ts` |
| 5.2 to 5.6 | `src/server/routes/v1/ServerV1PostgresRoutes.ts`, `src/server/routes/v1/ServerV1Routes.ts`, `src/server/mcp/recall-mcp-server.ts`, `src/server/services/HostedMemoryExport.ts`, `src/services/import/export-file-name.ts`, `src/shared/server-context-limits.ts`, `src/core/schemas/memory-item.ts`, `src/core/schemas/session.ts` |
| 5.7 | `src/server/routes/v1/ServerV1MembersRoutes.ts`, `src/storage/postgres/members.ts` |
| 5.8 | `src/server/compat/SessionsObservationsAdapter.ts`, `src/server/compat/SessionsSummarizeAdapter.ts` |
| 5.9 | `src/server/routes/v1/ServerV1Routes.ts`, `src/server/auth/BetterAuthRoutes.ts`, `src/server/auth/auth.ts`, `src/core/schemas/project.ts`, `src/services/worker-service.ts` |
