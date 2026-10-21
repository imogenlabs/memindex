# Worker to server migration

The worker remains available for local memory. The server is a separate runtime for shared memory, containers, API keys and queued generation.

Compatibility commands remain available:

```sh
memindex start
memindex worker start
memindex server start
```

The worker stores local history in SQLite. The server requires `MEMINDEX_SERVER_DATABASE_URL` and uses a separate database; starting it does not copy or backfill worker history. The worker's embedded `/v1` storage tables do not connect that history to the server runtime.

Configure supported clients for `MEMINDEX_RUNTIME=server` and the server's address, project and API key. The legacy `server-beta` setting remains accepted. New integrations should use `/v1/sessions/start`, `/v1/events`, `/v1/memories`, `/v1/search` and `/v1/context`. Only the legacy observation and summary session routes have server compatibility adapters; the server does not provide the complete worker `/api/*` surface. See [the parity map](server-parity-map.md).

Keep the original worker database intact while verifying the new setup. The [export](public/usage/export.mdx) and [import](public/usage/import.mdx) commands transfer supported local memory files; they are not an automatic worker-to-server database migration.
