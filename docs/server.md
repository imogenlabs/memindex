# Server runtime

The code in `src/server/` is the runtime that stores memory for many people
behind API keys. It keeps data in Postgres and runs note-writing as queued jobs
on a Redis-compatible queue. Clients that set `MEMINDEX_RUNTIME=server` talk to
it instead of a local worker.

## Health

- `GET /healthz` answers when the process is up.
- `GET /v1/info` reports the version and the queue's per-lane numbers.

## Keys, roles and scopes

Requests carry an API key as a bearer token. A key has one or both scopes,
`memories:read` and `memories:write`, and belongs to a team member with a role:
owner, admin, member or viewer (shown in the product as read-only). A request is
allowed only if the member's role and the key's scopes both allow it. The role is
read on every request, so a role change or removal applies immediately.

The one permission table is `src/server/auth/permissions.ts`:

- Anything that only reads needs the read scope. Anything that changes something
  needs the write scope.
- Members can write and delete single memories. Wiping a whole project's memory,
  and creating or revoking keys, needs admin or owner.
- Managing members and keys needs a team-wide key. A key limited to one project
  is refused even for an admin.

## Routes

Sessions: `POST /v1/sessions/start`, `POST /v1/sessions/:id/end`, `GET /v1/sessions/:id`.

Events: `POST /v1/events`, `POST /v1/events/batch`, `GET /v1/events/:id`,
`GET /v1/events/:id/observations`.

Memory: `POST /v1/memories`, `GET`, `PATCH` and `DELETE /v1/memories/:id`,
`POST /v1/search`, `POST /v1/context`, `GET /v1/export`,
`DELETE /v1/projects/:projectId/memory`, `POST /v1/observations/:id/reindex`.

Projects and jobs: `GET` and `POST /v1/projects`, `GET /v1/projects/:id`,
`GET /v1/jobs`, `GET /v1/jobs/:id`, `POST /v1/jobs/:id/cancel`,
`POST /v1/jobs/:id/retry`, plus per-project and per-team job lists.

Team: `GET /v1/members`, `PATCH` and `DELETE /v1/members/:userId`,
`POST /v1/members/invites`, `POST /v1/invites/accept`, `GET`, `POST` and
`DELETE /v1/keys`, `GET /v1/audit`, `GET /v1/usage`.

Clients: `GET /v1/connect` and the MCP endpoint at `/v1/mcp`.

The route files in `src/server/routes/` are the source of truth; this list can
lag behind them.
