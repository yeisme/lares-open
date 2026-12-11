## Why

The Bot page's right-hand pane is called 「检查器」, a developer word that says nothing about what is there. Key help already calls it 「右侧面板」, and an inner tab is called 「工作区」, so the names clash. The statistics page counts runs but not tokens or speed; the user asked for token and speed statistics in the style of the Aigora console's Magpie design, plus more feature statistics. Dragging anything inside the asset library pops up 「松开即可上传」, because the overlay fires on any drag that carries `Files`, including the browser's native image drags and the library's own artifact drags, and it can get stuck. Scrollbars use the browser default: thick, grey-on-grey in the dark theme, and they shift content when they appear.

## What Changes

- Naming: the right-hand pane on the Bot page becomes 「Agent 工作区」 everywhere it is shown (pane title, collapse button, tab list label, header toggle, key help, the create-Bot hint). The inner 「工作区」 tab becomes 「运行环境」. Code identifiers, test ids and the stored preference key stay the same.
- Internal drags: a shared `dragKind` helper tells apart artifact drags, in-app drags, drags that started inside the page, and files dragged in from the system. The library shows the upload overlay only for files from outside, clears it on leave, drop and dragend, and never on artifact or in-page drags. Thumbnails are not draggable on their own; library cards (grid and list) are deliberate artifact drags into the Agent composer.
- Scrollbars: neutral scrollbar tokens for both themes; thin bars everywhere, a transparent track, and a thumb that darkens on hover. New utilities `scrollbar-none` (replacing inline styles) and `scroll-stable` (reserved gutter on panes, panels and the shell content so nothing jumps). Forced-colours mode keeps system colours.
- 速度与 Token: a new 统计 tab (`?tab=perf`) between 用量与花费 and 路由, enabled only when `usage_ledger` is declared.
  - An editorial band: the period's token total as one large number, split into 输入 / 输出 / 缓存读 / 缓存写 / 推理 / 缓存命中, with a provenance line (source, freshness, coverage n/N).
  - KPI tiles for 首字 p50, 耗时 p95, 输出速度, 排队 p50, 出错率 and 日均（或每小时）请求, each compared with the previous period of equal length; where higher is worse the tone is inverted.
  - A p50/p95 line chart with a 首字 / 总耗时 toggle, partial and missing buckets, keyboard reading and a table fallback; a first-token histogram; daily token stacked bars.
  - A breakdown by model / provider / Bot / runtime with counts, sortable columns with `aria-sort`, a health shape per row, a right-click menu, and click-through to 用量与花费.
- More feature statistics in the 概览 history: 工具调用 and 等你批准中位 KPIs, a 最常用工具 top-8 list, a Skills / MCP usage table, and two new breakdown columns.
- Unknown is never 0: every speed or feature figure carries its coverage and shows 「—」 when nothing is known.

## Impact

- Changes only `apps/web`, `packages/ui-kit` (charts, thumbnails), `packages/contracts` (optional fields on `UsageEntry`, `StatsDay`, `StatsBreakdownRow`, and `StatsRollup.tools`), and the original BFF client mocks. The new backend fields are described in `docs/integration/tooling-stats-backend-handoff.md` (INTEGRATION_PENDING).
- All new contract fields are optional; old payloads parse unchanged. Invalid values (negative, NaN, first token later than total) are dropped, not clamped.
- No new localStorage keys, no new page-level CSS selectors, no hex colours.
