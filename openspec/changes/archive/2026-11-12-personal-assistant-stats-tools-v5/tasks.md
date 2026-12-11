## 1. Implementation
- [x] 1.1 `assistant.tooling.v1` contract and normalizers (stats rollup, Skills, MCP, Bot tool policy, connector frameworks), capability flags, mock ledger
- [x] 1.2 Statistics overview: live / history split, KPIs with comparison, daily bar chart, heatmap, breakdown table with sorting and right-click; `#/audit` → `#/stats`
- [x] 1.3 Settings 「Skills 与 MCP」: filter, search, enable/disable, probe, add service (no credentials), right-click
- [x] 1.4 Connector framework catalog (native / reused open source), create without secrets, remove what was created here, runtime hookup list
- [x] 1.5 Bot inspector 「工具」 tab: built-in tools / Skills / MCP down to individual tools / approval level; changed-fields save, revision conflicts; Agent suggestion previewed before it is applied
- [x] 1.6 Simpler new-Bot creation: the summary is optional and folded away
- [x] 1.7 `@` assets: library assets merged and deduplicated, recently used first, separate group
- [x] 1.8 Right-click menus on chat bubbles, Bot management rows, and connector messages

## 2. Verification
- [x] 2.1 e2e `stats-tools.spec.ts` (V1–V10, including axe light/dark), with regressions in audit / audit-usage / context-menus / bots / composer / shell-hud
- [x] 2.2 Unit test `stats-tools.test.ts`: statistics calculations, tool-policy patch and suggestion diff, normalizer fail-closed behaviour, mock revision writes, `@` asset group
