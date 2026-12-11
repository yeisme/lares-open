#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
mkdir -p temp/logs temp/pgdata temp/blobs
if [ ! -f "../apps/web/dist/index.html" ] || [ "${PA_REBUILD_WEB:-0}" = "1" ]; then
  bun run build:web
fi
export HOST="${HOST:-0.0.0.0}"
export PORT="${PORT:-28878}"
export HERMES_MODE="${HERMES_MODE:-optional}"
export PA_AUTH_MODE="${PA_AUTH_MODE:-session}"
export PA_PERSISTENCE="${PA_PERSISTENCE:-pglite}"
export PA_DATA_DIR="${PA_DATA_DIR:-$(pwd)/temp/pgdata}"
export PA_BLOB_DIR="${PA_BLOB_DIR:-$(pwd)/temp/blobs}"
export PA_OWNER_REF="${PA_OWNER_REF:-yeisme}"
export PA_SCHEDULER_ENABLED="${PA_SCHEDULER_ENABLED:-true}"
exec bun run src/main.ts >> temp/logs/personal-assistant.log 2>&1
