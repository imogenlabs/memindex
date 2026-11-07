# Hooks and integrations

| Field | Value |
|---|---|
| Document | hooks-and-integrations.md |
| Audience | Operator, Developer |
| Topic type | Reference (with Concept and Procedure sections, each kept separate) |
| Applies to | MemIndex built from the source commit given in the next row |
| Verified against | 5ba69b03 |
| Status | Current |

## 1. Purpose and scope

This document describes how MemIndex connects to coding agents. It covers the 10 hook events, the hook spool, the 21 supported agent integrations, the plugin skills and the plugin modes. It gives install procedures for each integration. It does not describe the worker HTTP routes, the settings list or the MCP tools in full. See [worker-api.md](worker-api.md), [settings.md](settings.md) and [mcp-tools.md](mcp-tools.md).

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

Install command form: `npx memindex install --ide <id>`. Valid ids: `claude-code`, `cursor`, `grok`, `grok-bot`, `opencode`, `openclaw`, `omp`, `hermes`, `pi`, `dsh`, `windsurf`, `codex-cli`, `t3code` (aliases `t3`, `t3-code`), `kimi`, `copilot-cli`, `antigravity`, `goose`, `roo-code`, `warp`.

| Integration | Install id | Capture | Recall | Installer file written |
|---|---|---|---|---|
| Claude Code | `claude-code` | Hooks (10 registrations) | `context` hook, file-context hook, MCP | Plugin cache, plugin registry, Claude settings |
| Codex CLI | `codex-cli` | Hooks (6 registrations) | `context` hook, subagent context, MCP | `~/.codex/config.toml` |
| Cursor | `cursor` | Hooks (5 events) | `context` hook, optional rules file, MCP | `~/.cursor/hooks.json`, `~/.cursor/mcp.json` |
| Windsurf | `windsurf` | Hooks (5 events) | Rules file snapshot | `~/.codeium/windsurf/hooks.json` |
| Kimi | `kimi` | Hooks (7 rules) | Prompt-time context, MCP | `$KIMI_CODE_HOME/config.toml` |
| Muse Code | `muse` | Hooks (5 events; live session unverified) | Session-start context, MCP | `$XDG_CONFIG_HOME/muse/settings.json` or `~/.config/muse/settings.json` |
| Antigravity | `antigravity` | Hooks (5 events) | Live step injection, MCP | `~/.gemini/config/hooks.json` |
| OpenCode | `opencode` | Plugin (tool, prompt, summary) | System prompt injection, search tool, MCP | `plugins/memindex.js`, `opencode.json` |
| OpenClaw | `openclaw` | Plugin events | System context, slash commands | `~/.openclaw/extensions/memindex` |
| OMP | `omp` | Hook script | Appended system message | `hooks/pre/memindex.ts` |
| Hermes | `hermes` | Memory provider plugin | System prompt block, prefetch | `$HERMES_HOME/plugins/memindex` |
| Pi | `pi` | Extension (capture unverified) | Search, timeline, fetch tools | `extensions/memindex` |
| DeepSeek Harness | `dsh` | Transcript watch | Briefing, 5 tools | `dsh` plugin, transcript watch |
| T3 Code | `t3code` | Through its Codex and Claude providers | Same as those agents | Provider home folders |
| Grok Build | `grok` | Lifecycle hooks | MCP startup context and search | `$GROK_HOME/hooks/memindex.json`, `$GROK_HOME/config.toml` |
| Grok Bot | `grok-bot` | Transcript watch | MCP, optional memory files | Transcript watch config |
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

