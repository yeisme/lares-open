#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
mkdir -p temp/logs temp/caddy

HTTPS_PORT="${HTTPS_PORT:-28443}"
UPSTREAM="${UPSTREAM:-127.0.0.1:28878}"
CADDYFILE="$(pwd)/temp/caddy/Caddyfile"
PIDFILE="$(pwd)/temp/caddy/caddy.pid"
CADDY_BIN="${CADDY_BIN:-$(command -v caddy || true)}"

if [ -z "$CADDY_BIN" ]; then
  echo "caddy binary not found in PATH" >&2
  exit 1
fi

CERT_FILE="$(pwd)/temp/caddy/cert.pem"
KEY_FILE="$(pwd)/temp/caddy/key.pem"

if [ ! -f "$CERT_FILE" ] || [ ! -f "$KEY_FILE" ]; then
  SAN_LIST="DNS:localhost,IP:127.0.0.1"
  for ip in $(hostname -I 2>/dev/null || true); do
    if [[ "$ip" =~ ^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
      SAN_LIST="${SAN_LIST},IP:${ip}"
    fi
  done
  openssl req -x509 -newkey rsa:2048 -nodes -sha256 -days 365 \
    -subj "/CN=lares-intranet" \
    -addext "subjectAltName=${SAN_LIST}" \
    -keyout "$KEY_FILE" -out "$CERT_FILE" >/dev/null 2>&1
  chmod 600 "$KEY_FILE"
fi

cat > "$CADDYFILE" <<EOF
{
  admin off
  auto_https disable_redirects
  default_sni 127.0.0.1
}

https://:${HTTPS_PORT} {
  tls ${CERT_FILE} ${KEY_FILE}
  reverse_proxy ${UPSTREAM} {
    header_up X-Forwarded-Proto https
  }
}
EOF

"$CADDY_BIN" validate --config "$CADDYFILE" --adapter caddyfile >/dev/null

if tmux has-session -t personal-assistant-https 2>/dev/null; then
  echo "personal-assistant-https tmux session already running on :${HTTPS_PORT} -> ${UPSTREAM}"
  exit 0
fi

tmux new-session -d -s personal-assistant-https -c "$(pwd)" \
  "$CADDY_BIN run --config $(printf '%q' "$CADDYFILE") --adapter caddyfile --pidfile $(printf '%q' "$PIDFILE") 2>&1 | tee -a temp/logs/personal-assistant-https.log"
echo "personal-assistant-https listening on https://0.0.0.0:${HTTPS_PORT} -> http://${UPSTREAM}"
