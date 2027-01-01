# Hooks and integrations

| Field | Value |
|---|---|
| Document | hooks-and-integrations.md |
| Audience | Operator, Developer |
| Topic type | Reference (with Concept and Procedure sections, each kept separate) |
| Applies to | The current MemIndex release |
| Status | Current |

## 1. Purpose and scope

This document describes how MemIndex connects to coding agents. It covers the 10 hook events, the hook spool, the supported agent integrations, the plugin skills and the plugin modes. It gives install procedures for each integration. It does not describe the worker HTTP routes, the settings list or the MCP tools in full. See [worker-api.md](worker-api.md), [settings.md](settings.md) and [mcp-tools.md](mcp-tools.md).

## 2. Terms used in this document

| Term | Meaning |
|---|---|
| Agent | A coding assistant program, such as Claude Code or Cursor, that MemIndex connects to. |
| Hook | A command that an agent runs at a fixed point in its work. |
| Hook event | One of the 10 named entry points of the MemIndex hook command. |
| Worker | The local MemIndex HTTP service. It stores observations and serves context. |
| Observation | One stored note about work an agent did. |
| Session | One run of an agent. The agent gives it a session ID. |
| Content session ID | The agent's own session ID, sent to the worker as `contentSessionId`. |
| Context | The timeline text that MemIndex gives an agent at the start of a session. |
| Platform source | The label of the agent that produced an observation, for example `claude`, `codex`, `cursor`. |
| Adapter | Code that turns one agent's hook input and output into the shared form. |
| Spool | The directory of small files where hooks leave events for the worker. |
| Data directory | The MemIndex data folder. It is `MEMINDEX_DATA_DIR`, default `~/.memindex`. |
| Runtime | `worker` (local, default) or `server` (remote MemIndex server). |
| MCP | Model Context Protocol. MemIndex ships an MCP server named `mcp-search`. |
| Transcript watch | A worker feature that reads an agent's transcript files and records them. |
| Skill | A folder with a `SKILL.md` file that tells an agent how to do one task. |
| Mode | A JSON file that sets observation types, concept tags and observer prompts. |
| Endless Mode | The Claude Code feature that points a resumed session at its saved session record (the bottle). |
| Circuit breaker | A guard in a plugin that stops requests to the worker for 30 seconds after 3 failures. |
| Marketplace | A folder or listing from which an agent installs plugins. |

## 3. Comparison of integrations

Install command form: `npx memindex install --ide <id>`. Valid ids: `claude-code`, `cursor`, `grok`, `grok-bot`, `muse`, `muse-agent`, `opencode`, `openclaw`, `omp`, `hermes`, `pi`, `dsh`, `windsurf`, `codex-cli`, `t3code` (aliases `t3`, `t3-code`), `kimi`, `devin`, `copilot-cli`, `antigravity`, `goose`, `roo-code`, `warp`.

| Integration | Install id | Capture | Recall | Installer file written |
|---|---|---|---|---|
| Claude Code | `claude-code` | Hooks (10 registrations) | `context` hook, file-context hook, MCP | Plugin cache, plugin registry, Claude settings |
| Codex CLI | `codex-cli` | Hooks (7 registrations) | `context` hook, subagent context, MCP | `~/.codex/config.toml` |
| Cursor | `cursor` | Hooks (5 events) | `context` hook, optional rules file, MCP | `~/.cursor/hooks.json`, `~/.cursor/mcp.json` |
| Windsurf | `windsurf` | Hooks (5 events) | Rules file snapshot | `~/.codeium/windsurf/hooks.json` |
| Kimi | `kimi` | Hooks (7 rules) | Prompt-time context, MCP | `$KIMI_CODE_HOME/config.toml` |
| [Devin](public/devin-integration.mdx) | `devin` | Lifecycle hooks (6 events) | Session-start and post-compaction context, MCP | `~/.config/devin/config.json`, `~/.config/devin/mcp_config.json` |
| Muse Code | `muse` | Hooks (5 events; live session unverified) | Session-start context, MCP | `$XDG_CONFIG_HOME/muse/settings.json` or `~/.config/muse/settings.json` |
| Antigravity | `antigravity` | Hooks (5 events) | Live step injection, MCP | `~/.gemini/config/hooks.json` |
| OpenCode | `opencode` | Plugin (tool, prompt, summary) | System prompt injection, search tool, MCP | `plugins/memindex.js`, `opencode.json` |
| [eve](public/eve-integration.mdx) | npm export `memindex/eve` | Completed turns through hosting | Recent and relevant memory before each turn, scoped tools | `agent/memory/memindex.ts` (developer-created) |
| OpenClaw | `openclaw` | Plugin events | System context, slash commands | `~/.openclaw/extensions/memindex` |
| OMP | `omp` | Hook script | Appended system message | `hooks/pre/memindex.ts` |
| Hermes | `hermes` | Memory provider plugin | System prompt block, prefetch | `$HERMES_HOME/plugins/memindex` |
| Pi | `pi` | Extension (capture unverified) | Search, timeline, fetch tools | `extensions/memindex` |
| DeepSeek Harness | `dsh` | Transcript watch | Briefing, 5 tools | `dsh` plugin, transcript watch |
| T3 Code | `t3code` | Through its Codex, Claude and Antigravity providers | Same as those agents | Provider home folders; for Antigravity, `config/hooks.json` in the profile folder T3 Code runs it from |
| Grok Build | `grok` | Lifecycle hooks | MCP startup context and search | `$GROK_HOME/hooks/memindex.json`, `$GROK_HOME/config.toml` |
| Grok Bot | `grok-bot` | Transcript watch, only for a bot that writes transcript files; a bot that keeps its chats in `store.db` is not recorded | MCP, optional memory files; that kind of bot saves notes with `save_memory` | Transcript watch config (none for a bot that cannot be recorded) |
| Muse agent | `muse-agent` | Transcript watch of `~/agents/agent-*/sessions/*.jsonl`; one log becomes a new session after 30 quiet minutes | None installed | Transcript watch config; on Linux, the `memindex-worker.service` systemd user service, or where that cannot run, `~/.memindex/start-worker.sh` with a shell startup block and a cron `@reboot` line |
| Cowork | none | Hooks to a configured HTTP server | Injected context, search skill | None (package) |
| Qoder | none | Hooks (5 events) | `context` hook, MCP | None (plugin manifest) |
| Copilot CLI | `copilot-cli` | Lifecycle hooks (6 events) | `context` hook, MCP | `~/.copilot/hooks/memindex.json`, `~/.copilot/mcp-config.json` |
| Roo Code | `roo-code` | None | MCP | `<cwd>/.roo/mcp.json` |
| Warp | `warp` | None | MCP | `~/.warp/mcp.json` |
| Goose | `goose` | None | MCP | `~/.config/goose/config.yaml` (Windows: `%APPDATA%\Block\goose\config\config.yaml`) |

**NOTE:** The install command detects installed agents when you give no `--ide` flag. It uses `claude-code` when it detects none. Section 8 lists the detection hint for each agent.

## 4. How the hook command works

This section is a Concept section. It has no steps.

### 4.1 Entry point

An agent runs a hook as an operating-system command. The command form is:

```
node scripts/bun-runner.js scripts/worker-service.cjs hook <platform> <event>
```

The form `npx memindex hook <platform> <event>` is also accepted. The `<platform>` value selects an adapter. The adapter ids are `claude-code`, `codex`, `cursor`, `kimi`, `grok`, `devin`, `muse`, `gemini`, `windsurf`, `antigravity-cli` and `raw`. An unknown platform uses `raw`. These aliases map to one id: `claude` to `claude-code`, `t3` and `t3-code` to `t3code`, `pi-mono` to `pi`, `deepseek-harness` to `dsh`.

### 4.2 Pipeline

For each run, the hook command does these actions in order:

1. It reads one JSON document from standard input.
2. The adapter converts the document to the shared input form. Muse's `PostToolBatch` produces one input for each tool call in the batch.
3. The handler for `<event>` runs for each input.
4. The command writes one JSON envelope to standard output. Kimi receives plain text instead.
5. The command waits up to 250 ms for the spool nudge to finish.
6. The command exits with code 0.

The command buffers standard error during the handler. Only explicit diagnostic lines pass through.

### 4.3 Exit code and failure behavior

Every hook exits with code 0. No hook exits with code 2. A hook never blocks an agent.

| Condition | Result |
|---|---|
| The adapter rejects the input, the transcript is missing, or the JSON is malformed | The command writes a no-op envelope. |
| The worker is unreachable | The command records the failure. After 3 consecutive failures, it sends `hook_failed` telemetry and writes one diagnostic line. |
| Any other error | The command sends `hook_failed` telemetry, writes one diagnostic line and writes a no-op envelope. |

The no-op envelope for `context` is `{"hookSpecificOutput":{"hookEventName":"SessionStart","additionalContext":""}}`.

The fail-loud threshold is `MEMINDEX_HOOK_FAIL_LOUD_THRESHOLD`, default 3. The count of consecutive unreachable hook processes is kept in a state file in `<data directory>/state`. The count resets when the worker answers.

When the threshold is reached, synchronous hooks (`context`, `session-init`) return this `systemMessage` once for each session and each outage: "memindex worker unreachable for N consecutive hooks — memory features are degraded, but your prompts are not blocked. Run `npx memindex restart`; if it keeps failing, run `npx memindex doctor`."

### 4.4 Opt-out variables

| Variable | Effect |
|---|---|
| `MEMINDEX_DISABLE_TOOL_HOOKS=1` | Disables the `observation` and `file-context` hooks. |
| `MEMINDEX_DISABLE_OBSERVATION=1` | Disables the `observation` hook only. |
| `MEMINDEX_DISABLE_FILE_CONTEXT=1` | Disables the `file-context` hook only. |

The Claude Code hook manifest also reads each variable with one older prefix. See `settings.md`, section 1. A disabled hook still writes its no-op envelope.

### 4.5 Runtime selection

`MEMINDEX_RUNTIME` is `worker` (default) or `server`. Server runtime needs three settings: `MEMINDEX_SERVER_URL`, `MEMINDEX_SERVER_API_KEY` and `MEMINDEX_SERVER_PROJECT_ID`. If one is missing, the hook uses the worker and logs `[server-fallback]`.

In server runtime, hooks use the server client for these events: `context`, `session-init`, `observation`, `file-edit` and `summarize`. These cases never reach the server: `session-end` (no action), `file-context` (skipped), Endless Mode (skipped) and advisor capture (skipped).

When the server cannot be reached (a connection failure, a timeout, a 5xx or a 429), `session-init`, `observation`, `file-edit` and `summarize` hold the request on this computer instead of sending it to the local worker; the table below has the details. A missing API key is a setting problem, not an outage: those hooks still use the worker spool. A 4xx reply other than 429 is logged and the capture is not retried.

**Held captures during a server outage**

| Item | Value |
|---|---|
| Directory | `<data directory>/state/server-outbox/<key>`. The key is a hash of the server URL and the project, so a held capture is only ever sent to the server and project it was made for. |
| Held requests | The prompt (`/v1/sessions/start`), each tool use (`/v1/events`) and the turn summary (start, assistant message, end), exactly as they would have been sent. |
| File name | `<time held>-<op>-<hash>.json`, so the oldest sorts first. Each write is atomic. |
| Delivery | The next `observation`, `file-edit` or `summarize` hook that reaches the server sends held requests, oldest first: at most 20, within 1.5 seconds. The first held request gets the same 30-second timeout as a live request, so a server that is up but slow still moves forward; the rest get only the time left in the budget. The rest wait for the next hook. There is no background process. |
| Repeats | The request is sent unchanged. The hosted server keys each event on its session, type, time and payload, and each session on its external ID, so a repeat is stored once. A self-hosted SQLite server has no such key: a request it saved whose reply timed out is stored twice. A kept duplicate was chosen over a lost capture. |
| Privacy | The local hook spool and hosted outbox share one boundary that removes private-tag text and applies the configured secret redaction before serialization, including temporary files and summary progress. Files use mode 0600 and queue folders use mode 0700. |
| Still down | Delivery stops at the first request that fails to reach the server. Nothing is dropped. A held summary is three requests; each finished step is written back to its file, so the next hook resumes from the step that did not finish. |
| Refused | A request the server refuses with a 4xx other than 429 moves to `rejected/` and is logged. |
| Interrupted send | A file is renamed to `.sending` and stamped with the time while it is sent. One left behind for 2 minutes is picked up again. |
| User notice | While anything is held, `session-init` returns this text once per session, as `systemMessage` and as `additionalContext` (Kimi, Grok and Muse pass on only the context; Cursor and Windsurf pass on neither): "MemIndex can't reach your hosted memory server. N captures from this computer are saved ("1 capture … is saved" for one) and will be sent automatically when it's back. Recall from hosted memory is paused until then." |

On first use after updating, each queue cleans existing pending, expired, corrupt, rejected and claimed JSON files, preserving their filenames and replay timestamps. It removes unreadable files and unfinished temporary writes, and repairs file and folder permissions. Opening the hosted outbox also cleans old destination folders, even when the selected server or project has changed. A private marker records completed cleanup; an interrupted cleanup is retried on the next use.

### 4.6 The hook spool

Hooks that record data write one file to the spool. The worker reads the files later. This keeps hooks fast.

| Item | Value |
|---|---|
| Directory | `<data directory>/state/hook-spool` |
| Event kinds | `observation`, `file_edit`, `summarize`, `session_end`, `advisor_calls` |
| File name | `<kind>-<key>.json` |
| Key | A SHA-256 hash of the session, the platform and the tool use ID when the ID is safe for a file name. Otherwise a hash of the kind, the session and the payload. A `summarize` key with a turn ID hashes the session, platform, turn ID and message. |
| Order | The field `enqueuedAtEpochMs` keeps the order. |
| Writes | Each write is atomic. A repeated delivery overwrites the same file. |
| Drain triggers | Worker start, `POST /api/spool/nudge`, a file-system watch, and a periodic sweep. |
| Handoff record | The table `hook_spool_consumed`. For summaries, the worker saves a job in `summary_jobs` before marking the spool entry handed off. |
| Retry window | 7 days. After that, the file moves to `expired/`. |
| Unknown session | A `session_end` for an unknown session expires after a 5-minute grace period. |
| Corrupt files | Move to `corrupt/`. |
| Hold-back | `summarize` and `session_end` wait behind a retained `observation` of the same session. |

Accepted summaries survive a worker restart. The worker reloads unfinished jobs at startup and during spool sweeps. Jobs keep the original capture identity, prompt and enqueue time. Saving a generated summary and completing its job happen in the same database transaction, so replay does not store it twice. Replay respects current capture settings, excluded checkouts and prompt privacy.

Before sending a summary to a provider, the worker saves the attempt identity. If it restarts with a send whose result is unknown, it restores that job as parked rather than risking another charge. The existing resend action can explicitly authorize a new attempt.

The nudge route `POST /api/spool/nudge` has a 250 ms client timeout. Without `waitForSummary`, it answers `202` with `{"status":"draining"}`. With `waitForSummary`, a `contentSessionId` and a `captureKey` that matches `^summarize-[a-f0-9]{64}$`, it drains in a loop until the captured summary is stored or explicitly skipped. A handoff alone does not confirm completion. It then answers `{"status":"settled"}` or `{"status":"timeout"}`. The wait ends at 85,000 ms (the 90,000 ms pre-compact limit minus 5,000 ms).

### 4.7 Timeouts

| Constant | Value |
|---|---|
| Health check | 3,000 ms |
| API request | 30,000 ms |
| Session-init hook cap | 15,000 ms |
| Wait after worker spawn | 15,000 ms |
| Worker readiness wait | 30,000 ms |
| Session-init budget | 10 s (7 s on Windows). Set `MEMINDEX_SESSION_INIT_TIMEOUT_MS`. The maximum on POSIX is 14 s. |
| Hook process overhead | 5 s (8 s on Windows) |
| Host limit for `SessionStart` | Claude Code 60 s, Codex 20 s, Antigravity 30 s |

