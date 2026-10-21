# MemIndex Server (Beta)

MemIndex Server is the beta server runtime for MemIndex 13. It is a
Postgres-backed, BullMQ-driven, API-key-authenticated runtime that replaces
the legacy `memindex worker` for deployable use cases.

## Connect Claude Code, Codex or any MCP client

One MemIndex server can hold the memory for all your machines. Any MCP client
that speaks streamable HTTP can search it with nothing but the server address
and a key. The server implementation is included under the repository license.

1. Give the server a public address (`MEMINDEX_PUBLIC_URL`, for example
   `https://memory.example.com`) and run it with `MEMINDEX_AUTH_MODE=api-key`.
2. Make a key for each machine, so you can switch off one without touching the
   rest. Use the server's own key tool (the Postgres one, not the `npx memindex
   server api-key` shortcut, which manages a separate local key store). In the
   Docker stack:

   ```sh
   memkeys() { docker compose exec memindex-server bun /opt/memindex/scripts/server-service.cjs server api-key "$@"; }
   memkeys create --name "laptop"  --scope memories:read,memories:write
   memkeys create --name "desktop" --scope memories:read,memories:write
   ```

   The key is shown once. Keep it somewhere safe. Keys made this way land in
   the server's default team and project, so every machine shares one memory.
   To use a different one, add `--team <id> --project <id>`. Each machine needs
   `memories:write` to save and `memories:read` to search. A key for an MCP
   client that should only look can be made with `--scope memories:read`.
3. Add the server to your client. The address is always `<server>/v1/mcp` and
   the key goes in an `Authorization: Bearer` header.

   Claude Code:

   ```sh
   claude mcp add --transport http memindex https://memory.example.com/v1/mcp \
     --header "Authorization: Bearer mi_your_key_here"
   ```

   Codex, in `~/.codex/config.toml`:

   ```toml
   [mcp_servers.memindex]
   url = "https://memory.example.com/v1/mcp"
   http_headers = { Authorization = "Bearer mi_your_key_here" }
   ```

   Any other client: point it at the same address and send the same header.
   `GET /v1/connect` (with a key) prints the Claude Code command for your server.

The client gets three tools: `search`, `context` and `recent`. Each takes a
`projectId`. The tools only read; they cannot change memory. (A key that also has
`memories:write` can still save through the REST API, so give MCP-only clients
a `memories:read` key.) A key limited to one project cannot read another.

**Two machines, one memory.** Each machine saves its own observations with its
own key. Both machines read the same committed server observations; no client-to-client
sync job is needed. Captured events still need queued generation before they
become searchable observations. The test
`tests/server/runtime/server-mcp-multi-machine.test.ts` proves it with two keys
and a real MCP client, and fails if either machine cannot see the other within
60 seconds.

**Turning a machine off.** Find the key's id with
`memkeys list`, then:

```sh
memkeys revoke <id>
```

The very next request with that key is refused, including from an MCP session
that is already open. The server looks the key up on every request and keeps no
copy, so there is nothing to wait for. The other keys carry on. The same test
file proves this.

## Add your own routes, tables and background work (extensions)

The server has one extension point, so you can add to it without changing its
code. An extension is an object (see `src/server/extensions.ts`):

```js
// Save as extension.mjs; this object follows src/server/extensions.ts.
export const extension = {
  name: 'my-extension',
  // Runs once on start, before the server listens. Safe to run every time;
  // throwing here stops the server (the place to refuse a bad setting).
  async migrate({ pool }) { await pool.query('CREATE TABLE IF NOT EXISTS my_notes (id TEXT PRIMARY KEY)'); },
  // Mounted before the JSON body parser: for routes that need the raw bytes.
  preBodyParserRoutes: (ctx) => [],
  // Mounted with the server's own routes.
  routes: ({ pool }) => [{ setupRoutes(app) { app.get('/my/hello', (_req, res) => res.json({ ok: true })); } }],
  // Called once the server is listening. Return { stop } to be stopped on shutdown.
  startBackground: ({ pool }) => ({ stop() {} }),
};
```

Every hook gets `{ pool, env, now }`: the server's Postgres pool, the
environment it was started with, and a clock.

Two ways to use one:

- In code: `new ServerService({ graph, extensions: [extension] })`.
- By name: build the extension to a single file and start the server with
  `MEMINDEX_SERVER_EXTENSIONS=/abs/path/one.cjs,/abs/path/two.cjs`. Each
  module's `extension` or default export is an extension, or a function that
  returns one. A path that fails to load stops the server on purpose.

Your routes are not covered by the server's own tenant-isolation test
(`tests/server/tenant-isolation.test.ts`). An extension that serves
customer data should carry its own isolation test: start a `ServerService`
with your extension, read `service.listRoutes()`, and check that every route
you added refuses or returns nothing of another team's data. That test file
and `tests/sdk/pg-isolation.ts` show how to seed two teams in a throwaway
schema.

## Architecture

```
                +-------------------+
                |  Hooks / SDK / MCP|
                |    (clients)      |
                +---------+---------+
                          |  HTTPS / Bearer API key
                          v