The form `npx memindex hook <platform> <event>` is also accepted. The `<platform>` value selects an adapter. The adapter ids are `claude-code`, `codex`, `cursor`, `kimi`, `grok`, `muse`, `windsurf`, `antigravity-cli` and `raw`. An unknown platform uses `raw`. These aliases map to one id: `claude` to `claude-code`, `t3` and `t3-code` to `t3code`, `pi-mono` to `pi`, `deepseek-harness` to `dsh`.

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
| Privacy | Text inside `<private>` tags is removed before a request is written, as it is before a request is sent. |
| Still down | Delivery stops at the first request that fails to reach the server. Nothing is dropped. A held summary is three requests; each finished step is written back to its file, so the next hook resumes from the step that did not finish. |
| Refused | A request the server refuses with a 4xx other than 429 moves to `rejected/` and is logged. |
| Interrupted send | A file is renamed to `.sending` and stamped with the time while it is sent. One left behind for 2 minutes is picked up again. |
| User notice | While anything is held, `session-init` returns this text once per session, as `systemMessage` and as `additionalContext` (Kimi, Grok and Muse pass on only the context; Cursor and Windsurf pass on neither): "MemIndex can't reach your hosted memory server. N captures from this computer are saved ("1 capture … is saved" for one) and will be sent automatically when it's back. Recall from hosted memory is paused until then." |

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
| Exactly-once record | The table `hook_spool_consumed`. The worker marks an entry before it starts the work. |
| Retry window | 7 days. After that, the file moves to `expired/`. |
| Unknown session | A `session_end` for an unknown session expires after a 5-minute grace period. |
| Corrupt files | Move to `corrupt/`. |
| Hold-back | `summarize` and `session_end` wait behind a retained `observation` of the same session. |

The nudge route `POST /api/spool/nudge` has a 250 ms client timeout. Without `waitForSummary`, it answers `202` with `{"status":"draining"}`. With `waitForSummary`, a `contentSessionId` and a `captureKey` that matches `^summarize-[a-f0-9]{64}$`, it drains in a loop until the entry is consumed. It then answers `{"status":"settled"}` or `{"status":"timeout"}`. The wait ends at 85,000 ms (the 90,000 ms pre-compact limit minus 5,000 ms).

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
- **Output:** Envelope `{hookSpecificOutput: {hookEventName: "SessionStart", additionalContext}, systemMessage?}`. `systemMessage` holds the colored timeline and the line "View Observations Live @ <viewer URL>" when `MEMINDEX_CONTEXT_SHOW_TERMINAL_OUTPUT` is `true`. Codex gets no `systemMessage`. Antigravity uses the plain `additionalContext` as the terminal copy. Kimi gets the `additionalContext` as plain text.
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

### 6.2 Codex (`plugin/hooks/codex-hooks.json`)

| Codex event | Matcher | Action | Timeout |
|---|---|---|---|
| `SessionStart` | `startup\|resume\|clear\|compact` | `hook codex context` | 20 s |
| `UserPromptSubmit` | none | `session-init` | 20 s |
| `PreToolUse` | `^Bash$\|^mcp__.+__(read\|view\|cat)(_file\|_files)?$\|^Grep$\|^Glob$\|^memory_search$\|^memory$\|^mcp__.+__memory_search$` | `file-context` | 30 s |
| `PostToolUse` | `.*` | `observation` | 120 s |
| `Stop` | none | `summarize` | 60 s |
| `SubagentStart` | none | `subagent-context` | 20 s |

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
  - The plugin also ships 20 skills (section 9).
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
  3. It runs `codex plugin add memindex@memindex-local`.
  4. It edits `~/.codex/config.toml`: sets `[features] hooks = true` and `[plugins."memindex@memindex-local"] enabled = true`. It disables earlier plugin ids and removes a stale `mcp-search` server block.
  5. It removes the MemIndex block from `~/.codex/AGENTS.md` and removes AGENTS-mode context from the Codex transcript watch config.
- **Output:** "Codex CLI: hooks marketplace registered OK".
- **Errors:**

| Condition | Result |
|---|---|
| `codex` missing or older than 0.128.0 | The installer fails. |

