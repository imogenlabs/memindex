# Local worker write authorization

The worker creates a random 256-bit `worker-secret` in its resolved data directory before registering routes. The file is mode `0600`; a new data directory is mode `0700`. Creation publishes a complete file without overwriting another starter's secret. Invalid, symlinked or permissive secret files prevent startup instead of silently disabling authorization.

Every method except GET, HEAD and OPTIONS passes a constant-time secret check before body parsing, auth handlers, static middleware and admin routes. Clients send `X-Memindex-Secret`. Browser writes must also have an Origin exactly matching the request's scheme and Host; unknown Host names are refused. Missing/wrong secrets return 401; refused Origins/Hosts return 403. Read routes keep their existing restrictions. POST queries and batch reads also require the secret because authorization covers the HTTP method, not a maintained list of mutation handlers.

Native hooks, CLI and adapter clients read the same file. Lifecycle shutdown initializes a missing secret before calling an older worker, which ignores the added header; this lets an upgrade stop its predecessor. The new worker then requires that persisted secret. The generic timeout fetch helper remains credential-free because hosted-server and provider callers use it too. The local worker request wrapper, standby promotion, corpus stream, lifecycle and standalone adapter paths supply authorization explicitly.

Local terminal and installer viewer links carry the secret as `#worker-secret=...`. The viewer stores it for the tab, removes that parameter from the address bar, and sends the header on writes. Open HTTP responses never issue a secret. A manually typed URL remains readable; for changes, reopen the authorized link. Do not share authorized links. The restart page accepts the same fragment. Viewer pages refuse framing and disable referrers.

This is an HTTP authorization boundary, not isolation from another process running under the same OS account. That process, or root, can read the secret or change the memory files directly. Separate OS identities and filesystem isolation are required for that stronger guarantee. Review tradeoff: a private bearer secret closes unauthenticated HTTP writes while preserving ordinary native clients; a stricter process identity boundary needs a different transport and deployment model.

## Verification

`npm run typecheck` checks the worker and viewer. `npm run test:worker-auth` runs isolated Vitest HTTP and viewer-client tests; fixtures and caches live under this worktree's `.scratch/`. The Bun suite remains a separate CI job. No live worker or memory directory is used. This source change requires the normal release build before installation; it does not patch the running plugin.

## Routes

Inventory of the local worker's registered write methods, including corpus routes registered after initialization and the embedded SQLite `/v1` API. The hosted Postgres server has its own authentication and is outside this guard. The auth wildcard delegates to Better Auth; every unsafe method there is guarded. There are no dedicated PUT routes.

### POST

```text
/api/admin/promote
/api/admin/restart
/api/admin/shutdown
/api/advisor-calls
/api/context/semantic
/api/corpus
/api/corpus/:name/prime
/api/corpus/:name/query
/api/corpus/:name/rebuild
/api/corpus/:name/reprime
/api/dedup/candidates/:id/resolve
/api/dedup/scan
/api/import
/api/logs/clear
/api/mcp/toggle
/api/mem-search
/api/memory/import-existing
/api/memory/ingest
/api/memory/save
/api/observations/batch
/api/processing
/api/projects/merge
/api/sdk-sessions/batch
/api/sessions/init
/api/sessions/observations
/api/sessions/render-bottle
/api/sessions/resend-parked
/api/sessions/session-end
/api/sessions/summarize
/api/settings
/api/spool/nudge
/api/tool-uses/batch
/api/work-state/entries
/v1/context
/v1/events
/v1/events/batch
/v1/memories
/v1/projects
/v1/search
/v1/sessions/:id/end
/v1/sessions/start
```

### PATCH

```text
/v1/memories/:id
```

### DELETE

```text
/api/corpus/:name
/api/observation/:id
/api/prompt/:id
/api/sessions/:platformSource/:contentSessionId
/api/summary/:id
```

### ALL

```text
/api/auth/*splat
```
