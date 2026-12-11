#!/bin/sh
# Lares self-host installer: detects Compose engine (docker/nerdctl/podman), creates .env once, starts the stack, prints the setup code.
# Safe to run again: an existing .env is never overwritten and the setup code is not printed a second time.
set -eu
cd "$(dirname "$0")"

MODE="postgres"
while [ "$#" -gt 0 ]; do
  case "$1" in
    --mode=*)
      MODE="${1#--mode=}"
      shift
      ;;
    --mode)
      [ "$#" -ge 2 ] || { echo "--mode requires a value (postgres or pglite)." >&2; exit 1; }
      MODE="$2"
      shift 2
      ;;
    -h|--help)
      echo "Usage: $0 [--mode=postgres|pglite]"
      exit 0
      ;;
    *)
      echo "Unknown option: $1 (supported: --mode=postgres, --mode=pglite)" >&2
      exit 1
      ;;
  esac
done

case "$MODE" in
  postgres|pglite) ;;
  *)
    echo "Invalid mode '$MODE'. Expected 'postgres' or 'pglite'." >&2
    exit 1
    ;;
esac

if command -v docker >/dev/null 2>&1 && docker compose version >/dev/null 2>&1; then
  COMPOSE_BIN="docker"
  COMPOSE_SUB="compose"
elif command -v nerdctl >/dev/null 2>&1 && nerdctl compose version >/dev/null 2>&1; then
  COMPOSE_BIN="nerdctl"
  COMPOSE_SUB="compose"
elif command -v podman >/dev/null 2>&1 && podman compose version >/dev/null 2>&1; then
  COMPOSE_BIN="podman"
  COMPOSE_SUB="compose"
else
  echo "No container compose engine found. Install one of: Docker Compose ('docker compose'), containerd/nerdctl ('nerdctl compose'), or Podman ('podman compose')." >&2
  exit 1
fi

rand() {
  if command -v openssl >/dev/null 2>&1; then
    openssl rand -hex "$1"
  else
    head -c "$1" /dev/urandom | od -An -tx1 | tr -d ' \n'
  fi
}

NEW_ENV=0
if [ ! -f .env ]; then
  [ -f .env.example ] || { echo ".env.example is missing." >&2; exit 1; }
  CODE="$(rand 6)"
  DBPW="$(rand 16)"
  umask 077
  sed -e "s/^PA_SETUP_CODE=.*/PA_SETUP_CODE=$CODE/" -e "s/^POSTGRES_PASSWORD=.*/POSTGRES_PASSWORD=$DBPW/" .env.example > .env
  NEW_ENV=1
fi

# Web client: copy a finished build into ./web-dist when one is available and the folder is still empty.
CLIENT_DIST="./apps/web/dist"
if [ -d "$CLIENT_DIST" ] && [ -f "$CLIENT_DIST/index.html" ] && [ ! -f web-dist/index.html ]; then
  mkdir -p web-dist
  cp -R "$CLIENT_DIST"/. web-dist/
fi

if [ "$MODE" = "pglite" ]; then
  "$COMPOSE_BIN" "$COMPOSE_SUB" -f compose.pglite.yml up -d --build
else
  "$COMPOSE_BIN" "$COMPOSE_SUB" up -d --build
fi

PORT="$(sed -n 's/^PA_PORT=//p' .env | head -n 1)"
PORT="${PORT:-8787}"
echo "=========================================="
echo "Lares ($MODE mode via $COMPOSE_BIN $COMPOSE_SUB) is starting: http://localhost:$PORT"
echo "=========================================="
if [ "$NEW_ENV" = 1 ]; then
  echo "Setup code (shown once, also stored in .env): $CODE"
else
  echo "Using the existing .env. The setup code is the PA_SETUP_CODE value in it."
fi

if command -v curl >/dev/null 2>&1; then
  echo "Checking Lares health..."
  READY=0
  i=0
  while [ "$i" -lt 15 ]; do
    if curl -fsS "http://localhost:$PORT/healthz" >/dev/null 2>&1 || curl -fsS "http://localhost:$PORT/v1/auth/session" >/dev/null 2>&1; then
      READY=1
      break
    fi
    i=$((i + 1))
    sleep 2
  done
  if [ "$READY" = 1 ]; then
    echo "Lares health check passed: http://localhost:$PORT/v1/auth/session"
  else
    echo "Lares is still warming up. Run a health check once ready:"
    echo "  curl -fsS http://localhost:$PORT/v1/auth/session"
  fi
else
  echo "Run a post-start health check:"
  echo "  curl -fsS http://localhost:$PORT/v1/auth/session"
fi
