# memindex-cowork

> **Unlisted.** This plugin is not in any MemIndex marketplace and cannot be
> installed from one. It only works against the retired hosted service and does
> not talk to MemIndex yet. It goes back into the marketplace once it does.

MemIndex for **Cowork** (native Claude app — mobile, web, desktop cloud sessions).

Cowork sessions run in ephemeral cloud containers, so the local memindex
worker/SQLite model can't persist there. This plugin replaces the worker with
thin HTTPS shims: hooks capture tool use and stream raw fragments to the configured server,
where **Pro runs the worker and observer server-side**; compiled observations
are injected back into every new session and every spawned agent.

> **Note:** this plugin was written for the hosted service of the project MemIndex
> grew from, which is retired. MemIndex
> has no hosted server yet, so the plugin has no default one: until `apiBase` (or
> `CMEM_API_BASE`) names a server, its hooks do nothing.

## What it does

| Hook | Event sent / behavior |
|---|---|
| `SessionStart` | Registers the session, pulls a compiled context block from the server and injects it — skipped on a machine with a local memindex install (an enabled plugin registered in `installed_plugins.json` with its hook and worker files), whose hook injects from the local db that cloud sync keeps current. A disabled plugin or an orphaned cache copy doesn't count as an install |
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
- `/api/hooks/*` endpoints not deployed yet → context injection falls back to
  the live `/api/mcp` `memory_search`; ingest 404s are dropped, not spooled.
- Every hook exits `0` unconditionally.

## Setup (per user — nothing is hardcoded)

Say "set up memindex" in any Cowork session (the **mem-setup** skill) and
paste the Connect values from your server. Credential sources, in order:

1. Env vars: `CMEM_API_KEY`, `CMEM_USER_ID`, `CMEM_SYNC_HUB_URL`, `CMEM_API_BASE`
2. `config.json` in this plugin (`apiKey`, `userId`, `syncHubUrl`) — the
   durable option in Cowork; repackage after editing so it survives sessions
3. `~/.memindex/settings.json` (`MEMINDEX_CLOUD_SYNC_TOKEN` /
   `MEMINDEX_CLOUD_SYNC_USER_ID` / `MEMINDEX_CLOUD_SYNC_HUB_URL`) — compat
   with a local memindex install's cloud-sync pairing

Project naming is automatic and deliberately NOT a setting: root Cowork
sessions land on `cmem_work_root`, sessions inside a project folder get
`cmem_work_<folder>`. Optional `inject` toggles
(`sessionStart`, `agents`, `maxChars`). Verify with
`node scripts/memindex-hook.mjs status` (token stays masked).

## Server side

The ingest/context endpoints this plugin calls are specified in
`PRO-ENDPOINT-SPEC.md` (drop-in spec for memindex-pro). Until they ship,
retrieval works via the existing `/api/mcp`; capture is inert.

## Privacy notes

- Tool inputs/outputs are truncated to 16 KB per field before sending.
- Calls to memory tools themselves (`mcp__memory__*`, `mcp__cmem*`) are never
  captured (feedback-loop guard). Add more exclusions in `capture.skipTools`.
