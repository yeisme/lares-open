## 1. Auth core
- [x] 1.1 Auth store with hashed tokens, pairing codes, rate limit, setup code
- [x] 1.2 Drizzle tables, `CREATE TABLE IF NOT EXISTS` migration, write-through, attach in `main.ts`
- [x] 1.3 `session` mode in `resolveOwner` / `authReadiness`; token transport scoping

## 2. HTTP
- [x] 2.1 `/v1/auth/*` routes dispatched before owner resolution
- [x] 2.2 CORS allows Authorization
- [x] 2.3 Startup prints `PA setup code: XXXX-XXXX`

## 3. Verification
- [x] 3.1 `tests/auth/session.test.ts`
- [x] 3.2 `bun test` and `tsc` green
- [x] 3.3 `pa auth status | devices | revoke | pairing-code` against the server database (`src/auth/cli.ts`, `tests/auth/cli.test.ts`; documented in `docs/cli-mcp-guide.md`)
