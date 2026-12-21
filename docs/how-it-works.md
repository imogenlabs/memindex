# How MemIndex works

| Field | Value |
|---|---|
| Document | how-it-works.md |
| Audience | Operator, Developer, Evaluator |
| Topic type | Concept |
| Applies to | The current MemIndex release |
| Status | Current |

## 1. Purpose and scope

This document explains the parts of MemIndex and how they work together. It is the first document to read. Each part has a reference document with exact syntax and values.

## 2. Terms used in this document

| Term | Meaning |
|---|---|
| Hook | A command that an agent runs at a fixed point in its work. |
| Worker | The local HTTP process that stores and searches observations. |
| Observation | One stored note about work that an agent did. |
| Provider | The model service that writes observations. |
| Runtime | The mode of an install: `worker` or `server`. |

The full definitions are in [glossary.md](glossary.md).

## 3. Overview

MemIndex gives a coding agent a memory that lasts between sessions. Five parts do the work: hooks, the worker, storage, the observer and the retrieval tools.

## 4. Hooks

1. Each supported agent calls MemIndex at fixed points.
2. The Claude Code hook file `plugin/hooks/hooks.json` registers Setup, SessionStart, UserPromptSubmit, PreToolUse, PostToolUse, PostToolUseFailure, PreCompact, Stop and SessionEnd.
3. Every hook command ends in a wrapper. If the hook fails, the wrapper prints one warning line and exits with code 0. A broken hook MUST NOT block the agent.

Reference: [hooks-and-integrations.md](hooks-and-integrations.md).

## 5. The worker

1. The worker is a local HTTP process. The hooks send their data to it.
2. By default it listens on `127.0.0.1` at port 38700 plus the user id modulo 100. Windows has no user id, so each Windows user gets a port from 39000 to 39499 chosen from their profile folder. If Windows reserves that port, MemIndex finds an available replacement and remembers it for later starts. `MEMINDEX_WORKER_HOST` and `MEMINDEX_WORKER_PORT` change this; a port you set explicitly is never replaced. See [Worker and network settings](settings.md#5-worker-and-network-settings).
3. A test run, or a data folder under the temp folder, gets its own port (40000 to 48999, from the data folder path) and an idle exit of 60 seconds in the settings it creates, so it never takes the user's port and stops after the test.
4. `GET /api/health` shows whether the worker runs and which data folder it writes to (`dataDir`).
5. When the worker on the port writes to a different data folder, it is treated like an unreachable worker: observations wait in the hook spool, prompts and context are not delivered, and the next session gets the outage notice. `doctor` reports a foreign worker. `restart` stops it by its pid and starts the user's worker only when its folder is under the temp folder; a worker on any other folder may be the user's own, started with a different `MEMINDEX_DATA_DIR`, so `restart` leaves it running and says so.
6. `restart` also stops an older worker that does not report its data folder, runs another version, and refuses the shutdown request (it holds another install's secret).
7. The worker starts when a hook needs it. It stores the data from the hooks and answers search and context requests.

Reference: [worker-api.md](worker-api.md), [local-worker-security.md](local-worker-security.md).

## 6. Storage

1. All data is in `~/.memindex`, unless `MEMINDEX_DATA_DIR` names another folder.
2. The folder holds a SQLite database and `settings.json`.
3. Search by meaning is built in, with no Python. The worker runs the model in a process of its own at low priority, so indexing a large memory does not hold up health checks, saves or searches by word. That process starts when it is needed and stops after two idle minutes or with the worker. It is on unless `MEMINDEX_CHROMA_ENABLED` is `false`. The vectors live in `<data directory>/vectors.db`.

Reference: [memory-pipeline.md](memory-pipeline.md), [settings.md](settings.md).

## 7. The observer

1. After a tool call or a turn, a model writes a short observation about what happened.
2. `MEMINDEX_PROVIDER` selects the provider. The default is `claude`.
3. The providers are Claude, Codex, Gemini, OpenRouter and an OpenAI-compatible service. Their code is in `src/services/worker/`.
4. If a provider fails or has no quota left, MemIndex MAY use another provider from the list.

Reference: [memory-pipeline.md](memory-pipeline.md).

## 8. Reading memory back

1. At the start of a session the worker builds a context block from recent observations. The hook gives it to the agent.
2. During a session the agent MAY search memory with the MCP tools of `src/servers/mcp-server.ts`.

Reference: [mcp-tools.md](mcp-tools.md).

## 9. Two runtimes

`MEMINDEX_RUNTIME` is `worker` by default. Then everything runs on the computer of the user. If it is `server`, MemIndex sends the same events to MemIndex hosting.

## 10. Source

`plugin/hooks/hooks.json`, `src/services/worker/`, `src/servers/mcp-server.ts`, `src/server/`.
