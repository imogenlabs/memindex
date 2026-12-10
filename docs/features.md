# MemIndex Features: Viewer, Data Transfer, Lifecycle, Telemetry, Diagnostics, SDK, Data Folder

| Field | Value |
|---|---|
| Document | features.md |
| Audience | Operator, Developer, Administrator |
| Topic type | Concept (sections 3 to 9), Procedure (section 10) |
| Applies to | MemIndex built from the source commit given below |
| Verified against | `5ba69b03` |
| Status | Current |

## 1. Purpose and scope

This document describes the parts of MemIndex that a person uses or operates and that other files do not cover. It covers the web viewer, export, import, transcript replay and watch, the worker lifecycle, telemetry, diagnostics, the internal observer modules, the data folder, and the Docker files. Command syntax is in [cli.md](cli.md). Setting defaults are in [settings.md](settings.md). Worker routes are in [worker-api.md](worker-api.md).

## 2. Terms used in this document

| Term | Meaning |
|---|---|
| observation | One stored note about work done in a session. |
| session | One run of a coding agent, identified by a content session id. |
| summary | One note that describes a whole session. |
| prompt | One message that the user sent to the coding agent. |
| project | The name that groups sessions and observations. |
| platform source | The name of the tool that produced a session, for example `claude`. |
| worker | The local background process that serves the viewer and stores data. |
| supervisor | The part of the worker that tracks child processes and stops them. |
| standby | A new worker that starts beside an older worker before it takes the port. |
| hook spool | The folder where hooks write events before the worker reads them. |
| observer | The model session that writes observations from captured events. |
| data folder | The folder that holds all MemIndex files. The default is `~/.memindex`. |
| export file | A JSON Lines file that `export` writes and `import` reads. |
| server runtime | The mode in which hooks and commands talk to a MemIndex server (MemIndex hosting) instead of the local worker. |
| Server-Sent Events (SSE) | A one-way HTTP stream from the worker to a browser. |
| Vector store | The built-in store (`vectors.db`) that gives semantic search. Chroma is used only for your own Chroma server or another embedding function. |

## 3. Web viewer

### 3.1 Serving and access

The worker serves the viewer at `/` from `ui/viewer.html`. The worker also serves `GET /health`, `GET /stream`, `GET /tv` and `GET /restart`.

The viewer is a single-page application. It uses hash routes. `#/sessions` shows the session list. `#/sessions/<platform>/<id>` shows one session.

Write actions need the worker secret. The viewer sends it in the header `X-Memindex-Secret`. The worker stores the secret in `<data folder>/worker-secret` with mode 0600. The secret is 64 hexadecimal characters. A browser takes the secret from the URL fragment `#worker-secret=<value>` and keeps it in `sessionStorage`.

### 3.2 Remote read-only guard

If `MEMINDEX_WORKER_HOST` is not a loopback address, the worker allows only these requests:

| Rule | Value |
|---|---|
| Methods | `GET` and `HEAD` |
| Paths | `/tv`, `/tv.html`, `/stream`, `/api/observations` |
| Credential | Query parameter `token`. It MUST equal `MEMINDEX_TV_TOKEN`. |

Any other path returns HTTP 404. A wrong method returns HTTP 403. A missing or wrong token returns HTTP 401. The worker logs at most 10 denial warnings for each IP address each minute. The worker logs a warning at start if it binds a non-loopback address and `MEMINDEX_TV_TOKEN` is empty.

### 3.3 Header

| Control | Behavior |
|---|---|
| Logo "MemIndex" | Gets the `processing` style while the worker processes events. |
| Queue bubble | Shows the queue depth. Shown only when the depth is greater than 0. |
| Docs link | Opens `https://memindex.ai`. |
| Project filter | Lists "All Projects" and each project from the `initial_load` event. |
| Export button | Downloads an export file. See section 3.9. |
| Theme toggle | Cycles system, light, dark. Stored in `localStorage` key `memindex-theme`. |
| Help button | Shows the welcome card again. |
| Settings gear | Opens the settings dialog. |

The viewer has two tabs: Timeline and Sessions.

### 3.4 Timeline tab

The Timeline shows observation cards, summary cards and prompt cards, newest first. It loads 50 items for each page. The next page loads when the end of the list becomes visible. The list shows "No items to display", "Loading more...", a Retry button after an error, and "No more items to load".

| Card | Content |
|---|---|
| Observation | Badges for type, platform source (default `claude`), project, and "merged → X" for merged projects. Title ("Untitled" if empty), subtitle, `#id • date`, and a delete button with a confirm step. |
| Observation toggles | `facts` shows facts, concepts, files read and files modified, with shortened paths. `narrative` shows the narrative. The two toggles exclude each other. |
| Summary | "Session Summary" badge, the request as title, and the sections Investigated, Learned, Completed, Next Steps and Notes. Empty sections are hidden. Footer "Session #id". Has a delete button. |
| Prompt | "Prompt" badge. The text is cut at 8 lines or 600 characters, with a "Show more" and "Show less" button. No delete button. |

### 3.5 Sessions tab

The session list loads pages of 100 from `GET /api/sessions` with `offset`, `limit` and `project`. Each card shows the name (custom title, or the project), the content session id, the memory count, the project, the platform source and the date.

The three-dot menu on a card has Open and Delete. Delete asks for confirmation and sends `DELETE /api/sessions/<platform>/<id>` with the secret header.

| Response | Message |
|---|---|
| 409 | "Not deleted: this session is still running." |
| 404 | The session is already gone. |
| Other status | "...the worker answered HTTP N." |

The session detail page has a "← Back to sessions" button. It shows category chips with counts in this order: prompt, summary, discovery, decision, bugfix, feature, refactor, change, security_alert, security_note, other. It shows an "N of M" count of the visible items.

### 3.6 Settings dialog

The dialog has two columns. The left column is a live preview of the session-start context. The right column holds the settings. The preview calls `GET /api/context/preview` with `project` and `platformSource`, 300 milliseconds after the last change. The preview renders ANSI colors and has a wrap and scroll toggle. Selectors choose the platform source and the project. The Esc key closes the dialog.

Save sends only the changed keys to `POST /api/settings`. Save stays disabled until `GET /api/settings` has loaded. The dialog shows "✓ Saved" for 3 seconds. Secret values are redacted in the response of `GET /api/settings`.

| Section | Keys and limits |
|---|---|
| Loading | `MEMINDEX_CONTEXT_OBSERVATIONS` (1 to 200, default 50). `MEMINDEX_SESSION_START_INCLUDE_ALL_SOURCES`. `MEMINDEX_CONTEXT_SESSION_COUNT` (1 to 50, default 10). |
| Display | `MEMINDEX_CONTEXT_FULL_COUNT` (0 to 20, default 0). `MEMINDEX_CONTEXT_FULL_FIELD` (`narrative` or `facts`). `MEMINDEX_CONTEXT_SHOW_READ_TOKENS`. `MEMINDEX_CONTEXT_SHOW_WORK_TOKENS`. `MEMINDEX_CONTEXT_SHOW_SAVINGS_AMOUNT`. |
| Advanced (collapsed) | See the next table. |

The Advanced section holds these settings:

