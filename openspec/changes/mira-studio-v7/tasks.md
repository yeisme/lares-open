# 任务：Mira Studio v7

> **实施铁律**：每个子 PR 均须设置 `LARES_WRITE_SCOPE` 并通过 `scripts/check-staged.mjs`；UI 改造必须通过 `node scripts/check-ui-selectors.mjs` 与 `node apps/web/scripts/check-primary-actions.mjs`；不得引入 `AGENTS.md` #2 禁止的重型壳；所有 Go 校验使用 `CGO_ENABLED=0`（**严禁 `-race`**）。全仓集成验证通过 `bun run verify` 落盘脱敏证据 `temp/integration-test-runs/<run-id>/summary.json`（`"status": "passed"`）。标的尚不存在于 `origin/develop@00c5507` 的新增文件标注 `[NEW]`。

---

## M1：文档与验收合同（本变更，`feat/mira-v7-docs`）

- `LARES_WRITE_SCOPE`: `docs/adr/,openspec/changes/mira-studio-v7/,apps/web/tests/e2e/lares-ia.spec.ts`

- [x] `M1.1` 冻结 ADR 0011（悬浮胶囊壳层、Alma-Herdr 模式、能力诚实编排、纯 7-Agent 配额、Owner 文件访问修订、四支柱）。
- [x] `M1.2` 发布 OpenSpec 变更 `mira-studio-v7`：`proposal.md`、`design.md`、`tasks.md` 与四份 delta 规格。
- [x] `M1.3` 在 `apps/web/tests/e2e/lares-ia.spec.ts` 增加 ADR 0011 用例 V1–V7（胶囊几何、模式切换、能力诚实编排、7-Agent 配额、四支柱、Owner 文件访问），并重锚 I1 的壳层几何断言。
- [ ] `M1.4` 文档索引：在 `docs/README.md` 的 ADR 列表追加 ADR 0011 条目（该文件不在本泳道写域内，由集成方在合流 PR 中补齐），验收 `node scripts/check-docs.mjs` 输出 `docs index ok`。

---

## M2：悬浮胶囊壳层（Lane Web · 壳层）

- `LARES_WRITE_SCOPE`: `apps/web/src/app-shell,apps/web/tests/e2e/lares-ia.spec.ts,apps/web/tests/unit`

- [ ] `M2.1` 新增 `apps/web/src/app-shell/CapsuleShell.tsx [NEW]`：渲染 `capsule-drag-bar`（32px，无交互元素）、`capsule-left` 与 `capsule-right`（40px，`top = 0`，水平不重叠），主画布自 `y = 40` 起复用 `TwoSlotStage`。
- [ ] `M2.2` 左胶囊按 ADR 0009 顺序迁移 `nav-inbox`、`nav-bots`、`nav-agents`、`nav-connectors`、`nav-assets`、`nav-system`，新增 `shell-mode-switch`（`shell-mode-bots` / `shell-mode-herdr`）与同步/对账状态点；`tree-*` 分支改为点击 `nav-*` 后弹出的目录浮层。
- [ ] `M2.3` 右胶囊渲染且仅渲染 `tool-herdr`、`tool-swarm`、`tool-quota`、`tool-machines`、`tool-ide`、`tool-git`、`tool-studio`、`tool-media`，每个工具恰好出现一次；工具目的地走增量路由 `/studio/:tool`。
- [ ] `M2.4` 响应式：`>= 1100px` 双胶囊；`< 1100px` 右胶囊收折为"工具"按钮；390px 保留 `4+1` 底栏与目录抽屉，不渲染拖拽条。
- [ ] `M2.5` 退场 `TopHeader`（`hud-top-bar`）与常驻 `DirectoryTreeSidebar`；把面包屑、`⌘J`、主题/设备锁迁入左右胶囊；保持 `lares-ia` 既有 I2–I5 路由、重定向与 Axe 用例绿色。验收：`bun run typecheck`、`node scripts/check-ui-selectors.mjs`、`apps/web/tests/e2e/lares-ia.spec.ts` V1 全绿。