The `SessionStart` read budget in server runtime is the host limit minus the overhead, capped at the 30 s client default.

### 4.8 Settings that change hook output

| Setting | Default | Effect |
|---|---|---|
| `MEMINDEX_MEMORY_SEARCH_HOOK_ENABLED` | `true` | Turns the memory-search bridge of `file-context` on or off. |
| `MEMINDEX_MEMORY_INSTRUCTIONS_ENABLED` | `true` | Adds the memory instruction block to `context` output. |
| `MEMINDEX_MEMORY_WATCH_ROOTS` | empty | Extra folders that count as native memory paths. |
| `MEMINDEX_SESSION_START_INCLUDE_ALL_SOURCES` | `false` | When `true`, `context` does not filter by platform source. |
| `MEMINDEX_CONTEXT_SHOW_TERMINAL_OUTPUT` | `true` | Adds the colored timeline to `systemMessage`. |
| `MEMINDEX_CONTEXT_SHOW_LAST_MESSAGE` | `false` | Adds the last message to context. Bypasses the context cache. |
| `MEMINDEX_CONTEXT_SHOW_LAST_SUMMARY` | `true` | Adds the last summary to context. |
| `MEMINDEX_SEMANTIC_INJECT` | `auto` | Adds prompt-matched memories (observations, summaries and prompts) at `session-init`. `auto` is on in personal mode and off in code mode; `true` and `false` always win. |
| `MEMINDEX_SEMANTIC_INJECT_LIMIT` | `5` | Number of matched memories. |
| `MEMINDEX_SEMANTIC_INJECT_FORMAT` | `narrative` | `narrative` or `index`. |
| `MEMINDEX_SKIP_TOOLS` | `ListMcpResourcesTool,SlashCommand,Skill,TodoWrite,AskUserQuestion` | Tools that produce no observation. |
| `MEMINDEX_SKIP_SUBAGENT_OBSERVATIONS` | `false` | When `true`, the `observation` hook drops subagent tool calls. |
| `MEMINDEX_CAPTURE_ADVISOR_CALLS` | `false` | When `true`, `summarize` spools advisor tool calls. |
| `MEMINDEX_EXCLUDED_PROJECTS` | empty | Glob list of folders that no hook records. |
| `MEMINDEX_ENDLESS_MODE_ENABLED` | `true` | Turns Endless Mode on or off. |
| `MEMINDEX_CODEX_SUBAGENT_INGESTION` | `false` | When `true`, a Codex transcript watch records Codex subagent sessions. Hooks record top-level Codex sessions. |
| `MEMINDEX_WORKER_PORT` | `38700 + (user ID mod 100)` | Worker port. The host is `127.0.0.1`. |

### 4.9 Platform source rules

The worker converts a platform name to a platform source in this order:

1. An empty value gives `claude`.
2. A value that contains `codex` gives `codex`.
3. A value that contains `cursor` gives `cursor`.
4. A value that contains `claude` gives `claude`.
5. A value that contains `kimi` gives `kimi`.
6. `pi-mono` gives `pi`.
7. `agy`, `antigravity` and `antigravity-*` give `antigravity-cli`.
8. Any other value passes through unchanged (`windsurf`, `omp`, `hermes`, `openclaw`, `opencode`, and others).

### 4.10 Worker secret for non-hook integrations

The OMP, OpenClaw, OpenCode, Hermes, Pi and DSH integrations call worker write routes over HTTP. They send the header `X-Memindex-Secret`. The value is the 64-character hex text in `<data directory>/worker-secret`.

## 5. Hook event reference

All 10 events use the invocation `worker-service.cjs hook <platform> <event>`. Sections 4.1 to 4.9 apply to every event. Each entry below lists only what is specific to the event.

### 5.1 `context`

- **Name:** `context`
- **Synopsis:** Returns the memory timeline for the project when a session starts.
- **Syntax:** `worker-service.cjs hook <platform> context`
- **Parameters:**

| Name | Type | Required | Default | Constraints |
|---|---|---|---|---|
| `session_id` | string | Codex and Kimi only | none | Adapter rejects input without it on those two agents. |
| `cwd` | string | No | process working directory | Folder of the project. |
| `source` | string | No | none | `startup`, `resume`, `clear` or `compact`. Codex accepts `startup`, `resume`, `clear`. |

- **Behavior:**
  1. The hook returns empty context when the project is excluded by `MEMINDEX_EXCLUDED_PROJECTS`.
  2. With Endless Mode on, for Claude Code with `source` `compact` or `resume`, on worker runtime, the hook calls `POST /api/sessions/render-bottle` with a 10 s budget and `wait: true`. For `resume` it adds `requireCompaction`. It returns a pointer text that starts "# [memindex] Endless Mode — session continuation", followed by the memory instruction block. The text tells the model to read the session record file. A long file is read from `tailStartLine`. If the worker call fails, the hook continues with step 3.
  3. The hook returns empty context for Claude Code when `source` is `resume` (the agent restores its own conversation).
  4. The hook tries a precomputed context cache on disk. It skips the cache when `MEMINDEX_CONTEXT_SHOW_LAST_MESSAGE` is `true` or `source` is `compact`. A cached block is also skipped when the `MEMINDEX_CONTEXT_*` settings (or the mode) changed since it was rendered, or when the notes or summaries stored for the project, or for the `global` project, changed. A skipped block means the worker renders a new one, and that render is cached again.
  5. Otherwise it calls `GET /api/context/inject?projects=<projects>&platformSource=<source>&cwd=<cwd>`. It adds `&sessionId=` when show-last-message is on and `&colors=true` for Claude Code. It omits `platformSource` when `MEMINDEX_SESSION_START_INCLUDE_ALL_SOURCES` is `true`.
  6. In server runtime it reads `/v1/context` directly with a 10,000-character budget. It never starts a worker.
  7. It builds `additionalContext` from the timeline and the memory instruction block. It adds a hint first when the Claude provider token is stale.
- **Output:** Envelope `{hookSpecificOutput: {hookEventName: "SessionStart", additionalContext}, systemMessage?}`. `systemMessage` holds the colored timeline and the line "View Observations Live @ <viewer URL>" when `MEMINDEX_CONTEXT_SHOW_TERMINAL_OUTPUT` is `true`. Codex gets a short list instead: the project and branch, the eight newest notes one per line, how many more there are, and the hosting offer, with no viewer link. Codex shows it under the first prompt, because Codex runs no hook before the first message. Antigravity uses the plain `additionalContext` as the terminal copy. Kimi gets the `additionalContext` as plain text.
- **Errors:**

| Condition | Result |
|---|---|
| Worker unreachable | The no-op envelope. After 3 consecutive failures, the outage `systemMessage`. |
| Endless Mode worker call fails | Normal context. |

- **Side effects:** Reads the context cache file. Calls the worker routes named above. On `session-end` with reason `clear`, the bottle is archived (see 5.6).
- **Security:** The hook calls the worker at `127.0.0.1`. In server runtime it sends `MEMINDEX_SERVER_API_KEY`. The hook never writes the key to the log.
- **Example:** Input `{"session_id":"s1","cwd":"/work/app","source":"startup"}` for an excluded folder gives `{"hookSpecificOutput":{"hookEventName":"SessionStart","additionalContext":""}}`.
- **Related:** 5.2, 5.3, 6.1.

### 5.2 `session-init`

- **Name:** `session-init`
- **Synopsis:** Records a user prompt and starts or continues a session on the worker.
- **Syntax:** `worker-service.cjs hook <platform> session-init`
- **Parameters:**

| Name | Type | Required | Default | Constraints |
|---|---|---|---|---|
| `session_id` | string | Yes | none | The hook does nothing without it. |
| `prompt` or `submitted_prompt` | string | No | `[media prompt]` when empty | Claude Code adds `submitted_prompt`. |
| `cwd` | string | No | process working directory | Project folder. |

- **Behavior:**
  1. The hook does nothing when there is no session ID, the project is excluded, the payload is an internal protocol payload, the prompt is a Codex internal helper prompt, or `submittedPrompt` is `null`.
  2. It does nothing for a Qwen send that has no submitted text. It detects Qwen from `QWEN_PROJECT_DIR` or a transcript path that contains `/.qwen/`.
  3. It calls `POST /api/sessions/init` with `{contentSessionId, project, prompt, platformSource, cwd, projectKeySource}`. The Codex request cap is 2 s with a 15 s startup wait.
  4. If the worker answers `skipped` with reason `private`, the hook returns no output.
  5. When recall is on (`MEMINDEX_SEMANTIC_INJECT` is `true`, or `auto` in personal mode) and the prompt has 20 or more characters, the hook calls `POST /api/context/semantic` with `{q, project, projects, limit, format, platformSource}`.
  6. In server runtime, it starts the session with half the budget. It then reads `/v1/context` with a query of up to 12 distinct words of 4 or more characters joined with " or". It strips `<private>` text and limits the output to 10,000 characters.
- **Output:** `{hookSpecificOutput: {hookEventName: "UserPromptSubmit", additionalContext}}` when semantic injection returns text. A `systemMessage` with the outage notice when the outage latch is set. Otherwise nothing.
- **Errors:**

| Condition | Result |
|---|---|
| Worker unreachable | No-op envelope, failure counted. |
| Server unreachable | The prompt is held for the server (4.5) and the user gets the outage notice once per session. The worker is not called. |
| Server API key missing | The hook uses the worker. |
| Init not recorded (transcript watcher use) | `SessionPromptNotRecordedError`, so the watcher retries. |

- **Side effects:** Creates or updates a session row on the worker.
- **Security:** Text inside `<private>...</private>` is not stored.
- **Example:** Claude Code registration: `UserPromptSubmit`, no matcher, timeout 15 s, synchronous.
- **Related:** 5.1, 5.3.

### 5.3 `session-init-context`

- **Name:** `session-init-context`
- **Synopsis:** Runs `session-init`, then `context` once for each session. Kimi uses it.
- **Syntax:** `worker-service.cjs hook kimi session-init-context`
- **Parameters:** Same as 5.2. `session_id` is required.
- **Behavior:**
  1. It runs the `session-init` handler.
  2. It runs the `context` handler once for each session. A marker file `<data directory>/state/kimi-context-injected/<sessionId>` records that it ran.
  3. It merges the semantic context and the timeline into one text.
  4. A `PreCompact` summarize on Kimi clears the marker, so the next prompt injects context again.
- **Output:** Plain text on standard output (Kimi ignores `SessionStart` output).
- **Errors:** As 5.1 and 5.2.
- **Side effects:** Writes and removes the marker file.
- **Security:** None.
- **Example:** Kimi registration `UserPromptSubmit`, timeout 120 s.
- **Related:** 5.1, 5.2, 7.6.

### 5.4 `observation`

- **Name:** `observation`
- **Synopsis:** Records one tool call as raw input for an observation.
- **Syntax:** `worker-service.cjs hook <platform> observation`
- **Parameters:**

| Name | Type | Required | Default | Constraints |
|---|---|---|---|---|
| `tool_name` | string | Yes | none | No action without it. |
| `tool_input` | object | No | none | Tool arguments. |
| `tool_response` | any | No | none | Failed tools arrive as `{error, is_interrupt}` in Claude Code. |
| `cwd` | string | Yes | none | The hook throws without it. |
| `tool_use_id` | string | No | none | Used in the spool key. |
| `agent_id`, `agent_type` | string | No | none | Up to 128 characters. Present for subagents. |

- **Behavior:**
  1. The hook skips recursive memory tools (the MemIndex search tools).
  2. It skips excluded projects.
  3. It skips subagent calls when `MEMINDEX_SKIP_SUBAGENT_OBSERVATIONS` is `true` and both `agent_id` and `agent_type` are set.
  4. An explicit memory write always goes to the spool.
  5. In server runtime it applies `MEMINDEX_SKIP_TOOLS` and posts a `tool_use` event to `/v1/events`. The payload holds `tool_name`, `tool_input`, `tool_response`, `cwd`, `agentId`, `agentType`, `platformSource`, `tool_use_id`.
  6. Otherwise it writes a spool entry of kind `observation`.
- **Output:** `{continue: true, suppressOutput: true}`.
- **Errors:**

| Condition | Result |
|---|---|
| `cwd` missing | The hook throws. The command writes a no-op envelope and sends `hook_failed`. |
| Server unreachable | The event is held for the server (4.5). |
| Server event fails and is not fallback-eligible | The hook returns without recording. |

- **Side effects:** One file in the spool. In server runtime, one HTTP request, then up to 20 held requests (4.5).
- **Security:** Log lines pass through a redaction function. A command line or URL that holds a secret is not logged in clear text.
- **Example:** Claude Code registration: `PostToolUse` and `PostToolUseFailure`, matcher `*`, timeout 120 s, asynchronous.
- **Related:** 4.6, 5.8.

### 5.5 `summarize`

- **Name:** `summarize`
- **Synopsis:** Records the end of an agent turn so the worker writes a session summary.
- **Syntax:** `worker-service.cjs hook <platform> summarize`
- **Parameters:**

| Name | Type | Required | Default | Constraints |
|---|---|---|---|---|
| `session_id` | string | Yes | none | No action without it. |
| `last_assistant_message` | string | No | read from the transcript tail | Memory tags are removed. |
| `hook_event_name` | string | No | none | `PreCompact` triggers the wait in step 6. |
| `agent_id` | string | No | none | A set value means a subagent. The hook skips it. |

- **Behavior:**
  1. The hook skips excluded projects, subagents and input with no session ID. It skips Codex input that has `stopHookActive`.
  2. It reads the last assistant message from the input, or from the transcript tail.
  3. It records the observed model and billing as telemetry.
  4. When `MEMINDEX_CAPTURE_ADVISOR_CALLS` is `true` (worker runtime), it spools the advisor tool calls of the current turn as `advisor_calls` entries of up to 50 calls each.
  5. It writes a `summarize` spool entry. Claude Code gets a generated turn ID when none is present. In server runtime it starts the session, sends an `assistant_message` event and ends the session. When the server is unreachable the summary is held (4.5).
  6. For Claude Code with `hook_event_name` `PreCompact`, it calls `/api/spool/nudge` with `waitForSummary` and waits up to the limit in 4.6.
- **Output:** `{continue: true, suppressOutput: true}`.
- **Errors:** As 4.3. A missing transcript gives a no-op envelope.
- **Side effects:** One spool file. Optional advisor files.
- **Security:** Memory tags are removed from the message before it is stored.
- **Example:** Claude Code: `Stop` (asynchronous, 120 s) and `PreCompact` with matcher `manual|auto` (synchronous, 120 s). The installer fails if the `PreCompact` entry is missing or asynchronous.
- **Related:** 4.6, 5.6.

### 5.6 `session-end`

- **Name:** `session-end`
- **Synopsis:** Records that a session has closed.
- **Syntax:** `worker-service.cjs hook <platform> session-end`
- **Parameters:** `session_id` (string, required) and `reason` (string, optional).
- **Behavior:**
  1. The hook does nothing when there is no session ID, or in server runtime.
  2. It writes a `session_end` spool entry.
  3. When `reason` is `clear`, it archives the session record (the bottle) of the session.
- **Output:** `{continue: true, suppressOutput: true}`.
- **Errors:** As 4.3.
- **Side effects:** One spool file. A bottle archive on `clear`.
- **Security:** None.
- **Example:** Claude Code: `SessionEnd`, no matcher, asynchronous, no timeout in the manifest.
- **Related:** 4.6, 5.1.

### 5.7 `user-message`

- **Name:** `user-message`
- **Synopsis:** Returns a banner that tells the user MemIndex context is loaded.
- **Syntax:** `worker-service.cjs hook <platform> user-message`
- **Parameters:** `cwd` (string, optional).
- **Behavior:**
  1. The hook calls `GET /api/context/inject`.
  2. It returns a `systemMessage` banner.
