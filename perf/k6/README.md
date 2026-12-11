# Lares k6 Performance & Soak Suite

This directory contains runnable [k6](https://k6.io/) ES module scripts for validating Lares API control-plane latency, static gateway throughput, and long-lived SSE/WebSocket stability.

## Scripts

| Script | Purpose | Default Profile | SLO Thresholds |
| --- | --- | --- | --- |
| `smoke.js` | Quick API health & core read sanity | 10 VUs / 30s | `p(95) < 150ms`, `p(99) < 350ms`, error `< 1%` |
| `load.js` | Ramping control-plane load test | 20 -> 100 -> 200 VUs | `p(95) < 150ms`, `p(99) < 350ms`, error `< 0.5%` |
| `sse-ws-soak.js` | Cursor-resume & WS heartbeat soak | 20 VUs / 2m | `p(95) < 200ms`, resume success `> 99%` |
| `gateway-static.js` | Static SPA + immutable asset gateway | 50 VUs / 30s | `p(95) < 20ms`, `p(99) < 50ms`, error `< 0.1%` |

## Environment Variables

- `LARES_BASE_URL`: Target base URL (default `http://127.0.0.1:8787` for API scripts, `http://127.0.0.1:8080` for `gateway-static.js`).
- `LARES_AUTH_TOKEN`: Optional Bearer token for `PA_AUTH_MODE=session` deployments.
- `LARES_USER_REF`: Optional `X-User-Ref` header for local/proxy deployments (default `owner`).
- `LARES_WS_URL`: Optional WebSocket endpoint URL for `sse-ws-soak.js` (e.g., `ws://127.0.0.1:8787/v1/fleet/machines/<ref>/terminal`).

## Running with Docker Compose (`--profile perf`)

```bash
# Start multi-container stack (db + api + gateway)
docker compose --env-file .env.prod up -d --build

# Run smoke test
docker compose --env-file .env.prod --profile perf run --rm k6 run /scripts/smoke.js

# Run load test (20 -> 100 -> 200 VUs)
docker compose --env-file .env.prod --profile perf run --rm k6 run /scripts/load.js

# Run static gateway throughput test
docker compose --env-file .env.prod --profile perf run --rm k6 run /scripts/gateway-static.js

# Run SSE cursor-resume / WS soak test
docker compose --env-file .env.prod --profile perf run --rm k6 run /scripts/sse-ws-soak.js
```

## Running with Local `k6`

```bash
LARES_BASE_URL=http://127.0.0.1:8787 k6 run perf/k6/smoke.js
LARES_BASE_URL=http://127.0.0.1:8787 k6 run perf/k6/load.js
LARES_BASE_URL=http://127.0.0.1:8080 k6 run perf/k6/gateway-static.js
LARES_BASE_URL=http://127.0.0.1:8787 k6 run perf/k6/sse-ws-soak.js
```
