# Server API

The standalone server mounts its API under `/v1` and uses its own database. The local worker also embeds a smaller SQLite `/v1` API; its routes and stored records are separate.

Standalone server endpoints:

- `GET /healthz`
- `GET /v1/info`
- `POST /v1/sessions/start`
- `POST /v1/sessions/:id/end`
- `GET /v1/sessions/:id`
- `POST /v1/events`
- `POST /v1/events/batch`
- `GET /v1/events/:id`
- `GET /v1/events/:id/observations`
- `POST /v1/memories`
- `POST /v1/search`
- `POST /v1/context`
- `GET /v1/mcp`, `POST /v1/mcp` (remote MCP recall — see below)
- `POST /v1/keys`, `GET /v1/keys`, `DELETE /v1/keys/:id`
- `GET /v1/members`, `POST /v1/members/invites`, `PATCH /v1/members/:userId`, `DELETE /v1/members/:userId`
- `POST /v1/invites/accept`
- `GET /v1/connect`
- `GET /v1/usage`
- `GET /v1/jobs`, `GET /v1/jobs/:id`
- `GET /v1/teams/:teamId/jobs`, `GET /v1/projects/:projectId/jobs`
- `POST /v1/jobs/:id/retry`, `POST /v1/jobs/:id/cancel`
- `POST /v1/observations/:id/reindex`
- `DELETE /v1/memories/:id`
- `DELETE /v1/projects/:projectId/memory`
- `GET /v1/export` (`?projectId=`, `?project=`) — everything the key may read, as a MemIndex export file (JSON Lines, streamed). Format: `docs/public/usage/export.mdx`.

The embedded worker API additionally provides `GET/POST /v1/projects`, `GET /v1/projects/:id`, `GET /v1/memories/:id`, `PATCH /v1/memories/:id` and `GET /v1/audit?projectId=<id>`. These are not standalone server routes. Its registrations live in `src/server/routes/v1/ServerV1Routes.ts`; server registrations live in `ServerV1PostgresRoutes.ts` and `ServerV1MembersRoutes.ts`.

When `MEMINDEX_AUTH_MODE=api-key`, send `Authorization: Bearer <key>`. Read endpoints require `memories:read`; write endpoints require `memories:write`. New keys begin with `mi_`; existing `cm_` and `cmem_` keys keep working without rotation.

## Team roles and members (AMEM-63)

Every API key belongs to a team member, and every route names the action it
needs. A request is allowed only when the member's **role** allows the action
**and** the key carries the action's scope. The role is read on every request,
so a role change or a removal applies to the very next call. The table lives in
`src/server/auth/permissions.ts`:

| Action | Scope | owner | admin | member | viewer (read-only) |
|---|---|---|---|---|---|
| `memory.read` — search, context, MCP, reads, connect | read | yes | yes | yes | yes |
| `memory.export` — `GET /v1/export` | read | yes | yes | yes | yes |
| `usage.read` | read | yes | yes | yes | yes |
| `memory.write` — events, sessions, memories, jobs, reindex | write | yes | yes | yes | no |
| `memory.delete` — `DELETE /v1/memories/:id` | write | yes | yes | yes | no |
| `project.purge` — `DELETE /v1/projects/:id/memory` | write | yes | yes | no | no |
| `key.create` — `POST /v1/keys` | write | yes | yes | no | no |
| `key.read`, `key.revoke` — `GET /v1/keys`, `DELETE /v1/keys/:id` | read / write | yes | yes | no | no |
| `member.read`, `member.manage` — the member routes below | read / write | yes | yes | no | no |
| `billing.manage`, `team.delete` (no route yet) | write | yes | no | no | no |

Key listing/revocation, member, billing and team actions need a team-wide key (one not limited to a project). `key.create` also accepts a project-limited administrator key and preserves that project limit on the new read-only key.

- `GET /v1/members` — the team's members and roles.
- `POST /v1/members/invites` `{ "email", "role"?: "member", "expiresInDays"?: 7 }` — returns a single-use `token` once (1–30 days).
- `POST /v1/invites/accept` `{ "token" }` — no API key; the token is the credential. Joins the team and returns the new member's first key and connect command once.
- `PATCH /v1/members/:userId` `{ "role" }` — change a role.
- `DELETE /v1/members/:userId` — remove a member and revoke every key they hold in the team.

You can only grant, change or remove roles up to your own (an admin cannot
touch an owner), and a team always keeps at least one owner. Invites, joins,
role changes, removals and key creation and revocation are written to the audit
log with who did them. `server api-key create --actor <id> --role <role>` makes
an operator key for a member (default: `system:server-cli` as owner); with
`--team <id>` and no `--project`, or with `--team-wide`, the key is team-wide. Keys that
existed before roles were mapped once, at upgrade, to an owner of their team.

## Rate limiting, quota, and usage metering

These paid-readiness guards run after auth and are **opt-in via env** — unset (the
default) means no rate limit, no quota, and no metering, so behavior is unchanged.

