# MemIndex glossary

| Field | Value |
|---|---|
| Document | glossary.md |
| Audience | Operator, Developer, Administrator |
| Topic type | Reference |
| Applies to | MemIndex built from the source commit 5ba69b03 |
| Verified against | 5ba69b03 |
| Status | Current |

## 1. Purpose and scope

This glossary defines each term that the other documents in this folder use. A term has one meaning in every document. The Terms section of each document repeats the terms that it uses, in shorter form.

## 2. Defined terms

| Term | Meaning | Used in |
|---|---|---|
| `MEMINDEX_CLAUDE_AUTH_METHOD` is not `subscription`, `api-key`, `gateway` or `cli` | Rejected | settings.md |
| `MEMINDEX_CLAUDE_CONFIG_DIR` or `MEMINDEX_OBSERVER_CLAUDE_CONFIG_DIR` is not a string | Rejected | settings.md |
| `MEMINDEX_CODEX_REASONING_EFFORT` is not empty, `none`, `minimal`, `low`, `medium`, `high`, `xhigh`, `max` or `ultra` | Rejected | settings.md |
| `MEMINDEX_CONTEXT_FULL_COUNT` is outside 0 to 20 | Rejected | settings.md |
| `MEMINDEX_CONTEXT_FULL_FIELD` is not `narrative` or `facts` | Rejected | settings.md |
| `MEMINDEX_CONTEXT_OBSERVATIONS` is outside 1 to 200 | Rejected | settings.md |
| `MEMINDEX_CONTEXT_SESSION_COUNT` is outside 1 to 50 | Rejected | settings.md |
| `MEMINDEX_GEMINI_MODEL` is not `gemini-flash-latest`, `gemini-flash-lite-latest`, `gemini-3.5-flash`, `gemini-3.1-flash-lite` or `gemini-3-flash-preview` | Rejected | settings.md |
| `MEMINDEX_LOG_LEVEL` is not `DEBUG`, `INFO`, `WARN`, `ERROR` or `SILENT` | Rejected | settings.md |
| `MEMINDEX_OBSERVER_CONTEXT_WINDOW` is not empty and not a whole number of at least 8192 | Rejected | settings.md |
| `MEMINDEX_OBSERVER_MAX_OUTPUT_TOKENS` is not a whole number from 256 to 1,000,000 | Rejected | settings.md |
| `MEMINDEX_OPENROUTER_BASE_URL` or `MEMINDEX_OPENAI_COMPAT_BASE_URL` is not an http or https URL | Rejected | settings.md |
| `MEMINDEX_OPENROUTER_REASONING_EFFORT` is not empty, `none`, `minimal`, `low`, `medium` or `high` | Rejected | settings.md |
| `MEMINDEX_OPENROUTER_SITE_URL` is not a valid URL | Rejected | settings.md |
| `MEMINDEX_PROVIDER` is not `claude`, `gemini`, `openrouter`, `codex` or `openai-compatible` | Rejected | settings.md |
| `MEMINDEX_PYTHON_VERSION` does not match `3.X` or `3.XX` | Rejected | settings.md |
| `MEMINDEX_QUOTA_FALLBACK_PROVIDER` is not `claude`, `codex`, `gemini`, `openrouter`, `openai-compatible`, `off` or empty | Rejected | settings.md |
| `MEMINDEX_WORKER_HOST` is not `127.0.0.1`, `0.0.0.0`, `::1`, `::` or `localhost` | Rejected | settings.md |
| `MEMINDEX_WORKER_PORT` is outside 1024 to 65535 | Rejected | settings.md |
| A boolean key is not `true` or `false` | Rejected | settings.md |
| Adapter | Code that turns one agent's hook input and output into the shared form. | hooks-and-integrations.md |
| Agent | A coding assistant program, such as Claude Code or Cursor, that MemIndex connects to. | hooks-and-integrations.md |
| Anchor | The record around which a timeline or a context step is built. | mcp-tools.md |
| API key | A secret that starts with `mi_`. A client sends it as a bearer token (`Authorization: Bearer <key>`) to prove who it is. | cli.md, mcp-tools.md |
| Branch tag | The git branch recorded on a note when it is written, in the `branch` column. Notes from outside git, and notes that predate the feature and could not be matched in the reflog, have none. | memory-pipeline.md |
| Bottle | The Markdown record of one session that Endless Mode writes before a compaction. | memory-pipeline.md |
| Checkout | The working directory in which the agent runs. | mcp-tools.md |
| Chroma | The vector database that gave search by meaning before it moved inside the worker. Still used through `chroma-mcp` for a Chroma server of your own or another embedding function. | features.md, memory-pipeline.md |
| Circuit breaker | A guard in a plugin that stops requests to the worker for 30 seconds after 3 failures. | hooks-and-integrations.md |
| Content session ID | The agent's own session ID, sent to the worker as `contentSessionId`. | hooks-and-integrations.md |
| Context | The timeline text that MemIndex gives an agent at the start of a session. | hooks-and-integrations.md |
| Context block | The text the SessionStart hook gives the agent about earlier work. | memory-pipeline.md |
| Continuation | A 27-character code that `mem_search` returns to continue a search. | mcp-tools.md |
| Corpus | A saved set of observations, selected by a filter, that a model session reads. | mcp-tools.md |
| Data directory | The folder that holds the database, `settings.json` and logs. The default is `~/.memindex`. `MEMINDEX_DATA_DIR` changes it. | cli.md, hooks-and-integrations.md, memory-pipeline.md |
| data folder | The folder that holds all MemIndex files. The default is `~/.memindex`. | features.md |
| Endless Mode | The Claude Code feature that points a resumed session at its saved session record (the bottle). | hooks-and-integrations.md |
| export file | A JSON Lines file that `export` writes and `import` reads. | features.md |
| Hook | A command that an agent or editor runs at a fixed point in its work. It sends captured data to MemIndex or asks MemIndex for context. | cli.md, hooks-and-integrations.md, memory-pipeline.md |
| Hook event | One of the 10 named entry points of the MemIndex hook command. | hooks-and-integrations.md |
| hook spool | The folder where hooks write events before the worker reads them. | features.md |
| Host | The coding agent that runs the hooks. | memory-pipeline.md |
| Host or Origin not trusted | 403 `{"error":"Forbidden","message":"Worker writes require the viewer origin"}` | worker-api.md |
| Index | A list of record ids and titles, without the body of the records. | mcp-tools.md |
| integration | The files that connect one editor or agent to MemIndex. | cli.md |
| Local worker | The per-user worker that stores one person's memory in SQLite. | worker-api.md |
| Marketplace | A folder or listing from which an agent installs plugins. | hooks-and-integrations.md |
| MCP | Model Context Protocol, the protocol that an agent uses to call tools. MemIndex ships an MCP server named `mcp-search`. | cli.md, hooks-and-integrations.md, mcp-tools.md |
| Memory item | The record type of the SQLite store. The response key is `memory`. | worker-api.md |
| Mode | A JSON profile that sets observation types, concept tags and observer prompts. The default mode is `code`. | hooks-and-integrations.md, memory-pipeline.md |
| NDJSON | Newline-delimited JSON. One JSON value on each line. | features.md |
| Observation | One stored note about work an agent did in a session. It has a type, a title, facts and a narrative. A model writes most observations from captured events. A client MAY write one directly. | cli.md, features.md, hooks-and-integrations.md, mcp-tools.md, memory-pipeline.md |
| Observer | The model conversation that reads captured tool calls and writes observations about them. | features.md, memory-pipeline.md |
| Pin | A note kept at the top of the session-start panel, on one git branch or for the whole project, with an optional one-line reason. A pin on a merged branch becomes project-wide (and can be put back with `unpromote`); a pin whose branch was deleted stays listed as gone. | mcp-tools.md |
| Platform source | The name of the agent that produced a record, for example `claude`, `codex` or `cursor`. | features.md, hooks-and-integrations.md, mcp-tools.md |
| plugin | The MemIndex package that Claude Code loads. The installer copies it to the plugin directory. | cli.md |
| Priming | Starting a model session that holds the text of a corpus. | mcp-tools.md |
| project | The name that groups observations. See [project identity](memory-pipeline.md#462-project-identity) for naming and the temporary-folder catch-all. | cli.md, features.md, mcp-tools.md, memory-pipeline.md |
| Project key | The stored form of a project name. One checkout MAY have more than one key. | mcp-tools.md |
| Project-limited key | A key that works only for one project. | worker-api.md |
| Prompt | One message that the user sent to the coding agent. MemIndex stores it. Its id starts with `P`. | features.md, mcp-tools.md, memory-pipeline.md |
| Provider | The model service that writes observations from raw events: `claude`, `codex`, `gemini`, `openrouter` or `openai-compatible`. | cli.md, memory-pipeline.md |
| Redaction | The replacement of a recognized secret with a marker. | memory-pipeline.md |
| runtime | The mode of an install, set by `MEMINDEX_RUNTIME`: `worker` (local, default) or `server` (shared). | cli.md, hooks-and-integrations.md, mcp-tools.md |
| Scope | A permission class on a key: `memories:read`, `memories:write`, or `*` for both. | worker-api.md |
| Secret missing or wrong | 401 `{"error":"Unauthorized","message":"Worker write secret required"}` | worker-api.md |
| server | MemIndex hosting: the shared copy of your memory that your machines connect to with an account key. | cli.md, mcp-tools.md |
| server runtime | The mode in which hooks and commands talk to MemIndex hosting instead of the local worker. | features.md |
| Server-Sent Events (SSE) | A one-way HTTP stream from the worker to a browser. | features.md |
| Session | One run of an agent in one project. The agent host gives it a content session id. | cli.md, features.md, hooks-and-integrations.md, memory-pipeline.md |
| Session summary | One stored note that the observer writes about a whole session. Its id starts with `S`. | mcp-tools.md, memory-pipeline.md |
| Settings file | `settings.json` in the data directory. An environment variable with the same name overrides a key. | memory-pipeline.md |
| Skill | A folder with a `SKILL.md` file that tells an agent how to do one task. | hooks-and-integrations.md |
| Spool | The directory of small files where hooks leave events for the worker. | hooks-and-integrations.md |
| SSE | Server-Sent Events. A stream of text events over HTTP. | mcp-tools.md |
| standby | A new worker that starts beside an older worker before it takes the port. | features.md |
| summary | One note that describes a whole session. | features.md |
| supervisor | The part of the worker that tracks child processes and stops them. | features.md |
| Tool | One named operation that an MCP server offers to an agent. | mcp-tools.md |
| Tool use | The recorded input and response of one tool call that the agent made. Stored in the `tool_uses` table. | mcp-tools.md, memory-pipeline.md |
| Transcript watch | A worker feature that reads an agent's transcript files and records them. | hooks-and-integrations.md |
| tree-sitter | The program that parses source files for the three code tools. | mcp-tools.md |
| vector index | The search index that finds observations by meaning. It is stored in the data directory. | cli.md |
| Work state | The to-do lists and tracked values that `work_state_write` stores for a project. | mcp-tools.md |
| Worker | The local MemIndex HTTP process. It stores observations in SQLite, serves context and search, and serves the viewer. It listens on `MEMINDEX_WORKER_HOST` and `MEMINDEX_WORKER_PORT`. | cli.md, features.md, hooks-and-integrations.md, mcp-tools.md, memory-pipeline.md |

## 3. Source

The terms come from the Terms sections of the documents named in the last column of the table.
