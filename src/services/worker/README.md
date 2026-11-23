# Worker Service

The worker is the local HTTP runtime used by hooks, the viewer, MCP search, and
background observation generation. It is built into `plugin/scripts/worker-service.cjs`
and managed by Bun.

Agent hooks run the smaller `plugin/scripts/hook-runner.cjs` bundle with
`hook <platform> <event>`. It uses the same adapters and handlers as the worker
CLI. Worker startup and service commands continue to use `worker-service.cjs`.

For a macOS comparison, preserve the old worker bundle before building, then run
`node scripts/measure-hooks.mjs --help`. The script requires a fresh data folder under
`/Volumes/Workspace/.cache/tmp/<job>/` and a free port from 39600 through 39699.
It measures real observation spooling and an authenticated local nudge fixture;
it excludes worker processing and the shared Node launcher.

The port comes from `MEMINDEX_WORKER_PORT`; if unset, the default is
`38700 + (uid % 100)` on macOS and Linux, or a per-user port from 39000 to 39499
on Windows. If Windows reserves that port, the worker checks alternatives and
saves an available replacement in `<data folder>/state/worker-port.json` for
all clients to use on later starts. An explicitly configured port is never
replaced. A test run or a home under the temp folder instead uses a port from
40000 to 48999 derived from the data folder. The host comes from
`MEMINDEX_WORKER_HOST` and defaults to `127.0.0.1`.

## Request Flow

```text
Hook or MCP client
  -> HTTP request to worker on configured host/port
    -> route handler in src/services/worker/http/routes/
      -> service layer, SQLite, Chroma, or MCP search logic
```

## Main Routes

- `GET /health` - worker health and version status
- `GET /` - viewer UI
- `GET /stream` - server-sent events for live viewer updates
- `/api/settings` - user settings and dependency health
- `/api/mcp/*` - MCP enable/disable status
- `/api/observations`, `/api/summaries`, `/api/prompts`, `/api/projects` - stored data
- `/api/search`, `/api/timeline`, `/api/context/*` - search and context preview/injection
- `/api/corpus/*` - knowledge-agent corpora
- `/api/logs` - local worker logs
- `/api/chroma/status` - Chroma integration status

There are no worker HTTP endpoints for switching git branches.

## Route Layout

Route handlers live in `src/services/worker/http/routes/`:

- `ViewerRoutes.ts`
- `SettingsRoutes.ts`
- `SessionRoutes.ts`
- `DataRoutes.ts`
- `SearchRoutes.ts`
- `CorpusRoutes.ts`
- `MemoryRoutes.ts`
- `LogsRoutes.ts`
- `ChromaRoutes.ts`

Keep new endpoints in the nearest existing route class unless the behavior is a
new top-level API area.
