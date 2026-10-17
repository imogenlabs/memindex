# Docker

The root `docker-compose.yml` starts MemIndex Server beta with a persistent Valkey sidecar.

```sh
docker compose up --build
curl http://127.0.0.1:37777/healthz
```

The server container uses:

- `MEMINDEX_WORKER_HOST=0.0.0.0`
- `MEMINDEX_DATA_DIR=/data/memindex`
- `MEMINDEX_QUEUE_ENGINE=bullmq`
- `MEMINDEX_REDIS_URL=redis://valkey:6379`
- `MEMINDEX_AUTH_MODE=api-key`

Create an API key inside the container before using protected V1 write routes.
