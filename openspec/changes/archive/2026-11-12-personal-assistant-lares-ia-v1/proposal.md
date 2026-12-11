## Why

Lares L4 (see the root `docs/product/lares-personal-bots-redesign-2026q4.md`) narrows the app from seven nav scenes to four plus settings. The old rail mixed daily work (调度台, Bots, 任务, 资产) with secondary surfaces (市场, 统计) and a frozen showcase (舞台). The user had to scan seven icons to find where to start the day.

## What Changes

- **Scene names.**
  - 调度台 becomes 今天.
  - 任务 becomes 工作.
  - 资产 becomes 资料.
  - 系统 becomes 设置.
  - 市场 becomes 模板.
  - English labels follow the same changes.
  - Route paths, testids and storage keys do not change.
- **Rail.**
  - The desktop rail shows 今天, Bots, 工作 and 资料, with 设置 pinned to the bottom.
  - 模板 belongs to Bots and 统计 belongs to 设置. On those pages the parent rail item is current.
  - 舞台 is out of the rail and the mobile 更多 sheet. Its code and the `#/stage` route stay.
- **Ways in.**
  - The 模板 page title is the crumb 「Bots › 模板」 and the 统计 page title is 「设置 › 统计」. The parent is a link.
  - Bots 管理 and the new-Bot dialog link to 模板. The settings page links to 统计.
- **Alias routes.** `#/today`, `#/work`, `#/settings` and `#/templates` redirect to the existing pages. Every old deep link still resolves.
- **Today page.** The embedded office stage is collapsed by default. It opens if the user expanded it before (`swos.stage.split.open=1`). 「打开完整舞台」 stays visible while collapsed, so `/stage` is still reachable.
- **Accessibility.** The two horizontal-scroll stats tables become focusable named regions.

## Impact

- Client only: `app-shell` (scenes, rail, mobile tabs, palette labels), `ui-kit` i18n and the `buttonVariants` export, plus a few page headers and link texts.
- No wire, storage-key or route-path changes.
