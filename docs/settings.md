# MemIndex Settings Reference

| Field | Value |
|---|---|
| Document | settings.md |
| Audience | Operator, Administrator |
| Topic type | Reference |
| Applies to | The current MemIndex release |
| Status | Current |

## 1. Purpose and scope

This document lists the MemIndex user settings. For each setting it gives the default, the accepted values and the effect. It also describes how MemIndex resolves a setting from the settings file and the environment. It does not describe the HTTP routes, the command line or the hooks in detail. See [worker-api.md](worker-api.md), [cli.md](cli.md) and [hooks-and-integrations.md](hooks-and-integrations.md) for those.

## 2. Terms used in this document

- **Settings file**: the JSON file `settings.json` in the data directory.
- **Data directory**: the folder that holds the settings file, the database, the logs, the search vectors and the old Chroma data. The default is `~/.memindex`.
- **Worker**: the local background process that stores observations and serves the local HTTP API.
- **Server runtime**: the multi-user MemIndex service that uses API keys and a queue.
- **Hook**: a command that a host agent runs on an event, such as a prompt or a tool call.
- **Observation**: one stored note about what happened in a session.
- **Observer**: the model call that turns captured events into observations.
- **Provider**: the model backend that the observer uses: `claude`, `gemini`, `openrouter`, `codex` or `openai-compatible`.
- **Session**: one run of a host agent, from start to end.
- **Project**: the name that groups observations. See the [project naming rules](memory-pipeline.md#462-project-identity), including the `unknown-project` catch-all for unassigned temporary sessions.
- **Boolean setting**: a setting that holds the text `true` or `false`. A JSON boolean in the file is stored as that text.
- **Mode**: a profile in `plugin/modes/*.json` that lists the observation types and concepts.
- **Chroma**: the vector database MemIndex used for semantic search before it moved inside the worker. It is still used when you point MemIndex at your own Chroma server or pick another embedding function.
- **Context injection**: the text that MemIndex adds to a session at start.
- **Folder context file**: a `CLAUDE.md` or `CLAUDE.local.md` file that MemIndex writes into a project folder.

## 3. How to read the reference tables

Each group in sections 5 to 18 is one reference entry. The group heading is the Name. The group table lists every key with the Parameters columns Name, Type, Required, Default and Constraints. Section 3.1 gives the fields that are the same for every key. Notes below each table give the fields that differ.

### 3.1 Fields that apply to every key

- **Synopsis**: each row states the effect of one key.
- **Syntax**: set a key in `<data directory>/settings.json` as `"KEY": "value"`, or set an environment variable with the same name.
- **Required**: No for every key. Every key has a default.
- **Type**: every value is a string in the file. A number or a list is written as text, for example `"50"` or `"a,b"`. Consumers also accept a JSON number where a number is read.
- **Behavior**: a key is read when the code that uses it runs. A key that the notes mark "restart" is read once at worker start. The code does not specify a restart for any other key.
- **Output**: a setting returns no output. `GET /api/settings` returns the effective values (section 4.4).
- **Errors**: an invalid value does not stop the worker. The consumer falls back to the default and writes a warning to the log, unless the row states another result. A rejected HTTP write returns an error (section 4.4).
- **Side effects**: changing a key through `POST /api/settings` clears the port cache, drops the cached settings and emits a context invalidation.
- **Security**: a value that is a secret is masked in `GET /api/settings` (section 4.4). The code does not log secret values.
- **Example**: `"MEMINDEX_LOG_LEVEL": "DEBUG"` in the settings file.
- **Related**: [worker-api.md](worker-api.md) for the settings route, [features.md](features.md) for the features that the keys control.

## 4. How settings are resolved

### 4.1 Name

Settings resolution.

### 4.2 Locations

1. The data directory is the first of these that is set: the environment variable `MEMINDEX_DATA_DIR` (a leading `~` is expanded); the key `MEMINDEX_DATA_DIR` in `~/.memindex/settings.json`; the folder `~/.memindex`.
2. The settings file is `<data directory>/settings.json`.
3. The database is `<data directory>/memindex.db`. The logs are `<data directory>/logs/memindex-<date>.log`. The search vectors are `<data directory>/vectors.db`. The old Chroma data is `<data directory>/chroma`.
4. The credentials file is `~/.memindex/.env`. It MAY hold these names only: `ANTHROPIC_API_KEY`, `ANTHROPIC_BASE_URL`, `ANTHROPIC_AUTH_TOKEN`, `GEMINI_API_KEY`, `GEMINI_API_KEYS`, `OPENROUTER_API_KEY`, `OPENROUTER_API_KEYS`, `OPENAI_COMPAT_API_KEY`, `OPENAI_COMPAT_API_KEYS`, `CLAUDE_CODE_OAUTH_TOKEN`. MemIndex writes it with mode 0600.

### 4.3 Precedence

The settings loader builds the value of a key in this order. Each step overrides the one before it.

1. The built-in default.
2. The value in the settings file.
3. The environment variable with the same name.

Notes:

- `SettingsDefaultsManager.get(key)` reads the environment variable and then the default. It does not read the file.
- A few keys have a different rule. The note for the key states it. `MEMINDEX_PUBLIC_URL`, `MEMINDEX_PROJECT_ENVIRONMENTS` and `MEMINDEX_OPENROUTER_API_KEYS` read the environment first. The queue keys (section 17) read the environment, then the file, then the default.
- For the Gemini, OpenRouter and OpenAI-compatible keys, a value in the settings file wins over the same name in `~/.memindex/.env`.
- If the settings file does not exist, MemIndex creates it with all defaults. It writes the file atomically with mode 0600 and prints a note to standard error.
- A JSON boolean in the file is converted to the text `true` or `false`. A JSON number stays a number.
- A `MEMINDEX_WORKER_HOST` value of `localhost` becomes `127.0.0.1`.
- The settings file MAY be flat (keys at the root) or wrapped (the keys are inside an `env` object). In a wrapped file, `MEMINDEX_*` keys at the root are ignored and dropped on the next write. A flat file stays flat on write.
- MemIndex also accepts one older name prefix. A name with the older prefix fills a missing `MEMINDEX_` name, in both the environment and the file. The `MEMINDEX_` name wins. The source file `env-compat.ts` lists the prefix. A write stores the value under the `MEMINDEX_` name.
- Two deadline keys have a one-time migration. A stored `30000` in `MEMINDEX_LLM_TIMEOUT_MS` or `MEMINDEX_FIELD_OPTIMIZE_TIMEOUT_MS` is rewritten to `180000`. MemIndex then creates a marker file next to the settings file (`.settings.json.llm-timeout-migrated-v1` or `.settings.json.field-optimize-timeout-migrated-v1`) so the rewrite runs once.
- A stored `MEMINDEX_OPENROUTER_MODEL` of `xiaomi/mimo-v2-flash:free` is rewritten to the current default when `MEMINDEX_OPENROUTER_BASE_URL` is empty or points to openrouter.ai.

### 4.4 Settings route

- `GET /api/settings` needs no authentication. It returns the effective settings. It masks these secret keys with `*` characters and shows the last 4 characters: `MEMINDEX_GEMINI_API_KEY`, `MEMINDEX_GEMINI_API_KEYS`, `MEMINDEX_OPENROUTER_API_KEY`, `MEMINDEX_OPENROUTER_API_KEYS`, `MEMINDEX_OPENAI_COMPAT_API_KEY`, `MEMINDEX_OPENAI_COMPAT_API_KEYS`, `MEMINDEX_CHROMA_API_KEY`, `MEMINDEX_SERVER_API_KEY`, `MEMINDEX_SERVER_BETA_API_KEY`, `MEMINDEX_TV_TOKEN`, `MEMINDEX_REDIS_URL`. A list is masked entry by entry. `MEMINDEX_JIRA_API_TOKEN` is shown only as `[set]` (or empty), never with its last characters.
- `POST /api/settings` rejects a browser request from a foreign localhost origin with status 403. It drops echoed values that come from environment overrides. It keeps a stored secret when the request returns the masked value unchanged. It validates only the values that changed.
- Section 4.5 lists the only keys that `POST /api/settings` writes. Every other key is set in the settings file or the environment.

### 4.5 Keys that the HTTP route writes

`MEMINDEX_DATA_DIR`, `MEMINDEX_WORKER_HOST`, `MEMINDEX_OPENROUTER_BASE_URL`, `MEMINDEX_OPENAI_COMPAT_BASE_URL` and `MEMINDEX_OPENAI_COMPAT_PRESET` are file-only settings: edit `~/.memindex/settings.json` or set the environment variable with the same name. The settings API leaves their saved values unchanged.

The viewer shows endpoint base URLs and presets read-only. These settings choose where your API keys and prompt content are sent. Saving other settings preserves them.

`MEMINDEX_MODEL`, `MEMINDEX_CONTEXT_OBSERVATIONS`, `MEMINDEX_SESSION_START_INCLUDE_ALL_SOURCES`, `MEMINDEX_WORKER_PORT`, `MEMINDEX_PROVIDER`, `MEMINDEX_PROVIDER_BY_SOURCE`, `MEMINDEX_OBSERVER_ENABLED`, `MEMINDEX_DISABLE_SUMMARY`, `MEMINDEX_CODEX_MODEL`, `MEMINDEX_CODEX_REASONING_EFFORT`, `MEMINDEX_CLAUDE_AUTH_METHOD`, `MEMINDEX_GEMINI_API_KEY`, `MEMINDEX_GEMINI_API_KEYS`, `MEMINDEX_GEMINI_MODEL`, `MEMINDEX_GEMINI_RATE_LIMITING_ENABLED`, `MEMINDEX_OPENROUTER_API_KEY`, `MEMINDEX_OPENROUTER_API_KEYS`, `MEMINDEX_OPENROUTER_MODEL`, `MEMINDEX_OPENROUTER_SITE_URL`, `MEMINDEX_OPENROUTER_APP_NAME`, `MEMINDEX_OPENROUTER_REASONING_EFFORT`, `MEMINDEX_OPENAI_COMPAT_MODEL`, `MEMINDEX_OBSERVER_CONTEXT_WINDOW`, `MEMINDEX_OBSERVER_MAX_OUTPUT_TOKENS`, `MEMINDEX_QUOTA_FALLBACK_PROVIDER`, `MEMINDEX_QUOTA_FALLBACK_MODEL`, `MEMINDEX_LOG_LEVEL`, `MEMINDEX_PYTHON_VERSION`, `MEMINDEX_CLAUDE_CONFIG_DIR`, `MEMINDEX_OBSERVER_CLAUDE_CONFIG_DIR`, `MEMINDEX_CONTEXT_SHOW_READ_TOKENS`, `MEMINDEX_CONTEXT_SHOW_WORK_TOKENS`, `MEMINDEX_CONTEXT_SHOW_SAVINGS_AMOUNT`, `MEMINDEX_CONTEXT_SHOW_SAVINGS_PERCENT`, `MEMINDEX_CONTEXT_OBSERVATION_TYPES`, `MEMINDEX_CONTEXT_OBSERVATION_CONCEPTS`, `MEMINDEX_CONTEXT_FULL_COUNT`, `MEMINDEX_CONTEXT_FULL_FIELD`, `MEMINDEX_CONTEXT_SESSION_COUNT`, `MEMINDEX_CONTEXT_SHOW_LAST_SUMMARY`, `MEMINDEX_CONTEXT_SHOW_LAST_MESSAGE`, `MEMINDEX_CONTEXT_MAIN_AGENT_ONLY`, `MEMINDEX_BRANCH_MEMORY_ENABLED`, `MEMINDEX_SEND_BRANCH_TO_HOSTING`, `MEMINDEX_FILE_READ_GATE_ENABLED`, `MEMINDEX_ENDLESS_MODE_ENABLED`, `MEMINDEX_FOLDER_CLAUDEMD_ENABLED`.

The route rejects a changed value with an error in these cases:

| Condition | Result |
|---|---|
| `MEMINDEX_PROVIDER` is not `claude`, `gemini`, `openrouter`, `codex` or `openai-compatible` | Rejected |
| `MEMINDEX_PROVIDER_BY_SOURCE` is not a JSON object, or names a provider that does not exist | Rejected |
| `MEMINDEX_OBSERVER_ENABLED` or `MEMINDEX_DISABLE_SUMMARY` is not `true` or `false` | Rejected |
| `MEMINDEX_QUOTA_FALLBACK_PROVIDER` is not `claude`, `codex`, `gemini`, `openrouter`, `openai-compatible`, `off` or empty | Rejected |
| `MEMINDEX_CLAUDE_AUTH_METHOD` is not `subscription`, `api-key`, `gateway` or `cli` | Rejected |
| `MEMINDEX_GEMINI_MODEL` is not `gemini-flash-latest`, `gemini-flash-lite-latest`, `gemini-3.5-flash`, `gemini-3.1-flash-lite` or `gemini-3-flash-preview` | Rejected |
| `MEMINDEX_CONTEXT_OBSERVATIONS` is outside 1 to 200 | Rejected |
| `MEMINDEX_CONTEXT_FULL_COUNT` is outside 0 to 20 | Rejected |
| `MEMINDEX_CONTEXT_SESSION_COUNT` is outside 1 to 50 | Rejected |
| `MEMINDEX_CONTEXT_FULL_FIELD` is not `narrative` or `facts` | Rejected |
| `MEMINDEX_OBSERVER_CONTEXT_WINDOW` is not empty and not a whole number of at least 8192 | Rejected |
| `MEMINDEX_OBSERVER_MAX_OUTPUT_TOKENS` is not a whole number from 256 to 1,000,000 | Rejected |
| `MEMINDEX_WORKER_PORT` is outside 1024 to 65535 | Rejected |
| `MEMINDEX_WORKER_HOST` is not `127.0.0.1`, `0.0.0.0`, `::1`, `::` or `localhost` | Rejected |
| `MEMINDEX_LOG_LEVEL` is not `DEBUG`, `INFO`, `WARN`, `ERROR` or `SILENT` | Rejected |
| `MEMINDEX_PYTHON_VERSION` does not match `3.X` or `3.XX` | Rejected |
| A boolean key is not `true` or `false` | Rejected |
| `MEMINDEX_OPENROUTER_REASONING_EFFORT` is not empty, `none`, `minimal`, `low`, `medium` or `high` | Rejected |
| `MEMINDEX_CODEX_REASONING_EFFORT` is not empty, `none`, `minimal`, `low`, `medium`, `high`, `xhigh`, `max` or `ultra` | Rejected |
| `MEMINDEX_OPENROUTER_SITE_URL` is not a valid URL | Rejected |
| `MEMINDEX_CLAUDE_CONFIG_DIR` or `MEMINDEX_OBSERVER_CLAUDE_CONFIG_DIR` is not a string | Rejected |

## 5. Worker and network settings

**Synopsis**: These keys set where the worker listens, who may call it and how long the hooks wait for it.
**Syntax**: `MEMINDEX_WORKER_PORT`, `MEMINDEX_WORKER_HOST`, `MEMINDEX_ALLOWED_ORIGINS`, `MEMINDEX_PUBLIC_URL`, `MEMINDEX_API_TIMEOUT_MS`, `MEMINDEX_SESSION_INIT_TIMEOUT_MS`, `MEMINDEX_IDLE_EXIT_SEC`, `MEMINDEX_TV_TOKEN`, `MEMINDEX_WORKER_AUTOSTART`, `MEMINDEX_HOOK_FAIL_LOUD_THRESHOLD`.

| Name | Type | Required | Default | Constraints |
|---|---|---|---|---|
| `MEMINDEX_WORKER_PORT` | number | No | `38700` plus the user id modulo 100; on Windows, a port from 39000 to 39499 chosen from the user's profile folder, or a saved replacement (see below) | Port 1024 to 65535 over HTTP. The worker listens on this port. |
| `MEMINDEX_WORKER_HOST` | string | No | `127.0.0.1` | File or environment only. `localhost` becomes `127.0.0.1`. The worker warns at start when the host is not loopback and `MEMINDEX_TV_TOKEN` is empty. |
| `MEMINDEX_ALLOWED_ORIGINS` | list | No | empty | Comma-separated full origins. MemIndex strips trailing slashes and lowercases them. Browser pages from these origins may call the worker, in addition to the viewer page the worker serves itself (on `localhost`, `127.0.0.1` or `[::1]` with the worker's own port). A page on any other port, even on `localhost`, is refused. Their host names also pass the Host check. |
| `MEMINDEX_PUBLIC_URL` | string | No | empty | Base URL for the viewer link. The worker trusts its origin like an allowed origin. The environment variable wins over the file. The server runtime also uses it as the base for MCP links. |
| `MEMINDEX_API_TIMEOUT_MS` | number | No | `30000` (`45000` on Windows) | Milliseconds. Bounds 500 to 300000. Read from the environment, then the file. |
| `MEMINDEX_SESSION_INIT_TIMEOUT_MS` | number | No | `10000` (`7000` on Windows) | Milliseconds. Minimum 500. Maximum 14000 on POSIX systems. On Windows the maximum equals the default. |
| `MEMINDEX_IDLE_EXIT_SEC` | number | No | `0` | Seconds of idle time before the worker exits. `0` means never. A value below 60 is raised to 60. A value that is not a non-negative integer is ignored with a warning. The monitor does not arm when `MEMINDEX_WORKER_AUTOSTART` is `false`, or when transcript watches or memory-file watches are active. |
| `MEMINDEX_TV_TOKEN` | string | No | empty (off) | Secret. A non-empty trimmed value turns on a read-only guard for non-loopback requests. See the notes below. |
| `MEMINDEX_WORKER_AUTOSTART` | boolean | No | `true` | `false` means hooks, the MCP server and the `start` command use a running worker and never launch, stop or recycle one. |
| `MEMINDEX_WORKER_HEARTBEAT_STALE_MS` | number | No | `120000` | Maximum age in milliseconds of a worker heartbeat before it stops protecting a silent worker from recovery. Bounds 10000 to 3600000; the environment wins over the file. A recently completed response protects the worker for at most ten minutes. |
| `MEMINDEX_HOOK_FAIL_LOUD_THRESHOLD` | number | No | `3` | After this many consecutive hook runs that cannot reach the worker (minimum 1), MemIndex shows the outage notice once per session. |

**Windows port reservations**: Hyper-V, WSL and Docker can cause Windows to reserve a different block of ports after a restart. If Windows refuses the default worker port, MemIndex checks for an available replacement. This applies only when `MEMINDEX_WORKER_PORT` is absent from both the environment and settings.

The replacement is saved in `<data directory>/state/worker-port.json`, without changing `settings.json`. Hooks, commands, MCP and the viewer use that saved port on later starts. MemIndex keeps it even if the usual port becomes available again; if Windows later refuses the replacement, MemIndex chooses and saves another. `npx memindex status` and `npx memindex doctor` show the port in use and explain when Windows reserved the usual one. Other operating systems and isolated test homes keep their existing port behavior.

To pin a port, set `MEMINDEX_WORKER_PORT` in the environment or add `"MEMINDEX_WORKER_PORT": "50001"` to your settings file, using a port available on your computer. MemIndex never replaces a port you set explicitly. An existing `MEMINDEX_WORKER_PORT` entry also counts as pinned, including a default saved by an older install; remove that entry to allow automatic selection. If a pinned port is refused, choose another value or remove the setting, then run `npx memindex start`. A session-start notice explains when a port problem prevents memory from saving.

**Behavior of the guard for `MEMINDEX_TV_TOKEN`**:

1. The worker does not restrict loopback requests.
2. A non-loopback request MAY use only GET or HEAD on the exact paths `/tv`, `/tv.html`, `/stream` and `/api/observations`.
3. The client sends the token as a Bearer token, an `X-Api-Key` header or a `?token=` query value. The worker compares it in constant time.
4. A non-GET method returns 403. Another path returns 404. A missing or wrong token returns 401.
5. The worker logs at most 10 denial warnings per client per minute.

**Security**: Keep `MEMINDEX_WORKER_HOST` at `127.0.0.1` unless a trusted network needs access. To create a token, run `node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"`.
**Example**: `"MEMINDEX_IDLE_EXIT_SEC": "900"` makes an idle worker exit after 900 seconds.
**Related**: [worker-api.md](worker-api.md), [hooks-and-integrations.md](hooks-and-integrations.md).

## 6. Data and storage settings

**Synopsis**: These keys set the data directory, the log level, the Python version for Chroma, the mode and retention.
**Syntax**: `MEMINDEX_DATA_DIR`, `MEMINDEX_LOG_LEVEL`, `MEMINDEX_PYTHON_VERSION`, `MEMINDEX_MODE`, `MEMINDEX_HOSTING_OFFER`, `MEMINDEX_SKILLS_DISABLED`, `MEMINDEX_TOOL_USES_RETENTION_DAYS`.

| Name | Type | Required | Default | Constraints |
|---|---|---|---|---|
| `MEMINDEX_DATA_DIR` | path | No | `~/.memindex` | Resolution is described in section 4.2. |
| `MEMINDEX_LOG_LEVEL` | string | No | `INFO` | `DEBUG`, `INFO`, `WARN`, `ERROR` or `SILENT`. An invalid value gives `INFO`. The loader reads it from the settings file (flat or wrapped). |
| `MEMINDEX_PYTHON_VERSION` | string | No | `3.13` | Form `3.X` or `3.XX`. The environment wins. MemIndex passes it as `--python` to `uvx` when it starts the Chroma server. |
| `MEMINDEX_MODE` | string | No | `code` | A mode id. The file `plugin/modes/<id>.json` MUST exist. Overrides can chain, for example `code--chill--ko`. Each override loads from the same parent (`code--chill.json`, then `code--ko.json`) and applies left to right. A missing override keeps the parent mode. |
| `MEMINDEX_HOSTING_OFFER` | boolean | No | `true` | The installer and the start of each session show a one-line hosting offer. Users on the hosted service do not see it at session start. The values `1`, `true`, `yes` and `on` (any case) mean on. Any other value means off. |
| `MEMINDEX_SKILLS_DISABLED` | list | No | empty | Comma-separated names of bundled skills to leave out, for example `weekly-digests,timeline-report`. Names are folder names under `plugin/skills` or an integration's `skills` folder, without a namespace prefix. Whitespace is trimmed; unknown names and invalid names are ignored. Applies during install, repair and update. |
| `MEMINDEX_LOG_RETENTION_DAYS` | number | No | `30` | Removes daily logs older than this many UTC days at worker startup and once a day. Recently modified files and today’s and yesterday’s logs are kept. `0` or an invalid value keeps logs forever. |
| `MEMINDEX_TOOL_USES_RETENTION_DAYS` | number | No | `0` | `0` keeps `tool_uses` rows forever. A positive integer deletes `tool_uses` rows older than that many days when the worker starts. Only rows linked to an existing observation are deleted. An invalid value keeps rows forever. |

**Behavior of `MEMINDEX_MODE`**: the mode `code` has these observation types: `bugfix`, `feature`, `refactor`, `change`, `discovery`, `decision`, `security_alert`, `security_note`, `sensitive`. It has these concepts: `how-it-works`, `why-it-exists`, `what-changed`, `problem-solution`, `gotcha`, `pattern`, `trade-off`.
Custom modes load from `~/.memindex/modes/`. User files cannot shadow bundled mode IDs; customize bundled `code` with a `code--<name>` override. `MEMINDEX_MODES_DIR` is an explicit development override. After inheritance, every mode must provide valid types, concepts and complete prompts. Invalid content is rejected with its path and invalid keys. Missing modes fall back to validated bundled `code`.

**Behavior of `MEMINDEX_SKILLS_DISABLED`**: set `"MEMINDEX_SKILLS_DISABLED": "weekly-digests,timeline-report"` in the settings file, then run `npx memindex repair` to apply the choice to an existing installation. Install and update apply the saved list too. To restore a skill, remove its name from the list and run repair again. An empty list installs every bundled skill. User-created skills with other names stay untouched; if a disabled skill was edited locally, move that copy before running repair. This setting does not turn off hooks or memory capture. Restart your agent session to refresh its skill list.
**Side effects**: the retention purge deletes rows from the database file.

**WARNING**: A retention purge cannot be undone. Back up `memindex.db` before you set `MEMINDEX_TOOL_USES_RETENTION_DAYS` above `0`.
**Related**: [how-it-works.md](how-it-works.md).

The worker also sweeps its plugin cache five minutes after startup and once a day. It keeps the newest two usable versions, registered installs, the running worker and versions used by live host sessions. Cleanup permanently deletes old cache folders and logs the versions removed and their total file bytes. Symbolic links to other folders are not followed.

## 7. Note provider and model settings

**Synopsis**: These keys choose the provider that writes observations and the model, the concurrency and the batching.
**Syntax**: the keys in the tables of sections 7.1 to 7.7.

### 7.1 Provider choice and tiers

Knowledge agents use `MEMINDEX_PROVIDER` for priming and answering questions, with the same model and credentials as the note writer. Claude keeps its resumable conversation. Other providers receive the observations matching each question, ranked by relevance; when nothing matches, they receive the full corpus. Matching preserves Unicode letters and vowel marks and recognizes canonically equivalent spellings without changing the saved text. Chinese and Japanese terms of at least two letters also match within unspaced text, with exact words ranked higher. Up to ten recent questions and answers are saved with the corpus so follow-ups survive worker restarts. Repriming clears this history. A missing configuration, provider failure or empty reply returns an error without switching to Claude.

| Name | Type | Required | Default | Constraints |
|---|---|---|---|---|
| `MEMINDEX_PROVIDER` | string | No | `claude` | `claude`, `gemini`, `openrouter`, `codex` or `openai-compatible`. The note writer chooses in this order: `codex` when selected; `openrouter` when selected and usable; `gemini` when selected and a key exists; `openai-compatible` when selected and available; otherwise `claude`. For note writing, a provider that is not ready falls through to `claude` without an error. Knowledge agents require the selected provider to be configured and return its failures as errors. |
| `MEMINDEX_MODEL` | string | No | `haiku` | A model id. The aliases `$TIER:fast`, `$TIER:smart`, `$TIER:simple` and `$TIER:summary` resolve at request time to the matching tier key. Only the `claude` provider reads a model override. |
| `MEMINDEX_TIER_ROUTING_ENABLED` | boolean | No | `true` | `false` turns off the per-batch model override. |
| `MEMINDEX_TIER_SIMPLE_MODEL` | string | No | `haiku` | Model for a batch that holds only Read, Glob, Grep, LS or ListMcpResourcesTool events. |
| `MEMINDEX_TIER_SUMMARY_MODEL` | string | No | empty | Model for summaries. Empty means the default model. |
| `MEMINDEX_TIER_FAST_MODEL` | string | No | `haiku` | The target of `$TIER:fast`. |
| `MEMINDEX_TIER_SMART_MODEL` | string | No | `sonnet` | The target of `$TIER:smart`. |
| `MEMINDEX_MAX_CONCURRENT_AGENTS` | number | No | `2` | Number of Claude SDK subprocess slots, capped at 10. A full pool waits for a slot; an idle session yields when others wait. The worker re-reads it on every check, so no restart is needed. |
| `MEMINDEX_PROVIDER_BY_SOURCE` | JSON object | No | empty | Picks the note writer per agent, for example `{"codex":"codex","claude":"claude"}` puts Codex sessions on Codex and Claude Code sessions on Claude. Keys are agent names as MemIndex shows them (`claude`, `codex`, `cursor`, `kimi`, ...); `claude-code` also works for `claude`. An agent that is not listed uses `MEMINDEX_PROVIDER`. Values are the same names as `MEMINDEX_PROVIDER`; one that is not ready falls through to `claude`. A value that is not valid JSON is ignored, with a warning in the worker log. |
| `MEMINDEX_OBSERVER_ENABLED` | `true` or `false` | No | `true` | `false` pauses note writing: no new model calls for notes or summaries. Existing memory, search and the session-start panel keep working, and the status line reads "memory: notes paused" instead of "MEMORY NOT SAVING". Events from agents are not stored while it is off, so turning it back on starts fresh. Work already running when you switch it off finishes. |
| `MEMINDEX_DISABLE_SUMMARY` | `true` or `false` | No | `false` | `true` skips the end-of-session summary, which suits headless and scripted runs. Notes are still written. |

### 7.2 Claude

| Name | Type | Required | Default | Constraints |
|---|---|---|---|---|
| `MEMINDEX_CLAUDE_AUTH_METHOD` | string | No | `subscription` | `subscription`, `api-key`, `gateway` or `cli`. MemIndex stores this value as a label for the installer and the viewer. The worker code does not branch on it. The credential comes from `~/.memindex/.env` (API key, auth token, base URL) or, when absent, from the Claude Code login read at spawn. If that login is missing or expired, a long-lived token works instead: put `CLAUDE_CODE_OAUTH_TOKEN=<token from claude setup-token>` in `~/.memindex/.env` (or set it in the worker's environment, which wins). Sessions that paused because Claude was signed out try again within a minute of a different token appearing in the environment or the `.env`, without waiting for new activity. A fresh `/login` is picked up at the next session start. |
| `CLAUDE_CODE_PATH` | path | No | empty | Path to the Claude Code program. File or environment only. `~` is expanded. The path MUST exist and pass a version check. Empty or invalid means auto-detect. |
| `MEMINDEX_CLAUDE_CONFIG_DIR` | path | No | empty | Selects the credential profile. On macOS the keychain service is `Claude Code-credentials-<first 8 hex characters of the SHA-256 of the folder>`. MemIndex sets `CLAUDE_CONFIG_DIR` to this value for the SDK subprocess. |
| `MEMINDEX_OBSERVER_CLAUDE_CONFIG_DIR` | path | No | empty | Sets `CLAUDE_CONFIG_DIR` for the subprocess for transcripts only. MemIndex honors it only when `MEMINDEX_CLAUDE_CONFIG_DIR` is empty. It keeps internal session transcripts out of `~/.claude/projects`. |
| `MEMINDEX_CLAUDE_AUTO_MEMORY_DISABLED` | string | No | empty | Set by the installer, not by you. `true` means the install turned off Claude Code's own auto memory itself, so uninstall turns it back on only then. |

When the observer cannot read your Claude Code sign-in, the worker warning names the credential store it checked (including the macOS keychain service and account). If `claude auth status` shows you are signed in, check whether the terminal uses a different `CLAUDE_CONFIG_DIR` or `CLAUDE_SECURESTORAGE_CONFIG_DIR`. A token from `claude setup-token` in `~/.memindex/.env` as `CLAUDE_CODE_OAUTH_TOKEN` lets the worker use that sign-in. A login the CLI has ended, with cleared tokens, needs a fresh login or explicit credential; it cannot refresh itself.

### 7.3 Codex

| Name | Type | Required | Default | Constraints |
|---|---|---|---|---|
| `MEMINDEX_CODEX_MODEL` | string | No | empty | Empty means the Codex default model. |
| `MEMINDEX_CODEX_PATH` | string | No | `codex` | Program name or path. On Windows the value MUST NOT hold unsafe shell characters. |
| `MEMINDEX_CODEX_REASONING_EFFORT` | string | No | `low` | Empty, `none`, `minimal`, `low`, `medium`, `high`, `xhigh`, `max` or `ultra` over HTTP. |
| `MEMINDEX_CODEX_MAX_CONCURRENT_AGENTS` | number | No | `2` | 1 to 8. Another value gives `2`. |
| `MEMINDEX_CODEX_OBSERVATION_BATCH_SIZE` | number | No | `8` | 1 to 32. |
| `MEMINDEX_CODEX_OBSERVATION_BATCH_MAX_CHARS` | number | No | `32000` | Up to 128000. A value below 4000 gives `32000`. |

Sign in to Codex with `codex login` as the user running MemIndex. MemIndex uses that existing ChatGPT sign-in from `$CODEX_HOME/auth.json` (or `~/.codex/auth.json`); it does not use an OpenAI API key. On macOS and Linux the file must belong to that user and deny group and other access.

To keep your primary note writer and use your ChatGPT subscription only while its quota breaker holds, select **Codex (uses your ChatGPT subscription)** under **Quota Fallback**, or set `MEMINDEX_QUOTA_FALLBACK_PROVIDER` to `codex`. Set `MEMINDEX_CODEX_MODEL` to choose a model, or leave it empty for the Codex default. `npx memindex doctor` checks the Codex CLI and sign-in for the primary and fallback. A missing login, a recent CLI setup failure, or a fallback that is itself on hold leaves work waiting for the primary to recover.

### 7.4 Gemini

| Name | Type | Required | Default | Constraints |
|---|---|---|---|---|
| `MEMINDEX_GEMINI_API_KEY` | secret | No | empty | The key. Falls back to `GEMINI_API_KEY` in `~/.memindex/.env`. |
| `MEMINDEX_GEMINI_API_KEYS` | secret list | No | empty | Extra keys, separated by newlines or commas. At most 32 keys form the rotation pool. |
| `MEMINDEX_GEMINI_MODEL` | string | No | `gemini-flash-latest` | One of the five models in section 4.5. An invalid value falls back to the default with a warning. |
| `MEMINDEX_GEMINI_RATE_LIMITING_ENABLED` | boolean | No | `true` | When `true`, the worker waits between requests. The minimum delay is `ceil(60000 / requests per minute) + 100` milliseconds. The limits are 10 for `gemini-flash-latest`, 15 for `gemini-flash-lite-latest`, 10 for `gemini-3.5-flash`, 15 for `gemini-3.1-flash-lite` and 5 for `gemini-3-flash-preview`. |

### 7.5 OpenRouter

| Name | Type | Required | Default | Constraints |
|---|---|---|---|---|
| `MEMINDEX_OPENROUTER_API_KEY` | secret | No | empty | Falls back to `OPENROUTER_API_KEY` in `~/.memindex/.env`. |
| `MEMINDEX_OPENROUTER_API_KEYS` | secret list | No | empty | Extra keys for the rotation pool. The environment variable wins when it is present. |
| `MEMINDEX_OPENROUTER_MODEL` | string | No | `cohere/north-mini-code:free` | A model id, or a list separated by commas or spaces. The first entry is the model. The other entries go into the `models` fallback array. |
| `MEMINDEX_OPENROUTER_BASE_URL` | URL | No | empty | Settings file or environment only. Empty uses `https://openrouter.ai/api/v1/chat/completions`. MemIndex appends `/chat/completions` to a base URL. The provider then works as a generic OpenAI-compatible client. It also reads the environment variable `OPENROUTER_BASE_URL`. |
| `MEMINDEX_OPENROUTER_TEMPERATURE` | number | No | empty | A number from 0 to 2, merged into the request. |
| `MEMINDEX_OPENROUTER_SITE_URL` | URL | No | empty | Sent as the `HTTP-Referer` header. Empty sends `https://memindex.ai`. |
| `MEMINDEX_OPENROUTER_APP_NAME` | string | No | `memindex` | Sent as the title header. |
| `MEMINDEX_OPENROUTER_EXTRA_BODY` | JSON object | No | empty | MemIndex merges it into every request. It MUST NOT set `model`, `models`, `messages`, `stream`, `stream_options`, `max_tokens` or `max_completion_tokens`. Set it in the file or the environment only. |
| `MEMINDEX_OPENROUTER_REASONING_EFFORT` | string | No | empty | Empty, `none`, `minimal`, `low`, `medium` or `high`. MemIndex sends it to openrouter.ai only. It overrides a `reasoning` field in the extra body. Empty means reasoning is off: openrouter.ai gets `reasoning: {"enabled": false}` and any other gateway gets `reasoning_effort: "none"`, unless the extra body sets its own reasoning field. A gateway that rejects the setting is asked again without it, and MemIndex remembers that for the rest of the run. |

### 7.6 OpenAI-compatible

| Name | Type | Required | Default | Constraints |
|---|---|---|---|---|
| `MEMINDEX_OPENAI_COMPAT_PRESET` | string | No | empty (custom) | A preset id from the list below. Settings file or environment only. |
| `MEMINDEX_OPENAI_COMPAT_API_KEY` | secret | No | empty | Falls back to `OPENAI_COMPAT_API_KEY` in `~/.memindex/.env`. It never shares the OpenRouter key. |
| `MEMINDEX_OPENAI_COMPAT_API_KEYS` | secret list | No | empty | Extra keys for the rotation pool. |
| `MEMINDEX_OPENAI_COMPAT_BASE_URL` | URL | No | empty | Settings file or environment only. Overrides the preset URL. An endpoint on localhost, `.local`, `127.x`, `::1`, `0.0.0.0` or a private range needs no key. |
| `MEMINDEX_OPENAI_COMPAT_MODEL` | string | No | empty | MemIndex passes it unchanged. Empty means the preset default. |

Presets (id, base URL, default model): `nvidia-nim` (`https://integrate.api.nvidia.com/v1`, `nvidia/nemotron-3.5-lightning-30b-a3b`); `orcarouter` (`https://api.orcarouter.ai/v1`, `openai/gpt-4o-mini`); `api-route` (`https://global.api-route.com/v1`); `opper` (`https://api.opper.ai/v3/compat`, `gpt-5.4-mini`); `atlascloud` (`https://api.atlascloud.ai/v1`, `deepseek-ai/deepseek-v4-flash`); `deepseek` (`https://api.deepseek.com/v1`, `deepseek-chat`); `opencode-go` (`https://opencode.ai/zen/go/v1`, `kimi-k3`, sends the header `x-opencode-session`); `opencode-zen` (`https://opencode.ai/zen/v1`, no default model); `groq` (`https://api.groq.com/openai/v1`, no default model); `together` (`https://api.together.xyz/v1`, no default model); `minimax` (`https://api.minimax.io/v1`, `MiniMax-M3`); `minimax-cn` (`https://api.minimaxi.com/v1`, `MiniMax-M3`); `iflytek` (`https://maas-api.cn-huabei-1.xf-yun.com/v2`, `spark-x2.5`); `ollama` (`http://localhost:11434/v1`); `lmstudio` (`http://localhost:1234/v1`); `vllm` (`http://localhost:8000/v1`); `custom`. The code does not specify the default model for presets that the list shows without one. The file checked is `src/shared/openai-compat-presets.ts`.

### 7.7 Quota, fallback, timeouts and limits

| Name | Type | Required | Default | Constraints |
|---|---|---|---|---|
| `MEMINDEX_QUOTA_FALLBACK_PROVIDER` | string | No | `claude` | `claude` (empty also means `claude`), `codex`, `gemini`, `openrouter`, `openai-compatible` or `off`. An unrecognized value turns the fallback off. When the breaker of the selected provider holds, the worker routes work to the fallback if it is ready. It probes the primary again after the window. |
| `MEMINDEX_QUOTA_FALLBACK_MODEL` | string | No | empty | Claude model for a Claude fallback run only. Empty means `MEMINDEX_MODEL` with tier routing. |
| `MEMINDEX_QUOTA_ALLOW_EXTRA_USAGE` | boolean | No | `false` | Only the text `true` turns it on. Then Claude subscription note writing continues on paid extra usage, and only while Claude reports that extra usage is available. Otherwise the included windows stop it as usual. |
| `MEMINDEX_QUOTA_THRESHOLD_FIVE_HOUR` | number | No | `0.95` | A fraction from 0 to 1 of the window use at which a subscription observer stops. |
| `MEMINDEX_QUOTA_THRESHOLD_SEVEN_DAY` | number | No | `0.93` | Same rule, for the seven-day window. |
| `MEMINDEX_QUOTA_THRESHOLD_SEVEN_DAY_OPUS` | number | No | `0.93` | Same rule, for the Opus window. |
| `MEMINDEX_QUOTA_THRESHOLD_SEVEN_DAY_SONNET` | number | No | `0.92` | Same rule, for the Sonnet window. |
| `MEMINDEX_QUOTA_THRESHOLD_OVERAGE` | number | No | `0.95` | Same rule, for overage use. |
| `MEMINDEX_LLM_TIMEOUT_MS` | number | No | `180000` | Whole milliseconds from 500 to 300000. Per-attempt deadline for requests that are not streamed. |
| `MEMINDEX_LLM_STREAM_IDLE_TIMEOUT_MS` | number | No | `90000` | 1000 to 300000. Another value gives the default. A streamed request also has a 300-second cap. Restart the worker after a change. |
| `MEMINDEX_FIELD_OPTIMIZE_TIMEOUT_MS` | number | No | `180000` | Deadline for condensing an oversized tool field. On a timeout the worker truncates the field. |
| `MEMINDEX_FIELD_CONDENSE_MAX_THINKING_TOKENS` | number | No | empty | Optional streaming thinking-token cap (`estimated_tokens`) for Claude oversized-field condense calls. When exceeded while streaming, the worker stops the Claude child directly and falls back to head/tail truncation. Unset leaves thinking uncapped. |
| `MEMINDEX_FIELD_CONDENSE_MAX_REPLY_CHARS` | number | No | empty | Optional streaming reply-character cap (`text_delta` characters) for Claude oversized-field condense calls, tracked separately from thinking. When exceeded while streaming, the worker stops the Claude child directly and falls back to head/tail truncation. Unset leaves reply length uncapped. |
| `MEMINDEX_OBSERVER_MAX_CONVERSATION_CHARS` | number | No | `100000` | A positive integer. The worker ends an observer conversation that grows past it and starts a new one. When the context window is known and smaller, the limit drops to half the window times 4 characters. Existing settings still on the old `400000` default move to `100000` once; customised values stay unchanged. The move is recorded beside the settings file, so choosing `400000` afterwards keeps that value. |
| `MEMINDEX_OBSERVER_CONTEXT_WINDOW` | number | No | empty (automatic) | Tokens. A whole number of at least 8192 over HTTP. Automatic means: the OpenRouter catalogue (3-second fetch, 1-hour cache), 1,048,576 for Gemini, 200,000 for Claude (1,000,000 for a `[1m]` model) and 131,072 otherwise. |
| `MEMINDEX_OBSERVER_MAX_OUTPUT_TOKENS` | number | No | `4096` | 256 to 1,000,000. Applies to HTTP observer requests (OpenRouter, OpenAI-compatible, Gemini). Read on each request. |

**Behavior of the quota thresholds**: a blank value gives the default. A value outside 0 to 1 (for example `93`) falls back to the default with one warning. The value `0` stops the observer at any use. Authentication by API key never aborts. A reset-grace buffer of 15 minutes also applies above a use of 0.85.
**Behavior of key pools**: a pool of one key passes through. A pool rotates on `rate_limit` (cooldown 60 seconds, or the Retry-After value clamped to 1 second to 15 minutes), on `quota_exhausted` (30 minutes) and on `auth_invalid` (6 hours). The worker saves cooldowns in `api-key-cooldown.json` as fingerprints and never as keys.
**Security**: keys are masked in `GET /api/settings`. Keep the credentials file at mode 0600.
**Example**: `"MEMINDEX_PROVIDER": "openai-compatible", "MEMINDEX_OPENAI_COMPAT_PRESET": "ollama"` selects a local Ollama endpoint.
**Related**: [memory-pipeline.md](memory-pipeline.md).

## 8. Search and Chroma settings

**Synopsis**: These keys set up search by meaning and the recency window.

Search by meaning is built into the worker, which runs the model in its own low-priority process. It needs no Python, no `uv` and no `chroma-mcp` process. It uses the all-MiniLM-L6-v2 model, the same model Chroma used by default. The model (23 MB) downloads once, the first time the worker needs it, into `<data directory>/models`, and works offline after that. Vectors are stored in `<data directory>/vectors.db`. MemIndex falls back to `chroma-mcp` only when `MEMINDEX_CHROMA_MODE` is `remote` or `MEMINDEX_CHROMA_EMBEDDING_FUNCTION` is not `default`. The keys marked "chroma-mcp only" do nothing otherwise.
**Syntax**: `MEMINDEX_CHROMA_*` keys and `MEMINDEX_SEARCH_RECENCY_DAYS`.

| Name | Type | Required | Default | Constraints |
|---|---|---|---|---|
| `MEMINDEX_CHROMA_ENABLED` | boolean | No | `true` | `false` means search uses SQLite word search only. It turns off search by meaning, built in or not. |
| `MEMINDEX_CHROMA_MODE` | string | No | `local` | `local` uses the built-in search (with `default` embeddings) or, with another embedding function, starts a persistent `chroma-mcp==0.2.6` through `uvx` with data in `<data directory>/chroma`. `remote` uses an HTTP client to your Chroma server. |
| `MEMINDEX_CHROMA_HOST` | string | No | `127.0.0.1` | Remote mode only. |
| `MEMINDEX_CHROMA_PORT` | number | No | `8000` | Remote mode only. |
| `MEMINDEX_CHROMA_SSL` | boolean | No | `false` | Remote mode only. |
| `MEMINDEX_CHROMA_TENANT` | string | No | `default_tenant` | Remote mode only. |
| `MEMINDEX_CHROMA_DATABASE` | string | No | `default_database` | Remote mode only. MemIndex passes it only when it differs from the default. |
| `MEMINDEX_CHROMA_API_KEY` | secret | No | empty | Remote mode only. Set it in the file or the environment. |
| `MEMINDEX_CHROMA_SEARCH_BUDGET_MS` | number | No | `20000` | How long one search waits on search by meaning, in milliseconds, before it answers from word search instead. 5000 to 25000; a whole number outside that range is held to it, and anything else uses the default. |
| `MEMINDEX_CHROMA_PREWARM_TIMEOUT_MS` | number | No | `120000` | chroma-mcp only. 1 to 600000. The environment is read first. An invalid value gives a warning. |
| `MEMINDEX_CHROMA_MUTATION_TIMEOUT_MS` | number | No | `600000` | chroma-mcp only. Clamped to 60000 to 3600000. |
| `MEMINDEX_CHROMA_MAX_PENDING_MUTATIONS` | number | No | `5000` | Index writes allowed to wait, for `chroma-mcp` and the built-in search. A positive integer. |
| `MEMINDEX_CHROMA_BACKFILL_PAUSE_RATIO` | number | No | `1` | Bulk vector backfill waits between rows for the previous row's write time multiplied by this ratio. Shared across concurrent projects. `0` disables pacing; fractions are allowed, from 0 to 10. Invalid values use `1` and warn once. Live indexing is never paced. Read at the start of each backfill. |
| `MEMINDEX_CHROMA_PROCESS_NICE` | integer | No | `10` | chroma-mcp only. Linux and macOS launch it as `nice -n N uvx ...` when `nice` is executable on PATH. `0` disables this; 0 to 19 are allowed. Invalid values use `10` and warn once. Windows is unchanged. Restart the worker after changing it. |
| `MEMINDEX_CHROMA_MEMORY_LIMIT_MB` | number | No | `2048` | chroma-mcp only. `0` turns the cap off. The minimum is 256. Local mode only. MemIndex checks every 60 seconds and restarts the process at most once per 15 minutes. A value that is not an integer gives `2048`. |
| `MEMINDEX_CHROMA_EMBEDDING_FUNCTION` | string | No | `default` | `default` (all-MiniLM-L6-v2, local, built in), `openai`, `cohere`, `jina`, `voyageai` or `roboflow`. Any value but `default` uses `chroma-mcp`. It applies to new collections only. Another value gives an error when a collection is created. |
| `MEMINDEX_CHROMA_FACT_MODE` | string | No | `separate` | How the facts of a note enter the search index. `separate` indexes one document per fact. `joined` indexes one document for all the facts of a note. `off` leaves facts out and indexes the narrative and the other fields. Changing it rebuilds the index from your notes once, at the next worker start. |
| `MEMINDEX_CHROMA_EXCLUDE_NEWER` | string | No | `default` | chroma-mcp only. A date (`YYYY-MM-DD`) or timestamp that limits which package releases `uvx` may use, so one cutoff always resolves to one environment. `default` uses the cutoff shipped with MemIndex. An empty string turns the cutoff off, for a package index that publishes no upload times; if the worker's environment has `UV_EXCLUDE_NEWER` set, `uvx` uses that cutoff instead, so unset it too. An invalid value warns and uses the default. |
| `MEMINDEX_CHROMA_UVX_PATH` | path | No | empty | chroma-mcp only. The `uvx` program or its folder. File or environment only. Empty searches `UV_INSTALL_DIR`, `XDG_BIN_HOME`, `~/.local/bin`, `~/.cargo/bin`, the macOS Homebrew folders and then `PATH`. |
| `MEMINDEX_SEARCH_RECENCY_DAYS` | number | No | `90` | A date-less semantic search ranks only Chroma matches from the last N days; in relevance order, `search` and `search_observations` also rank exact keyword (FTS5) matches of any age, while per-prompt injection applies the window to keyword matches too. `0` turns the window off. An explicit `dateStart` or `dateEnd` wins. A malformed value keeps `90` with a warning. Restart the worker after a change. |

**WARNING**: The embedding functions `openai`, `cohere`, `jina`, `voyageai` and `roboflow` send observation text to the vendor. They need the vendor key in the environment. Re-index after you change the function.
**Side effects**: built-in search writes `<data directory>/vectors.db` and `<data directory>/models`, and keeps the model in memory only while it works (it unloads after two minutes idle). The `chroma-mcp` modes start a child process and write the Chroma folder.

**Moving from Chroma**: the first start after an update gives every note a vector again, in the background, in the order of the notes' ids, eight at a time. Search keeps working while it runs: notes that have no vector yet are found by word search. The progress is saved in `<data directory>/vector-sync-state.json`, so a restart carries on where it stopped. The old `chroma/` folder and `chroma-sync-state.json` are left untouched; delete them yourself when you no longer need them. Remote mode and other embedding functions keep using them.
**Related**: [memory-pipeline.md](memory-pipeline.md), [mcp-tools.md](mcp-tools.md).

## 9. Context injection settings

**Synopsis**: These keys control the text that MemIndex adds at session start and with each prompt.
**Syntax**: `MEMINDEX_CONTEXT_*`, `MEMINDEX_REINFORCE_ALPHA`, `MEMINDEX_SEMANTIC_INJECT*` and related keys.

| Name | Type | Required | Default | Constraints |
|---|---|---|---|---|
| `MEMINDEX_CONTEXT_PROJECTS` | string | No | `current` | `all` includes other non-excluded projects in local-worker session-start context. Checkout projects stay last. A missing catalog, server runtime or path-based exclusion keeps checkout scope; the catalog cannot check paths. Context counts still bound the output. |
| `MEMINDEX_CONTEXT_OBSERVATIONS` | number | No | `50` | 1 to 200 over HTTP. Total timeline items. |
| `MEMINDEX_CONTEXT_FULL_COUNT` | number | No | `0` | 0 to 20 over HTTP. Number of observations that show the full field. |
| `MEMINDEX_CONTEXT_FULL_FIELD` | string | No | `narrative` | `narrative` or `facts`. |
| `MEMINDEX_CONTEXT_SESSION_COUNT` | number | No | `10` | 1 to 50 over HTTP. Number of summaries. |
| `MEMINDEX_CONTEXT_SHOW_LAST_SUMMARY` | boolean | No | `true` | Shows the last summary. |
| `MEMINDEX_CONTEXT_SHOW_LAST_MESSAGE` | boolean | No | `false` | Shows the last assistant reply of the prior session, read from the transcript. It forces a live render. |
| `MEMINDEX_BRANCH_MEMORY_ENABLED` | boolean | No | `true` | Tags each note with its active git branch, ranks that branch first and shows pins in the session-start panel. `false` stops tagging and ranking. |
| `MEMINDEX_BRANCH_ACTIVE_DAYS` | number | No | `14` | A branch is active while its checkout's latest HEAD reflog entry is less than this many days old. Commits, checkouts, merges, rebases and resets count as activity. Detached HEAD and missing or unreadable reflogs give no branch. Use a positive whole number; invalid values use `14`. Settings files and environment overrides are read when checking activity. Existing notes keep their tags. |
| `MEMINDEX_SEND_BRANCH_TO_HOSTING` | boolean | No | `true` | Sends the git branch name to MemIndex hosting with each event, search and session-start request so the server can rank by branch. `false` keeps branch names on this machine: local ranking and pins still work, and hosting receives none. It has no effect when `MEMINDEX_BRANCH_MEMORY_ENABLED` is `false`, which sends none either. |
| `MEMINDEX_CONTEXT_SHOW_READ_TOKENS` | boolean | No | `false` | Shows the read-token column. |
| `MEMINDEX_CONTEXT_SHOW_WORK_TOKENS` | boolean | No | `false` | Shows the work-token column. |
| `MEMINDEX_CONTEXT_SHOW_SAVINGS_AMOUNT` | boolean | No | `false` | Shows the estimated savings amount. |
| `MEMINDEX_CONTEXT_SHOW_SAVINGS_PERCENT` | boolean | No | `true` | Shows the estimated savings percentage. |
| `MEMINDEX_CONTEXT_SHOW_TERMINAL_OUTPUT` | boolean | No | `true` | Adds the coloured terminal render as a system message. Codex gets a short list of the newest notes instead. |
| `MEMINDEX_CONTEXT_OBSERVATION_TYPES` | list | No | empty | Comma-separated. Narrows the type list of the active mode. An id that is not in the mode is ignored with a warning. An empty or all-invalid value gives the full list. |
| `MEMINDEX_CONTEXT_OBSERVATION_CONCEPTS` | list | No | empty | Same rule, for concepts. |
| `MEMINDEX_CONTEXT_MAIN_AGENT_ONLY` | boolean | No | `true` | Excludes observations of subagents. Any value other than `false` means `true`. |
| `MEMINDEX_SESSION_START_INCLUDE_ALL_SOURCES` | boolean | No | `false` | `false` applies the `platformSource` filter at session start. |
| `MEMINDEX_REINFORCE_ALPHA` | number | No | `0` | A positive number turns on ACT-R ranking. The worker widens the candidate pool (5 times, up to 500), and re-confirmed older observations climb. The newest quarter of the window stays ranked by recency. `0` ranks by recency. |
| `MEMINDEX_MEMORY_INSTRUCTIONS_ENABLED` | boolean | No | `true` | `false` removes the memory instructions block. |
| `MEMINDEX_WELCOME_HINT_ENABLED` | boolean | No | `true` | Shows a hint only while the project has no observations. The environment wins. |
| `MEMINDEX_WORK_STATE_ENABLED` | boolean | No | `true` | `false` removes the work-state section and the `work_state_*` MCP tools. |
| `MEMINDEX_ENDLESS_MODE_ENABLED` | boolean | No | `true` | After a compaction MemIndex injects a pointer to the session record. `false` turns it off. The bottle routes also check it. |
| `MEMINDEX_FILE_READ_GATE_ENABLED` | boolean | No | `true` | MemIndex validates and stores it. No code reads it to act. The file-context hook adds the file timeline as context and never blocks a read. The setting has no effect. The files checked are `src/cli/handlers/file-context.ts` and a search of `src`. |
| `MEMINDEX_SEMANTIC_INJECT` | string | No | `auto` | `true` (any case) turns it on. `auto` turns it on only when `MEMINDEX_MODE` is `personal`. Any other value turns it off. On each prompt of at least 20 characters (not `[media prompt]`) the hook calls `POST /api/context/semantic`. |
| `MEMINDEX_SEMANTIC_INJECT_LIMIT` | number | No | `5` | The worker clamps it to 1 to 20. The server runtime path caps it at 200. The injected text is capped at 10,000 characters. |
| `MEMINDEX_SEMANTIC_INJECT_FORMAT` | string | No | `narrative` | `narrative` gives title and narrative per match. `index` gives id, title and subtitle lines. Expand them with `get_observations`. |

Estimated savings assume that reading each note replaces repeating the work recorded for it. Context statistics compare the work tokens recorded for the shown observations with estimated read tokens; they do not measure avoided work or net savings after capture, summarizing, retrieval and injected-context costs.

**Behavior of the budget**: MemIndex limits the session-start output to 10,000 characters. It reduces in this order until the text fits: set the full count to 0; hide the last summary; hide the last message; halve the session count; halve the observations. The header, the footer and at least one observation always remain.
**Related**: [features.md](features.md), [mcp-tools.md](mcp-tools.md).

## 10. Capture and filter settings

**Synopsis**: These keys decide which events MemIndex captures and how it names projects.
**Syntax**: the keys in the table.

| Name | Type | Required | Default | Constraints |
|---|---|---|---|---|
| `MEMINDEX_SKIP_TOOLS` | list | No | `ListMcpResourcesTool,SlashCommand,Skill,TodoWrite,AskUserQuestion` | Comma-separated tool names. The match ignores case. |
| `MEMINDEX_SKIP_BASH_PATTERNS` | regex | No | empty | One regular expression tested against shell commands. It applies to Bash and PowerShell (`command`), `exec_command` (`cmd`), and Antigravity `run_command` (`CommandLine`). An invalid expression is ignored with one warning. |
| `MEMINDEX_SKIP_SUBAGENT_OBSERVATIONS` | boolean | No | `false` | `true` skips every observation that has both an agent id and an agent type. |
| `MEMINDEX_SKIP_AGENT_TYPES` | list | No | empty | Comma-separated `agent_type` values to skip. Subagent events only. |
| `MEMINDEX_CAPTURE_ADVISOR_CALLS` | boolean | No | `false` | `true` makes the Stop hook scan the transcript tail for `advisor` calls and store the advice. The worker runtime only. At most 50 calls per request. |
| `MEMINDEX_EXCLUDED_PROJECTS` | list | No | empty | Comma-separated globs (`*`, `**`, `?`, leading `~`). MemIndex matches them against the full path and the folder name. |
| `MEMINDEX_PROJECT_ENVIRONMENTS` | JSON array | No | `[]` | Entries `{"name": "...", "patterns": [...]}`. Patterns are a string or an array. A matching folder uses the environment name as its project. This wins over derived names. The environment wins over the file. An entry without a name or patterns is skipped with a warning. |
| `MEMINDEX_PROJECT_NAME_SOURCE` | string | No | `path` | `path` names the project from the repository, marker root or folder; linked worktrees save under their repository project. Unassigned sessions in a system temporary root or its direct child save under `unknown-project`; deeper folders keep their usual names. `git-remote` uses the `org/repo` slug of the `origin` remote. Without a slug it falls back to `path`. |
| `MEMINDEX_OBSERVE_BARE_PROMPTS` | boolean | No | `false` | `true` sends each user prompt as its own observer call. Otherwise the prompt goes with the next tool event. |
| `MEMINDEX_TRANSCRIPTS_ENABLED` | boolean | No | `true` | `false` turns off the transcript watcher. |
| `MEMINDEX_TRANSCRIPTS_CONFIG_PATH` | path | No | `~/.memindex/transcript-watch.json` | The watch configuration file. |
| `MEMINDEX_CODEX_TRANSCRIPT_INGESTION` | boolean | No | `false` | `true` leaves Codex watches unchanged and ingests all sessions. Otherwise MemIndex removes the Codex watches that native hooks cover, or limits them to subagent rollouts when `MEMINDEX_CODEX_SUBAGENT_INGESTION` is `true` and `MEMINDEX_SKIP_SUBAGENT_OBSERVATIONS` is not `true`. |
| `MEMINDEX_CODEX_SUBAGENT_INGESTION` | boolean | No | `false` | See the previous row. |
| `MEMINDEX_MEMORY_WATCH_ROOTS` | JSON array | No | empty | At most 8 entries `{"path": "...", "project": "...", "platformSource": "..."}`. The path is absolute or begins with `~/`. `platformSource` is optional. See the notes below. |
| `MEMINDEX_MEMORY_SEARCH_HOOK_ENABLED` | boolean | No | `true` | `false` turns off the memory-search bridge in the PreToolUse hook. |

**Behavior of `MEMINDEX_MEMORY_WATCH_ROOTS`**: the file watcher polls each root every 1000 ms with a 400 ms debounce. It imports `.md` files of at most 64 KiB, up to 500 files per root. It skips symbolic links, strips its own instruction block and never changes the source files.
**Related**: [hooks-and-integrations.md](hooks-and-integrations.md).

## 11. Deduplication settings

**Synopsis**: These keys turn on and tune near-duplicate handling of observations.
**Syntax**: `MEMINDEX_DEDUP_*`.

| Name | Type | Required | Default | Constraints |
|---|---|---|---|---|
| `MEMINDEX_DEDUP_ENABLED` | boolean | No | `false` | Only the text `true` turns it on. See the behavior below. |
| `MEMINDEX_DEDUP_COSINE_THRESHOLD` | number | No | `0.80` | Tier-1 IDF-cosine threshold. |
| `MEMINDEX_DEDUP_IDF_VETO_DF` | number | No | `10` | A token found in at most this many records of the project is discriminating and vetoes a merge. |
| `MEMINDEX_DEDUP_MIN_SHARED_TOKENS` | number | No | `2` | Minimum shared tokens before the cosine is computed. |
| `MEMINDEX_DEDUP_MIN_PROJECT_DOCS` | number | No | `10` | Tier-1 runs only when the project has at least this many documents. |
| `MEMINDEX_DEDUP_MAX_SCAN` | number | No | `2000` | Recent same-project titles compared per insert. |
| `MEMINDEX_DEDUP_MAX_BACKFILL_ROWS` | number | No | `50000` | The scan skips a project with more rows. |

**Behavior**:

With title deduplication off, observations with different facts, subtitles, types or concepts stay separate even when their title and narrative match. Repeating the same content reuses the original observation, including observations saved before an upgrade.

1. Tier-0: a title that matches after normalization inside the same project, platform and agent scope merges into the existing row. MemIndex increments `occurrence_count` and reinforces the row.
2. Tier-1: near duplicates by IDF cosine are stored in `observation_dedup_candidates` for review. MemIndex does not merge them.
3. A value that is not a number falls back to the default. Integer keys are truncated.

**Errors**: when `MEMINDEX_DEDUP_ENABLED` is not `true`, `GET /api/dedup/candidates`, `POST /api/dedup/candidates/:id/resolve` and `POST /api/dedup/scan` return status 409 with `dedup_disabled`. The resolve verdicts are `distinct` and `dismissed`.
**Related**: [worker-api.md](worker-api.md).

## 12. Folder context file settings

**Synopsis**: These keys control the context files that MemIndex writes into project folders.
**Syntax**: `MEMINDEX_FOLDER_*`.

| Name | Type | Required | Default | Constraints |
|---|---|---|---|---|
| `MEMINDEX_FOLDER_CLAUDEMD_ENABLED` | boolean | No | `false` | `true` makes the worker write a context file into folders that observations touch. |
| `MEMINDEX_FOLDER_USE_LOCAL_MD` | boolean | No | `false` | `true` writes `CLAUDE.local.md`. Otherwise MemIndex writes `CLAUDE.md`. |
| `MEMINDEX_FOLDER_MD_EXCLUDE` | JSON array | No | `[]` | Folder paths to leave out. An entry that is not a string is dropped. Invalid JSON gives a warning and an empty list. |
| `MEMINDEX_FOLDER_MD_SKELETON_DENYLIST` | JSON array | No | `[]` | Glob patterns. When a folder matches and the generated file would be empty, MemIndex skips the write. A folder with real activity still gets a file. Invalid JSON gives a warning and an empty list. |

**Behavior**: MemIndex skips a folder that already holds an active `CLAUDE.md` or `CLAUDE.local.md` in the same event. It also skips a path that starts with `~` or `http`, or that holds a space or `#`, or that leaves the project root.
**Side effects**: writes files into project folders.
**Related**: [features.md](features.md).

## 13. Redaction settings

**Synopsis**: Secret redaction is on by default. These keys control removal of recognized secret patterns before MemIndex stores text.
**Syntax**: `MEMINDEX_REDACT_*`.

| Name | Type | Required | Default | Constraints |
|---|---|---|---|---|
| `MEMINDEX_REDACT_ENABLED` | boolean | No | `true` | Set to `false` to turn it off. |
| `MEMINDEX_REDACT_DISABLED_BUILTINS` | list | No | empty | Comma-separated built-in names to turn off. |
| `MEMINDEX_REDACT_CUSTOM_PATTERNS` | JSON array | No | `[]` | Entries `{"name": "...", "regex": "..."}`. MemIndex applies each expression with the `g` flag, before the built-ins. An invalid entry is skipped with a warning. |
| `MEMINDEX_REDACT_LOG_MATCHES` | boolean | No | `false` | Writes the pattern name and match count to the debug log. It never logs the matched text. |

**Behavior**:

1. Redaction runs where MemIndex strips tags, so it covers every capture path.
2. The built-in names are `aws_access_key`, `aws_secret_key`, `github_pat`, `openai_key`, `anthropic_key`, `slack_token`, `jwt`, `private_key_pem`, `stripe_key`, `google_api_key`, `google_oauth_secret`, `google_oauth_token`, `databricks_token`, `vault_token`, `supabase_token`, `sentry_token`, `linear_key`, `notion_token`, `nvidia_key`, `perplexity_key`, `gitlab_token`, `huggingface_token`, `npm_token`, `groq_key`, `xai_key`, `slack_webhook`, `discord_webhook`, `stripe_webhook_secret`, `pypi_token`, `sendgrid_key`, `digitalocean_token`, `shopify_token`, `docker_hub_token`, `aws_temp_access_key`, `aws_session_token`, `memindex_worker_secret`, `memindex_key` (prefix `mi_`), `generic_password`, `generic_token`, `bearer_token`, `basic_auth`, `cli_flag_secret`, `url_password` and `bare_secret`.
3. The replacement text is `<redacted type='NAME'/>`. A field longer than 1,048,576 characters becomes `<redacted type='oversize'/>`.
4. MemIndex caches the configuration for 5 seconds.
5. When the settings file is unreadable, redaction stays on, using the last working configuration with redaction enabled or the built-in patterns. Setting `MEMINDEX_REDACT_ENABLED=false` in the environment turns it off even then.

Existing settings files with `MEMINDEX_REDACT_ENABLED` set to `false` are switched to `true` once. To turn redaction off afterwards, set `"MEMINDEX_REDACT_ENABLED": "false"` in `settings.json`; later loads preserve that choice. An environment override of `MEMINDEX_REDACT_ENABLED=false` always takes priority.

**Security**: log lines always use the built-in secret patterns, even when memory redaction is off or individual storage patterns are disabled. Enabled custom patterns also apply to logs.
**Related**: [features.md](features.md).

## 14. Telemetry settings

The code defines no telemetry setting among the 158 keys. The file checked is `src/shared/SettingsDefaultsManager.ts`.

## 15. MemIndex hosting settings

**Synopsis**: These keys choose the runtime and connect the hooks to MemIndex hosting.
**Syntax**: the keys in the table.

| Name | Type | Required | Default | Constraints |
|---|---|---|---|---|
| `MEMINDEX_RUNTIME` | string | No | `worker` | `server` selects MemIndex hosting: the hooks talk to the server named by `MEMINDEX_SERVER_URL`. Any other value selects the local worker. The value `server-beta` is also read as `server`. |
| `MEMINDEX_AUTH_MODE` | string | No | `api-key` | `api-key`, `local-dev` or `disabled`. Another value gives `api-key`. |
| `MEMINDEX_SERVER_URL` | URL | No | `http://127.0.0.1:` plus `MEMINDEX_SERVER_PORT`, or `38877` plus the user id modulo 100 (on Windows, a port from 39500 to 39999 chosen from the profile folder) | Address the hooks use for the server. Hosting uses `https://memindex.ai`. |
| `MEMINDEX_SERVER_API_KEY` | secret | No | empty | The account key you made in your MemIndex account. You add it to the settings file. |
| `MEMINDEX_SERVER_PROJECT_ID` | string | No | empty | Default project id for the hooks. |
| `MEMINDEX_SERVER_BETA_URL` | URL | No | same as `MEMINDEX_SERVER_URL` | Alias key. The hooks use it when `MEMINDEX_SERVER_URL` is empty. |
| `MEMINDEX_SERVER_BETA_API_KEY` | secret | No | empty | Alias key. Used when `MEMINDEX_SERVER_API_KEY` is empty. |
| `MEMINDEX_SERVER_BETA_PROJECT_ID` | string | No | empty | Alias key. Used when `MEMINDEX_SERVER_PROJECT_ID` is empty. |

The code reads the alias keys `MEMINDEX_SERVER_BETA_*` as identifiers. New installs write the canonical keys.

### 15.1 Jira import settings

**Synopsis**: These keys give `npx memindex import jira` the Jira site and login. The environment variables `JIRA_BASE_URL`, `JIRA_EMAIL` and `JIRA_API_TOKEN` win over them.
**Syntax**: the keys in the table.

| Name | Type | Required | Default | Constraints |
|---|---|---|---|---|
| `MEMINDEX_JIRA_BASE_URL` | URL | No | empty | Your Jira Cloud site, such as `https://yourteam.atlassian.net`. Must be `https` (a loopback address may use `http`). |
| `MEMINDEX_JIRA_EMAIL` | string | No | empty | The email of the Atlassian account that owns the API token. |
| `MEMINDEX_JIRA_API_TOKEN` | secret | No | empty | An Atlassian API token. It is stored in plain text in `settings.json`, which MemIndex creates readable only by you (mode 0600); the import refuses to use it if the file is more open. `GET /api/settings` shows only `[set]`. Never printed, logged or saved in a note. Set all three Jira keys together: the import does not mix them with the `JIRA_*` environment variables. |

## 16. Source

- `src/shared/SettingsDefaultsManager.ts`, `src/shared/env-compat.ts`, `src/shared/settings-document.ts`, `src/shared/paths.ts`, `src/shared/EnvManager.ts`
- `src/services/worker/http/routes/SettingsRoutes.ts`, `src/services/worker/http/middleware.ts`
- `src/services/worker-service.ts`, `src/services/worker/` (providers, rate limits, retry, context window)
- `src/shared/api-key-pool.ts`, `src/shared/openai-compat-presets.ts`, `src/shared/openrouter-extra-body.ts`
- `src/services/context/`, `src/cli/handlers/`
- `src/services/sqlite/` (deduplication, tool uses), `src/utils/` (redaction, project names, folder context files)
- `src/services/sync/` (Chroma), `src/services/memory/`, `src/services/transcripts/`
- `src/services/integrations/`, `src/services/hooks/runtime-selector.ts`
- `src/services/domain/ModeManager.ts`, `plugin/modes/code.json`, `src/npx-cli/install/hosting-offer.ts`