- **Side effects:** Edits `~/.codex/config.toml` and `~/.codex/AGENTS.md`. The plugin files are `plugin/.codex-plugin/plugin.json` (skills `./skills/`, MCP `./.mcp.json`, hooks `./hooks/codex-hooks.json`) and `.agents/plugins/marketplace.json` (marketplace `memindex-local`, plugin `memindex`).
- **Security:** You MUST trust the hooks inside Codex and restart sessions before they run.
- **Example:**
  - Command: `npx memindex install --ide codex-cli`
  - Capture uses the 6 registrations in 6.2.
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
  - The plugin package `integrations/cursor` (hooks, `mcp.json` with servers `memindex-local` and `memindex-remote`, and skills `install`, `mem-search`, `agent-cost-report`) installs from the plugin store as `memindex-cursor`.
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
  4. It writes placeholder context to `~/.gemini/GEMINI.md` (a `<memindex-context>` block) and `~/.agents/rules/memindex-context.md`.
  5. It refuses to overwrite corrupt JSON. Uninstall removes only MemIndex entries.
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
  - The plugin ships the skills `make-plan`, `do` and `agent-cost-report`.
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
- **Synopsis:** Installs hooks and MCP into the Codex and Claude Code providers that T3 Code uses.
- **Syntax:** `npx memindex install --ide t3code`; `npx memindex t3code status|uninstall [--settings <path>]`
- **Parameters:**

| Name | Type | Required | Default | Constraints |
|---|---|---|---|---|
| `--settings` | path | No | `<T3CODE_HOME or ~/.t3>/userdata/settings.json` | Settings file of T3 Code. |
| `MEMINDEX_T3CODE_SETTINGS_PATH` | environment variable | No | none | Overrides the settings path. |

- **Behavior:**
  1. The installer checks that the plugin bundle exists.
  2. It reads the T3 Code settings and finds enabled providers with driver `codex` or `claudeAgent`. Other drivers are skipped. A managed Codex uses its own binary from the T3 `tools/codex` folder.
  3. It rejects launch arguments that turn MemIndex off (for Claude: a `--setting-sources` without `user`, `--strict-mcp-config`, `--disable-all-hooks`; for Codex: `--disable hooks` and config overrides that set hooks or the plugin to `false`).
  4. For a Codex provider it installs the plugin as in 7.3, into the provider home. For a Claude provider it adds the `memindex` marketplace (if absent), runs `plugin install memindex@memindex --scope user` and enables it.
  5. It skips a provider home that it already handled. Each provider command has a 30 s timeout.
- **Output:** One line for each provider, "T3 Code <id>: hooks + MCP registered in <home>". Then "Restart T3 Code and start a new thread."
- **Errors:**

| Condition | Result |
|---|---|
| No enabled Codex or Claude provider | Error "No enabled Codex or Claude Code provider found in T3 Code settings." |
| One provider fails | That line shows the error. The command exits with code 1. |
| Settings file missing | The command asks you to open T3 Code once, or set `MEMINDEX_T3CODE_SETTINGS_PATH`. |

- **Side effects:** Edits the provider homes (`CODEX_HOME`, `CLAUDE_CONFIG_DIR`, defaults `~/.codex`, `~/.claude`).
- **Security:** Provider environment values that are marked sensitive are not copied.
- **Example:**
  - Command: `npx memindex install --ide t3code`
  - Capture and recall are those of the provider agent (7.2 or 7.3).
- **Related:** 7.2, 7.3, 8.14.

### 7.15 Grok Bot

