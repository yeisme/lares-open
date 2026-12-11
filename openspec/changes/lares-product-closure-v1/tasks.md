# 任务：Lares Product Closure, Fixed Notice Bar & Runtime Activation v1

每期独立可验证、保持零文件冲突并行推进；不使用 `-race`。

## P0 规格与体验契约冻结

- [x] P0 `T-lares-closure-spec`：冻结 OpenSpec `lares-product-closure-v1` 与设计文档 `docs/design/product-closure-ux.md`。验收：`openspec validate lares-product-closure-v1 --strict --no-interactive`；`node scripts/check-docs.mjs`。

## P1 全局固定通知栏与分级主动联动

- [x] P1 `T-lares-fixed-notice-bar`：实现 `apps/web/src/app-shell/FixedNoticeBar.tsx` 挂载到 `AppShell.tsx`，收敛 `ThreadComposer.tsx` 瞬时报错到全局通知栏，接入待拍板/在跑 Agent/Steward 告警与 `quietHours` 分级提醒，并在桌面宿主态同步更新 MyGo 胶囊审批徽章。验收：`bun run --cwd apps/web test:unit tests/unit/fixed-notice-bar.test.tsx`；`node scripts/check-ui-selectors.mjs`。

## P2 运行时全自动发现即启用与输入栏直接切换

- [x] P2 `T-lares-runtime-activation`：升级 `server/src/runtime/` 探测逻辑使本机已安装的外部 CLI（Codex / Claude Code / Gemini CLI / OpenCode）与存活 Ollama 自动标为 `ready`；升级 `pickers.tsx`、`toolbar-model.ts`、`BotChat.tsx` 支持直接切换当前 Bot 运行时与模型档位（无基因自动补齐默认安全基因，不打断在跑 Run、下一轮生效），补全中文状态并隐藏未启用的模拟运行时；在 `/system` 新增 `RuntimeActivationPanel.tsx`。验收：`bun test server/tests/runtime-auto-activation.test.ts`；`bun run --cwd apps/web test:unit tests/unit/composer-runtime-picker.test.tsx`。

## P3 真实每日简报与全页面闭环打磨

- [x] P3 `T-lares-live-brief-ux`：修复动态时段问候，将每日简报正式对接待拍板/例行排班/五大资产摘要/活跃 Herdr 线程；补齐录用后自动刷新 Bots + 一键对话、批准总管计划后刷新例行排班，并完成 Dispatch / Bots / Teams / Work / Assets / Fleet / System 逐页空态与交互打磨。验收：`bun run --cwd apps/web test:unit tests/unit/dispatch-brief-and-runtimes.test.tsx`；`bun run typecheck && bun run lint && bun run build:web && bun run build:desktop`。
