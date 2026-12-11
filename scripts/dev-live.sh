#!/usr/bin/env bash
# 正式开发预览：后端（真实 herdr / dsh ACP，pglite 持久化）+ vite :4238 热更新。
# 用法：scripts/dev-live.sh [server|web|all]（默认 all，前台运行，Ctrl-C 一起退出）
# 不读取也不打印任何密钥：dsh 的 key 留在 ~/.dsh，由 dsh 自己加载。
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
MODE="${1:-all}"
PORT="${PORT:-28878}"
WEB_PORT="${WEB_PORT:-4238}"

# 内网 IP 打开的预览要能写 fleet：把本机物理网卡地址的 :WEB_PORT 加进白名单（跳过 docker/网桥/veth）
origins="http://127.0.0.1:${WEB_PORT},http://localhost:${WEB_PORT}"
while read -r _ ifname _ addr _; do
  case "$ifname" in br-*|docker*|veth*|virbr*|lo) continue ;; esac
  origins="${origins},http://${addr%/*}:${WEB_PORT}"
done < <(ip -4 -o addr show scope global 2>/dev/null || true)

run_server() {
  cd "$ROOT"
  export PORT HOST="${HOST:-0.0.0.0}"
  export PA_AUTH_MODE="${PA_AUTH_MODE:-dev_owner}"
  export PA_DATA_DIR="${PA_DATA_DIR:-$HOME/.local/share/lares-dev/pgdata}"
  export PA_SEED_PRESET="${PA_SEED_PRESET:-herdr}"
  export PA_RUNTIME_HERDR_LIVE="${PA_RUNTIME_HERDR_LIVE:-1}"
  export PA_RUNTIME_DSH="${PA_RUNTIME_DSH:-1}"
  export PA_DSH_ACP_BRIDGE="${PA_DSH_ACP_BRIDGE:-1}"
  # ACP 线程在 herdr「lares 镜像」工作区开只读 tail 标签页
  export PA_ACP_HERDR_MIRROR="${PA_ACP_HERDR_MIRROR:-1}"
  export LARES_FLEET_ALLOWED_ORIGINS="${LARES_FLEET_ALLOWED_ORIGINS:-$origins}"
  # 工作区 socket（herdr server）与 hc socket 分开解析；见 server/src/runtime/herdr-*.ts
  echo "lares dev-live: server :${PORT}, fleet origins=${LARES_FLEET_ALLOWED_ORIGINS}"
  exec bun run --cwd server dev
}

run_web() {
  cd "$ROOT/apps/web"
  export VITE_PA_PROXY_TARGET="${VITE_PA_PROXY_TARGET:-http://127.0.0.1:${PORT}}"
  echo "lares dev-live: web :${WEB_PORT} -> ${VITE_PA_PROXY_TARGET}"
  exec bunx vite --host 0.0.0.0 --port "$WEB_PORT" --strictPort
}

case "$MODE" in
  server) run_server ;;
  web) run_web ;;
  all)
    (run_server) &
    server_pid=$!
    trap 'kill "$server_pid" 2>/dev/null || true' EXIT INT TERM
    (run_web)
    ;;
  *) echo "usage: $0 [server|web|all]" >&2; exit 2 ;;
esac