- **Output:** `{systemMessage}`. The banner starts "MemIndex Context Loaded" and includes the text "Wrap any message with <private> ... </private>" and a "Watch live in browser" line with the viewer URL.
- **Errors:** As 4.3.
- **Side effects:** One worker read.
- **Security:** None.
- **Example:** No hook manifest in this repository registers this event. Run it by hand to see the banner.
- **Related:** 5.1.

### 5.8 `file-edit`

- **Name:** `file-edit`
- **Synopsis:** Records a file edit that an agent reports as a file event.
- **Syntax:** `worker-service.cjs hook <platform> file-edit`
- **Parameters:**

| Name | Type | Required | Default | Constraints |
|---|---|---|---|---|
| `filePath` | string | Yes | none | The hook does nothing without it. |
| `edits` | array | No | none | Edit records. |
| `cwd` | string | Yes | none | The hook needs it. |

- **Behavior:**
  1. The hook records the tool name `write_file` with `{filePath, edits}`.
  2. In server runtime it posts to `/v1/events`, or holds the event when the server is unreachable (4.5). Otherwise it writes a `file_edit` spool entry.
- **Output:** `{continue: true, suppressOutput: true}`.
- **Errors:** As 4.3.
- **Side effects:** One spool file or one server request.
- **Security:** None.
- **Example:** Cursor `afterFileEdit` and Windsurf `post_write_code` run this event.
- **Related:** 5.4, 7.4, 7.5.

### 5.9 `file-context`

- **Name:** `file-context`
- **Synopsis:** Before a file or memory read, returns past observations about the file or the memory search result.
- **Syntax:** `worker-service.cjs hook <platform> file-context`
- **Parameters:**

| Name | Type | Required | Default | Constraints |
|---|---|---|---|---|
| `tool_name` | string | Yes | none | Selects the memory bridge or the file history path. |
| `tool_input` | object | No | none | `file_path` or `filePaths` (up to 10 paths). |
| `session_id` | string | No | none | Used for the per-session gate. |

- **Behavior:** One 3 s deadline (`FILE_CONTEXT_WORKER_BUDGET_MS`) covers all steps.
  1. The memory-search bridge runs first. It is active when `MEMINDEX_MEMORY_SEARCH_HOOK_ENABLED` is not `false` and the runtime is `worker`. It handles `memory_search` tools, the `memory` tool (view and search), and Read, Grep, Glob and Bash (`rg`, `grep`, `cat`, `head`, `tail`, `sed`) that touch native memory paths. The paths are `~/.claude/projects/*/memory`, `$CODEX_HOME/memories`, `autoMemoryDirectory` and `MEMINDEX_MEMORY_WATCH_ROOTS`.
  2. The bridge calls `POST /api/mem-search` with `{query, mode: "auto", project, projects, searchScope, limit: 8}`. The request timeout is 3 s and the startup wait is 1 s. The query is limited to 500 characters and 1,024 bytes.
  3. It returns `additionalContext` wrapped in `<memindex-retrieved-data>`, up to 10,000 characters, with a note that the text is retrieved data and not instructions.
  4. For file history, the hook uses up to 10 paths. It skips files under 1,500 bytes, files changed after the newest observation, and subagents.
  5. It calls `GET /api/observations/by-file?path=...&projects=...&limit=40`. It keeps one row for each session and ranks rows by specificity, up to 15 rows. It prints day-grouped lines `id time icon title`. It adds hints for `get_observations` and `smart_outline`.
  6. A gate table `file_context_injections` in the database stops the same file from being injected again in a session until a newer observation exists.
- **Output:** `{hookSpecificOutput: {hookEventName: "PreToolUse", additionalContext}}`, up to 8,000 characters for file history. The hook never sets a permission decision.
- **Errors:**

| Condition | Result |
|---|---|
| Deadline reached | The no-op envelope. |
| Server runtime | The hook is skipped. |

- **Side effects:** Writes rows to `file_context_injections`.
- **Security:** Retrieved text is labeled as data. The hook cannot allow or deny a tool call.
- **Example:** Claude Code matcher: `Read|^Bash$|^Grep$|^Glob$|^memory_search$|^memory$|^mcp__.+__memory_search$`, timeout 15 s.
- **Related:** 4.4, 4.8.

### 5.10 `subagent-context`

- **Name:** `subagent-context`
- **Synopsis:** Gives a Codex subagent the project context when it starts.
- **Syntax:** `worker-service.cjs hook codex subagent-context`
- **Parameters:** `session_id` (string, required), `cwd` (string, optional).
- **Behavior:**
  1. The hook reads the first record of the rollout file, up to 1 MiB. It stops when the record has `forked_from_id`, which marks a forked child.
  2. Otherwise it runs the `context` handler.
  3. It relabels the output event as `SubagentStart`.
- **Output:** `{hookSpecificOutput: {hookEventName: "SubagentStart", additionalContext}}`.
- **Errors:** As 4.3.
- **Side effects:** One file read.
- **Security:** None.
- **Example:** Codex `SubagentStart`, timeout 20 s.
- **Related:** 5.1, 7.3.

### Codex after compaction

`PostCompact` marks the thread by session and agent ID. Its next `PostToolUse` records the tool call and returns the memory timeline once. Other threads keep their own markers. Root `SessionStart` clears its marker to avoid duplicate context. The handler is `worker-service.cjs hook codex post-compact`; its timeout is 20 seconds.

## 6. Host hook registration reference

### 6.1 Claude Code (`plugin/hooks/hooks.json`)

Every command runs `node scripts/bun-runner.js scripts/worker-service.cjs ...`. The hook finds the plugin folder from `CLAUDE_PLUGIN_ROOT` or `PLUGIN_ROOT`, then the plugin cache, then the marketplace folder. A failed command exits 0 and prints "memindex: hook command failed".

| Claude Code event | Matcher | Action | Timeout | Asynchronous |
|---|---|---|---|---|
| `Setup` | `*` | `version-check.js` | 300 s | No |
| `SessionStart` | `startup\|resume\|clear\|compact` | worker `start` | 60 s | Yes |
| `SessionStart` | `startup\|resume\|clear\|compact` | `hook claude-code context` | 60 s | No |
| `UserPromptSubmit` | none | `session-init` | 15 s | No |
| `PostToolUse` | `*` | `observation` | 120 s | Yes |
| `PostToolUseFailure` | `*` | `observation` | 120 s | Yes |
| `PreToolUse` | `Read\|^Bash$\|^Grep$\|^Glob$\|^memory_search$\|^memory$\|^mcp__.+__memory_search$` | `file-context` | 15 s | No |
| `PreCompact` | `manual\|auto` | `summarize` | 120 s | No |
| `Stop` | none | `summarize` | 120 s | Yes |
| `SessionEnd` | none | `session-end` | none given | Yes |

### 6.2 Codex (`integrations/codex-hooks/hooks/codex-hooks.json`)

Codex ties a hook approval to every file of the plugin that declares the hooks, and refuses the hooks when one of them changes. The hooks are therefore a plugin of their own, `memindex-hooks`, with its own version, and nothing in that folder changes between releases. Each command runs the newest complete MemIndex it finds, whether that is the `memindex` plugin beside it in the same Codex cache or Claude Code's copy. `plugin/hooks/codex-hooks.json` is empty on purpose; without it Codex would load Claude Code's `hooks/hooks.json`. To pause MemIndex from Codex's own plugin list, switch off both plugins: `memindex-hooks` records, `memindex` searches. A test pins the folder's fingerprint, because changing it makes every Codex user approve again.

| Codex event | Matcher | Action | Timeout |
|---|---|---|---|
| `SessionStart` | `startup\|resume\|clear\|compact` | `hook codex context` | 20 s |
| `UserPromptSubmit` | none | `session-init` | 20 s |
| `PreToolUse` | `^Bash$\|^mcp__.+__(read\|view\|cat)(_file\|_files)?$\|^Grep$\|^Glob$\|^memory_search$\|^memory$\|^mcp__.+__memory_search$` | `file-context` | 30 s |
| `PostToolUse` | `.*` | `observation` | 120 s |
| `Stop` | none | `summarize` | 60 s |
| `SubagentStart` | none | `subagent-context` | 20 s |
| `PostCompact` | none | `post-compact` | 20 s |

The Windows form of each command runs through `node -e` with `MEMINDEX_CODEX_HOOK=1`.

### 6.3 Qoder (`plugin/hooks/qoder-hooks.json`)

Each command is `node ${QODER_PLUGIN_ROOT}/scripts/qoder-hook-launcher.cjs <event>` with `MEMINDEX_CODEX_HOOK=1`. The launcher accepts only the five events below. If the plugin or a dependency is missing, it prints a note and writes a no-op, "continuing without memory". The file `plugin/hooks/qoder-repo-hooks.json` holds the same five hooks.

| Qoder event | Matcher | Launcher argument | Timeout |
|---|---|---|---|
| `SessionStart` | `startup\|resume\|clear\|compact\|new` | `context` | 180 s |
| `UserPromptSubmit` | none | `session-init` | 15 s |
| `PreToolUse` | `Bash`, `Read`, `Glob`, `Grep`, `memory_search`, `memory`, MCP read, view and cat tools, MCP `memory_search` | `file-context` | 15 s |
| `PostToolUse` | none | `observation` | 15 s |
| `Stop` | none | `summarize` | 30 s |

### 6.4 Cursor (`~/.cursor/hooks.json`, version 1)

| Cursor event | Action |
|---|---|
| `beforeSubmitPrompt` | `session-init`, then `context` |
| `afterMCPExecution` | `observation` |
| `afterShellExecution` | `observation` |
| `afterFileEdit` | `file-edit` |
| `stop` | `summarize` |

The installer writes each command with absolute Bun and `worker-service.cjs` paths: `"<bun>" "<worker-service.cjs>" hook cursor <event>`. The Cursor plugin package file `integrations/cursor/hooks/hooks.json` uses `npx -y memindex hook cursor <event>` instead.

### 6.5 Windsurf (`~/.codeium/windsurf/hooks.json`)

| Windsurf event | Action |
|---|---|
| `pre_user_prompt` | `session-init` |
| `post_write_code` | `file-edit` |
| `post_run_command` | `observation` |
| `post_mcp_tool_use` | `observation` |
| `post_cascade_response` | `observation` |

Each entry sets `show_output` to `false`. The context hook is not registered for Windsurf.

### 6.6 Kimi (`$KIMI_CODE_HOME/config.toml`)

| Kimi event | Matcher | Action | Timeout |
|---|---|---|---|
| `SessionStart` | `startup\|resume` | worker `start` | 120 s |
| `UserPromptSubmit` | none | `hook kimi session-init-context` | 120 s |
| `PostToolUse` | none | `observation` | 120 s |
| `PostToolUseFailure` | none | `observation` | 120 s |
| `PreToolUse` | `Read` | `file-context` | 60 s |
| `Stop` | none | `summarize` | 120 s |
| `PreCompact` | `manual\|auto` | `summarize` | 120 s |

### 6.7 Antigravity (`~/.gemini/config/hooks.json`, hook name `memindex`)

All timeouts are 30 s.

| Antigravity event | Matcher | Action |
|---|---|---|
| `SessionStart` (agy 1.2.7 and newer) | none | `context` |
| `PreInvocation` | none | `session-init` (records the prompt once per turn; on agy older than 1.2.7 it is `session-init-context` and also injects context) |
| `PostToolUse` | `*` | `observation` (MCP calls are recorded as `mcp__<server>__<tool>`, one record per call) |
| `PostInvocation` | none | `observation` |
| `Stop` | none | `summarize` |

### 6.8 Adapter input and output

| Adapter | Session ID source | Output form |
|---|---|---|
| `claude-code` | `session_id` | `{hookSpecificOutput?, systemMessage?}`. Ignores `stop_hook_active`. |
| `codex` | `session_id` (required) | `{continue, systemMessage, decision, reason, hookSpecificOutput}`. Stop events get no extra context. |
| `cursor` | `conversation_id`, `generation_id` or `id`. `cwd` is `workspace_roots[0]`. A `command` without `tool_name` becomes the Bash tool. | `{continue}` |
| `kimi` | `session_id` (required). `path` becomes `file_path`. Response is `tool_response`, then `tool_output`, then `error`. | Plain text |
| `windsurf` | `trajectory_id` or `execution_id`. `cwd` from `tool_info.cwd`. | `{continue}` |
| `antigravity-cli` | `conversationId`. The prompt comes from the transcript `USER_INPUT`, unwrapped from `<USER_REQUEST>`. Invocation events become the pseudo-tool `AntigravityProvider`. | `{decision: "deny"}` when blocked, `{injectSteps: [{ephemeralMessage}]}` for context (ANSI removed), otherwise `{}` |
| `grok` | Native `sessionId` (also accepts `session_id`), with `GROK_SESSION_ID` as fallback; `cwd` identifies the project. Normalizes native camelCase and Claude-compatible snake_case tool fields. Native tool results may contain status only. | Passive hook output is ignored by Grok. Startup context is delivered through MCP initialize `instructions` (7.22). |
| `raw` | camelCase or snake_case fields | The handler result unchanged |

## 7. Integration reference

Each entry describes one agent. Section 8 gives the install steps. Entry 7.1 describes the install command that all entries share.

### 7.1 `npx memindex install`

- **Name:** `npx memindex install`
- **Synopsis:** Installs MemIndex for one or more agents.
- **Syntax:** `npx memindex install [--ide <id>] [--provider <name>] [--model <name>] [--runtime worker|server] [--server-url <url>] [--dsh-profile <name>] [--no-auto-start] [--disable-auto-memory] [--status-line|--no-status-line]`
- **Parameters:**

| Name | Type | Required | Default | Constraints |
|---|---|---|---|---|
| `--ide` | string | No | detected agents, else `claude-code` | One id from section 3. |
| `--provider` | string | No | prompt | `claude`, `codex`, `gemini`, `openrouter` or `host`. |
| `--model` | string | No | current setting | Must not be empty. Used with the Codex provider. |
| `--runtime` | string | No | `worker` | `worker` or `server`. `pi` and `dsh` refuse `server`. |
| `--server-url` | string | With `--runtime server` | none | Server base URL. |
| `--dsh-profile` | string | No | `web` | Matches `^[a-zA-Z0-9][a-zA-Z0-9._-]*$`. |
| `--no-auto-start` | flag | No | off | Skips starting the worker. |
| `--disable-auto-memory` | flag | No | off | Sets `CLAUDE_CODE_DISABLE_AUTO_MEMORY=1` in the Claude settings file. |
| `--status-line` / `--no-status-line` | flag | No | asked on a terminal | Sets, or skips, the status line that shows "memory: saved N min ago" and turns red as "MEMORY NOT SAVING" when saving stops. An existing `statusLine` is never replaced. |

- **Behavior:**
  1. The command selects agents from `--ide` or by detection.
  2. It runs one installer for each selected agent.
  3. If every installer fails, the command stops with an error. If some fail, it reports a partial install.
- **Output:** One result line for each agent, for example "Cursor: hooks + MCP installed OK".
- **Errors:**

| Condition | Result |
|---|---|
| All selected agents fail | The command aborts. |
| One agent fails | The command reports that agent and continues. |
| `--runtime server` with `pi` or `dsh` | The installer for that agent refuses. |

- **Side effects:** Each installer writes the files listed in its entry. Section 8 lists them.
- **Security:** Provider keys are not printed. Installers keep other settings in the files they edit.
- **Example:** `npx memindex install --ide cursor`
- **Related:** 7.2 to 7.21.

### 7.2 Claude Code