- `MEMINDEX_RATE_LIMIT_PER_MIN` — max requests per API key per minute. Over the
  limit returns `429` with `Retry-After` (and `X-RateLimit-*` headers). Fail-open.
- `MEMINDEX_MONTHLY_REQUEST_CAP` — max requests per team per calendar month
  (UTC). At the cap, returns `402 quota_exceeded`. Fail-open.
- `MEMINDEX_MONTHLY_TOKEN_CAP` — max provider tokens per team per month. Gates
  **writes only** (ingestion drives generation = token spend); reads stay
  available so a team over budget can still recall. `402` at the cap. Fail-open.
- `MEMINDEX_USAGE_METERING=1` — record one `request` usage event per
  authenticated call (fire-and-forget). Token/observation metering writes to the
  same `usage_events` table from the generation worker.

`GET /v1/usage` returns the caller team's per-kind totals for the current month:

```json
{ "since": "2026-06-01T00:00:00.000Z", "usage": { "request": 1280, "observation": 44 } }
```

## Connecting an MCP client (key issuance + connect)

- `POST /v1/keys` (**write** scope, admin or owner) mints a **read-only** API key for the
  caller's team and returns the paste-ready connect command. The raw key is shown **once**.
  Body: `{ "expiresInDays"?: number }`. The new key belongs to the caller's member, so it
  is revoked when they are removed. Minting requires write scope so a read key can't
  escalate into more keys. A project-limited caller creates a key with the same project limit.

  ```json
  {
    "id": "...", "apiKey": "mi_...", "scopes": ["memories:read"], "expiresAt": null,
    "mcpUrl": "https://<host>/v1/mcp",
    "connectCommand": "claude mcp add --transport http memindex https://<host>/v1/mcp --header \"Authorization: Bearer mi_...\""
  }
  ```

- `GET /v1/connect` (read scope) returns the same command with a `<YOUR_API_KEY>`
  placeholder (a GET never mints). `mcpUrl` is built from `MEMINDEX_PUBLIC_URL`
  (recommended behind a proxy) or the request host.

Create the team's first key with the standalone server's operator CLI. It
bootstraps the team, project and member before issuing a key; no dashboard is
required. In the container stack:

```sh
docker compose exec memindex-server bun /opt/memindex/scripts/server-service.cjs \
  server api-key create --name first-machine --scope memories:read,memories:write
```

The `npx memindex server api-key` shortcut uses the local worker's separate
SQLite key store. See [server operation](server.md) for the target-runtime key
commands.

## Event generation semantics

`POST /v1/events` accepts two query flags that control observation generation:

- `generate=false` — write the event but do not enqueue a generation job.
- `wait=true` — wait up to 30 seconds for the persisted generation job to reach
  a terminal state. The response includes `generationJob` (or `null` when no job
  was created) and `waitTimedOut: true` if the deadline expires. Continue polling
  `GET /v1/jobs/:id` after a timeout.

Without `wait=true`, the response includes the new event and a generation job
when one was created. Generation runs through the queue; the HTTP handler does
not call a provider directly. The container stack uses a separate generation
worker process. With `wait=true`, the HTTP response can remain open while that
worker processes the job.

## Remote MCP endpoint

`/v1/mcp` is a streamable-HTTP [MCP](https://modelcontextprotocol.io) server —
the secure, authenticated link a user pastes into Claude Code (or any MCP
client) to recall their cloud memory. It is read-only and authenticated by the
same API key as the REST routes (`memories:read`); the key's team (and project,
if the key is project-scoped) bound every read.

Connect:

```bash
claude mcp add --transport http memindex <server-base>/v1/mcp \
  --header "Authorization: Bearer mi_..."
```

Tools:

- `search` — `{ projectId, query, limit? }` → matching observations (FTS, same
  path as `POST /v1/search`).
- `context` — `{ projectId, query, limit? }` → observations plus a concatenated
  `context` string ready for prompt injection (same path as `POST /v1/context`).
- `recent` — `{ projectId, limit? }` → the newest observations for a project.

The transport is stateless: one MCP server + transport per request, so it needs
no session affinity behind a load balancer. Mutating tools are intentionally
absent — a pasted recall link cannot write.

## Data deletion (forget)

Right-to-erasure. Both require **write** scope and are scoped to the caller's team.

- `DELETE /v1/memories/:id` — delete a single observation (its sources cascade). `404` if it doesn't exist for the team.
- `DELETE /v1/projects/:projectId/memory` — purge ALL captured content for a project (observations, agent events, sessions, generation jobs); keeps the project shell. Returns per-table `counts`. `404` if the project doesn't belong to the team. Both are audited (`observation.deleted` / `project.memory_purged`).

## Reindex

- `POST /v1/observations/:id/reindex` — requires **write** scope. Queues a refresh of one observation's search index entry on the server's `reindex` queue lane and answers `202` with a `generationJob`; poll `GET /v1/jobs/:id`. `404` if the observation does not belong to the key's team, `403` if a project-scoped key names another project's observation. Audited as `observation.reindex_requested`.
