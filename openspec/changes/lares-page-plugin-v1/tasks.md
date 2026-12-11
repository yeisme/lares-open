# 任务：Lares Page Plugin v1

本 change 只冻结规格与设计，生产实现按下列分组执行。所有字段、错误码、路由和限制以 `docs/design/page-plugin.md` 与 `docs/architecture/page-plugin.md` 为准。每项的勾选只表示对应代码/测试或文档证据已经存在。验收命令保留真实仓内路径；原计划中不存在的专用测试文件不冒充已实现。

## P0 后端

- [x] 0.1 建立 page slot registry 与 GET /v1/page-slots，返回 schema、revision 和 enabled slots。验收：`bun test server/tests/page-slots.test.ts -t 'projects enabled pages'`；证据：`server/src/plugins/routes.ts:listPageSlots`、`server/src/extensions/routes.ts`、提交 `34de1f7`，测试提交 `2c3cc2e`。
- [x] 0.2 实现 page_id / slot_ref 唯一性、icon/layout/block/permission 白名单校验。验收：`bun test server/tests/page-slots.test.ts -t 'rejects duplicate|rejects icon'`；证据：`server/src/plugins/index.ts:validatePageSlot`、`server/tests/page-slots.test.ts`、提交 `34de1f7`/`2c3cc2e`。
- [x] 0.3 实现单插件 8 页、全局 32 页配额，并返回 page_slot_quota_exceeded。验收：`bun test server/tests/page-slots.test.ts -t 'rejects per-plugin and global quotas'`；证据：`PluginHost.validateManifest` 与 `listPageSlots`、提交 `34de1f7`/`2c3cc2e`。
- [x] 0.4 实现 sandbox entry_html 256 KB、script src、外链和 state fail-closed 校验。验收：`bun test server/tests/page-slots.test.ts -t 'rejects icon, sandbox HTML'`；证据：`validatePageSlot`、`server/tests/page-slots.test.ts`、提交 `34de1f7`/`2c3cc2e`。
- [x] 0.5 按 manifest permissions 过滤数据，未授权字段不注入。验收：`test -f server/tests/page-plugin-permissions.test.ts && bun test server/tests/page-plugin-permissions.test.ts`；证据：`server/src/plugins/index.ts:46-99` 的 `filterPageSlotData`，`server/tests/page-plugin-permissions.test.ts:33-54`，提交 `09449f9`。详见 `docs/quality-spec-audit.md`。

## P1 注册表

- [x] 1.1 PageSlotRegistry 解析 `/p/:pluginId/:pageId?` 并区分不存在与已停用页面。验收：`bun run --cwd apps/web test:unit -- page-slots.test.tsx -t '深链'`；证据：`apps/web/src/app-shell/page-slots.ts`、`apps/web/src/pages/plugin-pages/PageHost.tsx`、`apps/web/tests/unit/page-slots.test.tsx`、提交 `53b3a93`/`f8a5a1a`。
- [x] 1.2 将 nav_group=work 的 enabled 页面合入工作组，超过 8 项折叠到更多插件页。验收：`bun run --cwd apps/web test:unit -- page-slots.test.tsx -t '侧栏'`；证据：`apps/web/src/app-shell/PluginNav.tsx`、`scenes.ts`、测试同上、提交 `53b3a93`。
- [x] 1.3a （原 1.3 已实现部分）`/system` 页面插件管理面板列出、启停、隐藏/恢复与卸载二次确认。证据：`apps/web/src/pages/system/PagePluginsPanel.tsx:120-241`、`apps/web/tests/e2e/page-plugin-management.spec.ts:31-48`，提交 `036ca4f`。
- [x] 1.3b （原 1.3 剩余）控制面卸载。验收：`bun test server/tests/page-plugin-management.test.ts -t 'DELETE|uninstall'`；e2e：`bunx playwright test apps/web/tests/e2e/page-plugin-management.spec.ts -g '卸载成功|卸载失败'`（待机器空闲验证）。证据：`server/src/extensions/routes.ts` DELETE 分支；`server/tests/page-plugin-management.test.ts` 的 `DELETE uninstalls a plugin and removes its page-slots projection`、`DELETE returns 404 for a missing plugin`、`DELETE is owner-scoped and cannot remove another owner plugin`；`apps/web/src/pages/system/PagePluginsPanel.tsx` 真调用 DELETE、成功移除行、失败保留并显示错误；`apps/web/tests/e2e/page-plugin-management.spec.ts` 的 `卸载成功后确认调用 DELETE 且行消失`、`卸载失败保留行并显示错误`；实现提交 `8f0f49cf35da878632d9eee82dbefd8562394fee`。
- [x] 1.4 page-slots 超时或 404 时只保留内置页且不弹错误。验收：`bun run --cwd apps/web test:unit -- page-slots.test.tsx -t '失败降级'`；证据：`PageSlotRegistry.fetch`、`apps/web/tests/unit/page-slots.test.tsx`、提交 `53b3a93`/`f8a5a1a`。

