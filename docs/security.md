# Security

Server beta defaults to API-key auth. `MEMINDEX_AUTH_MODE=local-dev` only enables the loopback development bypass when `MEMINDEX_ALLOW_LOCAL_DEV_BYPASS=1` is also set; do not use it behind a reverse proxy or on a publicly reachable bind address.

New API keys begin with `mi_` and are displayed once. Existing `cmem_` and `cm_` keys keep working; no rotation is needed. SQLite stores salted scrypt hashes for new keys and still accepts existing SHA-256 hashes. Postgres continues to store SHA-256 hashes. Neither store keeps the raw key.

BullMQ mode requires Redis or Valkey. Queue payloads are limited to work needed to resume observation processing; SQLite remains the canonical memory store. Use Redis persistence for deployable examples and avoid placing server ports on public networks without auth.
