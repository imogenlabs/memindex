#!/usr/bin/env bash

# Phase 10 — server-beta container entrypoint. The container ALWAYS runs the
# server-beta runtime; the legacy worker is never started here. Generation can
# be split into a separate `agent-mem server worker start` process by setting
# AGENT_MEM_GENERATION_DISABLED=true on this service and running the worker
# command in a sibling container.

set -euo pipefail

# Compose files written for upstream claude-mem set CLAUDE_MEM_*; honor them
# when the AGENT_MEM_* twin is not set.
for legacy in $(compgen -e | grep '^CLAUDE_MEM_' || true); do
  current="AGENT_MEM_${legacy#CLAUDE_MEM_}"
  [[ -n "${!current+x}" ]] || export "$current=${!legacy}"
done

mkdir -p "$HOME/.claude" "$HOME/.agent-mem"

if [[ -n "${AGENT_MEM_CREDENTIALS_FILE:-}" ]]; then
  if [[ ! -f "$AGENT_MEM_CREDENTIALS_FILE" ]]; then
    echo "ERROR: AGENT_MEM_CREDENTIALS_FILE set but file missing: $AGENT_MEM_CREDENTIALS_FILE" >&2
    exit 1
  fi
  cp "$AGENT_MEM_CREDENTIALS_FILE" "$HOME/.claude/.credentials.json"
  chmod 600 "$HOME/.claude/.credentials.json"
fi

export PATH="/usr/local/bun/bin:/usr/local/share/npm-global/bin:$PATH"

# Mark this process tree as running inside Docker so server-beta env
# validation can refuse local-dev auth and require the full Postgres+Valkey
# configuration. /.dockerenv is also detected automatically; this is belt-
# and-suspenders for runtimes that don't expose it.
export AGENT_MEM_DOCKER=1
export AGENT_MEM_RUNTIME="${AGENT_MEM_RUNTIME:-server-beta}"

SERVER_BETA_SCRIPT="/opt/agent-mem/scripts/server-service.cjs"

# Mode selection:
#   AGENT_MEM_CONTAINER_MODE=server (default) — HTTP server-beta, no worker
#   AGENT_MEM_CONTAINER_MODE=worker          — BullMQ generation worker only
#   AGENT_MEM_CONTAINER_MODE=shell           — fall through to "$@" for tooling
MODE="${AGENT_MEM_CONTAINER_MODE:-server}"

case "$MODE" in
  server)
    echo "[agent-mem] starting server-beta runtime (HTTP, no legacy worker)" >&2
    exec bun "$SERVER_BETA_SCRIPT" --daemon
    ;;
  worker)
    echo "[agent-mem] starting server-beta generation worker (no HTTP)" >&2
    # Force generation enabled in the worker process even if the env var was
    # set on the shared compose file; the worker IS the generation process.
    unset AGENT_MEM_GENERATION_DISABLED
    exec bun "$SERVER_BETA_SCRIPT" worker start
    ;;
  shell|tooling)
    if [[ $# -eq 0 ]]; then
      exec bash
    fi
    exec "$@"
    ;;
  *)
    echo "ERROR: unknown AGENT_MEM_CONTAINER_MODE=$MODE (expected: server, worker, shell)" >&2
    exit 1
    ;;
esac
