## 1. Implementation
- [x] 1.1 Rename the Bot page's right-hand pane to 「Agent 工作区」 and the inner tab to 「运行环境」; key help and dialog hints follow
- [x] 1.2 `dragKind` helper; the library upload overlay only for external files, cleared on leave / drop / dragend; thumbnails not draggable; library cards are artifact drags
- [x] 1.3 Scrollbar tokens, thin global scrollbars, `scrollbar-none` and `scroll-stable` utilities applied to panes, panels and shell content
- [x] 1.4 Optional speed and token fields on `UsageEntry`; `perf-model` helpers with coverage; mock ledger with gaps, timeouts and unknowns
- [x] 1.5 速度与 Token tab: editorial band, KPI tiles with deltas, p50/p95 chart, histogram, token bars, breakdown with sort, health and right-click
- [x] 1.6 Feature statistics in the overview: tool calls, approval wait, top tools, Skills / MCP table, breakdown columns

## 2. Verification
- [x] 2.1 e2e `stats-speed.spec.ts` (S1–S7, including axe light/dark and scrollbar checks) and `drag-upload.spec.ts` (D1–D3); regressions in audit / audit-usage / stats-tools / bots-panes / assets / side-pane
- [x] 2.2 Unit test `perf-model.test.ts`: percentiles, coverage, buckets, deltas, health, sorting, normalizers, feature sums, `dragKind`