- **Name:** `grok-bot`
- **Synopsis:** Configures a transcript watch for Grok Bot agent transcripts.
- **Syntax:** `npx memindex install --ide grok-bot`
- **Parameters:** `GROK_BOT_AGENT_DATA` (environment variable, optional) sets the agent data root.
- **Behavior:**
  1. The installer finds the agent data root. It uses `GROK_BOT_AGENT_DATA`, else the first of `~/.grok-bot`, `$XDG_DATA_HOME/grok-bot` (default `~/.local/share/grok-bot`), three `Application Support` folders on macOS and `/home/box` that holds both `agents` and `agent-transcripts`. Else it uses `<cwd>/agent-data` or the current folder.
  2. It adds the schema `grok-bot` to the transcript watch config and one watch for each agent folder. Each watch has `path` `<root>/agent-transcripts/<agentId>/*.jsonl`, `startAtEnd: true` and a project named `memindex_work_<folder-slug>`. Agents named `sand-subagent-*` are skipped. With no agents, one watch covers `agent-transcripts/*.jsonl`.
  3. It creates one project folder for each project, in a hidden folder of `<root>` folders.
  4. With `--provider host`, the install sets the host observer provider for Grok Bot.
- **Output:** "Grok Bot: transcript watch installed OK" and one "Watching: <path>" line for each watch.
- **Errors:**

| Condition | Result |
|---|---|
| Config write fails | "Grok Bot: transcript watch installation failed". |

- **Side effects:** Writes the transcript watch config (`<data directory>/transcript-watch.json`) and the project folders.
- **Security:** `MEMINDEX_MCP_TOKEN` is the bearer token for the remote MCP server.
- **Example:**
  - Command: `npx memindex install --ide grok-bot`
  - Capture: user messages, assistant text, tool use and tool results from the transcript files. Grok Bot has no hooks.
  - Plugin package `integrations/grok-bot` installs from the plugin store as `memindex-grok-bot`.
  - It holds `mcp.json` (servers `memindex-local` and `memindex-remote`) and the skills `install`, `host-observer`, `mem-search`, `agent-cost-report`.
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
  - The package skills are `mem-search`, `mem-setup` and `agent-cost-report`.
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

1. Run `npx memindex install --ide codex-cli`. The command prints "Codex CLI: hooks marketplace registered OK".
2. Open Codex. Review and trust the MemIndex hooks. Codex then runs them.
3. Restart your Codex sessions.

Postconditions: `~/.codex/config.toml` has `[features] hooks = true` and the plugin entry enabled.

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

Preconditions: you opened T3 Code once. The T3 Code settings file exists. At least one provider with driver `codex` or `claudeAgent` is enabled.

1. Run `npx memindex install --ide t3code`. The command prints one line for each provider.
2. Run `npx memindex t3code status`. Add `--settings <path>` for a custom settings file.
3. Restart T3 Code and start a new thread. Trust the MemIndex hooks if the provider asks.

Postconditions: each provider home holds the MemIndex plugin.

### 8.15 Install for Grok Bot

Preconditions: the Grok Bot agent data root holds `agents` and `agent-transcripts` folders.

1. Run `npx memindex install --ide grok-bot`. Set `GROK_BOT_AGENT_DATA` first if the root is in another place.
2. Read the "Watching:" lines. Each line names one transcript path.
3. For remote MCP, set `MEMINDEX_MCP_TOKEN`.

Postconditions: the transcript watch config holds one `grok-bot` watch for each agent.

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

## 9. Plugin skills reference

The folder `plugin/skills` holds 20 skills. The Claude Code, Codex and Qoder plugin manifests load this folder. An agent starts a skill when the user's request matches the skill description, or when the user types `/<name>`. Skills that call the worker read the port from `MEMINDEX_WORKER_PORT`.

### 9.1 `agent-cost-report`

- **Name:** `agent-cost-report`
- **Synopsis:** Builds a printable report of the cost and failures of agent work.
- **Syntax:** `python3 "${CLAUDE_SKILL_DIR}/scripts/acr.py" <prices|collect|rollup|review|render> --out <dir>`
- **Parameters:** `--start`, `--end` (dates, end exclusive), `--session <id>`, `--project <name>`, `--no-gh`, `--classify`, `--rules-dir <path>`, `--prices <file>`.
- **Behavior:**
  1. `prices` fetches public list prices.
  2. `collect` reads the Claude Code transcripts for the period.
  3. `rollup` writes `report.json`, `line-items.csv`, `evidence.json`, `labels.review.json`.
  4. The agent reviews each line item with the MemIndex search tools. `review --apply` stores the result.
  5. `render` writes the report.
