#!/usr/bin/env bash

# Phase 10 — server-beta container entrypoint. The container ALWAYS runs the
# server-beta runtime; the legacy worker is never started here. Generation can
# be split into a separate `memindex server worker start` process by setting
# MEMINDEX_GENERATION_DISABLED=true on this service and running the worker
# command in a sibling container.

set -euo pipefail

# Compose files written for the earlier AGENT_MEM_* names or upstream's
# CLAUDE_MEM_* names are honored when the MEMINDEX_* twin is not set
# (AGENT_MEM_* first, then CLAUDE_MEM_*).
for prefix in AGENT_MEM_ CLAUDE_MEM_; do
  for legacy in $(compgen -e | grep "^${prefix}" || true); do
    current="MEMINDEX_${legacy#"$prefix"}"
    [[ -n "${!current+x}" ]] || export "$current=${!legacy}"
  done
done

mkdir -p "$HOME/.claude" "$HOME/.memindex"

if [[ -n "${MEMINDEX_CREDENTIALS_FILE:-}" ]]; then
  if [[ ! -f "$MEMINDEX_CREDENTIALS_FILE" ]]; then
    echo "ERROR: MEMINDEX_CREDENTIALS_FILE set but file missing: $MEMINDEX_CREDENTIALS_FILE" >&2
    exit 1
  fi
  cp "$MEMINDEX_CREDENTIALS_FILE" "$HOME/.claude/.credentials.json"
  chmod 600 "$HOME/.claude/.credentials.json"
fi

export PATH="/usr/local/bun/bin:/usr/local/share/npm-global/bin:$PATH"

# Mark this process tree as running inside Docker so server-beta env
# validation can refuse local-dev auth and require the full Postgres+Valkey
# configuration. /.dockerenv is also detected automatically; this is belt-
# and-suspenders for runtimes that don't expose it.
export MEMINDEX_DOCKER=1
export MEMINDEX_RUNTIME="${MEMINDEX_RUNTIME:-server-beta}"

SERVER_BETA_SCRIPT="/opt/memindex/scripts/server-service.cjs"

# Mode selection:
#   MEMINDEX_CONTAINER_MODE=server (default) — HTTP server-beta, no worker
#   MEMINDEX_CONTAINER_MODE=worker          — BullMQ generation worker only
#   MEMINDEX_CONTAINER_MODE=shell           — fall through to "$@" for tooling
MODE="${MEMINDEX_CONTAINER_MODE:-server}"

case "$MODE" in
  server)
    echo "[memindex] starting server-beta runtime (HTTP, no legacy worker)" >&2
    exec bun "$SERVER_BETA_SCRIPT" --daemon
    ;;
  worker)
    echo "[memindex] starting server-beta generation worker (no HTTP)" >&2
    # Force generation enabled in the worker process even if the env var was
    # set on the shared compose file; the worker IS the generation process.
    unset MEMINDEX_GENERATION_DISABLED
    exec bun "$SERVER_BETA_SCRIPT" worker start
    ;;
  shell|tooling)
    if [[ $# -eq 0 ]]; then
      exec bash
    fi
    exec "$@"
    ;;
  *)
    echo "ERROR: unknown MEMINDEX_CONTAINER_MODE=$MODE (expected: server, worker, shell)" >&2
    exit 1
    ;;
esac