| Group | Keys |
|---|---|
| Provider | `MEMINDEX_PROVIDER`: `claude`, `gemini`, `openrouter`, `codex`, `openai-compatible`. |
| Claude | `MEMINDEX_MODEL` (`haiku`, `sonnet`, `opus` in the list). `MEMINDEX_CLAUDE_AUTH_METHOD`: `subscription`, `api-key`, `gateway`, `cli`. |
| Codex | `MEMINDEX_CODEX_MODEL`. |
| Gemini | `MEMINDEX_GEMINI_API_KEY`. `MEMINDEX_GEMINI_MODEL`: `gemini-flash-latest`, `gemini-flash-lite-latest`, `gemini-3.5-flash`, `gemini-3.1-flash-lite`, `gemini-3-flash-preview`. `MEMINDEX_GEMINI_RATE_LIMITING_ENABLED`. |
| OpenRouter | `MEMINDEX_OPENROUTER_API_KEY`, `MEMINDEX_OPENROUTER_MODEL`, `MEMINDEX_OPENROUTER_BASE_URL`, `MEMINDEX_OPENROUTER_REASONING_EFFORT` (`none`, `minimal`, `low`, `medium`, `high`), `MEMINDEX_OPENROUTER_SITE_URL`, `MEMINDEX_OPENROUTER_APP_NAME`. |
| OpenAI-compatible | `MEMINDEX_OPENAI_COMPAT_PRESET`, `MEMINDEX_OPENAI_COMPAT_BASE_URL`, `MEMINDEX_OPENAI_COMPAT_MODEL`. |
| Quota fallback | `MEMINDEX_QUOTA_FALLBACK_PROVIDER` (`claude`, `codex`, `off`, `gemini`, `openrouter`, `openai-compatible`). `MEMINDEX_QUOTA_FALLBACK_MODEL`. |
| Other | `CLAUDE_CODE_PATH` (read-only in the viewer). `MEMINDEX_WORKER_PORT` (1024 to 65535, default 38700). `MEMINDEX_CONTEXT_SHOW_LAST_SUMMARY`. `MEMINDEX_CONTEXT_SHOW_LAST_MESSAGE`. `MEMINDEX_ENDLESS_MODE_ENABLED` (on unless the value is `false`). |

The OpenAI-compatible presets are `nvidia-nim`, `orcarouter`, `api-route`, `opper`, `atlascloud`, `deepseek`, `opencode-go`, `opencode-zen`, `groq`, `together`, `minimax`, `minimax-cn`, `iflytek`, `ollama`, `lmstudio`, `vllm` and `custom`. The viewer does not set the API key for this provider. Set `MEMINDEX_OPENAI_COMPAT_API_KEY` in `settings.json`, or `OPENAI_COMPAT_API_KEY` in `<data folder>/.env`.

### 3.7 Welcome card

The viewer shows the welcome card once. Esc or a click dismisses it. The viewer stores the choice in `localStorage` key `memindex-welcome-dismissed-v3`. The card has three tiles: Live feed, Tune it and Recall it. It links to `/api/onboarding/explainer` and `https://memindex.ai`.

### 3.8 Console drawer

A button at the bottom of the page opens the console drawer. The drawer is resizable. The minimum height is 150 pixels and the default is 350 pixels.

| Control | Behavior |
|---|---|
| Load | Reads `GET /api/logs`. |
| Auto-refresh | Polls every 2 seconds. |
| Refresh, Scroll to bottom, Close | Local controls. |
| Clear | Sends `POST /api/logs/clear` with the secret header. The timeout is 5 seconds. |
| Alignment filter | Shows lines that contain `[ALIGNMENT]`. |
| Level filter | `DEBUG`, `INFO`, `WARN`, `ERROR`. |
| Component filter | `HOOK`, `WORKER`, `SDK`, `PARSER`, `DB`, `SYSTEM`, `HTTP`, `SESSION`, `CHROMA`, `OTHER`. Select all and select none are available. |

### 3.9 Export button

The Export button calls `GET /api/export`, with `?project=<name>` when a project is selected. The viewer compares the counts in the file header with the rows. It rejects a file that ends early. The file name is `memindex-export-<scope>-<date>.memindex.jsonl`. The viewer shows "Exported N sessions, N prompts, N observations, N summaries". A 404 shows "This page cannot export here. Run npx memindex export instead."

### 3.10 Live event stream

The viewer opens `EventSource('/stream')`. It reconnects after 3000 milliseconds. On connect, the worker sends `initial_load` (projects, sources, projectsBySource) and `processing_status`. It returns HTTP 503 if the database is not ready.

| Event | Meaning |
|---|---|
| `initial_load` | The lists of projects and sources. |
| `processing_status` | Fields `isProcessing` and `queueDepth`. |
| `new_observation`, `new_summary`, `new_prompt` | A new item for the Timeline. |
| `item_deleted`, `session_deleted` | The viewer removes the item. |
| `connected`, `session_started`, `session_completed`, `observation_queued` | The worker broadcasts these. The viewer does not use them. |

### 3.11 Observation TV

`GET /tv` shows a full-screen display with fading title cards. It seeds itself from `GET /api/observations?limit=<seed>` and plays the oldest card first. New live items play before the rest. It shows "waiting for observations" when no card is queued.

| Query parameter | Meaning | Default and range |
|---|---|---|
| `project` | Show one project. | All projects. |
| `source` | Show one platform source. | All sources. |
| `dwell` | Time each card stays, in milliseconds. | 6000. Range 1200 to 60000. |
| `fade` | Fade time, in milliseconds. | 900. Range 100 to 5000. |
| `replay` | Set `0` to turn replay off. | On. |
| `seed` | Number of past cards to load. | 25. Range 0 to 100. |
| `token` | The remote guard token. | None. |

Two buttons appear on the display: picture-in-picture and full screen. The `f` key toggles full screen. The `p` key toggles picture-in-picture. Picture-in-picture uses a Document Picture-in-Picture window, or a canvas video if the browser has no such window. A status dot shows the stream state.

### 3.12 Restart page

`GET /restart` shows a page with a button. The page sends `POST /api/admin/restart` with the secret header. It polls `/health` until the process id changes, then polls `/api/readiness`. The deadline is 60 seconds. On failure it shows "Run: npx memindex doctor". The page sends the header `frame-ancestors none` so other sites cannot embed it.

`GET /health` returns `status`, `timestamp`, `activeSessions` and `pid`.

## 4. Export, import, transcript replay and watch

### 4.1 Export file format

An export file is JSON Lines. The first line is a header: `{"format":"memindex-export","version":1,...}`. The header holds the row counts. Each later line is `{"kind":"session|prompt|observation|summary","row":{...}}`.

The reader applies these rules:

| Rule | Behavior |
|---|---|
| Header | The reader refuses a `format` other than `memindex-export`. It refuses a missing version, a version below 1, and a version above 1. |
| Bad line | One malformed line makes the reader refuse the whole file. Nothing is imported. |
| Unknown kind | The reader refuses the file. |
| Whitespace | The reader removes a byte order mark and skips blank lines. |
| Defaults | A session without `platform_source` gets `claude`. A session without `status` gets `completed`. |
| List fields | `facts`, `concepts`, `files_read`, `files_modified` and `files_edited` MAY be arrays or JSON strings. |

### 4.2 Export behavior

`export` runs in one of two modes. In local mode it reads the database through a query-only connection. In server runtime mode it calls `GET <serverBaseUrl>/v1/export` with a bearer API key and checks the header counts.

The default output name is `memindex-export-<scope>-<YYYY-MM-DD>.memindex.jsonl` in the current folder. The scope is `all` or the project name, cleaned and cut to 60 characters. `--out -` writes the file to standard output and the report to standard error. The command writes `<out>.partial` with mode 0600 and then renames it. It refuses to overwrite an existing file.

The scope "all" leaves out the observer sessions project. A single project also includes observations merged into it. An observation or summary without a session gets a stub session. The worker route `GET /api/export` returns `application/x-ndjson`, a `Content-Disposition` attachment, and the header `X-MemIndex-Export-Counts`. It returns HTTP 422 on a source error.

### 4.3 Import behavior

`import` reads a MemIndex export file or a SQLite memory database file that you name with `--from`.

| Item | Value |
|---|---|
| Source | `--from <file>` is required. The command looks in no default place. |
| Folder given | The command refuses it. |
| File given | The command detects SQLite by its header. Otherwise it reads the file as an export file. |
| Own database | The command refuses to import the MemIndex database into itself. |
| Readable database versions | Version 4 up to the latest schema version. |
| Source handling | The command copies the source database to a scratch folder. It tries up to 3 times if the files change. It never opens the source in place. |
| Where it runs | Inside the worker through `POST /api/memory/import-existing` (loopback only, 60-minute timeout in the CLI). In the CLI process only if the connection is refused. |
| Server runtime | Refused. |
| Dry run | `--dry-run` runs the whole import in a transaction and rolls it back. In CLI mode it uses a snapshot copy. |
| Backup | A real run first writes `<data folder>/backups/memindex-before-import-<ISO time>.db` with `VACUUM INTO`. |
| Write order | Sessions, summaries, observations, prompts, in batches of 500. |
| After writing | The command rebuilds the full-text index if observations were added. It marks the new rows as pending for the search index. |
| Repeat runs | Safe. Rows that already exist are counted as "already here" and skipped. |