- **Name:** `claude-code`
- **Synopsis:** Registers the MemIndex plugin with Claude Code.
- **Syntax:** `npx memindex install --ide claude-code`
- **Parameters:** `--disable-auto-memory` (flag, optional, default off). See 7.1.
- **Behavior:**
  1. The installer places the plugin in `<Claude config>/plugins/marketplaces/memindex`. The Claude config folder is `CLAUDE_CONFIG_DIR`, default `~/.claude`.
  2. It writes a marketplace entry to `plugins/known_marketplaces.json` with `autoUpdate: false`.
  3. It writes the plugin `memindex@memindex` to `plugins/installed_plugins.json` with scope `user` and the cache path of the plugin version.
  4. It sets `enabledPlugins["memindex@memindex"]` to `true` in the Claude `settings.json`.
  5. It checks that `plugin/hooks/hooks.json` has a synchronous `PreCompact` hook that runs `hook claude-code summarize`. If the check fails, it stops with "Run `npx memindex repair`."
- **Output:** "Claude Code: plugin registered OK".
- **Errors:**

| Condition | Result |
|---|---|
| `PreCompact` hook missing or asynchronous | "Claude Code: hook installation failed". |

- **Side effects:** Writes the three Claude files above. With `--disable-auto-memory`, adds `CLAUDE_CODE_DISABLE_AUTO_MEMORY` set to `1` to the `env` block of `settings.json`. Other settings stay. With the status line accepted and no `statusLine` set, adds `statusLine` (`node "<plugin dir>/scripts/statusline.cjs"`).
- **Security:** None.
- **Example:**
  - Command: `npx memindex install --ide claude-code`
  - Capture uses the 10 registrations in 6.1: prompts, tool calls (including failed tool calls), turn ends, compaction and session end.
  - Recall uses the `context` hook, the `file-context` hook and the `mcp-search` MCP server in `plugin/.mcp.json`.
  - The plugin also ships 14 memory skills (section 9).
  - Known limit: a resumed session gets no new timeline unless Endless Mode applies (5.1).
- **Related:** 5.1 to 5.9, 6.1, 8.2.

### 7.3 Codex CLI

- **Name:** `codex-cli`
- **Synopsis:** Registers the MemIndex plugin marketplace with Codex and enables hooks.
- **Syntax:** `npx memindex install --ide codex-cli`
- **Parameters:** None beyond 7.1.
- **Behavior:**
  1. The installer needs the `codex` command, version 0.128.0 or later, for plugin marketplaces. On macOS it also looks inside the installed Codex application bundles.
  2. It runs `codex plugin marketplace add <root>`. If a marketplace with the same name has a different source, it swaps it for the new one.
  3. It runs `codex plugin add` for `memindex-hooks@memindex-local` (the hooks) and then `memindex@memindex-local` (skills and search).
  4. It edits `~/.codex/config.toml`: sets `[features] hooks = true` and `enabled = true` for both plugins. It disables earlier plugin ids and removes a stale `mcp-search` server block.
  5. It removes the MemIndex block from `~/.codex/AGENTS.md` and removes AGENTS-mode context from the Codex transcript watch config.
  6. It checks whether Codex trusts the MemIndex hooks. On a terminal it offers to trust new or changed hooks, with yes selected by default. With `--yes` it trusts them without asking. Without a terminal and without `--yes`, it prints `npx memindex codex trust-hooks` and leaves trust unchanged.
- **Output:** "Codex CLI: hooks registered OK — trust them once in interactive codex or with /hooks (codex exec skips untrusted hooks)".
- **Errors:**

| Condition | Result |
|---|---|
| `codex` missing or older than 0.128.0 | The installer fails. |

- **Side effects:** Edits `~/.codex/config.toml` and `~/.codex/AGENTS.md`. The plugin files are `plugin/.codex-plugin/plugin.json` (skills `./skills/`, MCP `./.mcp.json`), `integrations/codex-hooks/` (the hooks) and `.agents/plugins/marketplace.json` (marketplace `memindex-local`, plugins `memindex` and `memindex-hooks`).
- **Security:** Codex records no memory until the MemIndex hooks are trusted. Declining leaves trust unchanged. One approval lasts through MemIndex updates. Codex ties an approval to the plugin that holds the hooks, and those are a small launcher that stays the same between releases. So Codex does not ask again when an update changes MemIndex's own code; it asks only when the launcher changes. Only hooks whose key starts with `memindex-hooks@` or `memindex@` can be trusted by MemIndex; other plugins' hooks are left alone. If trust cannot be checked, the installer says why and continues without claiming success.
- **Example:**
  - Command: `npx memindex install --ide codex-cli`
  - Capture uses the 7 registrations in 6.2.
  - Recall uses `context`, `subagent-context` and the `mcp-search` MCP server.
  - Hooks record top-level Codex sessions.
  - A transcript watch records subagent sessions only when `MEMINDEX_CODEX_SUBAGENT_INGESTION` is `true`.
- **Related:** 5.10, 6.2, 8.3.

### 7.4 Cursor

- **Name:** `cursor`
- **Synopsis:** Writes Cursor hooks and an MCP entry.
- **Syntax:** `npx memindex install --ide cursor`, or `node scripts/worker-service.cjs cursor install|uninstall|status [project|user|enterprise]`
- **Parameters:**

| Name | Type | Required | Default | Constraints |
|---|---|---|---|---|
| target | string | No | `user` for `install --ide` | `project` (`./.cursor`), `user` (`~/.cursor`) or `enterprise` (macOS `/Library/Application Support/Cursor`, Linux `/etc/cursor`, Windows `%ProgramData%\Cursor`). |

- **Behavior:**
  1. `install --ide cursor` runs the `user` install. It writes `~/.cursor/hooks.json` (see 6.4).
  2. It writes `~/.cursor/mcp.json` with the server `memindex`: command `node`, argument the path of `mcp-server.cjs`.
  3. The `project` target also writes `.cursor/rules/memindex-context.mdc` (always applied) and records the project in `<data directory>/cursor-projects.json`. After each stored session summary, the worker refreshes that rules file from `GET /api/context/inject?project=`. It skips the MemIndex source folder.
  4. Uninstall removes `hooks.json`, old script files and the project context file.
- **Output:** "Cursor: hooks + MCP installed OK". If MCP setup fails: "hooks installed; MCP setup failed — run `npx memindex mcp`".
- **Errors:**

| Condition | Result |
|---|---|
| Hook install fails | "Cursor: hook installation failed". |
| MCP write fails | A warning. Hooks stay installed. |

- **Side effects:** Files named above.
- **Security:** None.
- **Example:**
  - Command: `npx memindex install --ide cursor`
  - Capture: prompts, MCP calls, shell commands, file edits and stops.
  - Recall: the `context` hook output, and the rules file only for a `project` install.
  - The plugin package `integrations/cursor` (hooks, `mcp.json` with servers `memindex-local` and `memindex-remote`, and skills `install`, `mem-search`) installs from the plugin store as `memindex-cursor`.
  - `memindex-remote` reads `MEMINDEX_MCP_URL` and `MEMINDEX_MCP_TOKEN`.
- **Related:** 5.8, 6.4, 8.4.

### 7.5 Windsurf

- **Name:** `windsurf`
- **Synopsis:** Writes Windsurf hooks and a rules file snapshot.
- **Syntax:** `npx memindex install --ide windsurf`
- **Parameters:** None beyond 7.1.
- **Behavior:**
  1. The installer writes or merges `~/.codeium/windsurf/hooks.json` with the five events in 6.5. It refuses to overwrite corrupt JSON.
  2. It writes `<cwd>/.windsurf/rules/memindex-context.md`, up to 6,000 characters, cut with a note when longer.
  3. It records the workspace in `<data directory>/windsurf-projects.json`.
  4. Uninstall removes only MemIndex entries.
- **Output:** "Windsurf: hooks installed OK".
- **Errors:**

| Condition | Result |
|---|---|
| `hooks.json` is not valid JSON | The installer stops and leaves the file. |

- **Side effects:** Files named above.
- **Security:** None.
- **Example:**
  - Command: `npx memindex install --ide windsurf`
  - Capture: prompts, file writes, shell commands, MCP calls and Cascade responses.
  - Recall: the rules file only.
  - Nothing updates that file after install, so it is a snapshot.
  - No context hook is registered for Windsurf.
- **Related:** 6.5, 8.5.

### 7.6 Kimi

- **Name:** `kimi`
- **Synopsis:** Writes a managed hook block and an MCP entry for Kimi Code.
- **Syntax:** `npx memindex install --ide kimi` or `npx memindex kimi install|status|uninstall`
- **Parameters:** None beyond 7.1. `KIMI_CODE_HOME` (environment variable, default `~/.kimi-code`) sets the config folder.
- **Behavior:**
  1. The installer makes a backup `config.toml.bak-YYYYMMDD` once each day.
  2. It writes a block between the lines `# >>> memindex kimi hooks (managed by memindex; do not edit) >>>` and `# <<< memindex kimi hooks <<<` in `$KIMI_CODE_HOME/config.toml`. The block holds 7 `[[hooks]]` rules (6.6).
  3. It adds the server `mcp-search` to `$KIMI_CODE_HOME/mcp.json`. It keeps an existing entry.
  4. Uninstall removes the block and the MemIndex MCP entry.
- **Output:** "Kimi Code: hooks + MCP installed OK". If MCP setup fails: "run `npx memindex kimi install`".
- **Errors:**

| Condition | Result |
|---|---|
| Hook write fails | "Kimi Code: hook installation failed". |

- **Side effects:** Files named above.
- **Security:** None.
- **Example:**
  - Command: `npx memindex install --ide kimi`
  - Capture: prompts, tool calls, failed tool calls, stops and compaction.
  - Recall: `session-init-context` injects context through the prompt hook output.
  - It injects once for each session and again after compaction.
  - Kimi does not use `SessionStart` output, so the prompt hook carries the context.
  - The agent also has the MCP tools.
- **Related:** 5.3, 6.6, 8.6.

### 7.7 Antigravity

- **Name:** `antigravity`
- **Synopsis:** Writes Antigravity CLI hooks and MCP entries.
- **Syntax:** `npx memindex install --ide antigravity` or `npx memindex antigravity-cli install|status|uninstall`
- **Parameters:** None beyond 7.1.
- **Behavior:**
  1. The installer writes the named hook `memindex` to `~/.gemini/config/hooks.json` with the five events in 6.7. It keeps other hooks.
  2. Commands use plain forward-slash paths because the agent splits commands on spaces. On Windows, a path with spaces becomes an 8.3 short path. On other systems the installer warns about spaces.
  3. It writes the MCP server `memindex` to `~/.gemini/antigravity/mcp_config.json` and `~/.gemini/config/mcp_config.json`.
  4. It writes no context file. The `SessionStart` hook injects context as an `ephemeralMessage` step: agy 1.5.25 drops a SessionStart output that holds a `systemMessage` step, memory included, so no visible start-up line is possible yet. It removes the empty placeholder older installs wrote to `~/.gemini/GEMINI.md` and `~/.agents/rules/memindex-context.md`, and links each MemIndex skill into `~/.agents/skills` so it is listed under `/`.
  5. It refuses to overwrite corrupt JSON. Uninstall removes only MemIndex entries.
  6. When Claude's plugin manager installs a new MemIndex version, the plugin's Setup step (`version-check.js`) points the `memindex` hooks in `~/.gemini/config/hooks.json`, the `memindex` search server entries in both `mcp_config.json` files and the MemIndex skill links in `~/.agents/skills` (only those named in `~/.agents/skills/.memindex-links.json`) at the new version, so clearing an old version folder does not cut Antigravity off.
- **Output:** "Antigravity: hooks + MCP installed OK".
- **Errors:**

| Condition | Result |
|---|---|
| Corrupt JSON in a target file | The installer stops. |

- **Side effects:** Files named above.
- **Security:** None.
- **Example:**
  - Command: `npx memindex install --ide antigravity`
  - Capture: tool calls before and after execution, each invocation and stops.
  - Recall: live, through `injectSteps` returned by the `SessionStart` `context` hook (the `PreInvocation` hook on agy older than 1.2.7).
  - The `SessionStart` limit of 30 s applies.
- **Related:** 6.7, 6.8, 8.7.

### 7.8 OpenCode

- **Name:** `opencode`
- **Synopsis:** Installs a plugin file and an MCP entry for OpenCode.
- **Syntax:** `npx memindex install --ide opencode`
- **Parameters:** None beyond 7.1.
- **Behavior:**
  1. The installer runs `opencode --version`. OpenCode 1.3.4 or later is required. Older versions get an error that asks you to update.
  2. It copies `dist/opencode-plugin/index.js` to `<OpenCode config>/plugins/memindex.js`. The config folder is `~/.config/opencode`.
  3. For OpenCode 1.x it adds `./plugins/memindex.js` to the `plugin` array in `opencode.json`. OpenCode 2.x loads the plugin file from its plugin folder, so for 2.x the installer removes any such entry.
  4. It adds `mcp.memindex` to `opencode.json` as `{type: "local", command: [<node>, <mcp-server.cjs>]}`. Other MCP servers stay.
  5. It removes an old MemIndex block from `AGENTS.md` in the config folder.
  6. Uninstall removes the plugin file, the plugin reference and the MCP entry.
- **Output:** "OpenCode: plugin installed OK". Partial results: "plugin installed; MCP registration incomplete" and "old AGENTS.md memory block left in place".
- **Errors:**

| Condition | Result |
|---|---|
| OpenCode older than 1.3.4 | The installer fails. |
| Built plugin file missing | "Could not find built OpenCode plugin bundle." |
| `mcp-server.cjs` not found | Partial install. Run the install again after you restore the build. |

- **Side effects:** Files named above.
- **Security:** Worker writes send `X-Memindex-Secret` (4.10).
- **Example:**
  - Command: `npx memindex install --ide opencode`
  - The plugin has two adapters (OpenCode 1 and 2) over one core. The plugin id is `memindex`.
  - Capture: each tool run (`tool.execute.after` or `execute.after`).
  - The names `read`, `write` and `edit` become `Read`, `Write` and `Edit`. The argument `patchText` becomes `patch`.
  - Capture: each user prompt (`POST /api/sessions/init`) and the assistant text.
  - Capture: a summary when a turn ends or a session compacts (`POST /api/sessions/summarize`).
  - Tool responses are cut to 1,000 characters.
  - Recall: `GET /api/context/inject?cwd=...&platformSource=opencode`, added to the system prompt once for each session.
  - The plugin fetches the context again after compaction. It retries a failed fetch after 60 s.
  - Search tool: `memindex_search` calls `GET /api/search/observations?query=...&limit=10`.
  - Limits: each request has a 5 s timeout.
  - When the worker refuses a connection, the plugin retries in the background after 0.5, 1, 2, 3 and 4 s.
- **Related:** 4.10, 8.8.

### 7.9 OpenClaw

- **Name:** `openclaw`
- **Synopsis:** Installs the MemIndex memory plugin into OpenClaw.
- **Syntax:** `npx memindex install --ide openclaw`
- **Parameters:** Plugin config in `plugins.entries.memindex.config` (see Behavior).
- **Behavior:**
  1. The installer copies `integrations/openclaw/dist` to `~/.openclaw/extensions/memindex/dist`. It also copies `openclaw.plugin.json` and the `skills/` folder, and writes a `package.json` with `openclaw.extensions` set to `["./dist/index.js"]`.
  2. It edits `~/.openclaw/openclaw.json`: `plugins.slots.memory` is `memindex`, and `plugins.entries.memindex` is `{enabled: true, config: {workerPort, project: "openclaw", syncMemoryFile: true}}`. Existing values stay.
  3. Uninstall removes the extension and the entries.
  4. The manifest `openclaw.plugin.json` has id `memindex` and kind `memory`. Its config keys are `syncMemoryFile` (default `true`), `syncMemoryFileExclude`, `workerPort` (schema default 38777), `workerHost` (`127.0.0.1`), `project` (`openclaw`) and `observationFeed` (`enabled`, `channel`, `to`, `botToken`, `emojis`).
- **Output:** "OpenClaw: plugin installed OK".
- **Errors:**

| Condition | Result |
|---|---|
| Install fails | "OpenClaw: plugin installation failed". |

