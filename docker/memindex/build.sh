#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"
TAG="${TAG:-memindex:basic}"

cd "$REPO_ROOT"

# The image runs only the hosted server; the rest of plugin/ is copied as committed.
echo "[build] npm run build:server"
npm run build:server

echo "[build] docker build -t $TAG"
docker build \
  -f docker/memindex/Dockerfile \
  -t "$TAG" \
  "$REPO_ROOT"

echo "[build] done: $TAG"
