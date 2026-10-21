# Security

The server defaults to API-key auth. `MEMINDEX_AUTH_MODE=local-dev` only enables the loopback development bypass when `MEMINDEX_ALLOW_LOCAL_DEV_BYPASS=1` is also set; do not use it behind a reverse proxy or on a publicly reachable bind address. Container startup rejects this bypass.

New API keys begin with `mi_` and are displayed once. Existing `cmem_` and `cm_` keys keep working; no rotation is needed. The worker's embedded SQLite key store uses salted scrypt hashes for new keys and still accepts existing SHA-256 hashes. The separate server database stores SHA-256 hashes. Neither key store keeps the raw key.

The server requires its own database and uses `MEMINDEX_QUEUE_ENGINE=bullmq` with a persistent queue service for deployable generation. Its database is the canonical server memory store; queue persistence preserves pending work. The local worker's SQLite memory remains separate. See [server operation](server.md) and [local worker write authorization](local-worker-security.md) for the two authentication boundaries.