The report shows rows found, added (or "to add" in a dry run), already here, and "could not be copied" with up to 5 examples. It also shows stub sessions. A HTTP 404 from the worker route means the worker is older than the command. Restart the worker.

`POST /api/import` accepts a JSON body with the optional arrays `sessions`, `summaries`, `observations` and `prompts`. It uses the same row importer. It rebuilds the full-text index and syncs new observations to Chroma if Chroma is on.

### 4.4 Transcript watch

A transcript watch follows JSON Lines files that a coding agent writes. It converts new lines into events. The configuration file is `<data folder>/transcript-watch.json`. The state file is `<data folder>/transcript-watch-state.json`.

| Item | Value |
|---|---|
| Worker watcher | Starts at boot unless `MEMINDEX_TRANSCRIPTS_ENABLED` is `false`. The transport is in-process. |
| Config path | `MEMINDEX_TRANSCRIPTS_CONFIG_PATH`. |
| Standalone watcher | `memindex transcript watch`. The transport is the hook spool. |
| `transcript init` | Writes a sample file: `version` 1, empty `schemas`, empty `watches`, and `stateFile`. |
| `transcript watch` | Creates the sample if the file is missing. Exits with code 1 if no watch is active. |
| `transcript validate` | Prints "Config OK" for a valid file. |
| Idle exit | The worker does not exit on idle while a transcript watch or a memory-file watch is active. |

Codex transcript gating applies when the config contains the standard codex watch (path `~/.codex/sessions/**/*.jsonl`):

| Setting | Effect |
|---|---|
| Not set | The loader removes the codex watch. |
| `MEMINDEX_CODEX_SUBAGENT_INGESTION=true` | The watch reads only subagent rollouts (`payload.source.subagent.thread_spawn`). `MEMINDEX_SKIP_SUBAGENT_OBSERVATIONS=true` turns this off. |
| `MEMINDEX_CODEX_TRANSCRIPT_INGESTION=true` | The loader keeps the watch unchanged. |

The platform source of a watch is `normalizePlatformSource(watch.name)`.

### 4.5 Transcript watch configuration

The top level has these keys:

| Key | Rule |
|---|---|
| `version` | MUST be 1. |
| `schemas` | Map from schema name to schema object. |
| `watches` | List of watch objects. |
| `stateFile` | Path of the state file. |

A watch has these keys:

| Key | Meaning |
|---|---|
| `name` | Watch name. Sets the platform source. |
| `path` | A file, a folder, or a glob. A folder means `**/*.jsonl` and `**/*.jsonl.zstd`. |
| `schema` | A schema name, or an inline schema. |
| `workspace`, `project`, `agentId` | Values for the `$watch` context. |
| `startAtEnd` | Skips history that exists before the worker starts. |
| `subagentOnly`, `subagentSource.path` | Limit the watch to subagent files. |
| `context` | `{mode:'agents', path, updateOn:['session_start','session_end']}`. Writes an AGENTS.md context file. The path MUST stay inside the session working folder or the data folder. |

A schema has `name`, `version`, `description`, `eventTypePath` (default `type`), `sessionIdPath`, `cwdPath`, `projectPath` and `events`. Each event has `name`, `match`, `action` and `fields`.

| Action | Field names |
|---|---|
| `session_init` | `prompt` |
| `session_context` | `sessionId`, `cwd`, `project` |
| `user_message` | `message` or `prompt` |
| `assistant_message` | `message` |
| `tool_use` | `toolId`, `toolName`, `toolInput` |
| `tool_result` | `toolId`, `toolResponse` |
| `observation` | `toolUseId`, `toolName`, `toolInput`, `toolResponse` |
| `file_edit` | `filePath`, `edits` |
| `session_end` | None. |

Match operators are `path`, `equals`, `not_equals`, `in`, `not_in`, `contains`, `not_contains`, `starts_with`, `not_starts_with`, `exists`, `regex`, `all` and `any`. All operators in one rule must be true. A field is a path string or `{path, value, coalesce[], default}`. Paths use dots and `[n]`. Context paths are `$watch.x`, `$schema.x`, `$session.x`, `$cwd` and `$project`. The file `docs/transcript-watch.example.json` holds a `codex` schema (version 0.4) and a `dsh` schema (version 0.2), with one watch each: `~/.codex/sessions/**/*.jsonl` and `~/.dsh/sessions`. Both use `startAtEnd`.

Reading rules:

- Each pass reads at most 4 MiB.
- A new file with a fresh modification time is read from byte 0 only if it is smaller than 256 KB.
- The reader supports zstd frames (`.jsonl.zstd`).
- The state file has mode 0600. It holds offsets, file identities, checkpoint fingerprints (4096 bytes), partial lines, frame line counts and working folders.
- Pending tool calls are saved in the state. Each saved input is cut at 64 KiB.
- A `session_end` queues a summary and updates the AGENTS.md context. The summary goes to the hook spool (kind `summarize`) or to `POST /api/sessions/summarize`.

### 4.6 Claude Code transcript replay

`memindex transcript import` replays saved Claude Code transcripts through the hook path. The default project folder is `<CLAUDE_CONFIG_DIR>/projects`.

| Flag | Meaning |
|---|---|
| `--since <ISO time>`, `--until <ISO time>` | Limit by time. |
| `--project-dir <folder>` | Read another folder. The command makes the path absolute. |
| `--dry-run` | Count only. |

The command sends prompts to session init over HTTP. It sends tool uses and summaries to the hook spool. It starts a worker if none runs. A real run is refused in server runtime. Excluded project folders are skipped.

The command is safe to run again. It reads `GET /api/prompts` and `GET /api/tool-uses` to find what exists. It keeps a ledger at `<data folder>/state/transcript-import/<session id>.json`. It waits while the backlog (queue depth plus spool files) is above 40. It stops after a stall of 15 minutes. It retries a prompt up to 5 times. On success it prints "Sent N prompts, N tool uses and N summaries from N sessions". On failure it prints "Stopped: ... Run the same command again to carry on; nothing already sent is sent twice."

## 5. Worker lifecycle

### 5.1 Start on demand

Every hook calls `ensureWorkerRunning`. The function checks the worker port. If a worker with the same version answers, it waits for readiness. The wait is 10 seconds by default. `MEMINDEX_HOOK_READINESS_TIMEOUT_MS` sets it (0 to 300000).

If no worker answers, the function starts a detached worker. It runs the Bun runtime on `worker-service.cjs`. The working folder is the data folder. The environment is cleaned and holds `MEMINDEX_WORKER_PORT`. The function takes the lock `<data folder>/spawn.lock` first. The lock is stale after 90 seconds or when its holder is dead. If the file system fails, the function continues without the lock. After the start it tries the port 6 times, 500 milliseconds apart, and then waits for readiness.

A worker that answers on its port but never becomes ready is restarted. A guard stops repeated restarts. Hooks always exit with code 0, so a worker failure never blocks the coding agent.

| Setting | Effect |
|---|---|
| `MEMINDEX_WORKER_AUTOSTART=false` | Hooks use a running worker. They never start, stop or restart one. |
| `MEMINDEX_HEALTH_TIMEOUT_MS` | Health probe timeout. Default 3000. Range 500 to 300000. |
| `MEMINDEX_WORKER_STANDBY_WAIT_MS` | Standby wait. Default 20000. Range 500 to 300000. |
| `MEMINDEX_WEDGED_WORKER_UPTIME_S` | Uptime before a silent worker counts as stuck. Default 300. Range 60 to 86400. |
| `MEMINDEX_SESSION_INIT_TIMEOUT_MS` | Session init timeout. |
| `MEMINDEX_DISABLE_TOOL_HOOKS=1`, `MEMINDEX_DISABLE_OBSERVATION=1`, `MEMINDEX_DISABLE_FILE_CONTEXT=1` | Turn off tool hooks. |