+-----------------+  +----+---------+   +-------------------+
|    Postgres     |<-+ memindex-    +-->+      Valkey       |
| (canonical      |  |   server      |   | (BullMQ queue,   |
|  storage:       |  | --daemon      |   |  noeviction,     |
|  events,        |  | HTTP only,    |   |  appendonly yes) |
|  observations,  |  | no generation |   +---------+---------+
|  jobs, sessions,|  +-------+-------+             ^
|  api_keys)      |          | enqueue              | poll
+--------^--------+          |                      |
         |                   v                      |
         |          +-----------------+             |
         +----------+ memindex-       +-------------+
            read    |  worker (Nx)    |  consume jobs
            write   | server worker   |  call provider
                    |  start          |
                    +-----------------+
```

The HTTP service and the BullMQ generation worker run from the **same image
and same codebase**, but are split into separate processes / containers so
that:

1. Long-running provider calls cannot block HTTP responsiveness.
2. Generation can scale horizontally (`docker compose up --scale memindex-worker=N`).
3. Restarting the HTTP server does not lose enqueued generation work — jobs
   live in Valkey, persisted by AOF.

The legacy `memindex worker` runtime is **not** spawned in Docker. The
container entrypoint runs `bun server-service.cjs --daemon` (or
`worker start`) and never `bun worker-service.cjs`.

## Required environment variables

`validateServerEnv()` runs at startup and refuses to boot when any of
the following are missing or invalid in Docker:

| Variable                          | Required | Notes                                                        |
|-----------------------------------|----------|--------------------------------------------------------------|
| `MEMINDEX_RUNTIME`              | Optional | Use `server`; legacy `server-beta` is accepted. An unset value warns in Docker; other runtime values are rejected there. |
| `MEMINDEX_QUEUE_ENGINE`         | Docker   | Must be `bullmq`. In-process queues are rejected in Docker.  |
| `MEMINDEX_SERVER_DATABASE_URL`  | Always   | Postgres connection string. Fails fast at startup.           |
| `MEMINDEX_REDIS_URL`            | bullmq   | Required when queue engine is `bullmq`.                      |
| `MEMINDEX_AUTH_MODE`            | Optional | Defaults to `api-key`; `local-dev` is rejected in Docker. |
| `MEMINDEX_ALLOW_LOCAL_DEV_BYPASS` | Docker | Must NOT be `1`/`true` in Docker.                            |
| `MEMINDEX_GENERATION_DISABLED`  | Optional | Set to `true` on the HTTP service when running a separate worker. |
| `MEMINDEX_SERVER_PROVIDER`      | Worker   | One of `claude`, `gemini`, `openrouter`, `custom`. Worker only. |
| `MEMINDEX_CUSTOM_PROVIDER_MODULE` | custom | Absolute path to a module exporting `createProvider(helpers)`. It runs with the worker's credentials; see the hosted-server docs. |
| `ANTHROPIC_API_KEY` (or alt)      | Worker   | Required by the chosen provider.                             |
| `MEMINDEX_SERVER_GENERATION_CONCURRENCY` | Optional | Jobs per lane in parallel (default 1, max 64). Applies to both the `event` and `summary` lanes, so N means up to 2N provider calls in flight. |

The standalone server requires its database URL outside containers too. The
worker's embedded SQLite `/v1` API is a separate runtime, not a standalone-server
development storage option. Outside containers, the loopback development bypass
also requires `MEMINDEX_ALLOW_LOCAL_DEV_BYPASS=1`.

## Generation worker mode (`memindex server worker start`)

The same image runs the generation worker via:

```sh
memindex server worker start
```

This starts a process that:

* Connects to Postgres and Valkey using the same configuration as the HTTP
  service.
* Attaches workers to the `event`, `summary` and `reindex` queues when a generation provider is configured; without one, only `reindex` runs.
* Never opens an HTTP listener.
* Blocks in the foreground (good for `docker run`, `kubectl run`, systemd).
* Forces generation enabled even if `MEMINDEX_GENERATION_DISABLED=true`
  is inherited from the shared compose file. The worker IS the generation
  process.

In Compose this is the `memindex-worker` service. Scale it horizontally:

```sh
docker compose up -d --scale memindex-worker=4
```

Persisted job state and transactional observation writes make response storage
idempotent across retries. This does not promise that a retried job calls its
provider exactly once; see `src/server/generation/processGeneratedResponse.ts`.

## Auth in production

```sh
MEMINDEX_AUTH_MODE=api-key
```

Use the container's server key tool defined above:

```sh
memkeys create --name "ci" --scope memories:read,memories:write
```

This bootstraps the selected server team, project and member when needed. The
first key does not require a dashboard.

New keys begin with `mi_`. Existing `cmem_` and `cm_` keys keep working without rotation.
The raw key is shown **once**; only a SHA-256 hash is stored in Postgres
(`api_keys.key_hash`). Revoke with:

```sh
memkeys revoke <id>
```

Revocation is enforced on every request because `requirePostgresServerAuth`
reloads the row by hash on each call. There is no in-memory cache to
poison.

> **Do not enable `MEMINDEX_AUTH_MODE=local-dev` in Docker.** The
> loopback bypass relies on the request originating from `127.0.0.1` on
> the HTTP listener, which is not a meaningful boundary inside a
> container. The startup validator refuses to boot with this combination
> and returns a non-zero exit code.

## Compose stack

`docker-compose.yml` ships four services:

* `postgres` — canonical storage. Schema is bootstrapped at startup by
  `bootstrapServerPostgresSchema()`.
* `valkey` — BullMQ queue, configured with `appendonly yes`,
  `appendfsync everysec`, `maxmemory-policy noeviction`.
* `memindex-server` — HTTP runtime.
  `MEMINDEX_GENERATION_DISABLED=true` so the BullMQ Worker is **not**
  attached here.
* `memindex-worker` — generation worker. Scale horizontally.

Set `POSTGRES_USER`, `POSTGRES_PASSWORD` and `POSTGRES_DB` in the environment or
a private `.env` file, then bring it up. The HTTP port is `38877`:

```sh
docker compose up -d --build
```

Stop the stack while keeping its data volumes:

```sh
docker compose down
```

## End-to-end test

`scripts/e2e-server-docker.sh` brings up the full stack and verifies:

* `POST /v1/events?wait=true` returns a `generationJob` descriptor.
* Restart of `memindex-server` and `memindex-worker` mid-stream does
  not lose data.
* Revoking an API key denies subsequent reads and writes (401/403).
* No `worker-service.cjs` process runs in any container.
* `MEMINDEX_AUTH_MODE=local-dev` is rejected inside Docker.