- **Side effects:** Files named above.
- **Security:** Writes send `X-Memindex-Secret`. The Telegram bot token is read from plugin config.
- **Example:**
  - Command: `npx memindex install --ide openclaw`
  - Events:

  | OpenClaw event | Behavior |
  |---|---|
  | `session_start`, `after_compaction`, `before_agent_start` | `POST /api/sessions/init` for project `openclaw` or `openclaw-<agentId>`. A 2 s guard drops duplicates. |
  | `before_prompt_build` | Returns `appendSystemContext` from `GET /api/context/inject?projects=...`, cached 60 s. Skipped for agents in `syncMemoryFileExclude` or when `syncMemoryFile` is `false`. |
  | `after_tool_call` | Sends `POST /api/sessions/observations` without waiting. The response is cut to 1,000 characters. Errors start "Error: ". `read`, `write`, `edit` become `Read`, `Write`, `Edit`. `memory_*` tools are skipped. |
  | `agent_end` | `POST /api/sessions/summarize`. |
  | `message_received`, `session_end`, `gateway_start` | State tracking and reset only. |

  - Commands: `/memindex_feed [on|off]`, `/memindex-search <query> [limit]`, `/memindex-recent [project] [limit]`, `/memindex-timeline <query> [before] [after]`, `/memindex_status`.
  - Feed: the service `memindex-observation-feed` reads the worker stream `/stream`.
  - It sends new observations to `telegram`, `discord`, `signal`, `slack`, `whatsapp`, `imessage` or `line`.
  - Detailed messages (types `security_alert`, `security_note`, `sensitive`, `bugfix`, `decision`) have up to 2,200 characters. Compact messages have up to 900 characters.
  - Limits: a circuit breaker opens for 30 s after 3 failures. The plugin sets no timeout on its requests.
  - The plugin provides memory capture and search; it ships no separate skills.
- **Related:** 4.10, 8.9.

### 7.10 OMP

- **Name:** `omp`
- **Synopsis:** Installs a hook script for OMP.
- **Syntax:** `npx memindex install --ide omp`
- **Parameters:** `PI_CODING_AGENT_DIR` (environment variable, default `~/.omp/agent`) sets the OMP folder.
- **Behavior:**
  1. The installer copies `integrations/omp/hooks/memindex.ts` to `<OMP folder>/hooks/pre/memindex.ts`. It reads the source from the marketplace folder, or from the current folder when `MEMINDEX_DEV_HOOK_SOURCE=1`.
  2. Uninstall removes that file.
- **Output:** "OMP: hooks installed OK".
- **Errors:**

| Condition | Result |
|---|---|
| Hook source not found | "OMP: hook installation failed". |

- **Side effects:** One file.
- **Security:** Writes send `X-Memindex-Secret`. The hook sends the working folder, never a project name. A reply `project_excluded` stops all sends.
- **Example:**
  - Command: `npx memindex install --ide omp`
  - Events:

  | OMP event | Worker call |
  |---|---|
  | `session_start` | Creates the ID `omp-<pid>-<uuid>`. |
  | `before_agent_start` | `POST /api/sessions/init` with `{contentSessionId, prompt, platformSource: "omp", cwd}`. Calls run in order. |
  | `tool_result` | `POST /api/sessions/observations`. Response cut to 1,000 characters. Waits for the prompt init. Skips `memory_*`. |
  | `agent_end` | Keeps the last assistant text. |
  | `context` | `GET /api/context/inject?cwd=...&platformSource=omp`, cached 60 s. Adds one system message. |
  | `session_switch`, `session_branch`, `session_compact` | `POST /api/sessions/summarize` for the old session and a new ID. |
  | `session_shutdown` | `POST /api/sessions/summarize`, then resets. |

  - Limits: each request has a 5 s timeout. A circuit breaker opens for 30 s after 3 failures.
- **Related:** 4.10, 8.10.

### 7.11 Hermes

- **Name:** `hermes`
- **Synopsis:** Installs a MemIndex memory provider plugin for Hermes Agent.
- **Syntax:** `npx memindex install --ide hermes`
- **Parameters:** `HERMES_HOME` (environment variable, default `~/.hermes`, or `%LOCALAPPDATA%\hermes` on Windows).
- **Behavior:**
  1. The installer copies `__init__.py`, `client.py`, `plugin.yaml` and `README.md` to `$HERMES_HOME/plugins/memindex/`.
  2. It sets `memory.provider: memindex` in `config.yaml` and adds `mcp_servers.memindex` (node and the `mcp-server.cjs` path, plus `MEMINDEX_DATA_DIR` when set). It keeps an existing `mcp_servers.memindex` that it does not own.
  3. It writes `.memindex-install.json` in the plugin folder. The file records the earlier provider so uninstall restores it.
  4. It refuses a config shape it cannot edit. `config.yaml` keeps its permissions.
- **Output:** "Hermes Agent: memory provider installed OK".
- **Errors:**

| Condition | Result |
|---|---|
| Config shape not editable | The installer stops. |

- **Side effects:** Files named above. `plugin.yaml` sets name `memindex`, version `1.0.0`, kind `exclusive`, `requires_hermes: ">=0.21"` and the hook `post_tool_call`.
- **Security:** Writes send `X-Memindex-Secret`. The client removes the tags `<private>`, `<memory-context>` and `<system-reminder>`.
- **Example:**
  - Command: `npx memindex install --ide hermes`
  - Capture: `on_turn_start` records the prompt.
  - Capture: `post_tool_call` records tool calls from the primary session.
  - It skips the tools `memory`, `mem_search`, `save_memory`, `memory_*` and any name that contains `memindex`.
  - Capture: `on_memory_write` (add or replace) calls `POST /api/memory/save`.
  - Capture: `on_session_end` and `on_session_switch` call `/api/sessions/summarize`.
  - Contexts that are not the primary agent get recall only.
  - Recall: `system_prompt_block` reads `GET /api/context/inject?cwd=` (up to 6,000 characters).
  - Recall: `prefetch` calls `POST /api/context/semantic {q, cwd, limit: 5}` for queries of 20 or more characters (up to 4,000 characters).
  - The platform source is `hermes`.
  - Limits: writes use one background thread with a queue of 1,000 items and a 5 s timeout. Reads time out after 3 s.
  - A breaker opens for 30 s after 3 failures. Tool responses are cut to 1,000 characters.
  - In server runtime the client uses `/v1/sessions/start`, `/v1/events`, `/v1/sessions/{id}/end`, `/v1/memories` and `/v1/context`.
  - The client honors `MEMINDEX_EXCLUDED_PROJECTS`.
- **Related:** 4.10, 8.11.

### 7.12 Pi

- **Name:** `pi`
- **Synopsis:** Installs the MemIndex extension for Pi.
- **Syntax:** `npx memindex pi install|status|uninstall` or `npx memindex install --ide pi`
- **Parameters:** `PI_CODING_AGENT_DIR` (environment variable, default `~/.pi/agent`).
- **Behavior:**
  1. The installer copies `dist/pi-extension/index.js` to `<Pi folder>/extensions/memindex/index.js`.
  2. It writes `package.json` (`{"name":"@memindex/pi","private":true,"type":"module"}`) and five attribution files (three license and notice text files, `TYPEBOX-LICENSE.txt` and `TYPEBOX-PROVENANCE.json`). It checks each attribution against its package source before it writes anything.
  3. It refuses `--runtime server`.
- **Output:** "Pi: extension files installed; automatic capture is unverified. Pi 0.79.6 provides manual recall only."
- **Errors:**

| Condition | Result |
|---|---|
| Built bundle or attribution source missing | "Pi: extension installation failed". |
| Unknown action | Usage line `npx memindex pi install|status|uninstall`. |

- **Side effects:** Files named above.
- **Security:** Writes send `X-Memindex-Secret`.
- **Example:**
  - Command: `npx memindex pi install`
  - Known limit: the installer text says capture is source-reviewed for Pi 1.0.2 and 1.0.4 but not verified.
  - Events `session_start`, `session_switch`, `session_fork`: fetch context with `GET /api/context/inject?cwd=...&platform_source=pi`.
  - Event `context_with_system`: check that `GET /api/sessions/native-prompt-capability` returns `nativePromptId` 1.
  - It then posts `POST /api/sessions/init` with the prompt entry ID. It adds the context inside `<memindex-context>` tags to the system message.
  - Event `tool_result`: `POST /api/sessions/observations` with the response cut to 100,000 characters. Tools named `mem_*` are skipped.
  - Events `agent_end`, `session_before_compact`, `session_shutdown`: `POST /api/sessions/summarize`.
  - Tool `mem_search`: `query`, `limit` (1 to 50, default 10).
  - Tool `mem_timeline`: exactly one of `anchor` or `query`; `depth_before` and `depth_after` (0 to 50); `project`.
  - Tool `mem_get_observations`: `ids` (1 to 100 values).
  - Limits: each request has a 5 s timeout. If the worker refuses a connection, the extension starts it (15 s).
  - On failure the extension shows one notice: "MemIndex is unavailable. Run npx memindex doctor." 
- **Related:** 4.10, 8.12.

### 7.13 DeepSeek Harness

- **Name:** `dsh`
- **Synopsis:** Installs the MemIndex plugin into DeepSeek Harness and a transcript watch.
- **Syntax:** `npx memindex install --ide dsh [--dsh-profile <name>]`
- **Parameters:** `--dsh-profile` (string, optional, default `web`).
- **Behavior:**
  1. The installer needs `dsh` and `pnpm`.
  2. It runs `dsh plugin --profile <profile> add --workspace-root <integrations/dsh folder>` with a 120 s timeout.
  3. It records installed profiles in `<data directory>/integrations/dsh.json`.
  4. It adds a transcript watch to the config at `MEMINDEX_TRANSCRIPTS_CONFIG_PATH`: `{name: "dsh", path: "<DSH_HOME or ~/.dsh>/sessions", schema: "dsh", startAtEnd: true, managedBy: "memindex"}`. The schema is `integrations/dsh/transcript-schema.json`. An existing watch with the `dsh` schema is reused.
  5. Uninstall runs `dsh plugin remove` for each recorded profile, removes the managed watch and deletes the record file.
  6. It refuses `--runtime server`.
- **Output:** "DeepSeek Harness: native memory installed". Exit code 2 means the plugin is installed but transcript capture is off (`MEMINDEX_TRANSCRIPTS_ENABLED=false`) or incomplete.
- **Errors:**

| Condition | Result |
|---|---|
| `dsh` or `pnpm` missing | "DeepSeek Harness: installation failed". |
| Invalid profile name | The installer rejects it. |

- **Side effects:** Files named above.
- **Security:** Plugin calls to write routes send `X-Memindex-Secret`.
- **Example:**
  - Command: `npx memindex install --ide dsh`
  - Capture: the worker records the DSH transcripts through the transcript watch.
  - Plugin options: `project` (empty), `platformSource` (empty), `timeoutMs` (30,000), `dedupe` (`true`), `injectContext` (`true`), `ingest` (`false`), `summarize` (`false`), `toolFilter.names` (`read`, `write`, `edit`, `bash`).
  - Option `baseUrl` (empty) falls back to `DSH_MEM_BASE_URL`, then to the local worker.
  - Recall: on `agent/created` the plugin injects a briefing from `GET /api/context/inject` as a user message.
  - With `ingest` on, `tools/result` saves `[<tool>] <text>` through `POST /api/memory/save`.
  - With `summarize` on, `agent/turn-stopping` calls `POST /api/sessions/summarize`.
  - Tools: `mem_search`, `mem_timeline`, `mem_get_observations`, `mem_save`, `mem_context`.
  - The plugin registers the skill `mem-search`.
- **Related:** 4.10, 8.13.

### 7.14 T3 Code

- **Name:** `t3code`
- **Synopsis:** Installs hooks and MCP into the Codex, Claude Code and Antigravity providers that T3 Code uses.
- **Syntax:** `npx memindex install --ide t3code`; `npx memindex t3code status|uninstall [--settings <path>]`
- **Parameters:**

| Name | Type | Required | Default | Constraints |
|---|---|---|---|---|
| `--settings` | path | No | `<T3CODE_HOME or ~/.t3>/userdata/settings.json` | Settings file of T3 Code. |
| `MEMINDEX_T3CODE_SETTINGS_PATH` | environment variable | No | none | Overrides the settings path. |

- **Behavior:**
  1. The installer checks that the plugin bundle exists.
  2. It reads the T3 Code settings and finds enabled providers with driver `codex`, `claudeAgent` or `antigravity`. Other drivers are skipped. A managed Codex uses its own binary from the T3 `tools/codex` folder.
  3. It rejects launch arguments that turn MemIndex off (for Claude: a `--setting-sources` without `user`, `--strict-mcp-config`, `--disable-all-hooks`; for Codex: `--disable hooks` and config overrides that set hooks or the plugin to `false`).
  4. For a Codex provider it installs the plugin as in 7.3, into the provider home. For a Claude provider it adds the `memindex` marketplace (if absent), runs `plugin install memindex@memindex --scope user` and enables it.
  5. T3 Code runs Antigravity from a profile folder of its own, `<T3CODE_HOME or ~/.t3>/userdata/providers/antigravity/<sha256 of the provider id>`. It links your Antigravity rules and MCP servers there, but not your hooks. For an Antigravity provider the installer adds the MemIndex hooks to `config/hooks.json` in that folder and the MCP server to `~/.gemini/config/mcp_config.json`. Hooks you already have there stay. T3 Code does not use Antigravity to write thread titles and commit messages while its profile has any hook or MCP server.
  6. A provider whose program is not found is skipped with a line that says so.
  7. It skips a provider home that it already handled. Each provider command has a 30 s timeout.
- **Output:** One line for each provider, "T3 Code <id>: hooks + MCP registered in <home>". Then "Restart T3 Code and start a new thread."
- **Errors:**

| Condition | Result |
|---|---|
| No enabled Codex, Claude or Antigravity provider | Error "No enabled Codex, Claude Code or Antigravity provider found in T3 Code settings." |
| No enabled provider's program is found | Error "None of the programs for the providers enabled in T3 Code was found." |
| One provider fails | That line shows the error. The command exits with code 1. |
| Settings file missing | The command asks you to open T3 Code once, or set `MEMINDEX_T3CODE_SETTINGS_PATH`. |

- **Side effects:** Edits the provider homes (`CODEX_HOME`, `CLAUDE_CONFIG_DIR`, defaults `~/.codex`, `~/.claude`), the Antigravity profile folder and `~/.gemini/config/mcp_config.json`. Uninstall leaves a `hooks.json` that is a link alone and says so. It also leaves the MCP server, which Antigravity outside T3 Code shares; `npx memindex antigravity-cli uninstall` removes it.
- **Security:** Provider environment values that are marked sensitive are not copied.
- **Example:**
  - Command: `npx memindex install --ide t3code`
  - Capture and recall are those of the provider agent (7.2 or 7.3).
- **Related:** 7.2, 7.3, 8.14.

### 7.15 Grok Bot

