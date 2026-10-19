# MemIndex memory for Hermes Agent

A Hermes memory provider. Hermes and your other coding agents share one MemIndex
memory per project.

## What it does

| Hermes event | MemIndex call | Why |
|---|---|---|
| `on_turn_start` | `POST /api/sessions/init` | Records each user prompt, in order |
| `post_tool_call` hook | `POST /api/sessions/observations` | Records each tool call after its prompt |
| `prefetch(query)` | `POST /api/context/semantic` | Notes that match this prompt, from every agent in the project |
| `system_prompt_block()` | `GET /api/context/inject` | The project's recent work, once at session start |
| `on_memory_write` (add/replace) | `POST /api/memory/save` | Hermes's own memory notes become MemIndex notes |
| `on_session_end` / `on_session_switch` | `POST /api/sessions/summarize` | Closes the session with its last answer |

- The project is never named here: each call carries the session's working
  directory and MemIndex works out the project the same way it does for Claude
  Code, so a Hermes session and a Claude Code session in one checkout share notes.
- Writes go through one background thread, in order, so Hermes never waits on
  them. Reads wait at most 3 seconds.
- Scheduled jobs and other non-primary Hermes agents read memory but record nothing.
- Private sections and injected memory are removed before recall. A prompt with
  nothing public left makes no recall request.
- When MemIndex is not running, every call fails quietly; three failures in a row
  pause calls for 30 seconds.
- With `MEMINDEX_RUNTIME=server` and `MEMINDEX_SERVER_URL`,
  `MEMINDEX_SERVER_API_KEY` and `MEMINDEX_SERVER_PROJECT_ID` set (in the
  environment or `~/.memindex/settings.json`), the same events go to the hosted
  server's `/v1` API instead.

## Install

```bash
npx memindex install --ide hermes
```

This copies the plugin to `$HERMES_HOME/plugins/memindex/`. When `HERMES_HOME`
is unset, Hermes uses `~/.hermes` on macOS and Linux, or `%LOCALAPPDATA%\hermes`
on Windows (`%USERPROFILE%\AppData\Local\hermes` if `LOCALAPPDATA` is unset).
In that home's `config.yaml`, the installer sets:

```yaml
memory:
  provider: memindex
mcp_servers:
  memindex:
    command: "/path/to/node"
    args:
      - "/path/to/memindex/plugin/scripts/mcp-server.cjs"
    enabled: true
```

The MCP entry gives Hermes MemIndex's search tools (`mem_search`, `search`,
`timeline`, `get_observations`, `save_memory`). An existing `mcp_servers.memindex`
entry you wrote yourself is left alone.
Header comments and YAML document-end markers are preserved during installation
and removal.

`npx memindex uninstall` removes the plugin files, puts back the memory provider
you had before, and removes the MCP entry only if the installer added it.
