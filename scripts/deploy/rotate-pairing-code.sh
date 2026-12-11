#!/usr/bin/env bash
set -Eeuo pipefail

# 安全铸造一个单次配对码。默认在线方式调用运行中实例，需要环境文件中的 PA_DEPLOY_SESSION_TOKEN。
# --offline-cli 会暂时停止 app，直连数据库执行 pa auth pairing-code，再恢复 app。
# 前提：在 Compose 主机执行，环境文件权限为 0600，已安装 docker、jq、curl。
usage() {
  printf '用法: %s [--env-file PATH] [--offline-cli]\n' "$0" >&2
  printf '在线方式要求 PA_DEPLOY_SESSION_TOKEN 是仍有效的设备 token。\n' >&2
  printf '--offline-cli 要求 app 当前运行，脚本会临时停止它。\n' >&2
}
ENV_FILE="${PA_ENV_FILE:-.env.prod}"
BASE_URL="${PA_BASE_URL:-http://127.0.0.1:${PA_PORT:-28880}}"
OFFLINE=0
while (($#)); do
  case "$1" in
    --env-file) [[ $# -ge 2 ]] || { usage; exit 2; }; ENV_FILE=$2; shift 2 ;;
    --offline-cli|--stop-service) OFFLINE=1; shift ;;
    --base-url) [[ $# -ge 2 ]] || { usage; exit 2; }; BASE_URL=$2; shift 2 ;;
    -h|--help) usage; exit 0 ;;
    *) printf '无法识别参数: %s\n' "$1" >&2; usage; exit 2 ;;
  esac
done
[[ -f "$ENV_FILE" ]] || { printf '找不到环境文件 %s，请准备 .env.prod。\n' "$ENV_FILE" >&2; exit 1; }
MODE="$(stat -c '%a' "$ENV_FILE" 2>/dev/null || stat -f '%Lp' "$ENV_FILE")"
[[ "$MODE" == 600 ]] || { printf '环境文件 %s 权限不是 0600，请先 chmod 600。\n' "$ENV_FILE" >&2; exit 1; }
command -v docker >/dev/null || { printf '找不到 docker，请在 Compose 主机运行。\n' >&2; exit 1; }
command -v jq >/dev/null || { printf '找不到 jq，安装 jq 后重试。\n' >&2; exit 1; }
set -a
# shellcheck disable=SC1090
. "$ENV_FILE"
set +a
ARGS=(--env-file "$ENV_FILE")
if ((OFFLINE)); then
  running="$(docker compose "${ARGS[@]}" ps --status running --services 2>/dev/null || true)"
  grep -qx app <<<"$running" || { printf '离线 CLI 方式要求 app 当前正在运行。\n' >&2; exit 1; }
  restored=0
  restore() {
    if ((restored == 0)); then
      restored=1
      docker compose "${ARGS[@]}" up -d --no-build --wait --wait-timeout 150 >/dev/null || printf '配对码已处理，但 app 恢复启动失败，请检查 docker compose ps 和 /readyz。\n' >&2
    fi
  }
  trap restore EXIT
  printf '正在暂时停止 app，CLI 将直连数据库铸码。\n' >&2
  docker compose "${ARGS[@]}" stop app >/dev/null || { printf '停止 app 失败，未铸造配对码。\n' >&2; exit 1; }
  docker compose "${ARGS[@]}" run --rm --no-deps app bun run src/cli.ts auth pairing-code || { printf 'CLI 铸码失败，请确认数据库卷可用。\n' >&2; exit 1; }
  exit 0
fi
[[ -n "${PA_DEPLOY_SESSION_TOKEN:-}" ]] || { printf '缺少 PA_DEPLOY_SESSION_TOKEN，请使用已登录设备 token，或改用 --offline-cli。\n' >&2; exit 1; }
response="$(mktemp)"
trap 'rm -f "$response" "$response.body"' EXIT
chmod 600 "$response"
printf 'header = "Authorization: Bearer %s"\n' "$PA_DEPLOY_SESSION_TOKEN" >"$response"
status="$(curl --config "$response" -sS --max-time 8 -o "$response.body" -w '%{http_code}' -X POST -H 'content-type: application/json' -d '{"device_name":"deployment-rotation"}' "$BASE_URL/v1/auth/pairing-codes" 2>/dev/null || true)"
if [[ "$status" != 201 ]]; then
  printf '在线铸码失败，HTTP %s。请确认 app 健康、端口正确、PA_DEPLOY_SESSION_TOKEN 仍有效。\n' "${status:-unknown}" >&2
  exit 1
fi
jq -e '.code and .expires_at' "$response.body" >/dev/null || { printf '服务返回的内容不是有效配对码响应，请检查 app 日志。\n' >&2; exit 1; }
jq -r '"配对码: \(.code)\n过期时间: \(.expires_at)"' "$response.body"