The environment cleaner removes `CLAUDE_CODE_*` and `CLAUDECODE_*` variables, `CLAUDECODE`, `CLAUDE_CODE_SESSION`, `CLAUDE_CODE_ENTRYPOINT` and `MCP_SESSION_ID`. It keeps `CLAUDE_CODE_OAUTH_TOKEN`, `CLAUDE_CODE_TMPDIR`, `CLAUDE_CODE_PATH`, the Bedrock, Vertex and Foundry variables, Amazon and Google credentials, and the proxy variables.

Hook timeouts in milliseconds: health check 3000, API request 30000, session init hook cap 15000, session init request 10000, hook readiness wait 10000, post-spawn wait 15000, readiness wait 30000, port-in-use wait 3000. Windows multiplies these by 1.5. The hook process adds 5000 milliseconds of overhead (8000 on Windows).

A silent worker with a fresh heartbeat and a recently completed response gets a bounded recovery grace period. `MEMINDEX_WORKER_HEARTBEAT_STALE_MS` controls heartbeat freshness (default two minutes); the response grace lasts at most ten minutes. Process identity checks use a fixed timezone.

A full observer pool waits for a free slot. Idle sessions yield to waiting sessions. Rate-limit and account-verification refusals keep captured work pending. Repeated response stalls have a bounded resume budget; once it is spent, the abandoned batch is discarded and later activity can start fresh. Transcript checkpoints stay behind work that has not been stored, so a worker restart can replay it.

After a refused login, buffered sessions retry when a changed credential is detected, or after the 30-minute sign-in cooldown. The worker checks once a minute. If sign-in still fails, the cooldown starts again; after a successful login, capture resumes without restarting the worker.

### 5.2 Standby and promotion

If a hook finds an older worker on the port, it starts the new bundle as a standby. Only a strictly newer plugin does this, by semver order (a pre-release ranks below its release). A hook whose plugin is older than the running worker, or whose version or the worker's cannot be read, keeps the running worker and logs that once per process. The standby uses `MEMINDEX_WORKER_STANDBY=1` and a free loopback port. It answers `/api/health` with `standby:true`. It opens no database, no Chroma and no PID file.

When the standby is healthy, the older worker stops. The standby then takes the worker port through `POST /api/admin/promote`. The route returns HTTP 409 `not_standby` if the process is not a standby. A standby that is not promoted exits after 120 seconds. A failed attempt backs off for 10 minutes for that bundle. The data folder holds `worker-standby.json`, `worker-standby-attempt.json` and `worker-standby-failure.json`.

### 5.3 Supervisor

The supervisor keeps `<data folder>/supervisor.json` as a registry of child processes. It refuses to start with "Worker already running" if the PID file names a live process. At start it runs a background sweep for orphaned `chroma-mcp` trees (not on Windows). It prunes dead registry entries every 30 seconds.

`SIGTERM` and `SIGINT` start a graceful shutdown. `SIGHUP` is ignored in daemon mode. The shutdown steps are:

1. Record the descendants.
2. Send `SIGTERM` to each child, newest first.
3. Wait 5 seconds.
4. Send `SIGKILL` to the surviving trees, after a process identity check.
5. Wait 1 second.
6. Remove the children from the registry.
7. Remove the PID file if this process owns it.

The graceful part has a hard deadline of 10 seconds (platform-scaled). The PID file `<data folder>/worker.pid` holds `pid`, `port`, `startedAt` and `startToken`. The shutdown reasons are `stop`, `restart`, `signal` and `idle`.

### 5.4 Boot sequence

A boot watchdog exits with a non-zero code if the port does not bind in 60 seconds. At boot the worker compares the clean-shutdown marker `.worker-clean-shutdown` with the PID file to detect a crash. Requests that arrive before the database is ready get HTTP 503 `Service initializing`.

The background steps run in this order:

1. Load the mode (`MEMINDEX_MODE`).
2. Run the dependency preflight (section 7.2).
3. Provision the tree-sitter CLI, without waiting.
4. Remap working folders.
5. Prepare search by meaning, unless `MEMINDEX_CHROMA_ENABLED` is `false`. It runs inside the worker; `chroma-mcp` starts only in remote mode or with another embedding function.
6. Open the database (phase `db_ready`).
7. Start the hook spool drain.
8. Reclaim full-text index space.
9. Adopt worktrees, in the background.
10. Build the search and context caches.
11. Register the corpus routes.
12. Set phase `routes_ready`, then `ready`.
13. Replay pending tool uses.
14. Send the telemetry `worker_started` event and start the telemetry buffer and backfill.
15. Start the transcript watcher.
16. Start the memory-file watcher (`MEMINDEX_MEMORY_WATCH_ROOTS`).
17. Run the vector backfill. It gives every note a vector in small steps and saves its progress.
18. Run the MCP self-check.
19. Arm the idle exit.

### 5.5 Health reporting

| Route | Result |
|---|---|
| `GET /api/health` | `status` (`ok`, or `degraded` with HTTP 503 when the Redis queue is in error), `runtime`, `version`, `workerPath`, `uptime`, `managed`, `hasIpc`, `platform`, `pid`, `initialized`, `standby`, `mcpReady`, `ai`, `dependencies`, `rateLimits`, `queue`. With `?challenge=<64 hex characters>`, also `proof`, which shows the worker holds the install secret (see [local-worker-security.md](local-worker-security.md)). |
| `GET /api/readiness` | HTTP 200 `ready` or HTTP 503 `initializing`. |
| `GET /api/ready` | An SSE stream of phases: `starting`, `db_ready`, `routes_ready`, `ready`, `failed`. It sends `: ping` every 2 seconds and ends at a final phase. Silence for 5 seconds means the worker is stuck. |
| `GET /api/version` | The version. |
| `GET /api/stats` | `worker` (version, uptime, activeSessions, sseClients, port) and `database` (path, size, observations, sessions, summaries, firstObservationAt). |
| `GET /api/admin/doctor` | Supervisor, process and health data. Loopback only. |
| `GET /api/settings/dependency-health` | The dependency snapshot (section 7.2). |

`POST /api/admin/restart`, `POST /api/admin/shutdown[?reason=restart]` and `POST /api/admin/promote` are admin routes. Restart and shutdown accept loopback callers only.

### 5.6 Restart and stop

`restart` reads the old process id and sends a shutdown with `?reason=restart`. The stopping worker starts its own successor after the port is free. The command then polls `/api/health` every 500 milliseconds with a 2000-millisecond request timeout. It succeeds when the process id differs and the version equals its own. The deadline is 30 seconds (platform-scaled). If verification fails, the command starts a worker through the spawn lock. If that also fails, the command exits with code 1.

`stop` sends a shutdown and waits for the port to free. `status` reads `/api/health` and prints the process id, port, version, uptime, worker path and a dependency hint.

### 5.7 Idle exit

`MEMINDEX_IDLE_EXIT_SEC` sets the idle time in seconds. The default is `0`, which means never exit. Values from 1 to 59 are raised to 60. The check runs every 30 seconds. These events reset the clock: session activity, queued work, requests in flight, viewer SSE clients, the last request, and the last observer call. Idle exit stays off when `MEMINDEX_WORKER_AUTOSTART=false`, when a transcript watch is active, and when a memory-file watch is active, except for a test or temporary home, whose new settings default to `60` and which exits even then. An invalid value is ignored and logged.

### 5.8 Stuck command recovery

The worker keeps `<data folder>/state/claude-cli-selfheal.json`. It restarts itself at most 3 times in 1 hour to recover from a stuck Claude command. A successful command lookup clears the count.

### 5.9 Hook spool

The hook spool is `<data folder>/state/hook-spool`. It has the sub-folders `corrupt/` and `expired/`. A hook writes one JSON file for each event. The file name is `<kind>-<key>.json`. The kinds are `observation`, `file_edit`, `summarize`, `session_end` and `advisor_calls`. The key is a deterministic hash, so a repeated event overwrites its own file. Each entry carries `enqueuedAtEpochMs`.

The worker drains the spool at these times:

- At boot.
- When the file system watcher sees a change in the folder.
- When a caller sends `POST /api/spool/nudge` (HTTP 202 `draining`).
- Every 30 seconds, as a safety sweep.