---

## M3：Alma-Herdr 模式（Lane Web · Fleet）

- `LARES_WRITE_SCOPE`: `apps/web/src/pages/fleet,apps/web/src/app-shell,packages/api-client,packages/api-mocks,apps/web/tests/e2e/lares-ia.spec.ts`

- [ ] `M3.1` 新增 `apps/web/src/pages/fleet/HerdrTranscript.tsx [NEW]`：以 `TranscriptStepDisclosure` 渲染 `herdr-step`（默认折叠，点击展开）。
- [ ] `M3.2` 新增 `apps/web/src/pages/fleet/CliPromptCard.tsx [NEW]`：`InteractiveCliPrompt` 映射 `cli-prompt-option-1|2|3` 与 `Escape`，以 `prompt_id` 幂等回传回答。
- [ ] `M3.3` `terminal-flip` 点击后才动态 `import()` `@xterm/xterm` 与 `pages/fleet/TerminalView`（`fleet-terminal-view`），保留栅格回退；未翻转时网络日志不含终端分块。
- [ ] `M3.4` 模式切换：`shell-mode-herdr` 进入 `/fleet`，切回 `shell-mode-bots` 回到切换前目的地（无则 `/inbox`）；两模式共用同一条 SSE。
- [ ] `M3.5` `@pa/api-mocks` 为 `agent_team_ops` 场景补齐转录步骤与一条挂起提示。验收：`lares-ia.spec.ts` V2 全绿；`bun run --cwd apps/web check:ui-debt` 不高于基线。

---

## M4：能力诚实编排（Lane Server · Teams）

- `LARES_WRITE_SCOPE`: `server/src/teams,server/src/http,packages/api-client,packages/api-mocks,apps/web/src/pages/agents,apps/web/tests/e2e/lares-ia.spec.ts`

- [ ] `M4.1` 新增 `server/src/teams/capability-registry.ts [NEW]`：以 `supportsNativeSwarm(runtime)` 为唯一判定，非 `agy | kimi` 的群集创建请求 Fail-Closed 拒绝。
- [ ] `M4.2` 新增 `server/src/teams/btw-ephemeral.ts [NEW]`：`POST /v1/sessions/:ref/btw` 返回 `BtwEphemeralResponse`，保证 `pollutes_main_context: false`，不写入主会话消息与 `ContextXRay`。
- [ ] `M4.3` 新增 `apps/web/src/pages/agents/OrchestrationPanel.tsx [NEW]`：`orchestration-mode` 在 `swarm-native` 与 `subagent-tree` 间切换；非 Swarm 运行时 `swarm-launch` 禁用并显示原因；`subagent-tree` 深度 `<= 2`。
- [ ] `M4.4` 新增 `apps/web/src/pages/agents/BtwComposer.tsx [NEW]`：`btw-composer` 提交后在 `btw-answer` 展示，主转录消息计数不变。
- [ ] `M4.5` `tool-machines`：以 `RemoteMachineWakeRequest`（`wol | cloud_vm | ssh_probe`，`auto_attach_herdr`）承载唤醒，遵守零监听端口与回环隧道。验收：`lares-ia.spec.ts` V3 全绿；`bun test server/tests` 通过。

---

## M5：纯 7-Agent 配额面板（Lane Web · Agents）

- `LARES_WRITE_SCOPE`: `apps/web/src/pages/agents,packages/api-client,packages/api-mocks,apps/web/tests/e2e/lares-ia.spec.ts`

- [ ] `M5.1` 新增 `apps/web/src/pages/agents/QuotaPanel.tsx [NEW]`：只消费 `NativeAgentQuotaSnapshot`，渲染恰好 7 行 `quota-row-<runtime>`，与 `AGENT_RUNTIME_IDS` 一一对应。
- [ ] `M5.2` 未知不归零：`source` 为探测失败时显示"未知"并标注来源，不渲染 `0`。
- [ ] `M5.3` 零付费墙：面板与 `@pa/api-client` 不得引入任何第三方配额网关或升级/购买控件；以静态扫描断言源码零引用。验收：`lares-ia.spec.ts` V4 全绿。

