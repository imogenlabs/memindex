# memindex-cowork

> **Legacy integration, unlisted.** This package retains the hook client and
> mock-server tests designed for a retired hosted service. It is not in any
> MemIndex marketplace. Its historical hook endpoint contract is not a statement
> of support by the current MemIndex server.

MemIndex for **Cowork** (native Claude app — mobile, web, desktop cloud sessions).

Cowork sessions run in ephemeral cloud containers, so the local memindex
worker/SQLite model can't persist there. This plugin replaces the worker with
thin HTTPS shims: hooks capture tool use and stream raw fragments to the configured server,
where the legacy design runs the worker and observer server-side; compiled observations
are injected back into every new session and every spawned agent.

> **Note:** this plugin has no default server: until `apiBase` (or
> `MEMINDEX_API_BASE`) names a compatible server, its hooks do nothing. Configuring
> a URL alone does not establish that the server implements this legacy contract.

## What it does

| Hook | Event sent / behavior |
|---|---|
| `SessionStart` | Registers the session, pulls a compiled context block from a compatible server and injects it — skipped on a machine with a local memindex install (an enabled plugin registered in `installed_plugins.json` with its hook and worker files), whose hook injects from the local db. A disabled plugin or an orphaned cache copy doesn't count as an install |
| `UserPromptSubmit` | `session-init` — registers the turn + prompt with the observer pipeline |
| `PostToolUse` (all tools) | `observation` — streams the raw tool-use fragment (truncated) for server-side synthesis |
| `PreToolUse` on `Task`/`Agent` | Fetches observations relevant to the agent's prompt and prepends them to it (skipped when memindex is installed locally, as for `SessionStart`) |
| `SubagentStop` | Marks the agent's work complete |
| `Stop` | `summarize` signal (turn boundary for the observer) |
| `SessionEnd` | Closes the session |

Plus a **mem-search** skill: progressive Index → Timeline search against
`/api/mcp memory_search`, available in any session.

## Fail-soft guarantees

- No API key configured → every hook is a silent no-op. Sessions never break.
- Server unreachable → capture events spool to `~/.memindex/cowork-spool.jsonl` and
  flush on later hook fires (batched to `/api/hooks/ingest`).
- `/api/hooks/*` endpoints unavailable → context injection falls back to
  `/api/mcp` `memory_search` if the configured server supports it; ingest 404s
  are dropped, not spooled.
- Every hook exits `0` unconditionally.

## Legacy client configuration

For a server implementing the legacy contract, the **mem-setup** skill accepts
connection values. Credential sources, in order:

1. Env vars: `MEMINDEX_API_BASE`, `MEMINDEX_API_KEY`, optional `MEMINDEX_USER_ID`
2. `config.json` in this plugin (`apiBase`, `apiKey`, optional `userId`) — the
   durable option in Cowork; repackage after editing so it survives sessions
3. Explicit `apiBase`, `apiKey` and optional `userId` fields in
   `~/.memindex/settings.json`

Set both the server API base URL and its API key. Old device-sync pairing
settings are ignored.

Project naming is automatic and deliberately NOT a setting: root Cowork
sessions land on `memindex_work_root`, sessions inside a project folder get
`memindex_work_<folder>`. Optional `inject` toggles
(`sessionStart`, `agents`, `maxChars`). Verify with
`node scripts/memindex-hook.mjs status` (token stays masked).

## Server side

The historical ingest/context design is retained in
[PRO-ENDPOINT-SPEC.md](PRO-ENDPOINT-SPEC.md). The tests in `test/run-tests.mjs`
use a local mock to exercise that contract and fallback behavior; passing them
does not prove compatibility with a deployed service. Capture needs compatible
ingest endpoints, and retrieval needs compatible context or MCP endpoints.

## Privacy notes

- Tool inputs/outputs are truncated to 16 KB per field before sending.
- Calls to memory tools themselves (`mcp__memory__*`) are never
  captured (feedback-loop guard). Add more exclusions in `capture.skipTools`.