- **Output:** One folder of report files. Dollar values are estimates.
- **Errors:** If time-zone data is missing, `acr.py` exits and prints instructions.
- **Side effects:** Writes the output folder. `--classify` sends text to an inference provider (limit US$2.00 for each run, needs `OPENROUTER_API_KEY`).
- **Security:** Run `--classify` only with an inference key you accept for this use.
- **Example:** `python3 scripts/acr.py rollup --out $OUT --start 2026-10-01 --end 2026-10-08`
- **Related:** 9.10.

### 9.2 `babysit`

- **Name:** `babysit`
- **Synopsis:** Watches a pull request until checks pass and no review comment is open.
- **Syntax:** `/babysit`
- **Parameters:** The pull request number (optional).
- **Behavior:**
  1. Read the pull request state with `gh pr view`.
  2. Wait for pending checks, polling every 30 to 60 seconds.
  3. Read new comments and open threads. Fix real issues in focused commits, then push.
  4. Stop when checks pass, the review is acceptable and no thread is open.
- **Output:** A status report.
- **Errors:** None.
- **Side effects:** Commits and pushes to the pull request branch.
- **Security:** Uses your `gh` login.
- **Example:** "Babysit this PR".
- **Related:** 9.5.

### 9.3 `design-is`

- **Name:** `design-is`
- **Synopsis:** Audits a design against ten design principles and hands off a plan prompt.
- **Syntax:** `/design-is`
- **Parameters:** The design to audit.
- **Behavior:**
  1. Score each of the ten principles from 0 to 3 with at least one piece of evidence.
  2. Choose a verdict: new, refine or redesign.
  3. Write a ready-to-run `/make-plan` prompt.
- **Output:** Scores, a verdict and a `/make-plan` prompt. The skill writes no code.
- **Errors:** None.
- **Side effects:** None.
- **Security:** None.
- **Example:** "Audit this design".
- **Related:** 9.12.

### 9.4 `do`

- **Name:** `do`
- **Synopsis:** Runs a phased plan with subagents.
- **Syntax:** `/do`
- **Parameters:** A plan, usually from `make-plan`.
- **Behavior:**
  1. Start an implementation subagent for each phase.
  2. Require evidence (commands, outputs, changed files) from each subagent.
  3. Verify each phase before the next one starts.
- **Output:** The executed plan and the evidence.
- **Errors:** The skill tells subagents to stop when an API seems missing.
- **Side effects:** Edits files through subagents.
- **Security:** None.
- **Example:** "Execute this plan".
- **Related:** 9.12.

### 9.5 `handoff`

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
- **Related:** 9.2.

### 9.6 `how-it-works`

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
- **Related:** 9.11.

### 9.7 `knowledge-agent`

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
- **Related:** 9.11.

### 9.8 `learn-codebase`

- **Name:** `learn-codebase`
- **Synopsis:** Reads every source file in full so the observations cover the project.
- **Syntax:** `/learn-codebase`
- **Parameters:** None.
- **Behavior:**
  1. Read every source file with the Read tool, in chunks of 500 lines for large files.
- **Output:** None. The reads become observations.
- **Errors:** None.
- **Side effects:** Uses many tokens.
- **Security:** None.
- **Example:** "Learn the codebase".
- **Related:** 9.6.

### 9.9 `make-plan`

- **Name:** `make-plan`
- **Synopsis:** Writes a phased plan after a documentation discovery phase.
- **Syntax:** `/make-plan`
- **Parameters:** The feature or task.
- **Behavior:**
  1. Phase 0 sends discovery subagents to collect documentation and examples. Each subagent reports sources, findings, snippet locations and confidence.
  2. The orchestrator writes phases that run one after another in new contexts.
