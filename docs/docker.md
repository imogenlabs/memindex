# Docker

The root `docker-compose.yml` starts four services: persistent database and queue services, the MemIndex HTTP server, and a separate generation worker.

Set `POSTGRES_USER`, `POSTGRES_PASSWORD`, and `POSTGRES_DB` in the environment or a private `.env` file before starting the stack. Configure provider credentials for the generation worker as described in [the server guide](server.md).

```sh
docker compose up --build
curl --fail http://127.0.0.1:38877/healthz
```

The server container uses:

- `MEMINDEX_SERVER_HOST=0.0.0.0`
- `MEMINDEX_SERVER_PORT=38877`
- `MEMINDEX_DATA_DIR=/data/memindex`
- `MEMINDEX_QUEUE_ENGINE=bullmq`
- `MEMINDEX_REDIS_URL=redis://valkey:6379`
- `MEMINDEX_AUTH_MODE=api-key`

Create an API key using the container's server CLI before accessing protected routes. See [server key creation](server.md#connect-claude-code-codex-or-any-mcp-client) for the command and the distinction from the local worker's key store.
