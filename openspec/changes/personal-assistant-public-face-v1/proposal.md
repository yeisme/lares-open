## Why

The project is moving toward a public face while the repository stays private. A stranger needs a no-account demo, a one-command self-host path, a way to bring existing agents over, and a clear proprietary license (the product is closed-source and commercial), without any internal host details or default paid model use.

## What Changes

- Add a proprietary `LICENSE` (closed-source commercial, all rights reserved, 2026 Yeisme) and `"license": "UNLICENSED"` in package.json (`"private": true` stays).
- Add `bun run demo`: in-memory sample workspace, fake Hermes, `dev_owner` auth on 127.0.0.1 only, scheduler on, live model flags forced off, serves the web dist when present.
- Add self-host packaging: `Dockerfile`, `docker-compose.yml` (app plus `postgres:17`, named volumes, `session` auth, `PA_SETUP_CODE` from `.env`), `.env.example`, idempotent POSIX `install.sh`.
- Add the import API `POST /v1/import/preview` and `POST /v1/import/apply` with pure parsers for Hermes, OpenClaw and agentes.chat (field mapping only; no code from the AGPL project).
- Rewrite README as a short public README; move developer notes to `docs/development.md`; remove internal addresses.

## Impact

- Code: `src/import/*`, `src/demo.ts`, `scripts/demo.ts`, `src/core.ts` (one route hook).
- Files: `LICENSE`, `Dockerfile`, `docker-compose.yml`, `.env.example`, `.dockerignore`, `install.sh`, `web-dist/.gitkeep`, README and docs.
- No new dependency, no schema change. Imported items reuse `createBot`, the skills registry and todos.
- Out of scope: creating a remote, pushing, publishing images, deploying. Client import UI is owned by the client project.