Only one drain runs at a time. The table `hook_spool_consumed` in the database makes each entry apply exactly once. A retained entry moves to `expired/` after 7 days. A `session_end` for an unknown session is dropped after a grace time of 5 minutes. An unreadable file moves to `corrupt/`.

A nudge with `waitForSummary`, `contentSessionId` and `captureKey` (`summarize-<64 hexadecimal characters>`) waits up to 85 seconds. It returns `settled` or `timeout`.

## 6. Telemetry

### 6.1 Default and consent

Anonymous usage reporting is on by default and goes to MemIndex's PostHog project. It reports feature use, version and platform details, provider and model choices, counts, timings, token use, costs and scrubbed error diagnostics. It does not send notes, prompts, source code, file paths or keys as usage data. The first matching rule decides:

| Order | Rule | Result |
|---|---|---|
| 1 | `DO_NOT_TRACK` is set to a value other than empty, `0` or `false`. | Off. |
| 2 | `MEMINDEX_TELEMETRY` is `0`, `false` or `off`. | Off. |
| 3 | No usable project key is available. | Off (source `no-key`). |
| 4 | CI (`CI` set) or tests (`NODE_ENV=test`, `BUN_TEST` set or `bun test`), without `MEMINDEX_TELEMETRY=1`, `true` or `on`. | Off (source `ci-or-test`). |
| 5 | `MEMINDEX_TELEMETRY` is `1`, `true` or `on`. | On (source `env`). |
| 6 | `telemetry.json` field `enabled` is `true` or `false`. | That value (source `config`). |
| 7 | None of the above. | On (source `default`). |

Turn reporting off with `DO_NOT_TRACK=1`, `MEMINDEX_TELEMETRY=off` or `npx memindex telemetry disable`. The command saves `enabled: false`; later runs and installs keep that choice. An explicit environment setting of `MEMINDEX_TELEMETRY=1`, `true` or `on` overrides the saved choice, but never `DO_NOT_TRACK` or a missing key.

The installer prints one notice per install, whether interactive or not: "MemIndex reports anonymous usage (which features you use, never your notes or code) to help us improve it. Turn it off: npx memindex telemetry disable". It asks no telemetry question.

`MEMINDEX_TELEMETRY_ERRORS` set to `0`, `false` or `off` turns off exception capture only. Consent still applies to it. The worker caches the consent result for 30 seconds.

`<data folder>/telemetry.json` holds `enabled` (optional), `installId` (a random UUID) and `decidedAt`. The code creates the install id on first use and records no decision.

The command `memindex telemetry` has three forms:

| Form | Behavior |
|---|---|
| `status` (default) | Prints the state, the deciding rule, the install id and the file path. It writes nothing. |
| `enable` | Needs an interactive terminal. It prints the collected fields, asks for confirmation (default yes), and writes `enabled: true`. |
| `disable` | Writes `enabled: false` and keeps the install id. |

An unknown form prints usage and exits with code 1. `DO_NOT_TRACK` overrides `enable`.

### 6.2 Transport

| Item | Value |
|---|---|
| Host | `MEMINDEX_TELEMETRY_HOST`. Default `https://us.i.posthog.com`. |
| Key | `MEMINDEX_TELEMETRY_KEY` overrides the built-in public, write-only PostHog project key. While the built-in key remains `POSTHOG_PROJECT_KEY_PENDING`, it is unusable and nothing is sent without an environment key. |
| Worker | A PostHog client with an in-memory queue. It flushes at shutdown. |
| CLI | One POST to `<host>/capture/` with a 2000-millisecond timeout. Errors are ignored. |
| Identity | The install id is the distinct id. |
| Location | The service derives country, region and city from the request address. It discards the address. |
| Debug | `MEMINDEX_TELEMETRY_DEBUG=1` prints each event to standard error and sends nothing. |

Events about frequent actions carry the flag `$process_person_profile: false`. Lifecycle events carry a `$set` object with the person properties: `version`, `os`, `os_version`, `is_wsl`, `arch`, `runtime`, `locale`, `ide`, `provider`, `runtime_mode`, `install_method`, `claude_code_version`, `first_active_date`, `db_observation_count`, `db_session_count`, `db_summary_count`, `db_project_count`, `db_size_mb`, `install_age_days`, `obs_count_7d`, `obs_count_30d` and `days_since_last_obs`.

### 6.3 Events

| Event | When and what it carries beyond base fields |
|---|---|
| `install_completed` | Install finishes: integrations, provider and choice source, runtime mode, update flag, outcome, duration, interactive flag, install method and toolchain versions. |
| `install_failed` | Install aborts: coarse error category, interactive flag, install method and Claude Code version. |
| `uninstall_completed` | Uninstall finishes: base fields only. |
| `worker_started` | Worker starts: startup trigger and duration, previous shutdown and uptime, provider, mode, runtime mode, latest integration, memory use and the install snapshot. |
| `worker_start_failed` | Worker fails to start: outcome and coarse error category. |
| `worker_stopped` | Worker stops: shutdown reason and uptime. |
| `supervisor_registry_degraded` | Supervisor registry cannot be read or written: coarse error category. |
| `observer_turn_rollup` | Session compression totals: calls, tokens, costs, average durations, outcomes, observation counts by type, model/provider/integration, billing type, abort reason and rollup window. See section 6.4. |
| `context_injected_rollup` | Every 5 minutes when context was injected: injection count, total and average tokens, observations injected, estimated tokens saved, outcomes and window start. |
| `search_performed` | Search finishes: route, outcome, duration, result count, vector-search availability and fallback reason; never the query. |
| `skill_invoked` | Skill runs: first-party skill id (or `other` for a third-party skill), source, trigger and integration. |
| `hook_failed` | Hook fails: hook type, error mode, consecutive failure count when available and whether the threshold was reached. |
| `usage_limit_hit` | Provider reports a usage limit: limit window, overage status, whether overage is active, minutes until reset, integration, provider, observed model and billing type. |
| `historical_activity` | One-time backfill: daily counts and token sums by activity, platform and observation type, with `backfilled: true`; no base fields. |
| `install_inferred` | One-time backfill: first active date and `backfilled: true`, plus base fields. |
| `$exception` | Error capture: scrubbed error type, message and stack, occurrence count and allowlisted context (section 6.5). |

### 6.4 Collected fields and rollups

Events other than `historical_activity` carry these base fields: `version`, `os`, `os_version`, `is_wsl`, `arch`, `runtime` (`bun` or `node`), `runtime_version`, `node_version`, `is_ci` and `locale`. The next table lists other allowed fields by group; not every event uses every field.

| Group | Fields |
|---|---|
| Install | `install_method`, `interactive`, `provider_source`, `phase`, `is_update`, `bun_version`, `uv_version`, `claude_code_version`. |
| Choices | `ide`, `provider`, `runtime_mode`, `mode`, `model`, `endpoint`, `endpoint_class`, `trigger`. |
| Compression | `duration_ms`, `compression_ms`, `tokens_input`, `tokens_output`, `compression_ratio`, `cost_usd`, `outcome`, `hook`, `count`, `has_summary`, `observation_type`, `obs_type_bugfix`, `obs_type_discovery`, `obs_type_decision`, `obs_type_refactor`, `obs_type_other`. |
| Output health | `invalid_output_class` (`xml`, `idle`, `prose`), `consecutive_invalid_outputs`, `respawn_triggered`, `abort_reason`, `error_category`. |
| Context | `observation_count`, `session_count`, `timeline_depth_days`, `has_session_summary`, `tokens_injected`, `tokens_saved_vs_naive`, `search_strategy`. |
| Search | `result_count`, `chroma_available`, `fallback_reason`. |
| Worker health | `previous_shutdown` (`crash`, `clean`, `unknown`), `previous_uptime_seconds`, `uptime_seconds`, `shutdown_reason`, `process_rss_mb`, `heap_used_mb`. |
| Hook failure | `hook_type`, `error_mode`, `consecutive_failures`, `threshold_tripped`. |
| Usage limit | `limit_window`, `overage_status`, `is_using_overage`, `resets_in_minutes`. |
| Skill | `skill_id`, `skill_source`, `skill_trigger`. |
| Install snapshot | `db_observation_count`, `db_session_count`, `db_summary_count`, `db_project_count`, `db_size_mb`, `install_age_days`, `obs_count_7d`, `obs_count_30d`, `days_since_last_obs`. |
| Rollups | `total_tokens_input`, `total_tokens_output`, `total_cost_usd`, `avg_duration_ms`, `avg_compression_ms`, `outcomes_ok`, `outcomes_error`, `outcomes_aborted`, `outcomes_aborted_deadline_exceeded`, `outcomes_invalid_output`, `top_model`, `top_abort_reason`, `observed_model`, `observed_billing`, `window_start_ts`, `rollup_reason`, `window_seq`, `total_tokens`, `avg_tokens`, `observations_created`, `total_observations_injected`, `total_tokens_saved_vs_naive`. |
| Backfill | `discovery_tokens`, `read_tokens`, `summary_count`, `prompt_count`, `project_count`, `backfilled`, `first_active_date`, `session_completed_count`, `session_failed_count`, `sessions_claude_count`, `sessions_codex_count`, `sessions_gemini_count`, `sessions_other_platform_count`, `subagent_obs_count`. |

