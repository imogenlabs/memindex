# Local worker write authorization

The worker creates a random 256-bit `worker-secret` in its resolved data directory before registering routes. The file is mode `0600`; a new data directory is mode `0700`. Creation publishes a complete file without overwriting another starter's secret. Invalid, symlinked or permissive secret files prevent startup instead of silently disabling authorization.

Every method except GET, HEAD and OPTIONS passes a constant-time secret check before body parsing, auth handlers, static middleware and admin routes. Clients send `X-Memindex-Secret`. Browser writes must also have an Origin exactly matching the request's scheme and Host, or an explicitly configured origin from `MEMINDEX_PUBLIC_URL` or `MEMINDEX_ALLOWED_ORIGINS`. This supports HTTPS viewers behind HTTP proxies without trusting forwarded scheme or Host headers. Unknown Host names are refused. Missing/wrong secrets return 401; refused Origins/Hosts return 403. Read routes keep their existing restrictions. POST queries and batch reads also require the secret because authorization covers the HTTP method, not a maintained list of mutation handlers.

Native hooks, CLI and adapter clients read the same file, atomically creating it if they write before the first worker starts. HTTP is still attempted with authorization, preserving connection-refusal retries and offline import/preview fallbacks; malformed or permissive existing secrets still fail closed. Lifecycle shutdown also initializes a missing secret before calling an older worker, which ignores the added header; this lets an upgrade stop its predecessor. The new worker then requires that persisted secret. The generic timeout fetch helper remains credential-free because hosted-server and provider callers use it too. The local worker request wrapper, standby promotion, corpus stream, lifecycle and standalone adapter paths supply authorization explicitly.

Local terminal and installer viewer links carry the secret as `#worker-secret=...`. The npm installer creates the secret before printing its link, including non-interactive installs, updates and `--no-auto-start`, so the link works for writes after the worker starts. Both the npm and OpenClaw installers print the full URL without hard wrapping, keeping its authorization fragment intact when copied. The OpenClaw installer reuses the worker-created secret from the worker's resolved data directory (default `~/.memindex`), honoring environment overrides before flat or nested default-folder settings, including legacy keys and home-directory expansion. If that file is unavailable, invalid or permissive, it withholds the link and tells the user to start the worker and rerun the installer. Allowed browser origins can preflight the `X-Memindex-Secret` header. The viewer stores it for the tab, removes that parameter from the address bar, and sends the header on writes. Open HTTP responses never issue a secret. A manually typed URL remains readable; for changes, reopen the authorized link. Do not share authorized links. The restart page accepts the same fragment. Viewer pages refuse framing and disable referrers.

This is an HTTP authorization boundary, not isolation from another process running under the same OS account. That process, or root, can read the secret or change the memory files directly. Separate OS identities and filesystem isolation are required for that stronger guarantee. Review tradeoff: a private bearer secret closes unauthenticated HTTP writes while preserving ordinary native clients; a stricter process identity boundary needs a different transport and deployment model.

The packaged Screenpipe helper reads the existing secret from the resolved data directory and sends it with saved notes. It honors the data-directory environment setting (including legacy names), the default settings file's data-directory override and home-directory expansion. Missing, malformed, symlinked or permissive secrets stop the save before HTTP; start the worker and check the data-directory permissions. An explicit local worker URL changes the destination, not which installation supplies the secret. Search requests remain independent of worker authorization.

## Verification

The authorization Vitest suite includes OpenClaw capture with a Windows `~\` data-directory override (and a POSIX control), plus installer links with custom directories, stale default secrets and legacy settings. Hermes regressions run with `python3 -m unittest discover -s tests/hermes -v`; they check authenticated captures with the current and two legacy environment prefixes in worker precedence order.

Run verification in CI or an isolated Linux container with a private HOME and no live memory directories mounted. `npm run typecheck` checks the worker and viewer. `npm run test:worker-auth` runs isolated Vitest HTTP, installer and viewer-client tests, including first-secret creation, authorized links before worker startup, CORS preflights and HTTPS proxy origins; fixtures and caches live under the isolated checkout's `.scratch/`. Affected Bun suites: `bun test tests/import/import-command.test.ts tests/integrations/opencode-plugin-worker-retry.test.ts tests/worker/retired-cloud-sync-startup.test.ts tests/worker/middleware/origin-policy.test.ts tests/integration/hermes-worker-e2e.test.ts tests/install-non-tty.test.ts tests/npx-cli/install-update-keeps-provider.test.ts tests/install-shutdown-helper.test.ts` and `bun test integrations/openclaw`. The Hermes end-to-end fixture reads its worker's generated secret for writes and shutdown. The tracked plugin artifacts must be regenerated with `npm run build` and committed with source changes. This does not patch the running plugin.

Installer-link and recovery regressions also run with `bun test tests/worker/http/routes/restart-page-timeout.browser.test.ts tests/infrastructure/openclaw-installer.test.ts` and `bash integrations/openclaw/test-install.sh`. Restart-browser fixtures supply their own secret in the URL fragment; shell completion-summary fixtures use disposable homes and never read the installed worker's secret.

Run `bun test tests/screenpipe-integration.test.ts tests/screenpipe-memory-roundtrip.test.ts` for packaged Node saves, data-directory resolution, unsafe-secret rejection and persistence through the real authorization guard. Settings browser regressions run with `bun test tests/ui/viewer/settings-save-draft.browser.test.ts tests/ui/viewer/settings-claude-auth-method.browser.test.ts tests/ui/viewer/settings-count-clear.browser.test.ts tests/ui/viewer/settings-load-gate.browser.test.ts`; fixtures launch with a secret fragment and refuse saves missing its header.

Viewer deletion, pagination and log-clearing regressions run with `bun test tests/ui/viewer/deletion-lifecycle.browser.test.ts tests/ui/viewer/empty-filter-pagination.browser.test.ts tests/ui/viewer/log-clear-race.browser.test.ts`. These fixtures launch with an authorized fragment and reject mutation requests without both the fixture secret and same-origin header. Their race ordering and call-count assertions still apply. SessionStart regressions run with `bun test tests/cli/handlers/context-session-start.test.ts`; its settings fixture includes the shipped defaults so restart links have a valid worker port.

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
