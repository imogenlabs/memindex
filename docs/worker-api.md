# Worker HTTP API Reference

| Field | Value |
|-------|-------|
| Document | worker-api.md |
| Audience | Developer, Administrator |
| Topic type | Reference |
| Applies to | MemIndex built from the source commit given below |
| Verified against | 5ba69b03 |
| Status | Current |

## 1. Purpose and scope

This document lists the 83 HTTP routes of the MemIndex local worker. Each route has one reference entry. Section 3 describes the rules that apply to all routes: address, authentication, guards and error shapes. The routes under `/api/auth/` and `/v1/` that the worker also mounts are outside this document.

## 2. Terms used in this document

- **Worker**: the local Express process that stores observations and serves the routes in this document.
- **Data folder**: the folder `$HOME/.memindex`, or the value of `MEMINDEX_DATA_DIR`. It holds `settings.json`, `memindex.db`, `worker-secret`, `corpora/`, `logs/`, `bottles/` and `state/hook-spool`.
- **Install secret** (also called the write secret): the 64-character hexadecimal string in the file `worker-secret` in the data folder.
- **Observation**: one stored note about work done in a session.
- **Session**: one run of a coding agent. A session has a content session identifier and a platform source.
- **Content session ID**: the identifier the coding agent gives to its session.
- **Platform source**: the name of the coding agent that owns a session, for example `claude` or `codex`.
- **Summary**: the session summary note that the model writes when a session ends.
- **Prompt**: one user prompt stored with a session.
- **Tool use**: one recorded call of a tool by the coding agent.
- **Project**: the name that groups observations. An explicit `project` wins; otherwise the worker follows the [project naming rules](memory-pipeline.md#462-project-identity), including the temporary-folder catch-all.
- **Corpus**: a named, filtered set of observations for questions to a model session.
- **Work state**: a named list of entries that the agent keeps between sessions.
- **Bottle**: a Markdown file in `bottles/` that holds the rendered state of one session.
- **Hook spool**: the folder `state/hook-spool`, where hooks queue events that the worker drains.
- **Chroma**: the vector database that provides semantic search.
- **FTS5**: the SQLite full-text search index used when Chroma is not available.
- **Server-sent events (SSE)**: a response that stays open and sends events as text lines.
- **Loopback**: a connection from the same computer, through 127.0.0.1 or ::1.
- **Newline-delimited JSON (NDJSON)**: text where each line is one JSON value.
- **Zod validation**: the request schema check that returns the `ValidationError` response.

## 3. Common behavior

### 3.1 Base address

The worker listens on the host from `MEMINDEX_WORKER_HOST`. The default host is `127.0.0.1`. The value `localhost` becomes `127.0.0.1`.

The default port is `38700` plus the user ID modulo 100. If the computer gives no user ID, the code uses 77. `MEMINDEX_WORKER_PORT` MUST be an integer from 1024 to 65535.

`POST /api/settings` accepts a host only from this list: `127.0.0.1`, `0.0.0.0`, `::1`, `::`, `localhost`.

A setting is overridden by an environment variable with the same key name.

In the examples, `$WORKER` is `http://127.0.0.1:<port>`. `$SECRET` is the content of `$HOME/.memindex/worker-secret`. `memcurl` is `curl` with the install secret added without putting it on the command line: `memcurl() { printf 'X-Memindex-Secret: %s\n' "$(cat "$HOME/.memindex/worker-secret")" | curl -H @- "$@"; }`. Examples that read memory or write use `memcurl`; the open routes use plain `curl`.

### 3.2 Request pipeline

The worker applies these steps in order.

1. Write authentication (section 3.3).
2. Remote read-only guard. The worker applies it only when `MEMINDEX_TV_TOKEN` is set (section 3.5).
3. Host guard. It rejects a Host header that does not match a trusted host. The result is 403 with a message that names the host and `MEMINDEX_ALLOWED_ORIGINS`. This stops DNS-rebinding attacks.
4. Delete guard. A `DELETE` request with a foreign Origin header gets 403 with the message "Deletes are accepted only from the memindex viewer itself".
5. CORS. The worker allows `localhost` and `127.0.0.1` origins, origins in `MEMINDEX_ALLOWED_ORIGINS` and an origin with the same host and port. Other origins get 403 `{"error":"Forbidden","message":"CORS not allowed"}`. `OPTIONS` requests get 204.
6. The `/api/auth` routes, then request-activity tracking.
7. JSON body parser. The body limit is 5 MB.
8. Static viewer files, then the core routes (`/api/health`, `/api/readiness`, `/api/ready`, `/api/version`, `/api/instructions`, `/api/admin/*`).
9. Initialization gate (section 3.6), then the route modules.

### 3.3 Authentication with the install secret

The worker requires the secret on every request whose method is not `GET`, `HEAD` or `OPTIONS`. All `POST` and `DELETE` routes need it. This includes `POST` routes that only read data: `/api/observations/batch`, `/api/sdk-sessions/batch`, `/api/tool-uses/batch`, `/api/mem-search`, `/api/context/semantic` and `/api/corpus/:name/query`.

The worker also requires the secret on every `GET` or `HEAD` request to `/api/*`, `/v1/*` and `/stream`, because those routes return memory. A read without it gets 401 `{"error":"Unauthorized","message":"Reading memory from the worker needs the install secret"}`. The one exception is `GET /api/context/inject`: its 401 is plain text telling the session to run `npx memindex update`, because plugins before 1.4.0 do not send the secret on reads and their session-start hook shows a plain-text answer as it is. The worker logs the first refused read once. Two routes are open: `/api/health` and `/api/readiness`. The viewer pages (`/`, `/tv`, `/restart`) and their static files are open too, because they hold no memory. A remote viewer with a valid `MEMINDEX_TV_TOKEN` may still read `/stream` and `/api/observations` without the secret (section 3.4). Reads skip the Host and Origin check; writes keep it.

The client MUST send the header `X-Memindex-Secret` with the exact secret value. The worker compares it in constant time.

The worker creates the file `worker-secret` with 32 random bytes written as 64 hexadecimal characters. The file MUST be a regular file owned by the current user with no group or other permission bits. The worker refuses to use any other file.

The worker also checks these items for a write request.

1. The Host header MUST be trusted. Trusted hosts are an IP address, `localhost`, `*.localhost`, `host.docker.internal`, `MEMINDEX_WORKER_HOST`, and the hosts in `MEMINDEX_ALLOWED_ORIGINS` and `MEMINDEX_PUBLIC_URL`.
2. If an Origin header is present, it MUST equal `protocol://host` of the request or be in the allowed list.

| Condition | Result |
|-----------|--------|
| Host or Origin not trusted | 403 `{"error":"Forbidden","message":"Worker writes require the viewer origin"}` |
| Secret missing or wrong | 401 `{"error":"Unauthorized","message":"Worker write secret required"}` |

**WARNING:** Never log or share the file `worker-secret`. Any holder of the secret MAY write to the worker.

### 3.4 Loopback-only routes

These routes also require a loopback client: `POST /api/processing`, `POST /api/sessions/resend-parked`, `POST /api/sessions/render-bottle`, `POST /api/projects/merge`, `POST /api/memory/import-existing`, `POST /api/admin/restart`, `POST /api/admin/shutdown`, `POST /api/admin/promote` and `GET /api/admin/doctor`.

The worker refuses a request that carries any of the headers `forwarded`, `x-forwarded-for`, `x-forwarded-host` or `x-real-ip`.

| Condition | Result |
|-----------|--------|
| Client not loopback, or forwarding header present | 403 `{"error":"Forbidden","message":"Admin endpoints are only accessible from localhost"}` |

`POST /api/settings`, `POST /api/sessions/resend-parked`, `POST /api/projects/merge` and `POST /api/memory/import-existing` also reject a browser write whose Origin is a loopback origin that is not the worker itself. Each returns 403 with its own message.

### 3.5 Remote read-only guard

When `MEMINDEX_TV_TOKEN` is set, the worker treats a non-loopback request as a remote viewer. A remote viewer MAY send only `GET` or `HEAD` to `/tv`, `/tv.html`, `/stream` and `/api/observations`. The token comes from `Authorization: Bearer <token>`, the header `X-Api-Key`, or the query parameter `token`.

| Condition | Result |
|-----------|--------|
| Other path | 404 `{"error":"Not found"}` |
| Other method | 403, message "Observation TV remote access is read-only" |
| Token wrong or missing | 401 |

### 3.6 Initialization gate

Until the database is ready, every path under `/api` and `/v1` returns 503 `{"error":"Service initializing","message":"Database is still initializing, please retry"}`.

These paths are exempt from the initialization gate, not from the secret: `/chroma/status`, `/health`, `/readiness`, `/ready`, `/version`, `/settings/dependency-health`. The core and admin routes register before the gate. `GET /api/context/inject` returns 200 `{"content":[{"type":"text","text":""}]}` before initialization. The search and corpus routes register after the search manager starts.

### 3.7 Error shapes

| Shape | Source |
|-------|--------|
| `{"error":"<message>"}` | Bad request, not found and handler errors. The status is the error status or 500. The body MAY add `code` and `details`. |
| `{"error":"ValidationError","issues":[{"path","message","code"}]}` | Zod validation failure. Status 400. |
| `{"error","message"}` | Guard errors in sections 3.2 to 3.6. |
| Express default HTML 404 | A path that no route handles. The worker has no final handler. |

### 3.8 Common parameters

**Platform source.** The worker reads it from the query parameter `platformSource` or `platform_source`, from a body key of the same names, or from the header `x-platform-source` or `x-memindex-platform-source`. The default is `claude`. The worker normalizes the value as follows.

| Input | Result |
|-------|--------|
| Contains `codex` | `codex` |
| Contains `cursor` | `cursor` |
| Contains `claude` | `claude` |
| Contains `kimi` | `kimi` |
| `transcript` | `codex` |
| `pi-mono` | `pi` |
| `agy`, `antigravity`, `antigravity-*` | `antigravity-cli` |
| Any other value | Lowercase, white space turned into `-` |

**Pagination.** List routes in section 6 take `offset` (default 0) and `limit` (default 20, clamped to 1 to 100). They return `{"items","hasMore","offset","limit"}`. Without `project`, the worker excludes the observer-internal project. The project match ignores case. For observations and summaries it also matches `merged_into_project`.

**Date bounds.** A bound is an ISO string or a number of milliseconds since the epoch. A date-only end bound extends to the last millisecond of that day.

### 3.9 Route index

| Section | Routes |
|---------|--------|
| 4 Health and administration | 16 |
| 5 Session and hook ingestion | 9 |
| 6 Stored data | 20 |
| 7 Memory, import and work state | 7 |
| 8 Search, timeline and context | 11 |
| 9 Corpus | 8 |
| 10 Settings and integration | 5 |
| 11 Deduplication | 3 |
| 12 Viewer and streams | 4 |
| 14 Pins and branch tags | 4 |
| Total | 87 |

## 4. Health and administration

### 4.1 GET /health

- **Name:** `GET /health`
- **Synopsis:** Returns a minimal liveness answer.
- **Syntax:** `GET /health`
- **Parameters:** None.
- **Behavior:**
  1. The worker reads the process ID.
  2. The worker returns it.
- **Output:** `{"status":"ok","timestamp","pid"}`.
- **Errors:**

| Condition | Result |
|-----------|--------|
| None | None. |

- **Side effects:** None.
- **Security:** Open: no secret needed. The initialization gate does not apply.
- **Example:** `curl $WORKER/health` returns `{"status":"ok","timestamp":1,"pid":123}`.
- **Related:** 4.2, 4.3.

### 4.2 GET /api/health

- **Name:** `GET /api/health`
- **Synopsis:** Returns the worker health report. Anyone gets the short form; a caller with the install secret gets the full form.
- **Syntax:** `GET /api/health`
- **Parameters:** None.
- **Behavior:**
  1. The worker reads version, path, uptime, management mode and platform.
  2. The worker reads the observer provider and the dependency statuses.
  3. The worker sets `status` to `degraded` when a dependency is degraded, else `ok`.
- **Output:** Without the secret: `{"status","version","dataDir","uptime","pid","initialized","standby"?,"mcpReady"}`. With the secret, also the fields below: `{"status":"ok"|"degraded","version","workerPath","uptime","managed","hasIpc","platform","pid","initialized","standby"?,"mcpReady","ai":{"provider","authMethod","lastInteraction"},"dependencies":{"degraded","statuses":[]},"rateLimits":{"five_hour","seven_day","seven_day_opus","seven_day_sonnet","seven_day_overage_included","overage"}}`. The worker passes no queue health field.
- **Errors:**

| Condition | Result |
|-----------|--------|
| None | None. |

- **Side effects:** None.
- **Security:** Open: no secret needed for the short form. The worker file path, platform, observer provider, dependency statuses and rate limits need the install secret. Exempt from the initialization gate.
- **Example:** `curl $WORKER/api/health`.
- **Related:** 4.1, 4.3, 10.3.

### 4.3 GET /api/readiness

- **Name:** `GET /api/readiness`
- **Synopsis:** Reports whether the worker finished initialization.
- **Syntax:** `GET /api/readiness`
- **Parameters:** None.
- **Behavior:**
  1. The worker checks the initialization flag.
  2. The worker returns 200 when initialized, else 503.
- **Output:** 200 `{"status":"ready","mcpReady","lastSavedAt"}`, plus `"notesPaused":true` while `MEMINDEX_OBSERVER_ENABLED` is `false`.
- **Errors:**

| Condition | Result |
|-----------|--------|
| Not initialized | 503 `{"status":"initializing","message":"Worker is still initializing, please retry"}` |

- **Side effects:** None.
- **Security:** Open: no secret needed. Exempt from the initialization gate.
- **Example:** `curl $WORKER/api/readiness` returns 200 `{"status":"ready","mcpReady":true}`.
- **Related:** 4.4.

### 4.4 GET /api/ready

- **Name:** `GET /api/ready`
- **Synopsis:** Streams the startup phases as server-sent events.
- **Syntax:** `GET /api/ready`
- **Parameters:** None.
- **Behavior:**
  1. The worker opens an SSE stream.
  2. The worker sends `event: phase` for each phase change.
  3. The worker sends the comment line `: ping` every 2000 milliseconds.
  4. The worker closes the stream when the phase is `ready` or `failed`.
- **Output:** Event data `{"phase","message"?,"version","pid"}`. Phases are `starting`, `db_ready`, `routes_ready`, `ready` and `failed`. A `failed` phase carries `message`.
- **Errors:**

| Condition | Result |
|-----------|--------|
| Startup fails | Phase `failed` with `message`, then the stream ends. |

- **Side effects:** None.
- **Security:** Needs the install secret to read. Exempt from the initialization gate.
- **Example:** `memcurl -N $WORKER/api/ready`.
- **Related:** 4.3.

### 4.5 GET /api/version

- **Name:** `GET /api/version`
- **Synopsis:** Returns the worker version.
- **Syntax:** `GET /api/version`
- **Parameters:** None.
- **Behavior:**
  1. The worker returns its build version.
- **Output:** `{"version"}`.
- **Errors:**

| Condition | Result |
|-----------|--------|
| None | None. |

- **Side effects:** None.
- **Security:** Needs the install secret to read. Exempt from the initialization gate.
- **Example:** `memcurl $WORKER/api/version`.
- **Related:** 4.2.

### 4.6 GET /api/instructions

- **Name:** `GET /api/instructions`
- **Synopsis:** Returns the instruction text that guides an agent in the use of search.
- **Syntax:** `GET /api/instructions?topic=<topic>&operation=<operation>`
- **Parameters:**

| Name | Type | Required | Default | Constraints |
|------|------|----------|---------|-------------|
| topic | string | No | `all` | `workflow`, `search_params`, `examples` or `all` |
| operation | string | No | None | `search`, `context`, `summarize`, `import` or `export` |

- **Behavior:**
  1. The worker validates `topic` and `operation`.
  2. The worker loads the matching instruction text.
  3. The worker returns it as text content.
- **Output:** `{"content":[{"type":"text","text"}]}`.
- **Errors:**

| Condition | Result |
|-----------|--------|
| Invalid topic | 400 `Invalid topic` |
| Invalid operation | 400 `Invalid operation` |
| No text found | 404 `Instruction not found` |

- **Side effects:** None.
- **Security:** Needs the install secret to read.
- **Example:** `memcurl "$WORKER/api/instructions?topic=workflow"`.
- **Related:** 8.1.

### 4.7 GET /api/admin/doctor

- **Name:** `GET /api/admin/doctor`
- **Synopsis:** Reports supervisor, process and dependency health.
- **Syntax:** `GET /api/admin/doctor`
- **Parameters:** None.
- **Behavior:**
  1. The worker reads the supervisor state and the tracked processes.
  2. The worker checks for dead process IDs and for a clean environment.
  3. The worker adds the dependency statuses and the Chroma state when known.
- **Output:** `{"supervisor":{"running","pid","uptime"},"processes":[{"id","pid","type","status","startedAt"}],"health":{"deadProcessPids","envClean","dependencies","chroma"?}}`.
- **Errors:**

| Condition | Result |
|-----------|--------|
| Client not loopback | 403 (section 3.4) |

- **Side effects:** None.
- **Security:** Loopback only. A read, so it needs the install secret.
- **Example:** `memcurl $WORKER/api/admin/doctor`.
- **Related:** 4.2, 4.10.

### 4.8 POST /api/admin/restart

- **Name:** `POST /api/admin/restart`
- **Synopsis:** Restarts the worker process.
- **Syntax:** `POST /api/admin/restart`
- **Parameters:** None.
- **Behavior:**
  1. The worker answers first.
  2. The worker then starts the restart.
- **Output:** `{"status":"restarting"}`.
- **Errors:**

| Condition | Result |
|-----------|--------|
| Client not loopback | 403 (section 3.4) |
| Secret missing | 401 (section 3.3) |

- **Side effects:** The worker process stops and starts again. Open requests end.
- **Security:** Loopback only. Write secret required.
- **Example:** `memcurl -X POST $WORKER/api/admin/restart`.
- **Related:** 4.9, 12.3.

### 4.9 POST /api/admin/shutdown

- **Name:** `POST /api/admin/shutdown`
- **Synopsis:** Stops the worker process.
- **Syntax:** `POST /api/admin/shutdown?reason=restart`
- **Parameters:**

| Name | Type | Required | Default | Constraints |
|------|------|----------|---------|-------------|
| reason | string (query) | No | None | The value `restart` marks the stop as part of a restart. |

- **Behavior:**
  1. The worker answers first.
  2. The worker then stops.
- **Output:** `{"status":"shutting_down"}`.
- **Errors:**

| Condition | Result |
|-----------|--------|
| Client not loopback | 403 (section 3.4) |
| Secret missing | 401 (section 3.3) |

- **Side effects:** The worker process stops.
- **Security:** Loopback only. Write secret required.
- **Example:** `memcurl -X POST "$WORKER/api/admin/shutdown?reason=restart"`.
- **Related:** 4.8.

### 4.10 POST /api/admin/promote

- **Name:** `POST /api/admin/promote`
- **Synopsis:** Makes a standby worker take over the port.
- **Syntax:** `POST /api/admin/promote`
- **Parameters:** None.
- **Behavior:**
  1. The worker checks that it is a standby worker.
  2. The worker takes over the main port.
  3. The worker returns its port and process ID.
- **Output:** 200 `{"status":"promoted","port","pid"}`.
- **Errors:**

| Condition | Result |
|-----------|--------|
| Worker is not a standby | 409 `{"error":"not_standby","message":"This worker is not waiting to take over"}` |
| Promotion fails | 500 `{"error":"promote_failed","message"}` |
| Client not loopback | 403 (section 3.4) |

- **Side effects:** The worker binds the main port.
- **Security:** Loopback only. Write secret required.
- **Example:** `memcurl -X POST $WORKER/api/admin/promote`.
- **Related:** 4.7.

### 4.11 GET /api/chroma/status

- **Name:** `GET /api/chroma/status`
- **Synopsis:** Reports the state of search by meaning (the built-in store, or Chroma in the `chroma-mcp` modes).
- **Syntax:** `GET /api/chroma/status?deep=<value>`
- **Parameters:**

| Name | Type | Required | Default | Constraints |
|------|------|----------|---------|-------------|
| deep | string | No | Off | Any value except `false` or `0` turns the deep probe on. |

- **Behavior:**
  1. The worker reads the Chroma connection state.
  2. With the deep probe, the worker connects, lists collections and runs a query.
- **Output:** `{"status":"disabled"|"healthy"|"unhealthy","connected","timestamp","details","deep","probe"?}`. `probe` is `{"ok","stage":"connect"|"list"|"query"|"done","error"?,"collections"?,"queryLatencyMs"?}`.
- **Errors:**

| Condition | Result |
|-----------|--------|
| Probe fails | `probe.ok` is false and `probe.error` names the cause. |

- **Side effects:** The deep probe runs one query. In the `chroma-mcp` modes it opens a Chroma connection first.
- **Security:** Needs the install secret to read. Exempt from the initialization gate.
- **Example:** `memcurl "$WORKER/api/chroma/status?deep=true"`.
- **Related:** 10.3.

### 4.12 GET /api/stats

- **Name:** `GET /api/stats`
- **Synopsis:** Returns worker and database counts.
- **Syntax:** `GET /api/stats`
- **Parameters:** None.
- **Behavior:**
  1. The worker reads worker values and the database file size.
  2. The worker counts observations, sessions and summaries.
- **Output:** `{"worker":{"version","uptime","activeSessions","sseClients","port"},"database":{"path","size","observations","sessions","summaries","firstObservationAt"}}`.
- **Errors:**

| Condition | Result |
|-----------|--------|
| Worker not initialized | 503 (section 3.6) |

- **Side effects:** None.
- **Security:** Needs the install secret to read. The response exposes the database path.
- **Example:** `memcurl $WORKER/api/stats`.
- **Related:** 6.15.

### 4.13 GET /api/processing-status

- **Name:** `GET /api/processing-status`
- **Synopsis:** Reports whether the worker is processing queued messages.
- **Syntax:** `GET /api/processing-status`
- **Parameters:** None.
- **Behavior:**
  1. The worker reads the processing flag, the queue depth and the parked session count.
- **Output:** `{"isProcessing","queueDepth","parkedSessions"}`.
- **Errors:**

| Condition | Result |
|-----------|--------|
| Worker not initialized | 503 (section 3.6) |

- **Side effects:** None.
- **Security:** Needs the install secret to read.
- **Example:** `memcurl $WORKER/api/processing-status`.
- **Related:** 4.14, 5.6.

### 4.14 POST /api/processing

- **Name:** `POST /api/processing`
- **Synopsis:** Sets the processing flag and retries buffered sessions.
- **Syntax:** `POST /api/processing`
- **Parameters:**

| Name | Type | Required | Default | Constraints |
|------|------|----------|---------|-------------|
| isProcessing | boolean (body) | Yes | None | `true` or `false` |

- **Behavior:**
  1. The worker validates the body.
  2. The worker stores the flag.
  3. If the flag is false, the worker retries buffered sessions.
- **Output:** `{"status":"ok","isProcessing","queueDepth","activeSessions","scheduledSessions"}`.
- **Errors:**

| Condition | Result |
|-----------|--------|
| Body invalid | 400 `ValidationError` |
| Client not loopback | 403 (section 3.4) |

- **Side effects:** Buffered sessions restart their generators.
- **Security:** Loopback only. Write secret required.
- **Example:** `memcurl -X POST -H "Content-Type: application/json" -d '{"isProcessing":false}' $WORKER/api/processing`.
- **Related:** 4.13.

### 4.15 GET /api/logs

- **Name:** `GET /api/logs`
- **Synopsis:** Returns the last lines of today's log file.
- **Syntax:** `GET /api/logs?lines=<n>`
- **Parameters:**

| Name | Type | Required | Default | Constraints |
|------|------|----------|---------|-------------|
| lines | integer | No | 1000 | 0 to 10000 |

- **Behavior:**
  1. The worker opens `<data folder>/logs/memindex-YYYY-MM-DD.log` for today.
  2. The worker returns the last `lines` lines.
- **Output:** `{"logs","path","exists","totalLines","returnedLines"}`.
- **Errors:**

| Condition | Result |
|-----------|--------|
| `lines` not a non-negative safe integer | 400 `lines must be a nonnegative safe integer` |

- **Side effects:** None.
- **Security:** Needs the install secret to read. Log lines MAY hold project names and file paths.
- **Example:** `memcurl "$WORKER/api/logs?lines=50"`.
- **Related:** 4.16.

### 4.16 POST /api/logs/clear

- **Name:** `POST /api/logs/clear`
- **Synopsis:** Empties today's log file.
- **Syntax:** `POST /api/logs/clear`
- **Parameters:** None.
- **Behavior:**
  1. The worker truncates today's log file.
- **Output:** `{"success","message","path"}`.
- **Errors:**

| Condition | Result |
|-----------|--------|
| Secret missing | 401 (section 3.3) |

- **Side effects:** The worker truncates the log file.
- **Security:** Write secret required.
- **Example:** `memcurl -X POST $WORKER/api/logs/clear`.
- **Related:** 4.15.

## 5. Session and hook ingestion

The hooks call these routes. The hook spool drains into the same ingest functions: observation, summarize, session end and advisor calls. The worker also sweeps the spool every 30 seconds.

### 5.1 POST /api/sessions/init

- **Name:** `POST /api/sessions/init`
- **Synopsis:** Starts or continues a session and stores a prompt.
- **Syntax:** `POST /api/sessions/init`
- **Parameters:**

| Name | Type | Required | Default | Constraints |
|------|------|----------|---------|-------------|
| contentSessionId | string | Yes | None | Minimum 1 character |
| project | string | No | From `cwd`, else `unknown` | None |
| prompt | string | No | `[media prompt]` | The worker cuts it to 262144 bytes on a UTF-8 boundary. |
| nativePromptId | string | No | None | 1 to 256 characters, no white space, no control characters |
| platformSource | string | No | `claude` | Section 3.8 |
| customTitle | string | No | None | None |
| cwd | string | No | None | None |
| projectKeySource | string | No | None | None |

The body accepts extra fields.

- **Behavior:**
  1. The worker rejects internal protocol prompts, and internal system prompts for `codex`.
  2. The worker resolves the project and checks the exclusion list.
  3. The worker removes text inside private tags.
  4. The worker finds a prompt with the same text in the same session in the last 10000 milliseconds. If found, it reports a duplicate.
  5. The worker stores the session row and the prompt row.
  6. The worker syncs the prompt to Chroma.
  7. The worker starts the observer generator. Cursor sessions skip the generator.
- **Output:**
  - Success: `{"sessionDbId","promptNumber","skipped":false,"nativePromptId"?,"nativePromptCurrent"?,"contextInjected","status":"initialized"}`.
  - Skipped: `{"skipped":true,"reason":"internal_protocol"|"internal_system_prompt"|"project_excluded"}`.
  - Private: `{"sessionDbId","promptNumber","skipped":true,"reason":"private"}`.
  - Duplicate: `{"sessionDbId","promptNumber","skipped":true,"reason":"duplicate","nativePromptId"?,"nativePromptCurrent"?,"contextInjected"}`.
- **Errors:**

| Condition | Result |
|-----------|--------|
| `contentSessionId` missing | 400 `ValidationError` |
| `nativePromptId` reused with different text | 409 `{"error":"Native prompt identity was reused with different text"}` |
| Secret missing | 401 |

- **Side effects:** Rows in `sdk_sessions` and `user_prompts`. A Chroma sync. SSE events `new_prompt` and `session_started`. A generator start.
- **Security:** Write secret required.
- **Example:** `memcurl -X POST -H "Content-Type: application/json" -d '{"contentSessionId":"s1","project":"demo","prompt":"fix the build"}' $WORKER/api/sessions/init`.
- **Related:** 5.2, 5.5.

### 5.2 POST /api/sessions/observations

- **Name:** `POST /api/sessions/observations`
- **Synopsis:** Queues one tool call for the observer model.
- **Syntax:** `POST /api/sessions/observations`
- **Parameters:**

| Name | Type | Required | Default | Constraints |
|------|------|----------|---------|-------------|
| contentSessionId | string | Yes | None | None |
| tool_name | string | Yes | None | None |
| tool_input | any | No | None | None |
| tool_response | any | No | None | None |
| cwd | string | No | None | None |
| agentId | string | No | None | None |
| agentType | string | No | None | None |
| platformSource | string | No | `claude` | Section 3.8 |
| tool_use_id or toolUseId | string | No | None | None |
| or_generation_id or orGenerationId | string | No | None | None |
| or_session_id or orSessionId | string | No | None | None |

The body accepts extra fields.

- **Behavior:**
  1. The worker applies the skip rules.
  2. The worker writes a `tool_uses` row when a tool use ID is present.
  3. The worker queues the observation for the generator.
- **Output:** `{"status":"queued"}`, or `{"status":"skipped","reason"}`. Skip reasons are `memory_retrieval`, `project_excluded`, `tool_excluded`, `bash_pattern_excluded`, `subagent_observation`, `agent_type_excluded`, `session_memory_meta`, `endless_mode_bottle`, `private` and `explicit_memory_write`. The default `MEMINDEX_SKIP_TOOLS` is `ListMcpResourcesTool,SlashCommand,Skill,TodoWrite,AskUserQuestion`.
- **Errors:**

| Condition | Result |
|-----------|--------|
| Storage fails | 500 (or the result status) `{"stored":false,"reason"}` |
| Fields invalid | 400 `ValidationError` |
| Secret missing | 401 |

- **Side effects:** A `tool_uses` row. A queued message. SSE event `observation_queued`.
- **Security:** Write secret required. The route stores tool input and output.
- **Example:** `memcurl -X POST -H "Content-Type: application/json" -d '{"contentSessionId":"s1","tool_name":"Read","tool_input":{"file_path":"a.ts"}}' $WORKER/api/sessions/observations`.
- **Related:** 5.1, 6.9.

### 5.3 POST /api/sessions/summarize

- **Name:** `POST /api/sessions/summarize`
- **Synopsis:** Queues the end-of-turn summary request.
- **Syntax:** `POST /api/sessions/summarize`
- **Parameters:**

| Name | Type | Required | Default | Constraints |
|------|------|----------|---------|-------------|
| contentSessionId | string | Yes | None | None |
| last_assistant_message | string | No | None | None |
| agentId | string | No | None | None |
| platformSource | string | No | `claude` | Section 3.8 |
| observedModel | string | No | None | 1 to 200 characters |
| observedBilling | string | No | None | 1 to 40 characters |
| cwd | string | No | None | None |

- **Behavior:**
  1. The worker finds the session.
  2. The worker applies the skip rules.
  3. The worker queues the summary request.
- **Output:** `{"status":"queued"}`, or `{"status":"skipped","reason":"subagent_context"|"unknown_session"|"project_excluded"|"private"}`.
- **Errors:**

| Condition | Result |
|-----------|--------|
| Fields invalid | 400 `ValidationError` |
| Secret missing | 401 |

- **Side effects:** A queued message for the generator.
- **Security:** Write secret required.
- **Example:** `memcurl -X POST -H "Content-Type: application/json" -d '{"contentSessionId":"s1","last_assistant_message":"Done."}' $WORKER/api/sessions/summarize`.
- **Related:** 5.4.

### 5.4 POST /api/sessions/session-end

- **Name:** `POST /api/sessions/session-end`
- **Synopsis:** Marks a session as ended.
- **Syntax:** `POST /api/sessions/session-end`
- **Parameters:**

| Name | Type | Required | Default | Constraints |
|------|------|----------|---------|-------------|
| contentSessionId | string | Yes | None | None |
| platformSource | string | No | `claude` | Section 3.8 |
| reason | string | No | None | None |
| cwd | string | No | None | None |

- **Behavior:**
  1. The worker finds the session.
  2. The worker starts the end-of-session steps.
- **Output:** `{"status":"accepted"}` or `{"status":"unknown_session"}`.
- **Errors:**

| Condition | Result |
|-----------|--------|
| Fields invalid | 400 `ValidationError` |
| Secret missing | 401 |

- **Side effects:** SSE event `session_completed`.
- **Security:** Write secret required.
- **Example:** `memcurl -X POST -H "Content-Type: application/json" -d '{"contentSessionId":"s1"}' $WORKER/api/sessions/session-end`.
- **Related:** 5.3.

### 5.5 GET /api/sessions/native-prompt-capability

- **Name:** `GET /api/sessions/native-prompt-capability`
- **Synopsis:** Tells a hook that the worker supports `nativePromptId`.
- **Syntax:** `GET /api/sessions/native-prompt-capability`
- **Parameters:** None.
- **Behavior:**
  1. The worker returns a fixed value.
- **Output:** `{"nativePromptId":1}`.
- **Errors:**

| Condition | Result |
|-----------|--------|
| Worker not initialized | 503 (section 3.6) |

- **Side effects:** None.
- **Security:** Needs the install secret to read.
- **Example:** `memcurl $WORKER/api/sessions/native-prompt-capability`.
- **Related:** 5.1.

### 5.6 POST /api/sessions/resend-parked

- **Name:** `POST /api/sessions/resend-parked`
- **Synopsis:** Releases the parked message batch of one session.
- **Syntax:** `POST /api/sessions/resend-parked`
- **Parameters:**

| Name | Type | Required | Default | Constraints |
|------|------|----------|---------|-------------|
| sessionDbId | integer | Yes | None | Greater than 0 |

- **Behavior:**
  1. The worker finds the parked batch of the session.
  2. The worker unparks the messages.
  3. The worker restarts the generator.
- **Output:** `{"status":"ok","sessionDbId","unparkedMessageIds"}`.
- **Errors:**

| Condition | Result |
|-----------|--------|
| No parked batch | 404 `No parked batch to resend for session N` |
| Body invalid | 400 `ValidationError` |
| Foreign loopback origin | 403 |
| Client not loopback | 403 (section 3.4) |

- **Side effects:** Parked messages return to the queue.
- **Security:** Loopback only. Write secret required.
- **Example:** `memcurl -X POST -H "Content-Type: application/json" -d '{"sessionDbId":12}' $WORKER/api/sessions/resend-parked`.
- **Related:** 4.13.

### 5.7 POST /api/spool/nudge

- **Name:** `POST /api/spool/nudge`
- **Synopsis:** Asks the worker to drain the hook spool now.
- **Syntax:** `POST /api/spool/nudge`
- **Parameters:**

| Name | Type | Required | Default | Constraints |
|------|------|----------|---------|-------------|
| waitForSummary | boolean | No | false | Requires `contentSessionId` and `captureKey`. |
| contentSessionId | string | No | None | None |
| platformSource | string | No | `claude` | Section 3.8 |
| captureKey | string | No | None | Matches `^summarize-[a-f0-9]{64}$` |

An empty body is allowed.

- **Behavior:**
  1. The worker starts a drain of `state/hook-spool`.
  2. Without `waitForSummary`, the worker answers at once.
  3. With `waitForSummary`, the worker polls every 100 milliseconds. The deadline is 85000 milliseconds (90000 minus 5000).
- **Output:** 202 `{"status":"draining"}`, or `{"status":"settled"|"timeout"}` when waiting.
- **Errors:**

| Condition | Result |
|-----------|--------|
| `waitForSummary` without `contentSessionId` or `captureKey` | 400 |
| `captureKey` malformed | 400 `ValidationError` |
| Secret missing | 401 |

- **Side effects:** The worker reads and removes spool entries after it ingests them.
- **Security:** Write secret required.
- **Example:** `memcurl -X POST -H "Content-Type: application/json" -d '{}' $WORKER/api/spool/nudge` returns 202 `{"status":"draining"}`.
- **Related:** 5.1, 5.2.

### 5.8 POST /api/advisor-calls

- **Name:** `POST /api/advisor-calls`
- **Synopsis:** Stores advisor calls that a coding agent made.
- **Syntax:** `POST /api/advisor-calls`
- **Parameters:**

| Name | Type | Required | Default | Constraints |
|------|------|----------|---------|-------------|
| contentSessionId | string | Yes | None | None |
| platformSource | string | No | `claude` | Section 3.8 |
| cwd | string | No | None | None |
| transcriptPath | string | No | None | None |
| calls | array | Yes | None | 1 to 50 items |
| calls[].toolUseId | string | Yes | None | Minimum 1 character. Unique in storage. |
| calls[].advice | string | Yes | None | Minimum 1 character |
| calls[].advisorModel | string | No | None | None |
| calls[].occurredAtEpoch | integer | Yes | None | 0 or more |
| calls[].lastUserMessage | string | No | None | None |
| calls[].transcriptByteOffset | integer | No | None | None |

- **Behavior:**
  1. The worker checks the project exclusion list.
  2. The worker inserts each call and counts duplicates by `toolUseId`.
- **Output:** `{"status":"stored","stored","duplicates","privateOnly"}`, or `{"status":"skipped","reason":"project_excluded"}`.
- **Errors:**

| Condition | Result |
|-----------|--------|
| Body invalid | 400 `ValidationError` |
| Secret missing | 401 |

- **Side effects:** Rows in `advisor_calls`.
- **Security:** Write secret required.
- **Example:** `memcurl -X POST -H "Content-Type: application/json" -d '{"contentSessionId":"s1","calls":[{"toolUseId":"t1","advice":"Use a map.","occurredAtEpoch":1}]}' $WORKER/api/advisor-calls`.
- **Related:** 6.19, 6.20.

### 5.9 POST /api/sessions/render-bottle

- **Name:** `POST /api/sessions/render-bottle`
- **Synopsis:** Renders the bottle file of a session from its transcript.
- **Syntax:** `POST /api/sessions/render-bottle`
- **Parameters:**

| Name | Type | Required | Default | Constraints |
|------|------|----------|---------|-------------|
| contentSessionId | string | Yes | None | Matches `^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$`, no `..` |
| transcript_path | string | Yes | None | Up to 4096 characters. The file name MUST be `<contentSessionId>.jsonl`. |
| platformSource | string | No | `claude` | Up to 64 characters |
| cwd | string | No | None | Up to 4096 characters |
| wait | boolean | No | false | None |
| requireCompaction | boolean | No | false | None |

- **Behavior:**
  1. The worker returns `disabled` when `MEMINDEX_ENDLESS_MODE_ENABLED` is `false`.
  2. The worker checks the project exclusion list and the transcript path.
  3. Without `wait`, the worker queues the render.
  4. With `wait`, the worker renders at once into `bottles/<session>.md`.
- **Output:** `{"status":"disabled"}`, `{"status":"skipped","reason":"project_excluded"}`, `{"status":"queued"}`, or with `wait` `{"status":"rendered","bottlePath","mode","lineCount","tailStartLine","currentTask"}` or `{"status":"skipped","reason":"nothing_to_render"|"not_compacted"}`.
- **Errors:**

| Condition | Result |
|-----------|--------|
| Transcript name differs from the session | 400 `transcript_path must be the session's own transcript` |
| Client not loopback | 403 (section 3.4) |
| Secret missing | 401 |

- **Side effects:** The worker writes a bottle file in the data folder.
- **Security:** Loopback only. Write secret required.
- **Example:** `memcurl -X POST -H "Content-Type: application/json" -d '{"contentSessionId":"s1","transcript_path":"/work/s1.jsonl","wait":true}' $WORKER/api/sessions/render-bottle`.
- **Related:** 5.2.

## 6. Stored data

All routes in this section fail with 503 (section 3.6) before initialization.

### 6.1 GET /api/observations

- **Name:** `GET /api/observations`
- **Synopsis:** Lists observations, newest first, with pagination.
- **Syntax:** `GET /api/observations?offset=<n>&limit=<n>&project=<name>`
- **Parameters:**

| Name | Type | Required | Default | Constraints |
|------|------|----------|---------|-------------|
| offset | integer | No | 0 | 0 or more |
| limit | integer | No | 20 | Clamped to 1 to 100 |
| project | string | No | All projects except the observer-internal project | Case-insensitive |
| platformSource | string | No | None | Section 3.8 |
| contentSessionId | string | No | None | None |

- **Behavior:**
  1. The worker applies the filters.
  2. The worker removes the project folder prefix from file paths.
  3. The worker returns one page.
- **Output:** `{"items","hasMore","offset","limit"}`. Each item has `id`, `memory_session_id`, `content_session_id`, `project`, `merged_into_project`, `platform_source`, `type`, `title`, `subtitle`, `narrative`, `text`, `facts`, `concepts`, `files_read`, `files_modified`, `prompt_number`, `created_at`, `created_at_epoch`.
- **Errors:**

| Condition | Result |
|-----------|--------|
| Worker not initialized | 503 |

- **Side effects:** None.
- **Security:** Needs the install secret to read. Remote viewers with the token MAY call this route (section 3.5).
- **Example:** `memcurl "$WORKER/api/observations?project=demo&limit=5"`.
- **Related:** 6.4, 6.12.

### 6.2 GET /api/summaries

- **Name:** `GET /api/summaries`
- **Synopsis:** Lists session summaries with pagination.
- **Syntax:** `GET /api/summaries?offset=<n>&limit=<n>&project=<name>`
- **Parameters:** The same as 6.1: `offset`, `limit`, `project`, `platformSource`, `contentSessionId`.
- **Behavior:**
  1. The worker applies the filters and returns one page.
- **Output:** `{"items","hasMore","offset","limit"}`. Each item has `id`, `session_id`, `platform_source`, `request`, `investigated`, `learned`, `completed`, `next_steps`, `notes`, `project`, `created_at`, `created_at_epoch`.
- **Errors:**

| Condition | Result |
|-----------|--------|
| Worker not initialized | 503 |

- **Side effects:** None.
- **Security:** Needs the install secret to read.
- **Example:** `memcurl "$WORKER/api/summaries?limit=3"`.
- **Related:** 6.7, 6.13.

### 6.3 GET /api/prompts

- **Name:** `GET /api/prompts`
- **Synopsis:** Lists stored prompts with pagination.
- **Syntax:** `GET /api/prompts?offset=<n>&limit=<n>&project=<name>`
- **Parameters:** The same as 6.1: `offset`, `limit`, `project`, `platformSource`, `contentSessionId`.
- **Behavior:**
  1. The worker applies the filters.
  2. The worker hides a prompt whose text repeats within 10000 milliseconds in the same session.
  3. The worker returns one page.
- **Output:** `{"items","hasMore","offset","limit"}`. Each item has `id`, `content_session_id`, `project`, `platform_source`, `prompt_number`, `prompt_text`, `created_at`, `created_at_epoch`.
- **Errors:**

| Condition | Result |
|-----------|--------|
| Worker not initialized | 503 |

- **Side effects:** None.
- **Security:** Needs the install secret to read.
- **Example:** `memcurl "$WORKER/api/prompts?limit=3"`.
- **Related:** 6.11, 6.14.

### 6.4 GET /api/observation/:id

- **Name:** `GET /api/observation/:id`
- **Synopsis:** Returns one observation.
- **Syntax:** `GET /api/observation/<id>?platformSource=<source>`
- **Parameters:**

| Name | Type | Required | Default | Constraints |
|------|------|----------|---------|-------------|
| id | integer (path) | Yes | None | Valid integer |
| platformSource | string | No | None | Section 3.8 |

- **Behavior:**
  1. The worker reads the full row.
- **Output:** The full observation row.
- **Errors:**

| Condition | Result |
|-----------|--------|
| `id` invalid | 400 `Invalid id` |
| Row missing | 404 `Observation #N not found` |

- **Side effects:** None.
- **Security:** Needs the install secret to read.
- **Example:** `memcurl $WORKER/api/observation/42`.
- **Related:** 6.1, 6.6.

### 6.5 GET /api/observations/by-file

- **Name:** `GET /api/observations/by-file`
- **Synopsis:** Returns observations that touched given files.
- **Syntax:** `GET /api/observations/by-file?path=<file>&path=<file>`
- **Parameters:**

| Name | Type | Required | Default | Constraints |
|------|------|----------|---------|-------------|
| path | string, repeatable | Yes | None | At least one value |
| projects | string | No | None | Comma-separated list |
| limit | integer | No | 15 | Maximum 100 |
| platformSource | string | No | None | Section 3.8 |

- **Behavior:**
  1. The worker matches each path against files read and files modified.
  2. The worker returns up to `limit` observations.
- **Output:** `{"observations","count"}`.
- **Errors:**

| Condition | Result |
|-----------|--------|
| No `path` | 400 `path query parameter is required` |

- **Side effects:** None.
- **Security:** Needs the install secret to read. The file-read hook calls this route.
- **Example:** `memcurl "$WORKER/api/observations/by-file?path=src/a.ts"`.
- **Related:** 8.5.

### 6.6 POST /api/observations/batch

- **Name:** `POST /api/observations/batch`
- **Synopsis:** Returns many observations by identifier.
- **Syntax:** `POST /api/observations/batch`
- **Parameters:**

| Name | Type | Required | Default | Constraints |
|------|------|----------|---------|-------------|
| ids | integer array | Yes | None | Also accepts a JSON string or a comma-separated list |
| orderBy | string | No | None | `date_desc` or `date_asc` |
| limit | integer | No | None | None |
| project | string | No | None | None |
| projects | string or array | No | None | None |
| platformSource | string | No | None | Section 3.8 |

- **Behavior:**
  1. The worker reads the rows for `ids`.
  2. The worker applies the order, project filter and limit.
- **Output:** A JSON array of observation rows.
- **Errors:**

| Condition | Result |
|-----------|--------|
| `ids` missing or invalid | 400 |
| Secret missing | 401 |

- **Side effects:** None.
- **Security:** Write secret required, although the route only reads.
- **Example:** `memcurl -X POST -H "Content-Type: application/json" -d '{"ids":[1,2]}' $WORKER/api/observations/batch`.
- **Related:** 6.4.

### 6.7 GET /api/session/:id

- **Name:** `GET /api/session/:id`
- **Synopsis:** Returns one session summary by identifier.
- **Syntax:** `GET /api/session/<id>?project=<name>&platformSource=<source>`
- **Parameters:**

| Name | Type | Required | Default | Constraints |
|------|------|----------|---------|-------------|
| id | integer (path) | Yes | None | Valid integer |
| project | string | No | None | None |
| platformSource | string | No | None | Section 3.8 |

- **Behavior:**
  1. The worker looks up the summary row.
- **Output:** The summary row.
- **Errors:**

| Condition | Result |
|-----------|--------|
| Row missing | 404 `Session #N not found` |

- **Side effects:** None.
- **Security:** Needs the install secret to read.
- **Example:** `memcurl $WORKER/api/session/7`.
- **Related:** 6.2.

### 6.8 POST /api/sdk-sessions/batch

- **Name:** `POST /api/sdk-sessions/batch`
- **Synopsis:** Returns session rows by memory session or prompt identifier.
- **Syntax:** `POST /api/sdk-sessions/batch`
- **Parameters:**

| Name | Type | Required | Default | Constraints |
|------|------|----------|---------|-------------|
| memorySessionIds | string array | Yes | None | Also accepts a JSON string or a comma-separated list |
| promptIds | integer array | No | None | Positive safe integers |

- **Behavior:**
  1. The worker queries in chunks of 500 identifiers.
  2. The worker returns the rows.
- **Output:** An array of `{"id","content_session_id","memory_session_id","project","platform_source","user_prompt","custom_title","started_at","started_at_epoch","completed_at","completed_at_epoch","status"}`.
- **Errors:**

| Condition | Result |
|-----------|--------|
| Fields invalid | 400 |
| Secret missing | 401 |

- **Side effects:** None.
- **Security:** Write secret required, although the route only reads.
- **Example:** `memcurl -X POST -H "Content-Type: application/json" -d '{"memorySessionIds":["m1"]}' $WORKER/api/sdk-sessions/batch`.
- **Related:** 6.17.

### 6.9 GET /api/tool-uses

- **Name:** `GET /api/tool-uses`
- **Synopsis:** Lists recorded tool uses with filters.
- **Syntax:** `GET /api/tool-uses?project=<name>&tool_name=<name>`
- **Parameters:**

| Name | Type | Required | Default | Constraints |
|------|------|----------|---------|-------------|
| project | string | No | None | None |
| session or contentSessionId | string | No | None | None |
| memorySessionId | string | No | None | None |
| tool_name or toolName | string | No | None | Comma-separated list |
| agentId | string | No | None | None |
| platformSource | string | No | None | Section 3.8 |
| dateStart | number | No | None | Epoch milliseconds |
| dateEnd | number | No | None | Epoch milliseconds |
| limit | integer | No | 50 | 1 to 500 |
| offset | integer | No | 0 | 0 or more |
| orderBy | string | No | `date_desc` | `date_asc` or `date_desc` |

- **Behavior:**
  1. The worker applies the filters and returns the page.
- **Output:** `{"count","toolUses":[{"id","tool_use_id","tool_name","project","content_session_id","memory_session_id","platform_source","agent_id","agent_type","observation_id","or_generation_id","or_session_id","prompt_number","created_at","created_at_epoch","tool_input_bytes","tool_response_bytes"}]}`. The list holds sizes, not the stored input or output.
- **Errors:**

| Condition | Result |
|-----------|--------|
| Worker not initialized | 503 |

- **Side effects:** None.
- **Security:** Needs the install secret to read.
- **Example:** `memcurl "$WORKER/api/tool-uses?tool_name=Bash&limit=10"`.
- **Related:** 6.10.

### 6.10 POST /api/tool-uses/batch

- **Name:** `POST /api/tool-uses/batch`
- **Synopsis:** Returns full tool use rows by identifier.
- **Syntax:** `POST /api/tool-uses/batch`
- **Parameters:**

| Name | Type | Required | Default | Constraints |
|------|------|----------|---------|-------------|
| ids | array | Yes | None | Integers or strings |
| limit | integer | No | None | 1 to 200 |
| project | string | No | None | None |
| contentSessionId | string | No | None | None |
| platformSource | string | No | None | Section 3.8 |

- **Behavior:**
  1. The worker reads the rows and applies the filters.
- **Output:** An array of full `tool_uses` rows, with stored input and output.
- **Errors:**

| Condition | Result |
|-----------|--------|
| `ids` missing or invalid | 400 |
| Secret missing | 401 |

- **Side effects:** None.
- **Security:** Write secret required. The rows MAY hold sensitive tool input and output.
- **Example:** `memcurl -X POST -H "Content-Type: application/json" -d '{"ids":[1]}' $WORKER/api/tool-uses/batch`.
- **Related:** 6.9.

### 6.11 GET /api/prompt/:id

- **Name:** `GET /api/prompt/:id`
- **Synopsis:** Returns one prompt.
- **Syntax:** `GET /api/prompt/<id>`
- **Parameters:**

| Name | Type | Required | Default | Constraints |
|------|------|----------|---------|-------------|
| id | integer (path) | Yes | None | Valid integer |

- **Behavior:**
  1. The worker reads the prompt row.
- **Output:** The prompt row.
- **Errors:**

| Condition | Result |
|-----------|--------|
| Row missing | 404 `Prompt #N not found` |

- **Side effects:** None.
- **Security:** Needs the install secret to read.
- **Example:** `memcurl $WORKER/api/prompt/5`.
- **Related:** 6.3.

### 6.12 DELETE /api/observation/:id

- **Name:** `DELETE /api/observation/:id`
- **Synopsis:** Deletes one observation.
- **Syntax:** `DELETE /api/observation/<id>`
- **Parameters:**

| Name | Type | Required | Default | Constraints |
|------|------|----------|---------|-------------|
| id | decimal string (path) | Yes | None | Positive, up to 9223372036854775807 |

- **Behavior:**
  1. The worker validates the identifier.
  2. The worker deletes the row from SQLite.
  3. The worker invalidates the context cache with reason `removal`.
  4. The worker sends the SSE event `item_deleted`.
- **Output:** `{"success":true,"id","kind"}`.
- **Errors:**

| Condition | Result |
|-----------|--------|
| `id` not a positive decimal string | 400 `id must be a positive decimal string` |
| Row missing | 404 `observation #N not found` |
| Foreign Origin | 403 (section 3.2, step 4) |
| Secret missing | 401 |

- **Side effects:** A SQLite delete. The handler does not call Chroma. The vector entry stays until the next sync.
- **Security:** Write secret required.
- **Example:** `memcurl -X DELETE $WORKER/api/observation/42`.
- **Related:** 6.13, 6.14.

### 6.13 DELETE /api/summary/:id

- **Name:** `DELETE /api/summary/:id`
- **Synopsis:** Deletes one summary.
- **Syntax:** `DELETE /api/summary/<id>`
- **Parameters:** The same as 6.12: `id`.
- **Behavior:** The same steps as 6.12 for a summary row.
- **Output:** `{"success":true,"id","kind"}`.
- **Errors:** The same as 6.12, with `summary #N not found`.
- **Side effects:** A SQLite delete, a context invalidation and the SSE event `item_deleted`. No Chroma call.
- **Security:** Write secret required.
- **Example:** `memcurl -X DELETE $WORKER/api/summary/7`.
- **Related:** 6.12, 6.14.

### 6.14 DELETE /api/prompt/:id

- **Name:** `DELETE /api/prompt/:id`
- **Synopsis:** Deletes one prompt.
- **Syntax:** `DELETE /api/prompt/<id>`
- **Parameters:** The same as 6.12: `id`.
- **Behavior:** The same steps as 6.12 for a prompt row.
- **Output:** `{"success":true,"id","kind"}`.
- **Errors:** The same as 6.12, with `prompt #N not found`.
- **Side effects:** A SQLite delete, a context invalidation and the SSE event `item_deleted`. No Chroma call.
- **Security:** Write secret required.
- **Example:** `memcurl -X DELETE $WORKER/api/prompt/5`.
- **Related:** 6.12, 6.13.

### 6.15 GET /api/projects

- **Name:** `GET /api/projects`
- **Synopsis:** Lists projects and platform sources.
- **Syntax:** `GET /api/projects?platformSource=<source>`
- **Parameters:**

| Name | Type | Required | Default | Constraints |
|------|------|----------|---------|-------------|
| platformSource | string | No | None | Section 3.8 |

- **Behavior:**
  1. The worker reads the distinct projects and sources.
- **Output:** `{"projects","sources","projectsBySource"}`.
- **Errors:**

| Condition | Result |
|-----------|--------|
| Worker not initialized | 503 |

- **Side effects:** None.
- **Security:** Needs the install secret to read.
- **Example:** `memcurl $WORKER/api/projects`.
- **Related:** 6.16.

### 6.16 POST /api/projects/merge

- **Name:** `POST /api/projects/merge`
- **Synopsis:** Merges one project into another.
- **Syntax:** `POST /api/projects/merge`
- **Parameters:**

| Name | Type | Required | Default | Constraints |
|------|------|----------|---------|-------------|
| from | string | Yes | None | Trimmed, not empty |
| into | string | Yes | None | Trimmed, not empty, different from `from` |
| dryRun | boolean | No | false | None |

- **Behavior:**
  1. The worker counts the rows to merge.
  2. Unless `dryRun`, the worker stamps `merged_into_project` on observations and summaries. It does not rewrite the project column.
  3. The worker patches Chroma metadata.
- **Output:** `{"from","into","mergedObservations","mergedSummaries","chromaUpdates","chromaFailed","dryRun"}`.
- **Errors:**

| Condition | Result |
|-----------|--------|
| `from` equals `into` | 400 |
| Database missing | Error response |
| Foreign loopback origin | 403 |
| Client not loopback | 403 (section 3.4) |

- **Side effects:** SQLite updates and Chroma metadata updates.
- **Security:** Loopback only. Write secret required.
- **Example:** `memcurl -X POST -H "Content-Type: application/json" -d '{"from":"old","into":"new","dryRun":true}' $WORKER/api/projects/merge`.
- **Related:** 6.15.

### 6.17 GET /api/sessions

- **Name:** `GET /api/sessions`
- **Synopsis:** Lists sessions with item counts.
- **Syntax:** `GET /api/sessions?project=<name>&limit=<n>&offset=<n>`
- **Parameters:**

| Name | Type | Required | Default | Constraints |
|------|------|----------|---------|-------------|
| project | string | No | None | None |
| platformSource | string | No | None | Section 3.8 |
| limit | integer | No | 200 | 1 to 1000 |
| offset | integer | No | 0 | 0 or more |

- **Behavior:**
  1. The worker lists sessions and counts their items.
- **Output:** `{"sessions":[{"content_session_id","project","platform_source","custom_title","started_at_epoch","item_count"}],"hasMore"}`.
- **Errors:**

| Condition | Result |
|-----------|--------|
| Worker not initialized | 503 |

- **Side effects:** None.
- **Security:** Needs the install secret to read.
- **Example:** `memcurl "$WORKER/api/sessions?limit=10"`.
- **Related:** 6.18.

### 6.18 DELETE /api/sessions/:platformSource/:contentSessionId

- **Name:** `DELETE /api/sessions/:platformSource/:contentSessionId`
- **Synopsis:** Deletes an ended session and all its data.
- **Syntax:** `DELETE /api/sessions/<platformSource>/<contentSessionId>`
- **Parameters:**

| Name | Type | Required | Default | Constraints |
|------|------|----------|---------|-------------|
| platformSource | string (path) | Yes | None | None |
| contentSessionId | string (path) | Yes | None | None |

- **Behavior:**
  1. The worker finds the session.
  2. The worker refuses when the session is active.
  3. The worker deletes observations, summaries, prompts and tool uses in one transaction.
  4. The worker sends the SSE event `session_deleted`.
- **Output:** `{"success":true,"platformSource","contentSessionId","deletedCounts":{"observations","summaries","prompts","toolUses"}}`.
- **Errors:**

| Condition | Result |
|-----------|--------|
| Session missing | 404 `Session <platform>/<id> not found` |
| Session active | 409 `{"error":"session is still active; delete it after it ends"}` |
| Foreign Origin | 403 |
| Secret missing | 401 |

- **Side effects:** Rows removed in SQLite.
- **Security:** Write secret required.
- **Example:** `memcurl -X DELETE $WORKER/api/sessions/claude/s1`.
- **Related:** 5.4, 6.17.

### 6.19 GET /api/advisor-calls

- **Name:** `GET /api/advisor-calls`
- **Synopsis:** Lists stored advisor calls with pagination.
- **Syntax:** `GET /api/advisor-calls?offset=<n>&limit=<n>&project=<name>`
- **Parameters:**

| Name | Type | Required | Default | Constraints |
|------|------|----------|---------|-------------|
| offset | integer | No | 0 | 0 to 10000 |
| limit | integer | No | 20 | 1 to 100 |
| project | string | No | None | None |
| platformSource | string | No | None | Section 3.8 |

- **Behavior:**
  1. The worker applies the filters and returns one page. When the next page would start past offset 10000, the page has `hasMore: false`, `offsetCapReached: true` and `maxOffset: 10000`.
- **Output:** `{"items","hasMore","offset","limit"}`. Item columns: `id`, `session_db_id`, `content_session_id`, `project`, `platform_source`, `tool_use_id`, `advisor_model`, `cwd`, `last_user_message`, `transcript_path`, `transcript_byte_offset`, `advice`, `occurred_at_epoch`, `created_at`, `created_at_epoch`.
- **Errors:**

| Condition | Result |
|-----------|--------|
| `offset` above 10000 | 400, "offset must be at most 10000; narrow the listing with filters to reach older rows" |
| Worker not initialized | 503 |

- **Side effects:** None.
- **Security:** Needs the install secret to read.
- **Example:** `memcurl "$WORKER/api/advisor-calls?limit=5"`.
- **Related:** 5.8, 6.20.

### 6.20 GET /api/advisor-call/:id

- **Name:** `GET /api/advisor-call/:id`
- **Synopsis:** Returns one advisor call.
- **Syntax:** `GET /api/advisor-call/<id>`
- **Parameters:**

| Name | Type | Required | Default | Constraints |
|------|------|----------|---------|-------------|
| id | integer (path) | Yes | None | Valid integer |

- **Behavior:**
  1. The worker reads the row.
- **Output:** The advisor call row (columns in 6.19).
- **Errors:**

| Condition | Result |
|-----------|--------|
| Row missing | 404 `Advisor call #N not found` |

- **Side effects:** None.
- **Security:** Needs the install secret to read.
- **Example:** `memcurl $WORKER/api/advisor-call/3`.
- **Related:** 6.19.

## 7. Memory, import and work state

### 7.1 POST /api/memory/save

- **Name:** `POST /api/memory/save`
- **Synopsis:** Stores one note as an observation.
- **Syntax:** `POST /api/memory/save`
- **Parameters:**

| Name | Type | Required | Default | Constraints |
|------|------|----------|---------|-------------|
| text | string | Yes | None | Trimmed, minimum 1 character |
| title | string | No | None | None |
| project | string | No | From `cwd` | None |
| metadata | object | No | None | `metadata.sourceFingerprint` sets the replay key. |
| cwd | string | No | None | None |
| branch | string | No | From `cwd` | At most 255 characters. The git branch recorded on the note. |
| upsert | boolean | No | `false` | With `metadata.sourceFingerprint`: rewrite the note that already carries it, in place (same id, pins kept), instead of returning it as a duplicate. A note from another device is left as it is and returned with `duplicate` and `foreign`. |

The schema is strict. An unknown field causes a validation error.

- **Behavior:**
  1. The worker resolves the project and checks the exclusion list.
  2. The worker returns the existing observation when the `sourceFingerprint` matches.
  3. The worker stores the observation with type `discovery` and subtitle `Manual memory`.
  4. The worker syncs the observation to Chroma.
- **Output:** `{"success","id","title","project","message","duplicate"?,"updated"?,"foreign"?}`, or `{"success":false,"skipped":true,"reason":"project_excluded"}`.
- **Errors:**

| Condition | Result |
|-----------|--------|
| Body invalid | 400 `ValidationError` |
| Secret missing | 401 |

- **Side effects:** An observation row and a Chroma entry. SSE event `new_observation`.
- **Security:** Write secret required.
- **Example:** `memcurl -X POST -H "Content-Type: application/json" -d '{"text":"Use port 38700.","project":"demo"}' $WORKER/api/memory/save`.
- **Related:** 7.2.

### 7.2 POST /api/memory/ingest

- **Name:** `POST /api/memory/ingest`
- **Synopsis:** Imports memory files from the Claude Code projects folder.
- **Syntax:** `POST /api/memory/ingest`
- **Parameters:**

| Name | Type | Required | Default | Constraints |
|------|------|----------|---------|-------------|
| source | string | Conditional | None | Required unless `all` is true. MUST be inside `<CLAUDE_CONFIG_DIR or $HOME/.claude>/projects`. |
| all | boolean | No | false | None |
| requireCwd | boolean | No | None | None |

- **Behavior:**
  1. The worker checks that `source` is inside the projects folder.
  2. The worker reads each memory file of at most 65536 bytes.
  3. The worker stores each file as an observation and counts duplicates.
- **Output:** `{"source","all","dirs","found","stored","deduped","skipped","failed","cwdUnresolvedDirs","files":[{"project","file","status","observationId"?,"reason"?}]}`.
- **Errors:**

| Condition | Result |
|-----------|--------|
| No `source` and `all` not true | 400 `source is required (or pass all=true)` |
| Source outside the projects folder | 400 with the source error message |
| Secret missing | 401 |

- **Side effects:** Observation rows. The worker reads files outside the data folder.
- **Security:** Write secret required.
- **Example:** `memcurl -X POST -H "Content-Type: application/json" -d '{"all":true}' $WORKER/api/memory/ingest`.
- **Related:** 7.1.

### 7.3 POST /api/import

- **Name:** `POST /api/import`
- **Synopsis:** Imports sessions, summaries, observations and prompts from JSON.
- **Syntax:** `POST /api/import`
- **Parameters:**

| Name | Type | Required | Default | Constraints |
|------|------|----------|---------|-------------|
| sessions | array | No | None | Extra fields allowed |
| summaries | array | No | None | Extra fields allowed |
| observations | array | No | None | Extra fields allowed |
| prompts | array | No | None | Extra fields allowed |

The body limit is 5 MB.

- **Behavior:**
  1. The worker validates each row and rejects bad rows.
  2. The worker skips rows that already exist.
  3. The worker rebuilds the observations FTS5 index.
  4. The worker syncs new rows to Chroma in batches of 8.
- **Output:** `{"success":true,"stats":{"sessionsImported","sessionsSkipped","summariesImported","summariesSkipped","observationsImported","observationsSkipped","promptsImported","promptsSkipped","sessionsRejected","summariesRejected","observationsRejected","promptsRejected"},"rejected"}`.
- **Errors:**

| Condition | Result |
|-----------|--------|
| Body over 5 MB | 413 |
| Secret missing | 401 |

- **Side effects:** Rows in SQLite and entries in Chroma.
- **Security:** Write secret required.
- **Example:** `memcurl -X POST -H "Content-Type: application/json" -d '{"observations":[]}' $WORKER/api/import`.
- **Related:** 7.4, 7.5.

### 7.4 GET /api/export

- **Name:** `GET /api/export`
- **Synopsis:** Streams stored data as NDJSON.
- **Syntax:** `GET /api/export?project=<name>`
- **Parameters:**

| Name | Type | Required | Default | Constraints |
|------|------|----------|---------|-------------|
| project | string | No | All projects | None |

- **Behavior:**
  1. The worker writes a header line first.
  2. The worker streams the rows.
- **Output:** Content type `application/x-ndjson; charset=utf-8`. The header `Content-Disposition` names the file `memindex-export-<scope>-<YYYY-MM-DD>.memindex.jsonl`. The header `X-MemIndex-Export-Counts` holds the counts. The first line is `{"format":"memindex-export","version":1,"exported_at","project","counts"}`.
- **Errors:**

| Condition | Result |
|-----------|--------|
| Export source error | 422 `{"error"}` |

- **Side effects:** None.
- **Security:** Needs the install secret to read. The export holds all stored text for the scope.
- **Example:** `memcurl -o all.memindex.jsonl "$WORKER/api/export?project=demo"`.
- **Related:** 7.3.

### 7.5 POST /api/memory/import-existing

- **Name:** `POST /api/memory/import-existing`
- **Synopsis:** Imports data from a MemIndex export file or a SQLite memory database file.
- **Syntax:** `POST /api/memory/import-existing`
- **Parameters:**

| Name | Type | Required | Default | Constraints |
|------|------|----------|---------|-------------|
| from | string | Yes | None | Path of an export file or a SQLite database file. A folder is refused. |
| dryRun | boolean | No | false | None |

- **Behavior:**
  1. The worker finds the source and reads its kind and version.
  2. Unless `dryRun`, the worker takes a backup with `VACUUM INTO` at `<data folder>/backups/memindex-before-import-<timestamp>.db`.
  3. The worker imports sessions, prompts, observations and summaries. It adds stub sessions where needed.
  4. The worker retries the Chroma backfill up to 10 times, 60 seconds apart.
- **Output:** `{"source","sourceKind":"database"|"export-file","sourceVersion","dryRun","sessions","prompts","observations","summaries","stubSessionsAdded","rejectedExamples","backupPath"}`. Each of the four counts is `{"found","imported","alreadyPresent","rejected"}`.
- **Errors:**

| Condition | Result |
|-----------|--------|
| Source unusable | 422 |
| Foreign loopback origin | 403 |
| Client not loopback | 403 (section 3.4) |
| Secret missing | 401 |

- **Side effects:** A backup file, database writes and Chroma writes.
- **Security:** Loopback only. Write secret required.
- **Example:** `memcurl -X POST -H "Content-Type: application/json" -d '{"from":"/path/to/memory.db","dryRun":true}' $WORKER/api/memory/import-existing`.
- **Related:** 7.3.

### 7.6 POST /api/work-state/entries

- **Name:** `POST /api/work-state/entries`
- **Synopsis:** Adds an entry to a work state list.
- **Syntax:** `POST /api/work-state/entries`
- **Parameters:**

| Name | Type | Required | Default | Constraints |
|------|------|----------|---------|-------------|
| cwd | string | Yes | None | An absolute path to a folder that exists on this computer. A network share (`\\host\share`, `//host/share`) or device path (`\\?\`, `\\.\`) gets 400. |
| list | string | Yes | None | 1 to 200 characters |
| fields | object | Yes | None | Not empty. Values are string, finite number, boolean or null. At most 2000 JSON characters. |

- **Behavior:**
  1. The worker resolves the project from `cwd` and checks the exclusion list.
  2. The worker stores the entry.
  3. The worker folds the list: the latest value per key wins, `null` clears a key, and status `done` or `dropped` closes an item.
- **Output:** Plain text. Either `Not saved: this project is excluded…`, or `Saved to "<list>" in <project>. Still open in it:…`, or a line that ends `Nothing in it is open now.`.
- **Errors:**

| Condition | Result |
|-----------|--------|
| Body invalid | 400 `ValidationError` |
| Secret missing | 401 |

- **Side effects:** A row in the work state table.
- **Security:** Write secret required.
- **Example:** `memcurl -X POST -H "Content-Type: application/json" -d '{"cwd":"/work/demo","list":"todo","fields":{"task":"fix","status":"doing"}}' $WORKER/api/work-state/entries`.
- **Related:** 7.7.

### 7.7 GET /api/work-state

- **Name:** `GET /api/work-state`
- **Synopsis:** Returns the open work state of a project.
- **Syntax:** `GET /api/work-state?cwd=<path>&list=<name>&includeClosed=true`
- **Parameters:**

| Name | Type | Required | Default | Constraints |
|------|------|----------|---------|-------------|
| cwd | string | Yes | None | An absolute path to a folder that exists on this computer. A network share, device path, relative or missing path gets 400 before the worker runs git or reads the disk. |
| list | string | No | All lists | None |
| includeClosed | string | No | Not set | The value `true` includes closed items. |

- **Behavior:**
  1. The worker folds the entries as in 7.6.
  2. The worker cuts the text at 3000 characters per section.
- **Output:** Plain text.
- **Errors:**

| Condition | Result |
|-----------|--------|
| `cwd` missing | 400 `cwd is required` |

- **Side effects:** None.
- **Security:** Needs the install secret to read.
- **Example:** `memcurl "$WORKER/api/work-state?cwd=/work/demo"`.
- **Related:** 7.6.

## 8. Search, timeline and context

Search uses Chroma semantic search with an FTS5 fallback. A semantic search without date bounds uses a window of 90 days. `MEMINDEX_SEARCH_RECENCY_DAYS` sets it. The value 0 turns the window off.

Shared search parameters:

| Name | Type | Constraints |
|------|------|-------------|
| query | string | Search text |
| type | string | `observations`, `sessions` or `prompts`, or a comma list. Any other value becomes `obs_type`. |
| obs_type | string | Observation type |
| concepts or concept | string | None |
| files or filePath | string | None |
| project, projects | string | Project names |
| platformSource | string | Section 3.8 |
| dateStart, date_start, date_from | string or number | Section 3.8 |
| dateEnd, date_end, date_to | string or number | Section 3.8 |
| limit | integer | Default 20 |
| offset | integer | Default 0 |
| orderBy | string | `relevance`, `date_desc` or `date_asc` |
| format | string | `json` returns structured data |
| isFolder | boolean | None |

Search, timeline and observation-search routes reject an unparseable date with HTTP 400 `INVALID_DATE`. Digit-only date values are epoch milliseconds. A supplied `limit` must be a positive safe integer, and `offset` a non-negative safe integer; invalid paging returns HTTP 400 `INVALID_PAGINATION`. Empty paging values use defaults. Validation happens before search strategies run.

### 8.1 GET /api/search

- **Name:** `GET /api/search`
- **Synopsis:** Searches observations, sessions and prompts.
- **Syntax:** `GET /api/search?query=<text>&format=json`
- **Parameters:** The shared search parameters. `query` or at least one filter is required.
- **Behavior:**
  1. The worker validates the request.
  2. The worker runs semantic search, then FTS5 on failure.
  3. The worker returns structured data for `format=json`, else formatted text.
- **Output:** With `format=json`, `{"observations","sessions","prompts","totalResults","query"}`. Otherwise `{"content":[{"type":"text","text"}]}`.
- **Errors:**

| Condition | Result |
|-----------|--------|
| No query and no filter | 400 `INVALID_SEARCH_REQUEST` `Either query or filters required for search` |
| Bad `projects` | 400 `INVALID_PROJECTS` |

- **Side effects:** None.
- **Security:** Needs the install secret to read.
- **Example:** `memcurl "$WORKER/api/search?query=auth&format=json"`.
- **Related:** 8.2, 8.4.

### 8.2 POST /api/mem-search

- **Name:** `POST /api/mem-search`
- **Synopsis:** Runs the guided three-step search: index, context, details.
- **Syntax:** `POST /api/mem-search`
- **Parameters:**

| Name | Type | Required | Default | Constraints |
|------|------|----------|---------|-------------|
| mode | string | No | `guided` | `guided` or `auto` |
| query | string | Yes | None | 1 to 500 characters, at most 1024 bytes |
| project | string | No | None | At most 256 bytes |
| projects | array | No | None | None |
| searchScope | string | No | None | None |
| limit | integer | No | 20 | 1 to 20 |
| maxDetails | integer | No | 3 | 1 to 5 |
| depthBefore | integer | No | 2 | 0 to 3 |
| depthAfter | integer | No | 2 | 0 to 3 |
| continuation | string | No | None | `ms_` plus 24 characters. Valid for 15 minutes. |
| selectedIds | array | No | None | None |

- **Behavior:**
  1. Step 1 returns an index of matches and a continuation token.
  2. Step 2 returns timeline context around chosen matches.
  3. Step 3 returns the details of up to `maxDetails` observations.
  4. The response budget is 64 KiB. Each detail is at most 8 KiB.
- **Output:** Always HTTP 200 `{"content":[{"type":"text","text"}]}`. Contract errors add `"isError":true`.
- **Errors:**

| Condition | Result |
|-----------|--------|
| Contract error | 200 with `isError:true` |
| Secret missing | 401 |

- **Side effects:** The worker stores the continuation in memory for 15 minutes.
- **Security:** Write secret required, although the route only reads.
- **Example:** `memcurl -X POST -H "Content-Type: application/json" -d '{"query":"auth bug","mode":"auto"}' $WORKER/api/mem-search`.
- **Related:** 8.1, 8.3.

### 8.3 GET /api/timeline

- **Name:** `GET /api/timeline`
- **Synopsis:** Returns observations around an anchor.
- **Syntax:** `GET /api/timeline?anchor=<id>&depth_before=<n>&depth_after=<n>`
- **Parameters:**

| Name | Type | Required | Default | Constraints |
|------|------|----------|---------|-------------|
| anchor | string | Conditional | None | An observation ID, `S<n>` for a session, or an ISO time. Use `anchor` or `query`, not both. |
| query | string | Conditional | None | Finds the anchor by search |
| depth_before | integer | No | 10 | Non-negative safe integer |
| depth_after | integer | No | 10 | Non-negative safe integer |
| project, projects | string | No | None | None |
| platformSource | string | No | None | Section 3.8 |

- **Behavior:**
  1. The worker resolves the anchor.
  2. The worker returns the items before and after it.
- **Output:** `{"content":[{"type":"text","text"}]}`.
- **Errors:**

| Condition | Result |
|-----------|--------|
| Invalid date or paging | HTTP 400 `INVALID_DATE` or `INVALID_PAGINATION` |
| Other timeline errors | HTTP 200 `{"content":[…],"isError":true}` |

- **Side effects:** None.
- **Security:** Needs the install secret to read.
- **Example:** `memcurl "$WORKER/api/timeline?anchor=42&depth_before=3&depth_after=3"`.
- **Related:** 8.11.

### 8.4 GET /api/search/observations

- **Name:** `GET /api/search/observations`
- **Synopsis:** Searches observations only.
- **Syntax:** `GET /api/search/observations?query=<text>`
- **Parameters:** The shared search parameters.
- **Behavior:**
  1. The worker runs the search over observations.
- **Output:** Text content `{"content":[{"type":"text","text"}]}`.
- **Errors:**

| Condition | Result |
|-----------|--------|
| Request invalid | 400 |

- **Side effects:** None.
- **Security:** Needs the install secret to read.
- **Example:** `memcurl "$WORKER/api/search/observations?query=cache"`.
- **Related:** 8.1.

### 8.5 GET /api/search/by-file

- **Name:** `GET /api/search/by-file`
- **Synopsis:** Finds observations by file path.
- **Syntax:** `GET /api/search/by-file?filePath=<file>`
- **Parameters:** `filePath` or `files`, plus the shared search parameters.
- **Behavior:**
  1. The worker matches files read and files modified.
- **Output:** Text content `{"content":[{"type":"text","text"}]}`.
- **Errors:**

| Condition | Result |
|-----------|--------|
| Request invalid | 400 |

- **Side effects:** None.
- **Security:** Needs the install secret to read.
- **Example:** `memcurl "$WORKER/api/search/by-file?filePath=src/a.ts"`.
- **Related:** 6.5.

### 8.6 GET /api/context/recent

- **Name:** `GET /api/context/recent`
- **Synopsis:** Returns the most recent sessions of a project.
- **Syntax:** `GET /api/context/recent?project=<name>&limit=<n>`
- **Parameters:**

| Name | Type | Required | Default | Constraints |
|------|------|----------|---------|-------------|
| project | string | No | The project of the worker's working folder | None |
| limit | integer | No | 3 | None |

- **Behavior:**
  1. The worker reads the latest sessions of the project.
- **Output:** Text content `{"content":[{"type":"text","text"}]}`.
- **Errors:**

| Condition | Result |
|-----------|--------|
| Worker not initialized | 503 |

- **Side effects:** None.
- **Security:** Needs the install secret to read.
- **Example:** `memcurl "$WORKER/api/context/recent?project=demo"`.
- **Related:** 8.8.

### 8.7 GET /api/context/preview

- **Name:** `GET /api/context/preview`
- **Synopsis:** Renders the session start context of a project.
- **Syntax:** `GET /api/context/preview?project=<name>`
- **Parameters:**

| Name | Type | Required | Default | Constraints |
|------|------|----------|---------|-------------|
| project | string | Yes | None | None |

- **Behavior:**
  1. The worker renders the context as a session start would.
- **Output:** `text/plain`.
- **Errors:**

| Condition | Result |
|-----------|--------|
| `project` missing | 400 `Project parameter is required` |

- **Side effects:** None.
- **Security:** Needs the install secret to read.
- **Example:** `memcurl "$WORKER/api/context/preview?project=demo"`.
- **Related:** 8.8.

### 8.8 GET /api/context/inject

- **Name:** `GET /api/context/inject`
- **Synopsis:** Returns the context text that a hook injects at session start.
- **Syntax:** `GET /api/context/inject?projects=<a,b>&cwd=<path>`
- **Parameters:**

| Name | Type | Required | Default | Constraints |
|------|------|----------|---------|-------------|
| projects or project | string | Yes | None | Comma-separated list |
| cwd | string | No | None | An excluded folder gives an empty body |
| sessionId | string | No | None | Used only when `MEMINDEX_CONTEXT_SHOW_LAST_MESSAGE` is `true` |
| colors | string | No | Off | `true` turns colors on |
| full | string | No | Off | `true` returns the full render |
| platformSource | string | No | None | Section 3.8 |

- **Behavior:**
  1. The worker resolves the projects and checks the exclusion list.
  2. The worker prepends work state unless `MEMINDEX_WORK_STATE_ENABLED` is `false`.
  3. The worker adds notes saved under the project `global`, whatever folder the session starts in. They take at most a quarter of the `MEMINDEX_CONTEXT_OBSERVATIONS` slots (at least one when there are two or more), newest first, and the current project keeps the rest. Global notes ignore the platform source filter, so every agent sees them.
  4. The worker shows a welcome hint when `MEMINDEX_WELCOME_HINT_ENABLED` is `true` (default) and the project has no observations.
  5. The worker records the render in the context cache, unless `full` is set. The cached file carries a fingerprint of the context settings and of the stored notes it was rendered from; the hook ignores a file whose fingerprint no longer matches.
- **Output:** `text/plain`.
- **Errors:**

| Condition | Result |
|-----------|--------|
| No project | 400 `Project(s) parameter is required` or `At least one project is required` |
| Before initialization | 200 `{"content":[{"type":"text","text":""}]}` |

- **Side effects:** An entry in the context cache.
- **Security:** Needs the install secret to read.
- **Example:** `memcurl "$WORKER/api/context/inject?projects=demo&cwd=/work/demo"`.
- **Related:** 8.6, 8.7.

### 8.9 POST /api/context/semantic

- **Name:** `POST /api/context/semantic`
- **Synopsis:** Returns observations that match a prompt by meaning.
- **Syntax:** `POST /api/context/semantic`
- **Parameters:**

| Name | Type | Required | Default | Constraints |
|------|------|----------|---------|-------------|
| q | string | Yes | None | At least 20 characters. A shorter value returns `{"context":"","count":0}`. |
| project, projects | string | No | None | None |
| limit | integer | No | 5 | 1 to 20 |
| format | string | No | None | `index` gives one line per match |
| platformSource | string | No | None | Section 3.8 |
| cwd | string | No | None | None |

- **Behavior:**
  1. The worker runs a semantic search for `q`.
  2. The worker formats the matches.
- **Output:** `{"context","count"}`.
- **Errors:**

| Condition | Result |
|-----------|--------|
| Secret missing | 401 |

- **Side effects:** None.
- **Security:** Write secret required, although the route only reads.
- **Example:** `memcurl -X POST -H "Content-Type: application/json" -d '{"q":"how did we fix the login redirect loop","project":"demo"}' $WORKER/api/context/semantic`.
- **Related:** 8.8.

### 8.10 GET /api/onboarding/explainer

- **Name:** `GET /api/onboarding/explainer`
- **Synopsis:** Returns the onboarding text as Markdown.
- **Syntax:** `GET /api/onboarding/explainer`
- **Parameters:** None.
- **Behavior:**
  1. The worker reads the explainer file.
- **Output:** `text/markdown`.
- **Errors:**

| Condition | Result |
|-----------|--------|
| File missing | 404 `{"error":"Onboarding explainer not available"}` |

- **Side effects:** None.
- **Security:** Needs the install secret to read.
- **Example:** `memcurl $WORKER/api/onboarding/explainer`.
- **Related:** 8.8.

### 8.11 GET /api/timeline/by-query

- **Name:** `GET /api/timeline/by-query`
- **Synopsis:** Finds an anchor by search, then returns its timeline.
- **Syntax:** `GET /api/timeline/by-query?query=<text>&mode=<mode>`
- **Parameters:**

| Name | Type | Required | Default | Constraints |
|------|------|----------|---------|-------------|
| query | string | Yes | None | None |
| mode | string | No | `auto` | `auto` calls the timeline route. `interactive` lists the top matches. |
| limit | integer | No | 5 | Used by `interactive` |
| project | string | No | None | None |
| platformSource | string | No | None | Section 3.8 |

- **Behavior:**
  1. The worker searches for `query`.
  2. In `auto` mode, the worker builds the timeline of the best match.
  3. In `interactive` mode, the worker lists the top `limit` matches.
- **Output:** Text content `{"content":[{"type":"text","text"}]}`.
- **Errors:**

| Condition | Result |
|-----------|--------|
| Request invalid | 400 |

- **Side effects:** None.
- **Security:** Needs the install secret to read.
- **Example:** `memcurl "$WORKER/api/timeline/by-query?query=login&mode=interactive"`.
- **Related:** 8.3.

## 9. Corpus

A corpus file is stored at `<data folder>/corpora/<name>.corpus.json`. The corpus routes register after the search manager starts.

A long operation (prime, reprime, rebuild, query) answers as server-sent events when the request has the header `Accept: text/event-stream`. The worker sends `: ping` every 10000 milliseconds, then one `result` event or one `error` event. The `error` event carries `status`. The worker aborts the work when the client disconnects.

A missing corpus returns 404 `{"error":"Corpus \"x\" not found","fix","available":[names]}`.

### 9.1 POST /api/corpus

- **Name:** `POST /api/corpus`
- **Synopsis:** Builds a corpus from filtered observations.
- **Syntax:** `POST /api/corpus`
- **Parameters:**

| Name | Type | Required | Default | Constraints |
|------|------|----------|---------|-------------|
| name | string | Yes | None | Matches `/^[a-zA-Z0-9._-]+$/` |
| description | string | No | None | None |
| project | string | No | None | None |
| types | array | No | None | `decision`, `bugfix`, `feature`, `refactor`, `discovery`, `change`, `security_alert`, `security_note`, `sensitive` |
| concepts | array | No | None | None |
| files | array | No | None | None |
| query | string | No | None | None |
| date_start or dateStart | string or number | No | None | None |
| date_end or dateEnd | string or number | No | None | None |
| limit | integer | No | None | Positive |

- **Behavior:**
  1. The worker validates the name and the filter.
  2. The worker selects the observations.
  3. The worker writes the corpus file.
- **Output:** The corpus metadata without observations: `{"version","name","description","created_at","updated_at","filter","stats":{"observation_count","token_estimate","date_range","type_breakdown"},"system_prompt","session_id"}`.
- **Errors:**

| Condition | Result |
|-----------|--------|
| Body invalid | 400 |
| Secret missing | 401 |

- **Side effects:** A corpus file.
- **Security:** Write secret required.
- **Example:** `memcurl -X POST -H "Content-Type: application/json" -d '{"name":"auth","query":"login"}' $WORKER/api/corpus`.
- **Related:** 9.5, 9.6.

### 9.2 GET /api/corpus

- **Name:** `GET /api/corpus`
- **Synopsis:** Lists all corpora.
- **Syntax:** `GET /api/corpus`
- **Parameters:** None.
- **Behavior:**
  1. The worker reads the corpus files.
- **Output:** `{"content":[{"type":"text","text":"<JSON list>"}]}`. Each list item has `name`, `description`, `stats` and `session_id`.
- **Errors:**

| Condition | Result |
|-----------|--------|
| None | None. |

- **Side effects:** None.
- **Security:** Needs the install secret to read.
- **Example:** `memcurl $WORKER/api/corpus`.
- **Related:** 9.3.

### 9.3 GET /api/corpus/:name

- **Name:** `GET /api/corpus/:name`
- **Synopsis:** Returns the metadata of one corpus.
- **Syntax:** `GET /api/corpus/<name>`
- **Parameters:**

| Name | Type | Required | Default | Constraints |
|------|------|----------|---------|-------------|
| name | string (path) | Yes | None | Existing corpus |

- **Behavior:**
  1. The worker reads the corpus file.
- **Output:** The metadata object in 9.1.
- **Errors:**

| Condition | Result |
|-----------|--------|
| Corpus missing | 404 (section 9 introduction) |

- **Side effects:** None.
- **Security:** Needs the install secret to read.
- **Example:** `memcurl $WORKER/api/corpus/auth`.
- **Related:** 9.1, 9.4.

### 9.4 DELETE /api/corpus/:name

- **Name:** `DELETE /api/corpus/:name`
- **Synopsis:** Deletes a corpus.
- **Syntax:** `DELETE /api/corpus/<name>`
- **Parameters:**

| Name | Type | Required | Default | Constraints |
|------|------|----------|---------|-------------|
| name | string (path) | Yes | None | Existing corpus |

- **Behavior:**
  1. The worker removes the corpus file.
- **Output:** `{"success":true}`.
- **Errors:**

| Condition | Result |
|-----------|--------|
| Corpus missing | 404 |
| Secret missing | 401 |

- **Side effects:** The corpus file is removed.
- **Security:** Write secret required.
- **Example:** `memcurl -X DELETE $WORKER/api/corpus/auth`.
- **Related:** 9.1.

### 9.5 POST /api/corpus/:name/rebuild

- **Name:** `POST /api/corpus/:name/rebuild`
- **Synopsis:** Rebuilds a corpus from its stored filter.
- **Syntax:** `POST /api/corpus/<name>/rebuild`
- **Parameters:**

| Name | Type | Required | Default | Constraints |
|------|------|----------|---------|-------------|
| force | boolean (body) | No | false | `true` accepts a large shrink |

- **Behavior:**
  1. The worker runs the stored filter again.
  2. The worker compares the new count with the old count.
  3. The worker refuses when the corpus has 4 or more observations and the rebuild keeps half or fewer, unless `force` is true.
- **Output:** The corpus metadata (9.1).
- **Errors:**

| Condition | Result |
|-----------|--------|
| Rebuild would shrink the corpus too far | 409 `{"error","fix","filter","previous_count","rebuilt_count"}` |
| Corpus missing | 404 |
| Secret missing | 401 |

- **Side effects:** The corpus file changes.
- **Security:** Write secret required.
- **Example:** `memcurl -X POST -H "Content-Type: application/json" -d '{"force":true}' $WORKER/api/corpus/auth/rebuild`.
- **Related:** 9.6, 9.7.

### 9.6 POST /api/corpus/:name/prime

- **Name:** `POST /api/corpus/:name/prime`
- **Synopsis:** Loads a corpus into a new model session.
- **Syntax:** `POST /api/corpus/<name>/prime`
- **Parameters:**

| Name | Type | Required | Default | Constraints |
|------|------|----------|---------|-------------|
| name | string (path) | Yes | None | Existing corpus |

- **Behavior:**
  1. The worker starts a model session that holds the corpus.
  2. The worker stores the session ID in the corpus file.
- **Output:** `{"session_id","name"}`.
- **Errors:**

| Condition | Result |
|-----------|--------|
| Corpus missing | 404 |
| Secret missing | 401 |

- **Side effects:** A model call. The corpus file changes.
- **Security:** Write secret required. The route sends corpus text to the configured model provider.
- **Example:** `memcurl -X POST $WORKER/api/corpus/auth/prime`.
- **Related:** 9.7, 9.8.

### 9.7 POST /api/corpus/:name/reprime

- **Name:** `POST /api/corpus/:name/reprime`
- **Synopsis:** Discards the model session of a corpus and primes a new one.
- **Syntax:** `POST /api/corpus/<name>/reprime`
- **Parameters:**

| Name | Type | Required | Default | Constraints |
|------|------|----------|---------|-------------|
| name | string (path) | Yes | None | Existing corpus |

- **Behavior:**
  1. The worker drops the stored session.
  2. The worker primes a new session.
- **Output:** `{"session_id","name"}`.
- **Errors:**

| Condition | Result |
|-----------|--------|
| Corpus missing | 404 |
| Secret missing | 401 |

- **Side effects:** A model call. The corpus file changes.
- **Security:** Write secret required. The route sends corpus text to the configured model provider.
- **Example:** `memcurl -X POST $WORKER/api/corpus/auth/reprime`.
- **Related:** 9.6.

### 9.8 POST /api/corpus/:name/query

- **Name:** `POST /api/corpus/:name/query`
- **Synopsis:** Asks a question about a primed corpus.
- **Syntax:** `POST /api/corpus/<name>/query`
- **Parameters:**

| Name | Type | Required | Default | Constraints |
|------|------|----------|---------|-------------|
| question | string (body) | Yes | None | Trimmed, minimum 1 character |

- **Behavior:**
  1. The worker resumes the model session of the corpus.
  2. If the resume fails, the worker primes again and retries.
  3. The worker returns the answer.
- **Output:** `{"answer","session_id"}`.
- **Errors:**

| Condition | Result |
|-----------|--------|
| Corpus has no session | Error `has no session — call prime first` |
| Corpus missing | 404 |
| Question invalid | 400 `ValidationError` |
| Secret missing | 401 |

- **Side effects:** A model call.
- **Security:** Write secret required, although the route reads.
- **Example:** `memcurl -X POST -H "Content-Type: application/json" -d '{"question":"What changed in auth?"}' $WORKER/api/corpus/auth/query`.
- **Related:** 9.6.

## 10. Settings and integration

### 10.1 GET /api/settings

- **Name:** `GET /api/settings`
- **Synopsis:** Returns all settings with secrets masked.
- **Syntax:** `GET /api/settings`
- **Parameters:** None.
- **Behavior:**
  1. The worker creates `settings.json` with defaults if the file is missing.
  2. The worker masks secret values. All but the last 4 characters become `*`. A value of 4 characters or fewer becomes all `*`.
- **Output:** The settings object. The masked keys are `MEMINDEX_GEMINI_API_KEY`, `MEMINDEX_GEMINI_API_KEYS`, `MEMINDEX_OPENROUTER_API_KEY`, `MEMINDEX_OPENROUTER_API_KEYS`, `MEMINDEX_OPENAI_COMPAT_API_KEY`, `MEMINDEX_OPENAI_COMPAT_API_KEYS`, `MEMINDEX_CHROMA_API_KEY`, `MEMINDEX_CLOUD_SYNC_TOKEN`, `MEMINDEX_SERVER_API_KEY`, the second server API key setting, `MEMINDEX_TV_TOKEN` and `MEMINDEX_REDIS_URL`. `MEMINDEX_JIRA_API_TOKEN` is shown only as `[set]`. An array value is masked entry by entry. A value of another type becomes `****`. An empty value stays empty.
- **Errors:**

| Condition | Result |
|-----------|--------|
| Settings file corrupt | 500 |

- **Side effects:** The first call creates `settings.json`.
- **Security:** Needs the install secret to read. Secrets are masked in the response.
- **Example:** `memcurl $WORKER/api/settings`.
- **Related:** 10.2. The full key list is in [settings.md](settings.md).

### 10.2 POST /api/settings

- **Name:** `POST /api/settings`
- **Synopsis:** Updates settings in `settings.json`.
- **Syntax:** `POST /api/settings`
- **Parameters:** A JSON object. The worker writes only the keys in this table and ignores other keys.  All keys have the prefix `MEMINDEX_`.

| Key | Constraints |
|-----|-------------|
| MODEL, CODEX_MODEL, OPENROUTER_MODEL, OPENAI_COMPAT_MODEL, QUOTA_FALLBACK_MODEL | String |
| CONTEXT_OBSERVATIONS | Integer 1 to 200 |
| CONTEXT_FULL_COUNT | Integer 0 to 20 |
| CONTEXT_SESSION_COUNT | Integer 1 to 50 |
| CONTEXT_FULL_FIELD | `narrative` or `facts` |
| CONTEXT_OBSERVATION_TYPES, CONTEXT_OBSERVATION_CONCEPTS | String list |
| CONTEXT_SHOW_* flags, CONTEXT_SHOW_LAST_SUMMARY, CONTEXT_SHOW_LAST_MESSAGE | `true` or `false` |
| SESSION_START_INCLUDE_ALL_SOURCES, GEMINI_RATE_LIMITING_ENABLED, FILE_READ_GATE_ENABLED, ENDLESS_MODE_ENABLED, CONTEXT_MAIN_AGENT_ONLY, FOLDER_CLAUDEMD_ENABLED | `true` or `false` |
| WORKER_PORT | Integer 1024 to 65535 |
| WORKER_HOST | `127.0.0.1`, `0.0.0.0`, `::1`, `::` or `localhost` |
| PROVIDER | `claude`, `gemini`, `openrouter`, `codex` or `openai-compatible` |
| QUOTA_FALLBACK_PROVIDER | `claude`, `gemini`, `openrouter`, `openai-compatible` or `off` |
| CLAUDE_AUTH_METHOD | `subscription`, `api-key`, `gateway` or `cli` |
| CODEX_REASONING_EFFORT, OPENROUTER_REASONING_EFFORT | String |
| GEMINI_MODEL | `gemini-flash-latest`, `gemini-flash-lite-latest`, `gemini-3.5-flash`, `gemini-3.1-flash-lite` or `gemini-3-flash-preview` |
| GEMINI_API_KEY, GEMINI_API_KEYS, OPENROUTER_API_KEY, OPENROUTER_API_KEYS | Secret string |
| OPENROUTER_BASE_URL, OPENROUTER_SITE_URL, OPENAI_COMPAT_BASE_URL | HTTP or HTTPS URL |
| OPENROUTER_APP_NAME, OPENAI_COMPAT_PRESET | String |
| OBSERVER_CONTEXT_WINDOW, OBSERVER_MAX_OUTPUT_TOKENS | Integer |
| DATA_DIR, CLAUDE_CONFIG_DIR, OBSERVER_CLAUDE_CONFIG_DIR | Folder path |
| LOG_LEVEL | `DEBUG`, `INFO`, `WARN`, `ERROR` or `SILENT` |
| PYTHON_VERSION | Matches `^3\.\d{1,2}$` |

The keys `CLAUDE_CODE_PATH`, `MEMINDEX_CODEX_PATH` and `MEMINDEX_CHROMA_UVX_PATH` exist only in the file. The route does not write them.

- **Behavior:**
  1. The worker rejects a foreign loopback browser origin.
  2. The worker validates each known key.
  3. The worker writes the valid keys to `settings.json`.
  4. The worker clears the port cache.
- **Output:** `{"success":true,"message":"Settings updated successfully"}`.
- **Errors:**

| Condition | Result |
|-----------|--------|
| A value fails validation | 400 `{"success":false,"error"}` |
| Foreign loopback origin | 403 |
| Settings file corrupt | 500 |
| Secret missing | 401 |

- **Side effects:** Writes `settings.json`. Emits the context invalidation `settings`.
- **Security:** Write secret required.

**CAUTION:** A change to `WORKER_HOST` or `WORKER_PORT` applies after the next worker start.

- **Example:** `memcurl -X POST -H "Content-Type: application/json" -d '{"MEMINDEX_LOG_LEVEL":"DEBUG"}' $WORKER/api/settings`.
- **Related:** 10.1.

### 10.3 GET /api/settings/dependency-health

- **Name:** `GET /api/settings/dependency-health`
- **Synopsis:** Reports missing or failing dependencies.
- **Syntax:** `GET /api/settings/dependency-health`
- **Parameters:** None.
- **Behavior:**
  1. The worker reads the recorded dependency statuses.
- **Output:** `{"degraded","statuses":[{"dependency","kind","message","remediation"?,"recordedAtMs"}]}`. `dependency` is `claude_cli`, `codex_cli`, `observer_dir`, `uvx` or `chroma`. `kind` is `setup_required` or `vector_search_unavailable`.
- **Errors:**

| Condition | Result |
|-----------|--------|
| None | None. |

- **Side effects:** None.
- **Security:** Needs the install secret to read. Exempt from the initialization gate.
- **Example:** `memcurl $WORKER/api/settings/dependency-health`.
- **Related:** 4.2, 4.11.

### 10.4 GET /api/mcp/status

- **Name:** `GET /api/mcp/status`
- **Synopsis:** Reports whether the MCP server file is enabled.
- **Syntax:** `GET /api/mcp/status`
- **Parameters:** None.
- **Behavior:**
  1. The worker checks whether `plugin/.mcp.json` exists.
- **Output:** `{"enabled"}`.
- **Errors:**

| Condition | Result |
|-----------|--------|
| None | None. |

- **Side effects:** None.
- **Security:** Needs the install secret to read.
- **Example:** `memcurl $WORKER/api/mcp/status`.
- **Related:** 10.5.

### 10.5 POST /api/mcp/toggle

- **Name:** `POST /api/mcp/toggle`
- **Synopsis:** Enables or disables the MCP server file.
- **Syntax:** `POST /api/mcp/toggle`
- **Parameters:**

| Name | Type | Required | Default | Constraints |
|------|------|----------|---------|-------------|
| enabled | boolean | Yes | None | `true` or `false` |

- **Behavior:**
  1. The worker renames `plugin/.mcp.json` to `plugin/.mcp.json.disabled` to disable.
  2. The worker renames it back to enable.
- **Output:** `{"success":true,"enabled"}`.
- **Errors:**

| Condition | Result |
|-----------|--------|
| Body invalid | 400 |
| Secret missing | 401 |

- **Side effects:** A file rename in the plugin folder.
- **Security:** Write secret required.
- **Example:** `memcurl -X POST -H "Content-Type: application/json" -d '{"enabled":false}' $WORKER/api/mcp/toggle`.
- **Related:** 10.4.

## 11. Deduplication

The dedup routes work only when `MEMINDEX_DEDUP_ENABLED` is `true`. The default is `false`. The two `POST` routes return 409 `dedup_disabled` otherwise. All `POST` routes need the write secret.

### 11.1 GET /api/dedup/candidates

- **Name:** `GET /api/dedup/candidates`
- **Synopsis:** Lists candidate duplicate pairs.
- **Syntax:** `GET /api/dedup/candidates?project=<name>&status=<status>&limit=<n>`
- **Parameters:**

| Name | Type | Required | Default | Constraints |
|------|------|----------|---------|-------------|
| project | string | No | None | None |
| limit | integer | No | 100 | Maximum 500 |
| status | string | No | None | `pending`, `merged`, `distinct` or `dismissed` |

- **Behavior:**
  1. The worker reads the candidates, highest score first.
- **Output:** `{"candidates":[{"id","project","method","score","status","created_at_epoch","observation_id","observation_title","duplicate_of_id","duplicate_of_title"}]}`.
- **Errors:**

| Condition | Result |
|-----------|--------|
| `status` not in the list | 400 |

- **Side effects:** None.
- **Security:** Needs the install secret to read.
- **Example:** `memcurl "$WORKER/api/dedup/candidates?status=pending"`.
- **Related:** 11.2, 11.3.

### 11.2 POST /api/dedup/candidates/:id/resolve

- **Name:** `POST /api/dedup/candidates/:id/resolve`
- **Synopsis:** Marks a candidate as distinct or dismissed.
- **Syntax:** `POST /api/dedup/candidates/<id>/resolve`
- **Parameters:**

| Name | Type | Required | Default | Constraints |
|------|------|----------|---------|-------------|
| id | integer (path) | Yes | None | Existing candidate |
| status | string (body) | Yes | None | `distinct` or `dismissed` |

- **Behavior:**
  1. The worker checks that dedup is enabled.
  2. The worker sets the status.
- **Output:** `{"candidate":{"id","status"}}`.
- **Errors:**

| Condition | Result |
|-----------|--------|
| Dedup off | 409 `dedup_disabled` |
| Candidate missing | 404 `Dedup candidate not found` |
| Status invalid | 400 |
| Secret missing | 401 |

- **Side effects:** A status update in SQLite.
- **Security:** Write secret required.
- **Example:** `memcurl -X POST -H "Content-Type: application/json" -d '{"status":"distinct"}' $WORKER/api/dedup/candidates/4/resolve`.
- **Related:** 11.1.

### 11.3 POST /api/dedup/scan

- **Name:** `POST /api/dedup/scan`
- **Synopsis:** Scans projects for duplicate observations.
- **Syntax:** `POST /api/dedup/scan`
- **Parameters:** None.
- **Behavior:**
  1. The worker checks that dedup is enabled and no scan runs.
  2. The worker scans each project.
- **Output:** `{"scanned":[{"project","docs","candidates"}]}`.
- **Errors:**

| Condition | Result |
|-----------|--------|
| Dedup off | 409 `dedup_disabled` |
| A scan runs | 409 `scan_in_progress` |
| Secret missing | 401 |

- **Side effects:** Rows added to the candidate table.
- **Security:** Write secret required.
- **Example:** `memcurl -X POST $WORKER/api/dedup/scan`.
- **Related:** 11.1.

## 12. Viewer and streams

### 12.1 GET /

- **Name:** `GET /`
- **Synopsis:** Serves the viewer page.
- **Syntax:** `GET /`
- **Parameters:** None.
- **Behavior:**
  1. The worker sends `viewer.html`.
- **Output:** HTML.
- **Errors:**

| Condition | Result |
|-----------|--------|
| Page file missing | Error response |

- **Side effects:** None.
- **Security:** Needs the install secret to read.
- **Example:** Open `$WORKER/` in a browser.
- **Related:** 12.2, 12.4.

### 12.2 GET /tv

- **Name:** `GET /tv`
- **Synopsis:** Serves the observation TV page.
- **Syntax:** `GET /tv`
- **Parameters:** None.
- **Behavior:**
  1. The worker sends `tv.html`.
- **Output:** HTML.
- **Errors:**

| Condition | Result |
|-----------|--------|
| Remote client without token | 401 (section 3.5) |

- **Side effects:** None.
- **Security:** Needs the install secret to read. Remote clients need `MEMINDEX_TV_TOKEN`.
- **Example:** Open `$WORKER/tv`.
- **Related:** 12.4.

### 12.3 GET /restart

- **Name:** `GET /restart`
- **Synopsis:** Serves a page with a button that restarts the worker.
- **Syntax:** `GET /restart#worker-secret=<secret>`
- **Parameters:** None. The page reads the secret from the URL fragment.
- **Behavior:**
  1. The worker sends an inert HTML page.
  2. The button sends `POST /api/admin/restart` with the secret.
- **Output:** HTML with the headers `Content-Security-Policy: frame-ancestors 'none'`, `X-Frame-Options: DENY` and `Cache-Control: no-store`.
- **Errors:**

| Condition | Result |
|-----------|--------|
| None | None. |

- **Side effects:** None until the button is pressed.
- **Security:** No write secret for the page. The restart call needs it. The browser never sends the fragment to the worker.
- **Example:** Open `$WORKER/restart#worker-secret=$SECRET`.
- **Related:** 4.8.

### 12.4 GET /stream

- **Name:** `GET /stream`
- **Synopsis:** Streams live events as server-sent events.
- **Syntax:** `GET /stream`
- **Parameters:** None.
- **Behavior:**
  1. The worker opens an SSE stream and sends `connected` and `initial_load`.
  2. The worker sends each later event with a `timestamp`.
- **Output:** Events: `connected`, `initial_load` `{"projects","sources","projectsBySource"}`, `processing_status` `{"isProcessing","queueDepth"}`, `new_prompt`, `session_started`, `observation_queued`, `session_completed`, `new_observation`, `new_summary`, `item_deleted` `{"itemType","id"}`, `session_deleted` `{"platformSource","contentSessionId"}`.
- **Errors:**

| Condition | Result |
|-----------|--------|
| Database not ready | 503 `{"error":"Service initializing"}` |

- **Side effects:** The worker holds one connection per client. `GET /api/stats` counts them in `sseClients`.
- **Security:** Needs the install secret to read. Remote clients need `MEMINDEX_TV_TOKEN`.
- **Example:** `memcurl -N $WORKER/stream`.
- **Related:** 12.2, 4.12.

## 14. Pins and branch tags

Notes record the git branch they were written on. A pin keeps a note at the top of the session-start panel, either on one branch or for the whole project.

### 14.1 POST /api/pins

- **Name:** `POST /api/pins`
- **Synopsis:** Pins a note on a branch, or for the whole project.
- **Syntax:** `POST /api/pins`
- **Parameters:**

| Name | Type | Required | Default | Constraints |
|------|------|----------|---------|-------------|
| observationId | integer | Yes | None | The id of an existing note. |
| branch | string or null | No | null | At most 255 characters. Null or absent pins for the whole project. |
| why | string or null | No | None | One line. Line breaks become spaces. At most 200 characters after trimming. |
| cwd | string | No | None | Absolute folder of the session. The worker records which repository it belongs to; a pin without it is never promoted automatically. |

The schema is strict. An unknown field causes a validation error.

- **Behavior:**
  1. The worker finds the note and takes the project from it.
  2. The row is inserted with `INSERT ... ON CONFLICT DO NOTHING` semantics. If the note is already pinned in that scope, the worker updates the reason when one is given and reports `created: false`; two requests at once never produce an error.
  3. The worker tells the session-start cache that the project changed.
- **Output:** `{"success":true,"created":boolean,"pin":{"id","observationId","project","branch","why","createdAtEpoch"}}`.
- **Errors:**

| Condition | Result |
|-----------|--------|
| Body invalid | 400 `ValidationError` |
| Reason longer than 200 characters | 400 |
| No note with that id | 404 |
| Secret missing | 401 |

- **Side effects:** One row in `memory_pins`.
- **Security:** Write secret required.
- **Example:** `memcurl -X POST -H "Content-Type: application/json" -d '{"observationId":411,"branch":"feature/payment","why":"Rounding bugs in v1"}' $WORKER/api/pins`.
- **Related:** 14.2, 14.3.

### 14.2 DELETE /api/pins/:observationId

- **Name:** `DELETE /api/pins/:observationId`
- **Synopsis:** Removes the pins on a note.
- **Syntax:** `DELETE /api/pins/:observationId?branch=<name>` or `?projectWide=true` or `?all=true`
- **Parameters:**

| Name | Type | Required | Default | Constraints |
|------|------|----------|---------|-------------|
| observationId | integer | Yes | None | In the path. |
| branch | string | One of three | None | In the query. Removes only the pin scoped to that branch. A blank value is a 400. |
| projectWide | boolean | One of three | None | `true` removes only the project-wide pin. |
| all | boolean | One of three | None | `true` removes every pin on the note. |

- **Behavior:** The worker deletes the matching pins and tells the session-start cache.
- **Output:** `{"success":true,"removed":number}`.
- **Errors:**

| Condition | Result |
|-----------|--------|
| Id is not a whole number | 400 |
| No target, a blank branch, or more than one target | 400 |
| Secret missing | 401 |

- **Side effects:** Rows removed from `memory_pins`.
- **Security:** Write secret required.
- **Example:** `memcurl -X DELETE "$WORKER/api/pins/411?branch=feature/payment"`.
- **Related:** 14.1.

### 14.3 GET /api/pins

- **Name:** `GET /api/pins`
- **Synopsis:** Lists the pins that apply on a branch.
- **Syntax:** `GET /api/pins?project=<name>[&branch=<name>]`
- **Parameters:**

| Name | Type | Required | Default | Constraints |
|------|------|----------|---------|-------------|
| project | string | Yes | None | Or `projects`, a comma-separated list. |
| branch | string | No | None | Pins scoped to this branch come first, then the project-wide pins. |

- **Output:** `{"pins":[{"id","observationId","project","branch","why","createdAtEpoch","type","title","scope"}]}`. `scope` is `branch`, `project` or `orphaned` (the pin's branch no longer exists).
- **Errors:**

| Condition | Result |
|-----------|--------|
| No project | 400 |

- **Side effects:** None.
- **Security:** Needs the install secret to read.
- **Example:** `memcurl "$WORKER/api/pins?project=shop&branch=feature/payment"`.
- **Related:** 14.1.

### 14.4 POST /api/pins/unpromote

- **Name:** `POST /api/pins/unpromote`
- **Synopsis:** Puts pins that were promoted to the whole project back on their original branch.
- **Syntax:** `POST /api/pins/unpromote` with `{"projects":["shop"],"branch":"feature/payment"}`
- **Parameters:** `projects` (array of project names, required), `branch` (string, optional; without it every promoted pin of those projects). The schema is strict.
- **Output:** `{"success":true,"restored":number}`.
- **Errors:** Body invalid: 400. Secret missing: 401.
- **Side effects:** Pins get their branch back; the session-start cache is told.
- **Security:** Write secret required.
- **Related:** 14.1.

### 14.5 POST /api/branches/backfill

- **Name:** `POST /api/branches/backfill`
- **Synopsis:** Tags notes that predate branch tracking.
- **Syntax:** `POST /api/branches/backfill`
- **Parameters:** None.
- **Behavior:**
  1. For each checkout (project and folder) with untagged notes that is not yet done, the worker reads the git reflog of the folder.
  2. It gives each note the branch that was checked out at the time. A note older than the first checkout stays untagged.
  3. It marks the checkout done only when the reflog was read. A missing folder, an unmounted drive, no git program or a git error leaves it pending. Running it again changes nothing for finished checkouts.
  The worker runs this once in the background when it starts.
- **Output:** `{"success":true,"projects","tagged","left","pending"}`. `pending` counts checkouts that could not be read and will be retried.
- **Errors:** None specific.
- **Side effects:** Sets the `branch` column on untagged notes.
- **Security:** Write secret required.
- **Example:** `memcurl -X POST $WORKER/api/branches/backfill`.
- **Related:** 14.1.

## 13. Source

This document was written from these repository paths.

- Section 3: `src/services/worker/http/worker-access-auth.ts`, `src/services/worker/http/middleware.ts`, `src/services/worker/http/BaseRouteHandler.ts`, `src/services/worker/http/middleware/validateBody.ts`, `src/services/server/Server.ts`, `src/services/server/ErrorHandler.ts`, `src/services/server/init-phase.ts`, `src/shared/worker-auth.ts`, `src/shared/platform-source.ts`, `src/shared/date-bounds.ts`, `src/shared/paths.ts`, `src/services/worker-service.ts`.
- Section 4: `src/services/server/Server.ts`, `src/services/worker/http/routes/ChromaRoutes.ts`, `src/services/worker/http/routes/LogsRoutes.ts`, `src/services/worker/http/routes/DataRoutes.ts`, `src/services/worker/http/routes/SessionRoutes.ts`, `src/shared/dependency-health.ts`.
- Section 5: `src/services/worker/http/routes/SessionRoutes.ts`, `src/services/worker/http/routes/HookSpoolRoutes.ts`, `src/services/worker/http/routes/AdvisorRoutes.ts`, `src/services/worker/http/routes/BottleRoutes.ts`, `src/services/worker/http/shared.ts`, `src/shared/hook-spool.ts`, `src/shared/bottle-files.ts`, `src/services/endless/BottleService.ts`.
- Section 6: `src/services/worker/http/routes/DataRoutes.ts`, `src/services/worker/http/routes/AdvisorRoutes.ts`, `src/services/worker/PaginationHelper.ts`, `src/services/sqlite/SessionStore.ts`, `src/services/sqlite/tool-uses.ts`, `src/services/infrastructure/ProjectMerge.ts`.
- Section 7: `src/services/worker/http/routes/MemoryRoutes.ts`, `src/services/worker/http/routes/MemoryIngestRoutes.ts`, `src/services/worker/http/routes/DataRoutes.ts`, `src/services/worker/http/routes/WorkStateRoutes.ts`, `src/services/import/`, `src/services/memory/`, `src/services/sqlite/work-state.ts`.
- Section 8: `src/services/worker/http/routes/SearchRoutes.ts`, `src/services/worker/SearchManager.ts`, `src/services/worker/ProgressiveMemorySearch.ts`, `src/services/worker/search/`, `src/shared/progressive-search.ts`.
- Section 9: `src/services/worker/http/routes/CorpusRoutes.ts`, `src/services/worker/knowledge/`.
- Section 10: `src/services/worker/http/routes/SettingsRoutes.ts`, `src/shared/SettingsDefaultsManager.ts`.
- Section 11: `src/services/worker/http/routes/DedupRoutes.ts`, `src/services/sqlite/dedup-store.ts`.
- Section 12: `src/services/worker/http/routes/ViewerRoutes.ts`, `src/services/worker/SSEBroadcaster.ts`.
- Section 14: `src/services/worker/http/routes/PinRoutes.ts`, `src/services/sqlite/branch-memory.ts`.