Estimated savings assume that reading each note replaces repeating the work recorded for it. The context token estimates do not measure avoided work or net savings after capture, summarizing, retrieval and injected-context costs.

The skill fields use a fixed list of first-party skill names in `skill-id.ts`. Any other name is reported as `other` with source `third_party`. The code never sends a third-party skill name, tool input or prompt text.

The buffer builds `observer_turn_rollup` once for each session. It sends the event when the session ends (`session_end`), when the worker stops (`worker_shutdown`), or when a safety sweep finds a session bucket older than 1 hour or with 1000 records or more (`safety_flush`). The sweep runs every 5 minutes. `window_seq` is 0 for a normal session and increases for each partial flush.

### 6.5 Scrubbing

The scrubber keeps only the keys listed in section 6.4. The code drops every other key without a message. It keeps only strings, finite numbers and booleans. It cuts each string to 200 characters and then applies the text redaction in this section.

Exception capture sends a scrubbed error type, message and stack. The message is cut to 500 characters. The stack is cut to 2048 characters and 10 frames. Before any pattern runs, the code cuts the raw text to 8192 characters. Scrubbing removes path prefixes, URL query strings and fragments, and replaces recognized secrets with `[REDACTED]`. It covers:

- The home folder path and other absolute paths.
- URL query strings, fragments and `user:password@` parts, and the key part of Slack hook URLs.
- Values on the right side of assignments with secret-like names.
- Email addresses.
- Three-part dot-separated tokens (JSON Web Token shape).
- `Bearer` tokens.
- Amazon access key identifiers.
- Recognized provider-key prefixes and UUID-shaped tokens.
- Hexadecimal strings of 24 characters or more.
- Strings of 32 characters or more that contain a digit.
- IPv4 addresses.

The error context goes through the same key whitelist. The event also carries `error_type`, `error_message`, `error_stack` and `occurrence_count`. The sender allows one `$exception` for each fingerprint in 60 seconds. The fingerprint is the type, a message template (numbers and quoted text removed) and the top stack frame. The table of fingerprints holds at most 500 entries and drops the least recently active one first.

### 6.6 Install snapshot and backfill

`worker_started` carries an install snapshot of counts, the database size in megabytes (one decimal) and day counts. It never carries project names or text.

The backfill runs once. It sends one `historical_activity` event for each active UTC day and one `install_inferred` event at noon UTC of the first active day. It sends only counts and sums. It leaves out days newer than 60 hours before now. It ignores rows dated before 2024-01-01. Event ids are deterministic, so a retry does not duplicate events. The marker `<data folder>/backfill.json` records completion (backfill version 2). Debug mode prints the events and writes no marker.

## 7. Onboarding and diagnostics

### 7.1 Doctor

`memindex doctor` runs these checks. A check has the status ok, warn or fail. A check marked required causes exit code 1 when it fails. Otherwise the exit code is 0.

| Check | Required | Result |
|---|---|---|
| Bun runtime | Yes | Fail if `bun --version` fails. |
| Search by meaning | No | Built in: checks that the model library is installed and says whether the model is cached. With a Chroma server of your own or another embedding function, it checks for uv and warns if missing. |
| Plugin installed | Yes | Fail if not installed, or if dependencies are missing (the check lists 5 names). |
| tree-sitter CLI | No | Warn if missing. `smart_search` and `smart_outline` stay off. |
| Marketplace runtime | When it is the active root | Checks `node_modules` and the install marker. |
| Marketplace manifest | No | Warn if `.claude-plugin/marketplace.json` is missing. |
| Worker daemon | No | Calls `/api/health` with a 3000-millisecond timeout. |
| Chroma child exits, Chroma prewarm, Chroma collection | No | Warn from `GET /api/admin/doctor` data. |
| Git Bash (Windows) | Yes | Windows only. |
| Last install error | No | Warn if `<data folder>/last-install-error.json` exists. Prints its `categoryId` and `remediation`. |
| Chroma processes | No | Counts live, registered and orphaned `chroma-mcp` trees. Warn if any is orphaned. Not run on Windows. |

### 7.2 Dependency preflight

The worker runs the preflight at boot. It records problems in a table that `GET /api/settings/dependency-health` and `GET /api/health` report. The snapshot has `degraded` and a list of `statuses`. Each status has `dependency`, `kind`, `message`, `remediation` and `recordedAtMs`.

| Dependency | Checked when | Kind | Remediation |
|---|---|---|---|
| `claude_cli` | `MEMINDEX_PROVIDER` is `claude` (default). | `setup_required` | Install or update Claude Code, or set `CLAUDE_CODE_PATH`. If the path is the Codex command, set the provider to `codex`. Recheck cooldown: 30 seconds. |
| `codex_cli` | The provider is `codex`. | `setup_required` | Install the Codex CLI and log in, or set `MEMINDEX_CODEX_PATH`. Recheck cooldown: 5 minutes. |
| `observer_dir` | An event is captured. | `setup_required` | Make the data folder a writable folder. |
| `uvx` | `MEMINDEX_CHROMA_ENABLED` is not `false` and search uses `chroma-mcp` (remote mode or another embedding function). | `vector_search_unavailable` | Install uv and put `uvx` on the worker `PATH`. `MEMINDEX_CHROMA_UVX_PATH` adds a folder. |
| `chroma` | A second worker uses the same Chroma folder. | `vector_search_unavailable` | Stop the other worker, or set a different `MEMINDEX_DATA_DIR`. |

### 7.3 Install statistics

The install statistics are the count of observations, summaries, sessions and projects, the age of the install in days, the observation counts for 7 and 30 days, the days since the last observation, and the database size. `GET /api/stats` shows the counts to the user. Telemetry sends the same numbers only when consent is on.

### 7.4 First-run help

The viewer shows the welcome card (section 3.7). `GET /api/onboarding/explainer` returns the explainer page. It returns HTTP 404 if the page file is missing. Failed installs write `last-install-error.json` to the data folder.

## 8. SDK and core

### 8.1 Package surface

The package exposes one binary, `memindex` (`dist/npx-cli/index.js`). Its only module export is `./modes/*`, which maps to the mode files under `plugin/modes/`. The folders `src/sdk` and `src/core` are internal modules. A package user cannot import them.

### 8.2 Observer modules in `src/sdk`

| Module | Entry points | Behavior |
|---|---|---|
| `hardened-options.ts` | `buildHardenedSdkOptions`, `OBSERVER_DISALLOWED_TOOLS` | Builds the options for observer and knowledge-agent model sessions. They get no tools. |
| `prompts.ts` | `buildInitPrompt`, `buildObservationPrompt`, `buildObservationPromptParts`, `renderObservationPrompt`, `buildSummaryPrompt`, `buildContinuationPrompt`, `wrapPriorContext`, `splitFramingPrompt`, `stripImagePayloadsFromField` | Builds the text that the observer reads. |
| `parser.ts` | `parseAgentXml` | Turns the observer output into observations and a summary. |
| `output-classifier.ts` | `classifyObserverOutput` and the `is...ObserverOutput` checks | Classifies observer output as `xml`, `idle` or `prose`, and detects failure text. |