- **Output:** A phased plan.
- **Errors:** The skill rejects subagent reports without sources.
- **Side effects:** None.
- **Security:** None.
- **Example:** "Plan this feature".
- **Related:** 9.4.

### 9.10 `mem-search`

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
- **Related:** 9.7.

### 9.11 `mode-creator`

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
- **Related:** Section 10.

### 9.12 `oh-my-issues`

- **Name:** `oh-my-issues`
- **Synopsis:** Groups an issue backlog by root cause into plan issues.
- **Syntax:** `/oh-my-issues`
- **Parameters:** The repository.
- **Behavior:**
  1. Cluster issues that share one architectural defect.
  2. Create one plan issue and one design file for each cluster.
  3. Close child issues with a standard comment.
- **Output:** Plan issues and files.
- **Errors:** The skill advises against use with fewer than about 15 open issues.
- **Side effects:** Creates and closes issues.
- **Security:** Uses your GitHub login.
- **Example:** "Cluster these issues".
- **Related:** 9.13.

### 9.13 `pathfinder`

- **Name:** `pathfinder`
- **Synopsis:** Maps a codebase into feature flowcharts and proposes one unified design.
- **Syntax:** `/pathfinder`
- **Parameters:** None.
- **Behavior:**
  1. Subagents trace flows and draw diagrams labeled `file:line`.
  2. The orchestrator finds duplicated concerns and proposes a unified flowchart.
  3. It writes per-system `/make-plan` prompts.
- **Output:** The folder `PATHFINDER-<YYYY-MM-DD>/` at the repository root, with `00-features.md` and more files.
- **Errors:** None.
- **Side effects:** Writes that folder.
- **Security:** None.
- **Example:** "Find the ideal path".
- **Related:** 9.9.

### 9.14 `screenpipe`

- **Name:** `screenpipe`
- **Synopsis:** Searches Screenpipe screen and audio history and saves a note when asked.
- **Syntax:** `node "${CLAUDE_SKILL_DIR}/screenpipe.mjs" search --start <ISO> --end <ISO> --query "<text>" --type ocr --limit 20`
- **Parameters:** `--start`, `--end`, `--query`, `--type` (`ocr`, `audio`, `all`), `--limit`, `--app`, `--offset`, `--worker-url`. `SCREENPIPE_URL` sets the Screenpipe address.
- **Behavior:**
  1. Search the history for the window. The default window is the last hour.
  2. Wrap results in `<private>` so automatic capture does not store them.
  3. `save --file -` stores a note the user chose, through the local worker.
- **Output:** Search results, or a save result.
- **Errors:** Needs Screenpipe running, Node.js 20 or later and, for save, the local worker.
- **Side effects:** `save` writes one note.
- **Security:** Retrieved text goes to the agent provider. Tell the user before the first search.
- **Example:** The `search` line above.
- **Related:** 9.10.

### 9.15 `smart-explore`

- **Name:** `smart-explore`
- **Synopsis:** Explores code by structure with MCP tools instead of reading whole files.
- **Syntax:** `smart_search(query="<topic>", path="./src")`, `smart_outline(file_path="<file>")`, `smart_unfold(file_path="<file>", symbol_name="<name>")`
- **Parameters:** As in the syntax line.
- **Behavior:**
  1. `smart_search` ranks symbols across a folder.
  2. `smart_outline` shows the structure of one file.
  3. `smart_unfold` shows the source of one symbol.
- **Output:** Symbols, outlines and source.
- **Errors:** None.
- **Side effects:** None.
- **Security:** None.
- **Example:** The `smart_search` call above.
- **Related:** 9.8.

### 9.16 `standup`

- **Name:** `standup`
- **Synopsis:** Runs a read-only shared chat between branch agents to produce one merge plan.
- **Syntax:** `node "${CLAUDE_SKILL_DIR}/standup.mjs" <command> [--flags]`
- **Parameters:**

