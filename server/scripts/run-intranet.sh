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
if tmux has-session -t personal-assistant 2>/dev/null; then
  echo "personal-assistant tmux session already running: personal-assistant"
  exit 0
fi
tmux new-session -d -s personal-assistant -c "$(pwd)" \
  "env HOST=$(printf '%q' "$HOST") PORT=$(printf '%q' "$PORT") HERMES_MODE=$(printf '%q' "$HERMES_MODE") PA_AUTH_MODE=$(printf '%q' "$PA_AUTH_MODE") PA_PERSISTENCE=$(printf '%q' "$PA_PERSISTENCE") PA_DATA_DIR=$(printf '%q' "$PA_DATA_DIR") PA_BLOB_DIR=$(printf '%q' "$PA_BLOB_DIR") PA_OWNER_REF=$(printf '%q' "$PA_OWNER_REF") PA_SCHEDULER_ENABLED=$(printf '%q' "$PA_SCHEDULER_ENABLED") bun run src/main.ts 2>&1 | tee -a temp/logs/personal-assistant.log"
echo "personal-assistant tmux session started: personal-assistant"
