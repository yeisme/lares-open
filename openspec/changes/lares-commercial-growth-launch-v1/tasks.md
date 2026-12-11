# Delivery and acceptance

## Wave P0 · Shared contract

- [x] 0.1 Freeze the commercial schemas, route constants, price and feature catalog, defaults, deep-link builder and ROI multiple in `@pa/contracts` at `cc501a7`.

## Wave P1 · Control plane and clients

- [x] 1.1 Verify license issue/activate, expiry boundaries and downgrade, Polar product mapping, signed events, replay/restart, referral deduplication, the 200th Founding seat and gated branding (`a632605`).
- [x] 1.2 Verify all seven Pack trials, the fourth-run limit, owner isolation, device lock and zero live resources created (`a632605`).
- [x] 1.3 Verify the six-category DLP pass/block paths, standalone output, public headers and isolation, 410 on revocation/expiry, transparent ROI and redacted procurement evidence (`a632605`).
- [x] 1.4 Verify persistence across restart, SDK and explicit mocks, CLI/MCP discovery and wire parity, plus desktop allowlisting and confirmation-only import (`a632605`, 30/30 desktop Go tests).

## Waves P2–P3 · Web commercial workflow

- [x] 2.1 Verify the three onboarding actions, Ollama probe, seven Pack previews, license activation, referrals and both custom-brand entitlements under the existing navigation (`b5ae3e2`).
- [x] 3.1 Verify SVG quadrant selection, replay controls, ROI trends, both weekly poster formats, procurement export and EN/ZH across the commercial flow (`b5ae3e2`).

## Wave P4 · OpenSpec and launch documentation

- [x] 4.1 Publish the proposal, design, three delta specs and three matching canonical specs (`5d8f7df`).
- [x] 4.2 Prepare the bilingual launch copy, comparison methodology, pricing and issuer runbook. Sync both repository READMEs, docs index, operator guide and CLI/MCP guide (`5d8f7df`).
- [x] 4.3 `openspec validate --all --strict --no-interactive` returned `Totals: 152 passed, 0 failed (152 items)`. `node scripts/check-docs.mjs` returned `docs index ok: 88 markdown files, 104 links`. `git diff --name-only origin/develop -- docs/client/design-system.md` exited 0 with empty output.

## Post-merge integration

- [x] 5.1 Run contract, SDK, mock, backend, CLI/MCP and desktop tests on the integrated revision (`241/241` contracts/SDK/mock/commercial/share/core/packs/cli-mcp + `30/30` desktop Go tests + `1,532 pass` full `test:server`).
- [x] 5.2 Run typecheck, lint, Web unit tests (`85/85` files, `475/475` tests), Web and desktop builds and bundle budget; verified EN/ZH, light/dark 1440×900 and 390×844 mobile layouts, offline HTML controls and both export sizes in a real browser.
- [x] 5.3 Run `GOWORK=off bun run verify`, archive redacted integration evidence and confirm zero frozen-path diffs (note: live Polar sandbox order/webhook fulfillment evidence will be recorded separately once external Polar credentials are configured for paid launch).