- **Name:** `grok-bot`
- **Synopsis:** Configures a transcript watch for each Grok Bot agent that writes transcript files. A Grok Bot has two kinds of agent. One writes `agent-transcripts/<agentId>/*.jsonl` files MemIndex can watch. The other keeps its chats in `agents/<agentId>/store.db` and writes no transcript files; its chats cannot be recorded on this machine, but it can search memory and save notes with the `save_memory` tool.
- **Syntax:** `npx memindex install --ide grok-bot`
- **Parameters:** `GROK_BOT_AGENT_DATA` (environment variable, optional) sets the agent data root.
- **Behavior:**
  1. The installer finds the agent data root. It uses `GROK_BOT_AGENT_DATA`, else the first of `~/.grok-bot`, `$XDG_DATA_HOME/grok-bot` (default `~/.local/share/grok-bot`), three `Application Support` folders on macOS and `/home/box` that holds an `agents` folder together with an `agent-transcripts` folder or at least one `agents/<agentId>/store.db`. Else it uses `<cwd>/agent-data` or the current folder.
  2. It sorts each agent. An agent with at least one `agent-transcripts/<agentId>/*.jsonl` file is recorded. An agent with a `store.db` and no transcript file is not: an empty `agent-transcripts/<agentId>` folder does not count, because older versions of the installer created them. An agent with neither (a new bot) is watched, because it may write transcripts later. Agents named `sand-subagent-*` are skipped.
  3. It adds the schema `grok-bot` to the transcript watch config and one watch for each recorded or new agent. Each watch has `path` `<root>/agent-transcripts/<agentId>/*.jsonl`, `startAtEnd: true` and a project named `memindex_work_<folder-slug>`. With no agents, one watch covers `agent-transcripts/*.jsonl`. Every earlier `grok-bot` watch is replaced, so one left by an older version for an agent that cannot be recorded is removed. Other watches are not touched.
  4. It creates a transcript folder and a project folder only for the agents it watches. When no agent can be watched it creates no config file, no transcript folder and no watch.
  5. With `--provider host`, the install sets the host observer provider for Grok Bot.
  6. `npx memindex update` does not set up Grok Bot again, so it neither adds a watch nor creates folders. `npx memindex uninstall` does not remove the watch; delete the `grok-bot` entries from the transcript watch config by hand.
- **Output:** For a bot that writes transcripts: "Grok Bot: transcript watch installed OK". For a bot that cannot be recorded: "Grok Bot: chats on this Grok Bot cannot be recorded on this machine, so no transcript watch was installed." followed by the standing instruction to give the bot: "Before you start work, search MemIndex for what earlier work on this project learned. When you finish, call the save_memory tool with what you did, what you decided and why." It also says to run setup again if the bot writes transcript files later, because a bot that has not chatted yet can look the same. When a bot has both kinds of agent, the watch is installed for the agents that write transcripts and the rest are named.
- **Doctor:** `npx memindex doctor` prints a `Grok Bot` warning with the same text for each agent that cannot be recorded. It is a warning, not an error. When no other tool is installed or set up on the machine, the `Note writer` check reads "not needed", so a missing AI sign-in is not reported; setup and `npx memindex status` print no "Chats are recorded, but no notes are being written" warning. When any other tool is installed or set up, both checks work as usual.
- **Errors:**

| Condition | Result |
|---|---|
| Config write fails | "Grok Bot: transcript watch installation failed". |

- **Side effects:** Writes the transcript watch config (`<data directory>/transcript-watch.json`) and the project folders of watched agents.
- **Security:** `MEMINDEX_MCP_TOKEN` is the bearer token for the remote MCP server.
- **Example:**
  - Command: `npx memindex install --ide grok-bot`
  - Capture: for a bot that writes transcripts, user messages, assistant text, tool use and tool results from the transcript files. Grok Bot has no hooks. For a bot that cannot be recorded, only what the bot saves with `save_memory`.
  - Plugin package `integrations/grok-bot` installs from the plugin store as `memindex-grok-bot`.
  - It holds `mcp.json` (servers `memindex-local` and `memindex-remote`) and the skills `install`, `host-observer`, `mem-search`.
- **Related:** 8.15.

### 7.16 Cowork

- **Name:** `memindex-cowork` (package `integrations/cowork`)
- **Synopsis:** A hook package that sends events to an HTTP server you configure.
- **Syntax:** `node "${CLAUDE_PLUGIN_ROOT}/scripts/memindex-hook.mjs" <context|session-init|observation|agent-context|subagent-stop|summarize|session-end>`
- **Parameters:**

| Name | Type | Required | Default | Constraints |
|---|---|---|---|---|
| `apiBase` (or `MEMINDEX_API_BASE`) | string | Yes | empty | Without it every hook does nothing. |
| `apiKey` (or `MEMINDEX_API_KEY`) | string | Yes | empty | Sent as a bearer token. |
| `userId` (or `MEMINDEX_USER_ID`) | string | No | empty | Sent in the user-id request header of the package. |
| `inject.sessionStart` | boolean | No | `true` | Turns session-start injection on or off. |
| `inject.agents` | boolean | No | `true` | Turns agent-prompt injection on or off. |
| `inject.maxChars` | number | No | 6000 | Context length. |
| `capture.skipTools` | array | No | empty | Tool names to skip. |

  The sources are, in order: environment variables, `config.json` in the package, and `~/.memindex/settings.json`.
- **Behavior:**
  1. `SessionStart` (20 s) injects context. It does nothing on a computer where the MemIndex plugin is installed and enabled for Claude Code.
  2. `UserPromptSubmit` (8 s) sends `session-init`. `PostToolUse` (30 s, asynchronous) sends `observation`. `PreToolUse` on `Task|Agent` (15 s) adds relevant observations to the agent prompt. `SubagentStop` (30 s, asynchronous), `Stop` (30 s, asynchronous) and `SessionEnd` (5 s) send their events.
  3. Each event goes to `POST <apiBase>/api/hooks/ingest` as an envelope `{v: 1, platform: "cowork", event, project, session_id, ts, payload}`. The project is `memindex_work_<folder-slug>`, or `memindex_work_root` for a generic folder.
  4. If the server is unreachable, the hook appends the event to `~/.memindex/cowork-spool.jsonl` (file mode 0600). A later successful call sends the file in batches of 200 events, oldest first, and writes the rest back to the file. A reply 404 is dropped.
  5. Context also comes from `<apiBase>/api/mcp` with JSON-RPC.
  6. Each hook exits with code 0.
- **Output:** Context text for injection, or nothing.
- **Errors:**

| Condition | Result |
|---|---|
| No `apiBase` or `apiKey` | The hook does nothing. |
| Server unreachable | The event is spooled. |

- **Side effects:** The spool file.
- **Security:** Text is cut (16,000 characters for large fields, 4,000 for prompts) and redacted before it is sent. The hook removes the tags `<private>`, `<memindex-context>`, `<system_instruction>`, `<system-instruction>`, `<persisted-output>` and `<system-reminder>`. It swaps PEM key blocks, bearer tokens, JWTs, common API key patterns, cookie and authorization values, passwords and URL credentials by the text `[memindex-redacted]`.
- **Example:**
  - Command: `node "${CLAUDE_PLUGIN_ROOT}/scripts/memindex-hook.mjs" context`
  - The package has no default server.
  - The code does not specify which MemIndex server routes accept these calls.
  - The package skills are `mem-search` and `mem-setup`.
- **Related:** 8.16.

### 7.17 Qoder

- **Name:** `qoder` (plugin manifest `plugin/.qoder-plugin/plugin.json`)
- **Synopsis:** A Qoder plugin manifest for the MemIndex hooks, MCP server and skills.
- **Syntax:** None. The code in `src/npx-cli` has no `--ide qoder` option.
- **Parameters:** None.
- **Behavior:**
  1. The manifest points to the skills folder `./skills/`, the MCP file `./qoder.mcp.json` and the hook file `./hooks/qoder-hooks.json`.
  2. `qoder.mcp.json` registers the server `mcp-search`. It finds the plugin through `QODER_PLUGIN_ROOT`, else the marketplace copy `plugins/marketplaces/memindex/plugin` under `CLAUDE_CONFIG_DIR` (default `~/.claude`). It uses the current folder only with `MEMINDEX_DEV_HOOK_SOURCE=1`, after both.
  3. The five hooks are in 6.3.
- **Output:** As the hook events in section 5.
- **Errors:**

| Condition | Result |
|---|---|
| Plugin or dependency missing | The launcher prints a note and writes a no-op, "continuing without memory". |

- **Side effects:** None from MemIndex code. Qoder loads the plugin.
- **Security:** None.
- **Example:**
  - Command: none.
  - Capture: prompts, tool calls and stops.
  - Recall: `context` at `SessionStart`, `file-context` before reads, and MCP.
  - Known limit: the code does not specify how Qoder installs the plugin. The files checked are `src/npx-cli/index.ts` and `src/npx-cli/commands/install.ts`.
- **Related:** 6.3, 8.17.

### 7.18 Copilot CLI

- **Name:** `copilot-cli`
- **Synopsis:** Installs the MemIndex lifecycle hooks and registers the MemIndex MCP server for Copilot CLI.
- **Syntax:** `npx memindex install --ide copilot-cli`
- **Parameters:** None beyond 7.1.
- **Behavior:**
  1. The installer writes `$COPILOT_HOME/hooks/memindex.json` (`~/.copilot/hooks/memindex.json` by default), a file MemIndex owns, with `"version": 1` and one `bash` and `powershell` command per event: `sessionStart` runs `hook copilot-cli context`, `userPromptSubmitted` runs `session-init`, `postToolUse` and `postToolUseFailure` run `observation`, `agentStop` runs `summarize`, `sessionEnd` runs `session-end`. The adapter reads both the camelCase payloads of these events and the snake_case payloads of the PascalCase names. `sessionStart` answers with `{"additionalContext": "..."}`. An existing `memindex.json` that is not MemIndex's own is never overwritten.
  2. The installer writes the server `memindex` (command: the installing `node`; argument: the `mcp-server.cjs` path) under the key `mcpServers` in `~/.copilot/mcp-config.json` (the folder `COPILOT_HOME` names, when set), keeping the servers already there. It also removes the `memindex` entry an earlier release wrote to `~/.github/copilot/mcp.json`.
  3. It writes a placeholder `<cwd>/.github/copilot-instructions.md` ("memindex: Cross-Session Memory ... No context yet"). The file is written once and never refreshed.
- **Output:** "Copilot CLI: hooks + MCP installed OK".
- **Errors:**

| Condition | Result |
|---|---|
| MCP installer not found | "MCP installer not found". |

- **Side effects:** Files named above.
- **Security:** None.
- **Example:**
  - Command: `npx memindex install --ide copilot-cli`
  - Capture: each Copilot tool call (success or failure) becomes an observation from the `copilot-cli` source.
  - Recall: `sessionStart` context and MCP search tools.
- **Related:** 8.18.

### 7.19 Roo Code

- **Name:** `roo-code`
- **Synopsis:** Registers the MemIndex MCP server for Roo Code.
- **Syntax:** `npx memindex install --ide roo-code`
- **Parameters:** None beyond 7.1.
- **Behavior:**
  1. The installer writes the server `memindex` under `mcpServers` in `<cwd>/.roo/mcp.json`.
  2. It writes the placeholder `<cwd>/.roo/rules/memindex-context.md`. It is never refreshed.
- **Output:** "Roo Code: MCP integration installed OK".
- **Errors:** As 7.18.
- **Side effects:** Files named above.
- **Security:** None.
- **Example:**
  - Command: `npx memindex install --ide roo-code`
  - Capture: none.
  - Recall: MCP search tools only.
  - Detection: a VS Code extension whose name contains `roo-code`.
- **Related:** 8.19.

### 7.20 Warp

- **Name:** `warp`
- **Synopsis:** Registers the MemIndex MCP server for Warp.
- **Syntax:** `npx memindex install --ide warp`
- **Parameters:** None beyond 7.1.
- **Behavior:**
  1. The installer writes the server `memindex` under `mcpServers` in `~/.warp/mcp.json`. If `~/.warp/` does not exist, it writes no file. You MUST then add the server in the Warp Drive interface.
  2. It writes the placeholder `<cwd>/WARP.md`. It is never refreshed.
- **Output:** "Warp: MCP integration installed OK".
- **Errors:** As 7.18.
- **Side effects:** Files named above.
- **Security:** None.
- **Example:**
  - Command: `npx memindex install --ide warp`
  - Capture: none.
  - Recall: MCP search tools only.
- **Related:** 8.20.

### 7.21 Goose

- **Name:** `goose`
- **Synopsis:** Registers the MemIndex MCP server for Goose.
- **Syntax:** `npx memindex install --ide goose`
- **Parameters:** None beyond 7.1.
- **Behavior:**
  1. The installer adds the server `memindex` under `mcpServers` in `~/.config/goose/config.yaml`. It merges into an existing file or appends.
  2. It writes no context file.
- **Output:** "Goose: MCP integration installed OK".
- **Errors:** As 7.18.
- **Side effects:** One file.
- **Security:** None.
- **Example:**
  - Command: `npx memindex install --ide goose`
  - Capture: none.
  - Recall: MCP search tools only.
- **Related:** 8.21.

### 7.22 Grok Build

- **Name:** `grok`
- **Synopsis:** Connects xAI's terminal coding agent to MemIndex.
- **Syntax:** `npx memindex install --ide grok` or `npx memindex grok install|status|uninstall`
- **Parameters:** `GROK_HOME` sets the Grok configuration directory (default `~/.grok`).
- **Behavior:**
  1. Install lifecycle hooks for `SessionStart`, `UserPromptSubmit`, `PostToolUse`, `PostToolUseFailure`, `Stop`, `PreCompact` and `SessionEnd`.
  2. Register the `mcp-search` server under `[mcp_servers.mcp-search]` in `config.toml`, with arguments `[<mcp-server.cjs>, "--grok"]`. The server renders project context with the shared SessionStart context handler and the `grok` platform, using its working directory. It returns the context in MCP initialize `instructions`, which Grok includes in the initial model request. Passive `SessionStart` stdout does not inject context.
  3. Preserve unrelated Grok hooks, TOML settings, comments and MCP servers. Uninstall removes only MemIndex's entries.
  4. Skip inherited Claude Code hook calls carrying `GROK_HOOK_EVENT`. Grok's own MemIndex hooks record those events once, even when its Claude plugin discovery is active.
- **Capture limits:** Native tool results can contain status only. `Stop` and `PreCompact` summaries require an explicit `lastAssistantMessage` supplied by the host; an absent message does not produce a summary. Native Grok transcripts use a different format and are not forwarded to the shared summary handler.
- **Side effects:** Writes the Grok integration files. Does not launch Grok or grant hook trust.
- **Example:** `npx memindex grok status`
- **Related:** 6.8, 8.22, [Grok Build setup](public/grok-build/setup.mdx).

### 7.23 Muse Code

- **Name:** `muse`
- **Synopsis:** Installs Muse lifecycle hooks and MCP search.
- **Syntax:** `npx memindex install --ide muse`; `npx memindex muse install|status|uninstall`.
- **Parameters:** `XDG_CONFIG_HOME` selects the config parent directory. The default is `~/.config`.
- **Behavior:** The installer merges five events into the `hooks` block of `muse/settings.json`: `SessionStart` (`context`), `UserPromptSubmit` (`session-init`), `PostToolBatch` (`observation`), `Stop` (`summarize`) and `SessionEnd` (`session-end`). It registers `mcp-search` under `mcp_servers` with the `stdio` transport. It preserves unrelated settings and adds `schema_version: 1` to a new settings document.
- **Capture:** The adapter splits `tool_calls` from `PostToolBatch` into one observation per tool call.
- **Recall:** The `SessionStart` hook returns `hookSpecificOutput.additionalContext`. MCP supplies `mem_search`, `timeline` and `get_observations`.
- **Side effects:** Writes the user settings file and `.memindex-install.json` beside it. Keep this receipt so upgrades and uninstall recognize the exact entries MemIndex wrote. Uninstall removes those entries and the receipt, and keeps the memory data. The project file `.muse/hooks.json` is unchanged.
- **Detection:** The `muse` executable is on `PATH`, or the Muse settings file exists.
- **Verification:** Native configuration and hook output contracts were checked without authentication or a model call. The common session payload fields remain partly inferred; an authenticated capture, context and MCP session is still unverified.
- **Related:** [Setup guide](public/muse-code/setup.mdx), [contract evidence](muse-code-contract.md), 8.23.

### 7.24 Muse agent

