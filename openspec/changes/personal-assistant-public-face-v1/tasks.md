## 1. License
- [x] 1.1 Proprietary `LICENSE` (closed-source commercial), `license: UNLICENSED`, `private` kept
- [x] 1.2 Production dependency license scan: no copyleft in the runtime tree (`bun run notices` generates `THIRD_PARTY_NOTICES.md`, fails on copyleft or unknown; the Docker image ships it)

## 2. Demo
- [x] 2.1 `src/demo.ts` seed (seeded workspace plus a social space with groups), live LLM flags cleared
- [x] 2.2 `scripts/demo.ts` and `bun run demo` (memory, fake Hermes, 127.0.0.1, scheduler on, prints one URL)
- [x] 2.3 Test: demo seed yields a non-empty snapshot with `fetch` disabled
- [x] 2.4 Run the demo on a free port and curl `/healthz` and a snapshot

## 3. Self-host
- [x] 3.1 `Dockerfile` (bun, production install, `src/main.ts`, web dist copied from `web-dist/`)
- [x] 3.2 `docker-compose.yml` (app plus `postgres:17`, named volumes, session auth, setup code from `.env`) and `.env.example`
- [x] 3.3 `install.sh` (compose check, random secrets, never overwrites `.env`, idempotent)
- [x] 3.4 `docker compose config` and `sh -n install.sh`; install.sh run twice against a stub docker
- [ ] 3.5 Real image build and `docker compose up` (needs network to pull images)。验收：`docker build -t lares:spec-tighten . && docker compose config && docker compose up -d && curl -fsS http://127.0.0.1:8787/healthz && docker compose down -v`；完成判据：镜像构建成功，app/postgres 健康检查通过，healthz/readiness 返回 200，关闭后无残留容器。当前仅有 Dockerfile/Compose 静态检查，未宣称通过。

## 4. Import API
- [x] 4.1 Secret stripping (keys and credential-like values) with `dropped_secrets` count
- [x] 4.2 Pure parsers for Hermes, OpenClaw, agentes.chat; schedule reader (cron, interval, one-time)
- [x] 4.3 Preview store (in memory, 15 min), 2 MiB limit with 413
- [x] 4.4 Apply: idempotent, `preview_not_found` 404, `preview_expired` 410, owner scoped
- [x] 4.5 Tests with one fixture per source in `tests/import/`

## 5. Docs and verification
- [x] 5.1 Public README, `docs/development.md`, no internal hosts or paths
- [x] 5.2 `bun test` and `bunx tsc --noEmit`
