#!/usr/bin/env bash

set -euo pipefail

for prefix in AGENT_MEM_; do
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

export MEMINDEX_DOCKER=1
export MEMINDEX_RUNTIME="${MEMINDEX_RUNTIME:-server-beta}"

SERVER_BETA_SCRIPT="/opt/memindex/scripts/server-service.cjs"

MODE="${MEMINDEX_CONTAINER_MODE:-server}"

case "$MODE" in
  server)
    echo "[memindex] starting server-beta runtime (HTTP, no legacy worker)" >&2
    exec bun --no-install "$SERVER_BETA_SCRIPT" --daemon
    ;;
  worker)
    echo "[memindex] starting server-beta generation worker (no HTTP)" >&2
    unset MEMINDEX_GENERATION_DISABLED
    exec bun --no-install "$SERVER_BETA_SCRIPT" worker start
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