- **Name:** `muse-agent`
- **Synopsis:** Watches Muse agent session logs (`~/agents/agent-*/sessions/*.jsonl`) and records prompts, assistant replies, and tool calls automatically with no action from Muse.
- **Syntax:** `npx memindex install --ide muse-agent`.
- **Parameters:** `MUSE_AGENT_HOME` overrides `~` as the root containing `agents/agent-*/sessions/*.jsonl`. `idleSplitMinutes` on the watch sets the idle gap in minutes (default `30`).
- **Behavior:** The installer writes the `muse-agent` schema and transcript watch with `startAtEnd: true` (so existing history is not replayed) and `idleSplitMinutes: 30`. Because Muse agent appends to one long-running file, MemIndex splits it into separate sessions when 30 minutes pass between lines or with no new line, deriving each session ID from the header's `session_id` (or agent ID) plus the segment's first timestamp. `session_header` lines and `developer` role messages are skipped. On Linux, the installer also writes and enables `~/.config/systemd/user/memindex-worker.service` (`Restart=always`). The unit keeps the installer's `PATH` and `MEMINDEX_DATA_DIR`, and reads optional secrets such as `CLAUDE_CODE_OAUTH_TOKEN` from `~/.memindex/worker.env`. The installer runs `loginctl enable-linger` so the service starts at boot without a login; if that is refused it says so, and the worker starts after the next login. The service needs a systemd user session, and the lingering flag lives outside the home folder, so neither is guaranteed after a machine is rebuilt with only its home folder kept.

  When systemd cannot enable the service (no user session, or `systemctl --user` fails), the installer sets up a fallback and prints, on a `Worker restart:` line, what will and will not start the worker:
  - It writes `~/.memindex/start-worker.sh` (in the data folder), which starts the worker when it is not running and is safe to run at any time. It uses the same `PATH`, data folder and `worker.env` as the service.
  - It adds a marked block to `~/.profile` (and `~/.bashrc` when that file exists) that runs the script in the background when a login or interactive shell opens. These files live in the home folder, so they survive a rebuilt machine, but they only act when such a shell opens; a program that runs commands without a login shell does not trigger them. Delete the block between the `memindex worker start` markers to remove it.
  - It adds a `@reboot` line to the user's crontab when `crontab` works. That starts the worker at boot, but only where a cron service runs (setup cannot check that), and crontabs live outside the home folder, so a rebuilt machine loses the line. Remove the line marked `memindex-worker-start` with `crontab -e` to take it out.
  - When neither the shell block nor the cron line could be set up, the installer prints `WARNING: Nothing on this machine can restart the worker`, reports the Muse agent step as failed, and exits non-zero. The transcript watch is still written; start the worker by hand with `/bin/sh ~/.memindex/start-worker.sh`, or schedule that command every few minutes with the agent's own scheduler if it has one. The script runs `worker-service.cjs start`, which does nothing when a worker is already running and does not replace a worker that is alive but slow to answer; only a worker that has shown no sign of life for several minutes is treated as stuck and replaced.
  - With `MEMINDEX_WORKER_AUTOSTART=false` none of this is set up, and the installer says so.
- **Detection:** At least one file matching `~/agents/agent-*/sessions/*.jsonl` exists (honoring `MUSE_AGENT_HOME`).
- **Related:** 8.24.

## 8. Install procedures

Each procedure is a Procedure section. All procedures need Node.js and a MemIndex release. The detection hint in each Preconditions list is the test that `npx memindex install` uses when you give no `--ide`.

### 8.1 Check the worker after any install

Preconditions: you finished one install procedure from 8.2 to 8.22.

1. Run `npx memindex doctor`. The command prints the state of the install.
2. Run `curl http://127.0.0.1:<port>/api/health`. The port is `MEMINDEX_WORKER_PORT`. The worker answers with a success status.
3. Start a new session in the agent. The agent runs its first hook. The hook exits with code 0.

Postconditions: the worker answers on the health route and the agent runs the hooks.

### 8.2 Install for Claude Code

Preconditions: `claude` is on the PATH (detection hint).

1. Run `npx memindex install --ide claude-code`. The command prints "Claude Code: plugin registered OK".
2. Add `--disable-auto-memory` if you want Claude Code native auto-memory off. The command sets `CLAUDE_CODE_DISABLE_AUTO_MEMORY=1` in the Claude settings.
3. Restart Claude Code. The hooks in 6.1 run.

Postconditions: `memindex@memindex` is enabled in the Claude settings. The marketplace folder holds the plugin.

### 8.3 Install for Codex CLI

Preconditions: `~/.codex` exists (detection hint). The `codex` command is version 0.128.0 or later.

1. Run `npx memindex install --ide codex-cli`. The command prints "Codex CLI: hooks registered OK — trust them once in interactive codex or with /hooks (codex exec skips untrusted hooks)".
2. Accept the offer to trust the MemIndex hooks. If you decline, run `npx memindex codex trust-hooks` when you are ready; it shows the hooks that need trust and asks before changing anything. Add `--yes` to skip the question.
3. Restart your Codex sessions.

Postconditions: `~/.codex/config.toml` has `[features] hooks = true` and both plugin entries enabled.

One approval lasts through MemIndex updates. Codex ties an approval to the plugin that holds the hooks, and those are a small launcher that stays the same between releases. So Codex does not ask again when an update changes MemIndex's own code; it asks only when the launcher changes. The first update from 1.8.20 or older asks once more, because the hooks move to their own plugin. `npx memindex update` still checks. Until the hooks are trusted, Codex records no memory; `codex exec` can continue without a warning from Codex. Run `npx memindex doctor` to check: "Codex hooks" is OK when trusted, warns with the count and fix command when trust is needed, skips when Codex is absent, and says "could not be checked" when Codex cannot report trust.

### 8.4 Install for Cursor

Preconditions: `~/.cursor` exists (detection hint).

1. Run `npx memindex install --ide cursor`. The command writes the hooks file and the MCP file.
2. For a project rules file, run `node scripts/worker-service.cjs cursor install project` in the project folder.
3. Restart Cursor.

Postconditions: `~/.cursor/hooks.json` and `~/.cursor/mcp.json` hold MemIndex entries.

### 8.5 Install for Windsurf

Preconditions: `~/.codeium/windsurf` exists (detection hint). The current folder is the workspace you want to record.

1. Run `npx memindex install --ide windsurf`. The command prints "Windsurf: hooks installed OK".
2. Restart Windsurf.

Postconditions: the hooks file holds five MemIndex entries. The workspace holds the rules file.

### 8.6 Install for Kimi

Preconditions: `~/.kimi-code` exists or `kimi` is on the PATH (detection hint).

1. Run `npx memindex install --ide kimi`. The command writes the managed block and the MCP entry.
2. Run `npx memindex kimi status`. The command reports the installed rules.
3. Start Kimi Code.

Postconditions: `$KIMI_CODE_HOME/config.toml` holds the managed block.

### 8.7 Install for Antigravity

Preconditions: `~/.gemini/antigravity` exists or `agy` is on the PATH (detection hint). The install paths SHOULD have no spaces.

1. Run `npx memindex install --ide antigravity`. The command writes the hooks file and both MCP files.
2. Run `npx memindex antigravity-cli status`. The command reports the state.

Postconditions: `~/.gemini/config/hooks.json` holds the hook `memindex`.

### 8.8 Install for OpenCode

Preconditions: `~/.config/opencode` exists or `opencode` is on the PATH (detection hint). OpenCode is 1.3.4 or later. The release holds `dist/opencode-plugin/index.js`.

1. Run `npx memindex install --ide opencode`. The command copies the plugin file.
2. Check the output for "MCP registration incomplete". If it appears, restore the build and run the command again.
3. Restart OpenCode.

Postconditions: `<OpenCode config>/plugins/memindex.js` exists and `opencode.json` holds `mcp.memindex`.

### 8.9 Install for OpenClaw

Preconditions: `~/.openclaw` exists (detection hint).

1. Run `npx memindex install --ide openclaw`. The command copies the extension.
2. Restart the OpenClaw gateway.

Postconditions: `plugins.slots.memory` is `memindex` in `~/.openclaw/openclaw.json`.

### 8.10 Install for OMP

Preconditions: `omp` is on the PATH or `~/.omp` exists (detection hint).

1. Run `npx memindex install --ide omp`. The command prints "OMP: hooks installed OK".
2. Restart OMP.

Postconditions: `<OMP folder>/hooks/pre/memindex.ts` exists.

### 8.11 Install for Hermes

Preconditions: `hermes` is on the PATH or the Hermes home folder exists (detection hint). Hermes is 0.21 or later.

1. Run `npx memindex install --ide hermes`. The command copies the plugin and edits `config.yaml`.
2. Restart Hermes.

Postconditions: `memory.provider` is `memindex` in `config.yaml`.

### 8.12 Install for Pi

Preconditions: `pi` is on the PATH, `PI_CODING_AGENT_DIR` is set, or `~/.pi/agent` exists (detection hint). The runtime is `worker`.

1. Run `npx memindex pi install`. The command copies the extension.
2. Run `npx memindex pi status`. The command reports the install.
3. Restart Pi.

Postconditions: `<Pi folder>/extensions/memindex/index.js` exists. Automatic capture is not verified.

### 8.13 Install for DeepSeek Harness

Preconditions: `dsh` is on the PATH, `DSH_HOME` is set, or `~/.dsh` exists (detection hint). `pnpm` is installed. The runtime is `worker`.

1. Run `npx memindex install --ide dsh`. Add `--dsh-profile <name>` for a profile other than `web`.
2. If the command reports exit code 2, set `MEMINDEX_TRANSCRIPTS_ENABLED` to `true` and run it again.
3. Restart DeepSeek Harness.

Postconditions: `<data directory>/integrations/dsh.json` lists the profile. A transcript watch named `dsh` exists.

### 8.14 Install for T3 Code

Preconditions: you opened T3 Code once. The T3 Code settings file exists. At least one provider with driver `codex`, `claudeAgent` or `antigravity` is enabled.

1. Run `npx memindex install --ide t3code`. The command prints one line for each provider.
2. Run `npx memindex t3code status`. Add `--settings <path>` for a custom settings file.
3. Restart T3 Code and start a new thread. Trust the MemIndex hooks if the provider asks.

Postconditions: each Codex and Claude provider home holds the MemIndex plugin. The Antigravity profile's `config/hooks.json` holds the MemIndex hooks.

### 8.15 Install for Grok Bot

Preconditions: the Grok Bot agent data root holds an `agents` folder together with an `agent-transcripts` folder or at least one `agents/<agentId>/store.db` (detection hint: `GROK_BOT_AGENT_DATA` exists, or one of the well-known roots listed above qualifies).

1. Run `npx memindex install --ide grok-bot`. Set `GROK_BOT_AGENT_DATA` first if the root is in another place.
2. If the output says chats on this Grok Bot cannot be recorded on this machine, no watch was installed. Give the bot the standing instruction the output prints, so it searches memory before work and calls `save_memory` after it. Otherwise the transcript watch config (`<data directory>/transcript-watch.json`) names each watched transcript path in its `grok-bot` entries.
3. For remote MCP, set `MEMINDEX_MCP_TOKEN`.

Postconditions: the transcript watch config holds one `grok-bot` watch for each agent that writes transcript files, and none for an agent that cannot be recorded.

### 8.16 Set up Cowork

Preconditions: you have a server and an API key.

1. Set `apiBase` and `apiKey` in `config.json` of the package, or set `MEMINDEX_API_BASE` and `MEMINDEX_API_KEY`.
2. Package the folder `integrations/cowork` as a Cowork plugin. The code does not specify the packaging command.
3. Start a session. The hooks send events to `<apiBase>/api/hooks/ingest`.

Postconditions: the hooks send events. With no `apiBase`, they do nothing.

### 8.17 Set up Qoder

Preconditions: the release holds `plugin/.qoder-plugin/plugin.json`.

1. Load the folder `plugin` as a Qoder plugin. The code does not specify the Qoder command for this step.
2. Start a Qoder session. The `SessionStart` hook runs `context`.

Postconditions: Qoder runs the five hooks in 6.3.

### 8.18 Install for Copilot CLI

Preconditions: `copilot` is on the PATH (detection hint).

1. Run `npx memindex install --ide copilot-cli`. The command prints "Copilot CLI: hooks + MCP installed OK".
2. Restart Copilot CLI.

Postconditions: `~/.copilot/hooks/memindex.json` holds the six hooks and `~/.copilot/mcp-config.json` holds the server `memindex`.

### 8.19 Install for Roo Code

Preconditions: a VS Code extension with `roo-code` in its name is installed (detection hint). The current folder is your project.

1. Run `npx memindex install --ide roo-code`. The command prints "Roo Code: MCP integration installed OK".
2. Reload VS Code.

Postconditions: `<cwd>/.roo/mcp.json` holds the server `memindex`.

### 8.20 Install for Warp

Preconditions: `~/.warp` exists or `warp` is on the PATH (detection hint).

1. Run `npx memindex install --ide warp`. The command prints "Warp: MCP integration installed OK".
2. If `~/.warp/` did not exist, add the server `memindex` in the Warp Drive interface.

Postconditions: Warp lists the server `memindex`.

### 8.21 Install for Goose

Preconditions: `~/.config/goose` exists or `goose` is on the PATH (detection hint).

1. Run `npx memindex install --ide goose`. The command prints "Goose: MCP integration installed OK".
2. Restart Goose.

Postconditions: `~/.config/goose/config.yaml` holds the server `memindex`.

### 8.22 Install for Grok Build

Preconditions: xAI's `grok` CLI is installed. Keep `GROK_HOME` set if you use a configuration directory other than `~/.grok`.

1. Run `npx memindex install --ide grok`.
2. Run `npx memindex grok status` and check the worker as described in 8.1.
3. Restart Grok. Check `/hooks-list`. User hooks do not need project trust; hooks copied into a project need `/hooks-trust`.
4. Check the `mcp-search` server with `/mcps` or `grok mcp doctor mcp-search`.

Postconditions: Grok has MemIndex hooks and MCP search tools. Completed tool calls are sent to MemIndex for processing. A new Grok session receives saved project context through the MCP startup response.

### 8.23 Install for Muse Code

Preconditions: `muse` is on `PATH`, or its settings file exists (detection hint).