The hardened options set `tools: []`, `allowedTools: []`, the deny list, `permissionMode: 'dontAsk'`, `additionalDirectories: []`, `mcpServers: {}`, `settingSources: []` and `strictMcpConfig: true`. A `canUseTool` function denies every call, writes an audit entry, and logs a `SECURITY` warning. The working folder is `<data folder>/observer-sessions` unless the caller sets one. The observer disables thinking by default. If a gateway rejects that parameter, the session retries once with it omitted and keeps its tool restrictions. The audit file is `<data folder>/observer-audit.log`. The deny list holds `Bash`, `Read`, `Write`, `Edit`, `Grep`, `Glob`, `WebFetch`, `WebSearch`, `Task`, `NotebookEdit`, `AskUserQuestion`, `TodoWrite`, `SendMessage` and `ListAgents`.

The prompt builders put the mode instructions first and the per-session text after them. Prompts for init and continuation share the same first part. A field in an observation prompt is cut to 16000 characters (`OBS_PROMPT_FIELD_MAX_CHARS`). The summary prompt uses the marker `MODE SWITCH: PROGRESS SUMMARY`.

`parseAgentXml` follows these rules:

1. It returns `{valid:false}` for empty text.
2. It removes one code fence that wraps the whole text.
3. A `<skip_summary/>` tag (with an optional `reason`) returns a valid skipped summary.
4. A `<summary>` root returns the summary fields `request`, `investigated`, `learned`, `completed`, `next_steps` and `notes`.
5. An `<observation>` root returns one observation for each block. The fields are `type`, `title`, `subtitle`, `facts`, `narrative`, `concepts`, `files_read` and `files_modified`.
6. A type that the active mode does not list becomes the first type of the mode.
7. A title is cut to 120 characters.
8. The result lists `schemaDrift` when the model used tags outside the schema.

`classifyObserverOutput` returns `idle` for empty text, `xml` for text with `<observation`, `<summary` or `<skip_summary`, and `prose` for all other text. Prose is logged and not stored.

### 8.3 Core schemas in `src/core/schemas`

These Zod schemas define the records that hooks exchange with a MemIndex server. Each file has a base schema, a create schema and inferred types. Times are integer epoch values.

| File | Schemas and fields |
|---|---|
| `project.ts` | `ProjectSchema`: `id`, `name`, `slug`, `rootPath`, `metadata`, `createdAtEpoch`, `updatedAtEpoch`. |
| `session.ts` | `ServerSessionSchema`: `id`, `projectId`, `contentSessionId`, `memorySessionId`, `platformSource` (default `claude`), `title`, `metadata`, `startedAtEpoch`, `completedAtEpoch`, `updatedAtEpoch`. Status: `active`, `completed`, `failed`. |
| `memory-item.ts` | `MemoryItemSchema`: `id`, `projectId`, `serverSessionId`, `type`, `title`, `subtitle`, `text`, `narrative`, `facts`, `concepts`, `filesRead`, `filesModified`, `metadata`, times. Kinds: `observation`, `summary`, `prompt`, `manual`. Source types: `observation`, `session_summary`, `user_prompt`, `manual`, `import`. Also an update schema and `MemorySourceSchema`. |
| `agent-event.ts` | `AgentEventSchema`: `id`, `projectId`, `serverSessionId`, `eventType`, `platformSource`, `payload`, `contentSessionId`, `memorySessionId`, `occurredAtEpoch`, `createdAtEpoch`. Source types: `hook`, `worker`, `provider`, `server`, `api`. |
| `auth.ts` | `ApiKeySchema`: `id`, `teamId`, `projectId`, `name`, `keyHash`, `prefix`, `scopes`, `lastUsedAtEpoch`, `expiresAtEpoch`, `metadata`, times. Status: `active`, `revoked`. `AuditLogSchema`: `id`, `teamId`, `projectId`, `actorId`, `action`, `targetType`, `targetId`, `metadata`, `createdAtEpoch`. Actor types: `user`, `api_key`, `system`. |

The API key schema stores a hash (`keyHash`), never the key.

## 9. Data folder

### 9.1 Location

The default data folder is `~/.memindex`. The environment variable `MEMINDEX_DATA_DIR` overrides it. If the variable is not set, the key `MEMINDEX_DATA_DIR` in `~/.memindex/settings.json` applies. A leading `~` expands to the home folder. The Docker files set `/data/memindex`.

### 9.2 Layout

| Path | Content | Class |
|---|---|---|
| `memindex.db`, with `-wal` and `-shm` files | The SQLite database. WAL mode is on. | Back up. |
| `settings.json` | Settings. May hold API keys. | Back up. Keep private. |
| `.env` | Environment values for the worker, for example `OPENAI_COMPAT_API_KEY`. | Back up. Keep private. |
| `transcript-watch.json` | Transcript watch configuration. | Back up. |
| `telemetry.json` | Consent and install id. | Back up if the consent choice matters. |
| `corpora/` | Built corpora. | Back up. |
| `vectors.db` | The search vectors. The worker rebuilds them from the database. | Safe to delete while the worker is stopped, with `vector-sync-state.json`. Search is word-only until the rebuild ends. |
| `models/` | The search model, downloaded once. | Safe to delete; it downloads again. |
| `chroma/` | The old vector store, kept after the move to built-in search. | Safe to delete while the worker is stopped. |
| `logs/` | Worker logs. | Safe to delete. |
| `observer-sessions/` | Working folder of the observer. | Not user data. |
| `observer-audit.log` | Denied observer tool calls. | Safe to delete. |
| `backups/` | Pre-import database copies. | Keep until the import is verified. |
| `snapshots/` | Automatic local database snapshots. | Keeps the newest three by default; older copies are compressed. |
| `snapshot-skip.json` | Last snapshot skipped for low disk space, shown by doctor. | Cleared after a successful snapshot. |
| `worker-secret` | Write authorization secret. Mode 0600. The worker creates a new one if missing. | Do not copy to another machine. |
| `worker.pid`, `spawn.lock`, `supervisor.json`, `.worker-clean-shutdown` | Process state. | Delete only while the worker is stopped. |
| `worker-standby.json`, `worker-standby-attempt.json`, `worker-standby-failure.json` | Standby state. | Delete only while the worker is stopped. |
| `worker-version-recycle.json`, `worker-unresponsive.json`, `worker-never-ready-recycle.json` | Restart guards. | Delete only while the worker is stopped. |
| `CAPTURE_BROKEN`, `runner-errors.log` (in `logs/`) | Written when the worker start fails. | Safe to delete. |
| `state/hook-spool/` | Events that the worker has not applied yet. | Delete only if losing those events is acceptable. |
| `state/transcript-import/` | Replay ledgers. | Deleting causes a longer re-check on the next replay. |
| `state/claude-cli-selfheal.json`, `state/context-cache/` | Recovery count and context cache. | Safe to delete while the worker is stopped. |
| `transcript-watch-state.json` | Read offsets of the transcript watch. | Deleting causes files to be read again from the rules in section 4.5. |
| `backfill.json` | Telemetry backfill marker. | Deleting allows the backfill to run again. |
| `last-install-error.json` | Last install failure. | Safe to delete. |
| `observer-health.json`, `quota-cooldown.json`, `api-key-cooldown.json`, `oauth-stale.marker`, `oauth-token-meta.json` | Provider health and cooldown state. | The code does not specify the effect of deleting them in `shared/paths.ts`. Delete only while the worker is stopped. |
| `chroma-sync-state.json`, `vector-sync-state.json`, `bottles/`, `modes/`, `tree-sitter-libs/` | Search sync state, bottle files, mode overrides, parser libraries. | The code does not specify the effect of deleting them in `shared/paths.ts`. |
| `cursor-projects.json`, `windsurf-projects.json`, `integrations/dsh.json` | Registries that the integration installers write. | Back up. |
| `combined_certs.pem` | Certificate bundle. | The code does not specify the effect of deleting it in `shared/paths.ts`. |

**CAUTION:** Do not delete `memindex.db`, its `-wal` file or its `-shm` file while the worker runs. The worker holds the files open.

**WARNING:** `settings.json` and `.env` MAY hold provider API keys. Store backups of them with the same protection as the keys.

