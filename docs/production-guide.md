# MemIndex Production Guide

Operate the local worker with its installed CLI and inspect its health before
changing configuration. For the separate server runtime and container stack,
see [the server guide](server.md) and [Docker setup](docker.md).

## Settings and defaults

The defaults below come from `src/shared/SettingsDefaultsManager.ts`. Start with
these values and tune against your own queue latency, provider limits and
resource usage.

| Setting | Default | Purpose |
|---------|---------|---------|
| `MEMINDEX_MAX_CONCURRENT_AGENTS` | `2` | Maximum concurrent Claude SDK agent subprocesses |
| `MEMINDEX_SEMANTIC_INJECT` | `false` | Experimental injection of relevant past observations on each prompt |
| `MEMINDEX_SEMANTIC_INJECT_LIMIT` | `5` | Maximum matches per semantic injection |
| `MEMINDEX_TIER_ROUTING_ENABLED` | `true` | Route observations to models by complexity |

Semantic injection is opt-in. Increasing concurrency can increase provider load;
measure the result rather than assuming it improves throughput. Tier routing
does not imply a fixed cost saving.

The default worker port is `38700 + (uid % 100)`, or `38777` when the platform
does not expose a numeric user ID. `MEMINDEX_WORKER_PORT` overrides it. Memory
lives in `~/.memindex` unless `MEMINDEX_DATA_DIR` selects another directory.
See [configuration](public/configuration.mdx) for the settings file and overrides.

## Health monitoring

```sh
npx memindex status
npx memindex doctor
```

Use the worker's reported address for HTTP diagnostics. For example, if the
configured port is `38701`:

```sh
curl --fail --silent --show-error http://127.0.0.1:38701/api/health
```

Review worker logs from a source checkout with:

```sh
npm run worker:logs
npm run worker:tail
```

Watch for a growing queue, repeated provider failures, sessions that remain
active after work ends, and unexpected database or vector-store growth. Compare
these with the workload and available disk space; there are no universal healthy
row counts or storage-growth rates.

A quota cooldown can intentionally pause generation while work remains queued.
Check the reported reason before restarting: a restart does not replenish a
provider allowance. For repeated errors, retain the relevant log messages and
run `doctor` before changing queue data or database files.

## Multi-machine transfer helper

`scripts/memindex-sync` is a source-checkout helper, not an executable installed
by the npm package. Run it from the checkout with `bash scripts/memindex-sync`,
or install that file on your own command path:

```sh
mkdir -p "$HOME/.local/bin"
install -m 755 scripts/memindex-sync "$HOME/.local/bin/memindex-sync"
```

With `$HOME/.local/bin` on `PATH`, its commands are:

```sh
memindex-sync status <remote-host>  # compare counts
memindex-sync push <remote-host>    # local -> remote
memindex-sync pull <remote-host>    # remote -> local
memindex-sync sync <remote-host>    # push, then pull
```

The helper requires SSH access, Python 3 on both machines, and existing MemIndex
databases. `MEMINDEX_DB` selects the local database and `MEMINDEX_REMOTE_DB`
selects the remote database; both default to `~/.memindex/memindex.db` on their
respective machines.

It transfers selected observation and session-summary columns. It checks
existing observations by `(created_at, title)` and summaries by
`(created_at, request)` before inserting, so matching destination rows are
skipped. It does not copy every table, update existing rows or rebuild vector
indexes, and it is not a full database backup. Back up both databases before a
transfer. For a portable memory file, use the supported `npx memindex export`
and `npx memindex import` commands instead.