---

## M6：轻量 IDE 与 Git + Worktree（Lane Web · Workbench）

- `LARES_WRITE_SCOPE`: `apps/web/src/pages/studio,packages/api-client,packages/api-mocks,server/src/http,apps/web/tests/e2e/lares-ia.spec.ts`

- [ ] `M6.1` 新增 `apps/web/src/pages/studio/IdeWorkbench.tsx [NEW]`：`QuickOpenEntry`（`is_sensitive_config` 标识）、`WorkspaceSearchQuery`（`max_results <= 500`）、`SymbolOutlineNode`、`DiagnosticItem`、`TestRunCase`、`InlineFileWriteRequest`（`expected_mtime_ms`）；代码以原生元素渲染，一键拉起本地 VS Code / Cursor。
- [ ] `M6.2` 新增 `apps/web/src/pages/studio/GitWorkbench.tsx [NEW]`：`GitChangesSnapshot`、`GitCommitGraphNode`（SVG 泳道）、`GitBranchItem`、`GitStashEntry`、`GitMergeTreePreview`、`GitWorktreeOverview`（`lease_status` 全程可见）。
- [ ] `M6.3` 危险动作（`force_push`、`reset_hard`、`force_discard_dirty_worktree`、`delete_unmerged_branch`）必须取得 `GitDangerousActionConfirm`（`confirmed_by_owner: true`），否则服务端拒绝。
- [ ] `M6.4` Owner 文件访问：会话为 Owner 时放行 `.env*` 与 `~/.ssh/config`，自动启用 `owner-file-mask`（默认开启，可对本会话关闭）；`/etc/shadow`、`/proc` 与空字节注入返回 `owner-file-blocked`；设备锁定态 `423 Locked`；导出与公开分享继续 DLP 脱敏。验收：`lares-ia.spec.ts` V5、V7 全绿。

---

## M7：零 TipTap 富文本工作室与 6 类目媒体工作室（Lane Web · Studio）

- `LARES_WRITE_SCOPE`: `apps/web/src/pages/studio,packages/api-client,packages/api-mocks,apps/web/tests/e2e/lares-ia.spec.ts`

- [ ] `M7.1` 新增 `apps/web/src/pages/studio/RichTextStudio.tsx [NEW]`：`RichDocument` 的 `raw_markdown` 源码态与 `blocks` 渲染态双向同步，10 种块类型均以原生元素实现，`toc` 与标题 `id` 稳定。
- [ ] `M7.2` 新增 `apps/web/src/pages/studio/MediaStudio.tsx [NEW]`：顶层 `media-category-image|video|audio|pdf|table|svg` 六类目，`html` 与 `model3d` 归入"其他"溢出桶；`MediaAnnotation`、`VideoCutSegment`、`AudioTranscriptCue` 按契约字段呈现。
- [ ] `M7.3` 静态门禁：`apps/web/package.json` 不得新增 `@tiptap/*`、`prosemirror-*`、`yjs`、`@monaco-editor/*`、`@codemirror/*`、`dnd-kit`；`node scripts/check-bundle-budget.mjs` 通过。验收：`lares-ia.spec.ts` V6 全绿。

---

## M8：集成与归档

- [ ] `M8.1` 全量门禁：`bun run typecheck`、`bun run lint`、`bun run test`、`openspec validate --all --strict --no-interactive`、`node scripts/check-docs.mjs`。
- [ ] `M8.2` `bun run verify` 在 `temp/integration-test-runs/<run-id>/summary.json` 产出 `"status": "passed"`，PR 描述附该路径。
- [ ] `M8.3` 归档时同步 canonical 规格：更新 `openspec/specs/web-vnext-directory-tree-shell/spec.md` 的 256px 目录树条款为悬浮胶囊壳层，并把四份 delta 合入对应 canonical 规格。