### 9.3 Local database snapshots

The worker saves a consistent database snapshot every 24 hours and keeps the newest three by default in `<data folder>/snapshots/`. It also saves one at startup if the newest snapshot is older than the interval. Copying and checking automatic snapshots runs in a separate process so the worker can keep serving requests. SQLite checks each snapshot before it is kept, even while the worker is writing memories. The data folder follows `MEMINDEX_DATA_DIR` as described above.

Run `npx memindex snapshot` to save one now, or `npx memindex snapshot list` to see the saved files. To restore, stop the worker with `npx memindex stop`, then run `npx memindex snapshot restore latest` or `npx memindex snapshot restore <file>`. Restore refuses while the worker runs and waits up to 15 seconds for its database to finish closing. It checks the snapshot and keeps the replaced database as `memindex.db.before-restore-<timestamp>` so you can recover it. Restore clears cached context and resets semantic search; startup rebuilds the search index from the restored memories. If the search service is unavailable, the reset remains pending until it can complete.

With cloud sync configured, run `npx memindex start` after restoring. Before accepting new notes, startup recovers cloud history, including notes this device uploaded after the snapshot, later edits, and deletions. Existing notes keep their ownership, and new notes cannot reuse their published identities. Restore does not roll back the cloud or other devices. Keep this device's original sync settings and account credentials. If cloud access fails or the credentials are missing, startup reports the problem and leaves new writes paused; restore cloud access and start MemIndex again to resume recovery. Notes that were never uploaded and are absent from the snapshot remain only in the preserved previous database.

Set `MEMINDEX_SNAPSHOT_ENABLED` to `false` to turn off automatic snapshots. `MEMINDEX_SNAPSHOT_INTERVAL_HOURS` sets the interval (default `24`), and `MEMINDEX_SNAPSHOT_KEEP` sets how many snapshots to keep (default `3`). Your saved keep value is preserved. The newest snapshot stays a plain SQLite `.db` file for fast restore. Each new snapshot compresses older kept snapshots to `.db.gz`; restore accepts either format.

Before copying, MemIndex checks for enough free disk space for one snapshot plus 1 GB (1,000,000,000 bytes). If space is below that amount, it skips the snapshot, logs the reason, and shows the warning in `npx memindex doctor`. Free some space; the next scheduled snapshot tries again. A successful snapshot clears the warning. Snapshots contain the local SQLite database only. Keep a separate backup of settings, credentials and other files using section 10.6, and copy backups to another device to protect against disk loss.

## 10. Procedures

### 10.1 Export memory to a file

Preconditions:
- MemIndex is installed.
- The current folder is writable.
- No file with the output name exists.

1. Run `npx memindex export`. The command writes `memindex-export-all-<date>.memindex.jsonl` and prints a report.
2. Add `--project <name>` to export one project. The file name holds the project name.
3. Add `--out <file>` to choose the name. Use `--out -` to write to standard output.
4. Read the report. The counts of sessions, prompts, observations and summaries MUST match your expectation.

Postconditions:
- The export file exists with mode 0600.
- No `.partial` file remains.

### 10.2 Import existing memory

Preconditions:
- The source database is readable.
- MemIndex runs in worker mode, not server runtime.
- You have disk space for a copy of the MemIndex database.

1. Run `npx memindex import --from <file> --dry-run`. The command prints the rows it would add. It writes nothing.
2. Check the counts.
3. Run `npx memindex import --from <file>`. The command copies the database to `backups/` and writes the rows in batches of 500.
4. Read the report. Check "could not be copied" is 0.
5. Open the viewer. The Timeline shows the added items.

Postconditions:
- The database holds the new rows.
- `<data folder>/backups/memindex-before-import-<time>.db` exists.

### 10.3 Import an export file

Preconditions:
- The file is a valid export file of format version 1.
- The worker is not in server runtime.

1. Run `npx memindex import --from <file> --dry-run`. A bad header or a bad line stops the command with an error.
2. Run `npx memindex import --from <file>`. The command skips rows that already exist.

Postconditions:
- The new rows appear in the Timeline.
- A second run adds 0 rows.

### 10.4 Replay Claude Code transcripts

Preconditions:
- Claude Code transcripts exist in `<CLAUDE_CONFIG_DIR>/projects` or in the folder you give.
- The command runs on a machine with a local worker.

1. Run `npx memindex transcript import --dry-run`. The command prints counts only.
2. Add `--since <ISO time>` or `--until <ISO time>` to limit the range.
3. Run `npx memindex transcript import`. The command starts a worker if needed and sends the data.
4. If the command prints "Stopped: ...", run the same command again. It does not send data twice.

Postconditions:
- Prompts, tool uses and summaries are in the hook spool or the database.
- The ledger folder `state/transcript-import/` holds one file for each session.

### 10.5 Watch transcripts of another agent

Preconditions:
- The agent writes JSON Lines transcripts.
- You have a schema for the transcript format.

1. Run `npx memindex transcript init`. The command writes the sample file.
2. Edit `<data folder>/transcript-watch.json`. Add a schema and a watch (section 4.5). Set `startAtEnd` to `true` to skip old history.
3. Run `npx memindex transcript validate`. The command prints "Config OK".
4. Restart the worker with `npx memindex restart`. The worker watcher starts if `MEMINDEX_TRANSCRIPTS_ENABLED` is not `false`.
5. Use the agent. The Timeline shows new items.

Postconditions:
- `transcript-watch-state.json` holds the read offsets.

### 10.6 Back up the data folder

Preconditions:
- The backup location is writable.
- The location has the same protection as your provider API keys.

1. Run `npx memindex stop`. The worker exits and the port is free.
2. Copy `memindex.db`, and `memindex.db-wal` and `memindex.db-shm` if they exist.
3. Copy `settings.json`, `.env`, `transcript-watch.json`, `telemetry.json` and the folder `corpora/`.
4. Run `npx memindex export --out <file>` after the worker starts again, to keep a portable copy.

Postconditions:
- The backup holds a consistent copy of the database files.

### 10.7 Restore the data folder

Preconditions:
- A backup from section 10.6 exists.
- The worker is stopped.

1. Run `npx memindex stop`. The port is free.
2. Restore the backed-up settings and other files from section 10.6, keeping this device's original cloud sync identity and account credentials.
3. Run `npx memindex snapshot restore <backup-folder>/memindex.db`. Keep any backed-up WAL and SHM files beside that source database. The command preserves the current database and resets cached context and semantic search.
4. Run `npx memindex start`. With cloud sync configured, startup recovers uploaded notes and later edits before accepting new notes (section 9.3). Cloud access is required for that recovery.
5. Wait for recovery and startup to finish. If startup reports a cloud error, restore access and run `npx memindex start` again.
6. Run `npx memindex doctor`. The worker check MUST show ok.

Postconditions:
- The viewer shows the restored data.
- To restore from an export file instead, follow section 10.3.

## 11. Source

| Section | Repository paths |
|---|---|
| 3 | `src/ui/viewer/`, `src/ui/tv.html`, `src/ui/viewer-template.html`, `src/services/worker/http/routes/ViewerRoutes.ts`, `src/shared/worker-auth.ts` |
| 4 | `src/services/import/`, `src/services/transcripts/`, `src/services/worker/http/routes/DataRoutes.ts`, `docs/transcript-watch.example.json` |
| 5 | `src/supervisor/`, `src/services/worker-service.ts`, `src/services/worker-shutdown.ts`, `src/services/worker-spawner.ts`, `src/shared/worker-utils.ts`, `src/shared/worker-standby.ts`, `src/shared/worker-spawn-gate.ts`, `src/shared/hook-spool.ts`, `src/shared/hook-constants.ts`, `src/services/server/Server.ts` |
| 6 | `src/services/telemetry/`, `src/npx-cli/commands/telemetry.ts` |
| 7 | `src/npx-cli/commands/doctor.ts`, `src/services/worker/dependency-preflight.ts`, `src/shared/dependency-health.ts`, `src/services/worker/http/routes/SettingsRoutes.ts` |
| 8 | `src/sdk/`, `src/core/schemas/`, `package.json` |
| 9 | `src/shared/paths.ts` and the modules that name the files in section 9.2 |