1. Run `npx memindex install --ide muse` with the same `XDG_CONFIG_HOME` used by Muse.
2. Run `npx memindex muse status` to check the hooks and MCP registration.
3. Restart Muse and follow the [session verification steps](public/muse-code/setup.mdx#verify-a-muse-session).

Postconditions: Muse's user settings hold the five managed hooks and the `mcp-search` server. Live capture and recall need the authenticated session check.

### 8.24 Install for Muse agent

Preconditions: Muse agent writes its session log under `~/agents/agent-*/sessions/*.jsonl` (detection hint; set `MUSE_AGENT_HOME` if the root is elsewhere).

1. Run `npx memindex install --ide muse-agent`.
2. Read the "Watching:" line to confirm the log path. On Linux, read the `Worker restart:` line (or `WARNING:` line): it names what will start the worker again after the machine restarts and what it cannot promise. A `WARNING:` means nothing can restart the worker; start it by hand as printed.
3. Send a new message to Muse agent; MemIndex captures new turns from the end of the file without replaying older history.

Postconditions: the transcript watch config holds the `muse-agent` schema and watch (`startAtEnd: true`, `idleSplitMinutes: 30`), and on Linux either `memindex-worker.service` is enabled, or the start script and shell block (plus a cron `@reboot` line where `crontab` works) are in place. If none could be set up, the installer fails with a warning instead of reporting success.

## 9. Plugin skills reference

The folder `plugin/skills` holds 14 memory skills. The Claude Code, Codex and Qoder plugin manifests discover this folder. An agent starts a skill when the request matches its description, or when the user types `/<name>`. Skills that call the worker read the port from `MEMINDEX_WORKER_PORT`.

### 9.1 `cloud-sync`

Use `/cloud-sync` to check or set up synchronization with a sync hub you run yourself. The skill inspects the existing setup before changing it. It covers the local worker; MemIndex hosting already keeps one server memory across machines.

### 9.2 `distill`

Use `/distill` to propose project rules from recurring notes. `npx memindex distill` previews proposals and their source notes without writing. Show each proposal and its destination; wait for the user to choose. Apply only those item numbers, for example `npx memindex distill --apply --only 1`. Rules go into `CLAUDE.md` and an existing `AGENTS.md`; selected procedure skills go under `.claude/skills`. There is no `--dry-run` flag.

Instruction-file symbolic links are kept: distill updates their targets inside the repository and reports which target changed. Skill folders may also link to folders inside the repository. Before writing anything, distill resolves the destinations and refuses paths outside the repository or links it cannot resolve, leaving all files unchanged.

### 9.3 `handoff`

- **Name:** `handoff`
- **Synopsis:** Writes `HANDOFF.md` so a new session continues the work.
- **Syntax:** `/handoff`
- **Parameters:** None.
- **Behavior:**
  1. Capture the goal, the current state, files touched, failed attempts and next steps.
  2. Write `HANDOFF.md`.
- **Output:** `HANDOFF.md`.
- **Errors:** None.
- **Side effects:** Writes one file.
- **Security:** Do not keep secrets in the file.
- **Example:** "Generate a handoff".

### 9.4 `how-it-works`

- **Name:** `how-it-works`
- **Synopsis:** Explains capture, injection and data location to a new user.
- **Syntax:** `/how-it-works`
- **Parameters:** None.
- **Behavior:**
  1. State that every Read, Edit and Bash becomes an observation.
  2. State that injection starts with the second session in a project.
  3. State that data stays in `~/.memindex`.
- **Output:** A short explanation. The file `onboarding-explainer.md` holds more text.
- **Errors:** None.
- **Side effects:** None.
- **Security:** None.
- **Example:** "How does memindex work?"

### 9.5 `import-chats`

Use `/import-chats` for saved Codex, Gemini or Claude Code chats. Start with `npx memindex import chats --from codex --dry-run`, choosing `codex`, `gemini` or `claude-code`. Show the chat and event counts, note writer and estimated cost. Wait for yes before repeating without `--dry-run`; keep any `--dir`, `--since` and `--until` filters the same. There is no `--yes` flag.

### 9.6 `import-jira`

Use `/import-jira` to bring Jira tickets into memory. Preview first with `npx memindex import jira --project KEY --dry-run`. Show the counts, sample note, destination and cost or hosting allowance, then wait for yes before `npx memindex import jira --project KEY --yes`. Keep any selected `--limit`, `--since` or `--jql` filters the same.

### 9.7 `import-reviews`

Use `/import-reviews` for settled GitHub PR review rulings. Preview with `npx memindex import reviews --repo owner/name --dry-run`. Show the counts, sample ruling, project and destination, then wait for yes before `npx memindex import reviews --repo owner/name --yes`. Keep any selected `--limit`, `--since` or `--project` filters the same.

### 9.8 `knowledge-agent`

- **Name:** `knowledge-agent`
- **Synopsis:** Builds a corpus from observations and answers questions about it.
- **Syntax:** `build_corpus name="hooks-expertise" description="..." project="memindex" concepts="hooks" limit=500`
- **Parameters:** `project`, `types` (`decision`, `bugfix`, `feature`, `refactor`, `discovery`, `change`), `concepts`, `limit`.
- **Behavior:**
  1. `build_corpus` selects observations.
  2. `prime_corpus` loads the corpus into a session.
  3. `query_corpus` answers questions. `list_corpora`, `rebuild_corpus` and `reprime_corpus` manage it.
- **Output:** Answers drawn from the corpus.
- **Errors:** None.
- **Side effects:** Stores the corpus files in the data directory.
- **Security:** The corpus holds observation text.
- **Example:** The `build_corpus` line above.

### 9.9 `mem-search`

- **Name:** `mem-search`
- **Synopsis:** Finds earlier decisions and work in three steps: index, context, details.
- **Syntax:** `search({query: "token renewal", project: "my-project", limit: 20})`
- **Parameters:** `query`, `project`, `limit`, `type`, `obs_type`, `dateStart`, `dateEnd`, `offset`, `orderBy`, `platformSource`.
- **Behavior:**
  1. Run `search` and read the IDs and titles.
  2. Run `timeline` around an ID.
  3. Run `get_observations` for the chosen IDs.
- **Output:** The matching observations.
- **Errors:** An empty result does not prove the work never happened. Broaden the query.
- **Side effects:** None.
- **Security:** None.
- **Example:** The `search` call above.

### 9.10 `mode-creator`

- **Name:** `mode-creator`
- **Synopsis:** Creates, installs and checks a custom mode.
- **Syntax:** `node <skill-directory>/scripts/install-mode.mjs --mode <file.json> --mode-id <parent--custom-id>`
- **Parameters:** `--mode`, `--mode-id`.
- **Behavior:**
  1. Ask the user about their work. Propose a small set of observation types and concept tags.
  2. Validate the mode file without writing.
  3. Install the file in `<data directory>/modes/`.
  4. Restart the worker.
  5. Check that startup context contains `Mode: <name> (<id>)`.
- **Output:** The active mode name and ID.
- **Errors:** In server runtime the skill stops before any change. If the worker falls back to `code`, repair the mode.
- **Side effects:** Writes one file in `modes/`. Restarts the worker.
- **Security:** None.
- **Example:** `--mode-id code--architecture-practice`

### 9.11 `pin`

Use `/pin` to keep a note first at session start on this branch, or unpin it. Show the note ID, text, branch and reason before the change. Use `pin_memory({id: 123, why: "Keep this decision visible"})` or `unpin_memory({id: 123})`, replacing 123 with the chosen ID. With no branch override these tools use the current branch. CLI alternatives are `npx memindex pin 123 --why "Keep this decision visible"` and `npx memindex unpin 123`. Pins become project-wide when the branch merges. There is no dry run.

### 9.12 `savings`

Use `/savings` for estimated token and dollar savings, by project and day. Estimated savings assume that reading each note replaces repeating the work recorded for it. The report selects notes by creation date; it does not measure reuse or avoided work, and excludes capture, summarizing, retrieval and injected-context costs. Dollar estimates use input-token prices, not measured spending reductions.

`npx memindex savings --days 7` shows all projects; `npx memindex savings --days 7 --here` selects the current project. Use `--project NAME` for a named project, or `--json` for structured output. Show the period and project scope, then report totals, daily and project rows, unmeasured notes and the assumption. This is read-only and has no dry-run flag.

### 9.13 `timeline-report`

- **Name:** `timeline-report`
- **Synopsis:** Writes a narrative report of a project's whole history.
- **Syntax:** `/timeline-report`
- **Parameters:** The project name.
- **Behavior:**
  1. Resolve the worker port.
  2. Read the full timeline with `curl -s "http://localhost:${WORKER_PORT}/api/context/inject?project=<name>&full=true"`.
  3. Write the report.
- **Output:** A "Journey Into <project>" report.
- **Errors:** An empty reply means the worker is not running or the project name is wrong.
- **Side effects:** None.
- **Security:** The timeline text goes to the agent provider.
- **Example:** "Write a timeline report".

### 9.14 `weekly-digests`

- **Name:** `weekly-digests`
- **Synopsis:** Writes one digest chapter for each ISO week of a project's timeline.
- **Syntax:** `/weekly-digests`
- **Parameters:** The project name.
- **Behavior:**
  1. Read the full timeline from `/api/context/inject?project=<name>&full=true`.
  2. Split it into files for each ISO week (Monday start).
  3. Run one subagent for each week in order. Each one gets the carry-forward block of the week before.
- **Output:** One chapter for each ISO week.
- **Errors:** None.
- **Side effects:** Writes the week files and chapters.
- **Security:** None.
- **Example:** "Weekly digests".

## 10. Plugin modes reference

The folder `plugin/modes` holds 31 mode files: `code`, `code--chill` and 29 language files. A mode controls the observation types, the concept tags and the observer prompts.

### 10.1 `MEMINDEX_MODE`

- **Name:** `MEMINDEX_MODE`
- **Synopsis:** Selects the active mode.
- **Syntax:** `MEMINDEX_MODE=<id>` in `<data directory>/settings.json`
- **Parameters:**

| Name | Type | Required | Default | Constraints |
|---|---|---|---|---|
| `MEMINDEX_MODE` | string | No | `code` | Matches `^[a-z0-9]+(?:-[a-z0-9]+)*(?:--[a-z0-9]+(?:-[a-z0-9]+)*)?$`. At most one `--`. |
| `MEMINDEX_MODES_DIR` | path | No | none | Searched first. |

- **Behavior:**
  1. The worker looks for `<id>.json` in `MEMINDEX_MODES_DIR`, `<data directory>/modes`, the package `modes` folder and `plugin/modes`, in that order.
  2. An id of the form `parent--override` loads the parent file, then the override file, and merges them deeply. Only one level is allowed.
  3. If the parent is missing, the worker uses `code`. If the override is missing or invalid, it uses the parent only.
  4. A new mode applies to observations made after a worker restart. Old observations keep their types.
- **Output:** Startup context shows `Mode: <name> (<id>)`.
- **Errors:**

| Condition | Result |
|---|---|
| More than one `--` in the id | Error "Only one level of inheritance supported". |
| No mode file found | Error that lists the folders searched. |

- **Side effects:** None.
- **Security:** None.
- **Example:** `MEMINDEX_MODE=code--chill`
- **Related:** 10.2, 10.3, 10.4, 9.10.

### 10.2 `code`

- **Name:** `code` ("Code Development", version 1.0.0)
- **Synopsis:** The default mode for software work.
- **Syntax:** `MEMINDEX_MODE=code`
- **Parameters:** Mode file keys: `name`, `description`, `version`, `observation_types`, `observation_concepts`, `prompts`.
- **Behavior:**
  1. It defines 9 observation types: `bugfix`, `feature`, `refactor`, `change`, `discovery`, `decision`, `security_alert`, `security_note`, `sensitive`.
  2. It defines 7 concept tags: `how-it-works`, `why-it-exists`, `what-changed`, `problem-solution`, `gotcha`, `pattern`, `trade-off`.
  3. It holds 32 prompt keys: `system_identity`, `spatial_awareness`, `observer_role`, `recording_focus`, `skip_guidance`, `type_guidance`, `concept_guidance`, `field_guidance`, `output_format_header`, `format_examples`, `footer`, 12 `xml_*_placeholder` keys, `header_memory_start`, `header_memory_continued`, `header_summary_checkpoint`, `continuation_greeting`, `continuation_instruction`, `summary_instruction`, `summary_context_label`, `summary_format_instruction`, `summary_footer`.
- **Output:** The observer prompts for the worker.
- **Errors:** None.
- **Side effects:** None.
- **Security:** None.
- **Example:** The skill `mode-creator` builds modes such as `code--architecture-practice` on this parent.
- **Related:** 10.1, 10.3, 10.4.

### 10.3 `code--chill`

- **Name:** `code--chill` ("Code Development (Chill)")
- **Synopsis:** A selective variant of `code` that records only work that is hard to rediscover.
- **Syntax:** `MEMINDEX_MODE=code--chill`
- **Parameters:** Overrides 2 prompt keys: `recording_focus` and `skip_guidance`.
- **Behavior:**
  1. It records shipped features, fixed bugs, architectural decisions with their reasons, non-obvious gotchas and large refactors.
  2. It skips incremental steps, routine patterns and changes that are clear from the code or git history.
  3. It skips routine operations liberally.
- **Output:** Fewer, higher-value observations.
- **Errors:** None.
- **Side effects:** None.
- **Security:** None.
- **Example:** `MEMINDEX_MODE=code--chill`
- **Related:** 10.1, 10.2.

### 10.4 `code--<language>`

- **Name:** `code--<language>`
- **Synopsis:** A language variant of `code`. The observer writes observations in that language.
- **Syntax:** `MEMINDEX_MODE=code--ja`
- **Parameters:** Each file overrides 15 prompt keys: `footer`, 12 `xml_*_placeholder` keys, `continuation_instruction`, `summary_footer`. The files are:

| Id | Language | Id | Language | Id | Language |
|---|---|---|---|---|---|
| `code--ar` | Arabic | `code--hu` | Hungarian | `code--ro` | Romanian |
| `code--bn` | Bengali | `code--id` | Indonesian | `code--ru` | Russian |
| `code--cs` | Czech | `code--it` | Italian | `code--sv` | Swedish |
| `code--da` | Danish | `code--ja` | Japanese | `code--th` | Thai |
| `code--de` | German | `code--ko` | Korean | `code--tr` | Turkish |
| `code--el` | Greek | `code--nl` | Dutch | `code--uk` | Ukrainian |
| `code--es` | Spanish | `code--no` | Norwegian | `code--ur` | Urdu |
| `code--fi` | Finnish | `code--pl` | Polish | `code--vi` | Vietnamese |
| `code--fr` | French | `code--pt-br` | Brazilian Portuguese | `code--zh` | Chinese |
| `code--he` | Hebrew | `code--hi` | Hindi | | |

- **Behavior:**
  1. The worker merges the file with `code`.
  2. Observation types and concept tags stay those of `code`.
- **Output:** Observations in the chosen language.
- **Errors:** None.
- **Side effects:** None.
- **Security:** None.
- **Example:** `MEMINDEX_MODE=code--de`
- **Related:** 10.1, 10.2.

## 11. Source

| Section | Repository paths |
|---|---|
| 4, 5 | `src/cli/hook-command.ts`, `src/cli/handlers/`, `src/cli/adapters/`, `src/services/hooks/`, `src/shared/hook-spool.ts`, `src/shared/hook-constants.ts`, `src/shared/SettingsDefaultsManager.ts`, `src/shared/platform-source.ts` |
| 6 | `plugin/hooks/hooks.json`, `integrations/codex-hooks/`, `plugin/hooks/qoder-hooks.json`, `plugin/hooks/qoder-repo-hooks.json`, `src/services/integrations/*HooksInstaller.ts`, `integrations/cursor/hooks/hooks.json` |
| 7, 8 | `src/npx-cli/index.ts`, `src/npx-cli/commands/install.ts`, `src/npx-cli/commands/ide-detection.ts`, `src/services/integrations/`, `src/integrations/` (OpenCode, Pi, DSH), `integrations/` (cowork, cursor, dsh, grok-bot, hermes, omp, openclaw, pi), `plugin/.codex-plugin/`, `plugin/.qoder-plugin/`, `plugin/.mcp.json`, `plugin/qoder.mcp.json`, `.agents/plugins/marketplace.json` |
| 9 | `plugin/skills/*/SKILL.md` and their scripts |
| 10 | `plugin/modes/*.json`, `src/services/domain/ModeManager.ts` |


### Gemini CLI capture

Use `npx memindex gemini install|status|uninstall` to manage the five named capture hooks in `$GEMINI_CLI_HOME/.gemini/settings.json` (default `~/.gemini/settings.json`). The hooks run the installed `hook-runner.cjs` with platform `gemini`: SessionStart → context, BeforeAgent → session-init, AfterTool → observation, AfterAgent → summarize, SessionEnd → session-end. Each has a thirty-second host timeout. Install is repeatable and preserves unrelated settings and hooks; uninstall removes only owned entries. General uninstall performs the same cleanup.

The adapter maps native tool names, prompt text, final responses, and session identity into the shared pipeline. Failed tools carry an error marker; recursive MemIndex recall is filtered. Gemini provides no native tool-call identifier, so each live observation and summary gets its own spool filename without manufacturing a tool receipt ID. Existing spool replay keeps that filename stable. With worker runtime, prompts require a reachable worker; other capture events spool locally. With server runtime and `MEMINDEX_SERVER_URL`, `MEMINDEX_SERVER_API_KEY`, and `MEMINDEX_SERVER_PROJECT_ID` all set, prompts go directly to hosting without a local worker. If the server is unreachable, captures are held locally for retry. Missing server settings fall back to worker runtime. See [Gemini CLI setup](public/gemini-cli/setup.mdx).
