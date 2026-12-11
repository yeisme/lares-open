## Why

After v9 the workbench moved smoothly, but it still looked unfinished in places:
- The connection state and recovery notice took a full-width banner above the page, which pushed content down.
- The five pages each had their own header layout. Titles jumped between pages.
- Raw identifiers and English leaked into the UI: kill-switch names, capability ids, trust tiers and English status labels.
- Some first screens were mostly blank: the empty asset preview, and the goals tab's right column.
- In Bots, avatars could carry two marks at once. The 步骤显示 bar covered the first message. The Agent 工作区 tabs wrapped.
- On a 390 px phone, the filter chips wrapped onto two rows. The search box pushed the first conversation down. The bottom navigation had no clear active mark.
- Font sizes were picked ad hoc. In dark mode, the saturated green and red in the stats bars were glaring.

The user asked for this round as P0–P6.

## What Changes

- **P0 status in the top bar.**
  - The connection state is a chip in the top bar. Recovery turns that chip into 「恢复同步中 · 重同步」, with the reason in a popover.
  - A thin strip above the page appears only when the control plane is unreachable, and it can be closed.
  - Runtime and connector status are text chips, such as 「运行时 2/4」.
- **P1 one page header.**
  - `PageBar` gains `summary` and `stats`, and the head block has a fixed 48 px height. `HeaderStat` shows a large thin number over a label.
  - 调度台, 任务板, 统计, 资产库 and 系统 share `PAGE_PAD` and a 1480 px centred column.
- **P2 vocabulary.** `ui-kit/vocab.ts` is the single map from machine ids to Chinese. It covers statuses, kill switches, capabilities, trust tiers, device platforms, connection states, recovery reasons and the goal-completion note. The English or raw id moves into `title`.
- **P3 fill and skeletons.**
  - The empty asset preview lists the three most recent assets and an upload hint.
  - The goals tab gains 「本周节奏」, a 7-day checkpoint timeline plus the next items due.
  - Loading states use a shared `Skeleton`.
- **P4 Bots details.**
  - An avatar carries one mark only, in priority order: 需要你 first, then 受阻 or 工作中.
  - The 步骤显示 bar sits in the transcript flow and sticks on scroll.
  - Agent 工作区 shows 4 common tabs plus 「更多」 on one row. Digits 1–8 follow the same order.
- **P5 mobile.**
  - Below 820 px the filters and kinds share one horizontally scrolling chip row, and the active chip scrolls into view.
  - Search sits above the list and stays scrolled out of view until the user pulls down or taps 搜索.
  - The bottom navigation marks the active scene with a neutral underline and shows the attention dot.
- **P6 type and numbers.**
  - Type scale: 12 xs, 13 `meta`, 14 sm, 16 base, 20 xl and 28 `display`. Sizes of 10 and 11 px are only for badges, keycaps and counts.
  - Header numbers are tabular and light.
  - In dark mode, chart fills use softened `chart-good` / `chart-bad` tokens.

The browser reserves ⌘/Ctrl+digit for switching browser tabs, so the tab shortcuts stay as bare digits. They are ignored in inputs and dialogs.

## Impact

- `apps/web`:
  - `app-shell/`: `ConnectionChip` (new), `AppShell`, `TopBarExtras`, `keymap`
  - `pages/` for the five pages plus Bots: `InspectorTabStrip` (new), `BotChat`, `BotsPage`, `SessionSidebar`
  - `quests/WeekRhythm` (new)
  - `styles/tailwind.css`
- `packages/ui-kit`:
  - `vocab.ts` (new)
  - `workspace.tsx`: `PageBar`, `HeaderStat`, `Skeleton`, `PAGE_PAD`
  - `primitives.tsx`, `bots.tsx`, `visuals.tsx`, `charts.tsx`
- Tests:
  - e2e `polish-v10.spec.ts`, plus the helper `inspector-tab.ts`
  - Existing specs now open overflow tabs through 「更多」.
- No contract, server or persistence changes.