## P2 渲染器

- [x] 2.1 渲染 table、board、timeline、metrics、form、doc 六类 declarative block。验收：`bun run --cwd apps/web test:unit -- page-slots.test.tsx -t '六种 block'`；证据：`apps/web/src/pages/plugin-pages/blocks/` 与测试、提交 `f8a5a1a`。
- [x] 2.2 未知 block 显示“该块未接入 · 请升级客户端”并记录控制台。验收：`bun run --cwd apps/web test:unit -- page-slots.test.tsx -t '未知 block'`；证据：`PageBlock`/`NotSupported` 与测试、提交 `f8a5a1a`。
- [x] 2.3 sandbox iframe 属性恰为 `sandbox=allow-scripts`，禁止 allow-same-origin。验收：`bun run --cwd apps/web test:unit -- page-slots.test.tsx -t '沙箱页'`；证据：`apps/web/src/pages/office/PluginSandboxFrame.tsx`、测试断言、提交 `f8a5a1a`。
- [x] 2.4 验证 data-feed 与 intent 的 postMessage 方向和权限过滤。验收：`test -f apps/web/tests/e2e/page-plugin-sandbox.spec.ts && bunx playwright test apps/web/tests/e2e/page-plugin-sandbox.spec.ts -g message`；证据：`apps/web/tests/e2e/page-plugin-sandbox.spec.ts:21-63`、`apps/web/src/pages/office/PluginSandboxFrame.tsx:43-62`，提交 `0e027d0`。详见 `docs/quality-spec-audit.md`。

## P3 装置样板

- [x] 3.1 提供 lares-example-apparatus-lab 示例 sandbox 插件，使用 page slot 契约注册。验收：`test -f fixtures/plugins/lares-example-apparatus-lab/manifest.json && test -f fixtures/plugins/lares-example-apparatus-lab/page.html && grep -q 'page_slots' fixtures/plugins/lares-example-apparatus-lab/manifest.json`；证据：fixture manifest/page、提交 `d096118`。
- [x] 3.2 将装置视觉放入 iframe，验证工作组导航、390 宽无溢出和 axe 属性断言。验收：`test -f apps/web/tests/e2e/page-plugin-apparatus.spec.ts && bunx playwright test apps/web/tests/e2e/page-plugin-apparatus.spec.ts`；证据：`apps/web/tests/e2e/page-plugin-apparatus.spec.ts:27-59`、`fixtures/plugins/lares-example-apparatus-lab/page.html`，提交 `0e027d0`。详见 `docs/quality-spec-audit.md`。
- [x] 3.3 确认 Workbench 仍为工作组首位内置页，示例插件不替换内置路由。验收：`grep -q '工坊' docs/design/page-plugin.md && grep -q 'workbenchPluginNavItem' apps/web/src/app-shell/scenes.ts`；证据：`scenes.ts`、`docs/design/page-plugin.md`、提交 `6add8d1`/`3ca6e05`。

## 规格门禁

- [x] 4.1 单 change 严格校验。验收：`~/.bun/bin/openspec validate lares-page-plugin-v1 --strict --no-interactive`；证据：输出 `Change 'lares-page-plugin-v1' is valid`。
- [x] 4.2 全量严格校验。验收：`~/.bun/bin/openspec validate --all --strict --no-interactive`；2026-11-21 实际输出末行：`Totals: 124 passed, 0 failed (124 items)`。详见 `docs/quality-spec-audit.md`。