| Name | Type | Required | Default | Constraints |
|---|---|---|---|---|
| `worktrees [--since <N{m,h,d,w}>] [--json]` | command | No | none | Lists worktrees. |
| `prs [--since] [--json]` | command | No | none | Lists open pull requests through `gh`. |
| `open --goal "..." --prompt "..." [--force]` | command | No | none | Creates the room. |
| `join [--message]`, `post --message [--agree]`, `agree --deliverable` | command | No | none | Speak in the room. |
| `watch [--timeout SEC] [--interval SEC]` | command | No | none | Exit code 2 on timeout. |
| `read [--tail N] [--since AGENT]` | command | No | none | Prints the chat. |
| `summation --agent facilitator --text` | command | No | none | Writes the final plan. |

- **Behavior:**
  1. The facilitator fills the room with worktrees and pull requests.
  2. Each branch agent joins and posts its position in rounds.
  3. The facilitator writes the summation. Real git work happens afterward with `/do`.
- **Output:** The chat file and the summation.
- **Errors:** `watch` exits with code 2 on timeout.
- **Side effects:** Writes the room file, default `~/.memindex/STANDUP.md`, with locked atomic writes.
- **Security:** The room is read-only for code. Nobody commits or merges in it.
- **Example:** `node standup.mjs worktrees --since 4h --json`
- **Related:** 9.4.

### 9.17 `timeline-report`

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
- **Related:** 9.18.

### 9.18 `weekly-digests`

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
- **Related:** 9.17.

### 9.19 `what-the`

- **Name:** `what-the`
- **Synopsis:** Gives a plain-language breakdown of a technical topic.
- **Syntax:** `/what-the`
- **Parameters:** The topic.
- **Behavior:** The skill asks for the who, what, where, why and when of the topic in plain words.
- **Output:** A plain-language explanation.
- **Errors:** None.
- **Side effects:** None.
- **Security:** None.
- **Example:** "That sounds mad technical."
- **Related:** None.

### 9.20 `wowerpoint`

- **Name:** `wowerpoint`
- **Synopsis:** Turns one document into a slide-deck PDF.
- **Syntax:** `/wowerpoint <file>`
- **Parameters:** One document.
- **Behavior:**
  1. Check `notebooklm auth check` and `jq`. If they are missing, install `notebooklm-py` with `uv tool install` and `playwright install chromium`.
  2. Render the document as a slide deck PDF.
- **Output:** One PDF. The skill makes slide decks only.
- **Errors:** Needs `jq` and a signed-in `notebooklm` command.
- **Side effects:** Installs tools once for each computer.
- **Security:** The document goes to the `notebooklm` service.
- **Example:** "Make a slide deck about report.md".
- **Related:** None.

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
- **Related:** 10.2, 10.3, 10.4, 9.11.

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
| 6 | `plugin/hooks/hooks.json`, `plugin/hooks/codex-hooks.json`, `plugin/hooks/qoder-hooks.json`, `plugin/hooks/qoder-repo-hooks.json`, `src/services/integrations/*HooksInstaller.ts`, `integrations/cursor/hooks/hooks.json` |
| 7, 8 | `src/npx-cli/index.ts`, `src/npx-cli/commands/install.ts`, `src/npx-cli/commands/ide-detection.ts`, `src/services/integrations/`, `src/integrations/` (OpenCode, Pi, DSH), `integrations/` (cowork, cursor, dsh, grok-bot, hermes, omp, openclaw, pi), `plugin/.codex-plugin/`, `plugin/.qoder-plugin/`, `plugin/.mcp.json`, `plugin/qoder.mcp.json`, `.agents/plugins/marketplace.json` |
| 9 | `plugin/skills/*/SKILL.md` and their scripts |
| 10 | `plugin/modes/*.json`, `src/services/domain/ModeManager.ts` |

