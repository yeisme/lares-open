status: frozen
owner: agent/lares
updated: 2026-12-10
openspec: openspec/changes/mira-studio-v7

# ADR 0011：Mira Studio v7 悬浮胶囊壳层与能力诚实多 Agent 架构

## 背景与真源边界

在 `origin/develop@00c5507`（Wave M0 增量契约已冻结）基线上，[ADR 0010](./0010-web-vnext-directory-tree-and-beeswarm.md) 已完成 Web vNext 的目录树壳层收口、Clean-Slate 删减与混合蜂群底座，[ADR 0009](./0009-ia-5-plus-1-convergence.md) 锁定了 `5+1` 导航与 `/fleet` 双产品上下文。进入 Mira Studio v7 时，仍有四类结构性问题无法在既有决策内解决：

1. **工作区工具分散在多代壳层**：`apps/web/src/app-shell/` 同时承载 `TopHeader`、`DirectoryTreeSidebar`、`TwoSlotStage` 与命令面板，工作区级工具（终端、编排、配额、IDE、Git、富文本、媒体）没有唯一的权威入口，用户无法在一个固定位置找到"当前工作区能做什么"。
2. **终端心智失真**：`/fleet` 的 PTY 透传把 Agent 会话呈现为原始 scrollback，交互式 CLI 提示（权限、分支选择）需要用户在栅格里辨认并键入，步骤不可折叠、无法快速复盘。
3. **编排能力口径不诚实**：UI 对所有运行时一视同仁地展示"Swarm"入口，而真正具备原生群集能力的只有 `agy` 与 `kimi`；其余运行时被迫伪装成群集，或静默退化为单会话，用户无法据实选择编排方式。
4. **配额与文件访问两极化**：配额视图混入第三方网关与商业化解锁，掩盖了 7 个原生运行时各自的真实用量；同时 `.env*` 与 `~/.ssh/config` 对已鉴权的 Owner 本人一律封禁，迫使 Owner 离开工作台用外部编辑器处理自己的文件。

因此，本 ADR 确立 Mira Studio v7 的正式架构边界：

- **对 [ADR 0010](./0010-web-vnext-directory-tree-and-beeswarm.md) 作出正式局部修订**：桌面壳层由"单一 256px 目录树侧栏 + 双槽固定画布"演进为**悬浮胶囊壳层**（32px 空拖拽条 + 顶部钉住的 40px 左/右胶囊）；`DirectoryTreeSidebar` 的顶层 `nav-*` 轨道迁入左胶囊，其嵌套 `tree-*` 分支收敛为左胶囊的弹出目录，`TopHeader` 的状态与唤起控件迁入左右胶囊。**完整保留** ADR 0010 锁定的 Web 默认落点 `/ -> /bots`、`nav-*` 稳定标识与顺序、`TwoSlotStage` 的"主画布 + 至多 1 个上下文抽屉"语义、Clean-Slate 删减清单与 E2E 覆盖替代策略。
- **完整保留既有硬不变量与上游 ADR**：[ADR 0009](./0009-ia-5-plus-1-convergence.md)（`5+1` 槽位集合、`/inbox` 为槽位 #1、`desktop/capsule.go` 默认 `"/inbox"`、移动端 `4+1` 底栏、`fleet` 的 `rail: 'none'` 与 `ShellMode` 双产品上下文）、[ADR 0001](./0001-ia-single-source.md)、[ADR 0002](./0002-accent-color.md)（`#0A84FF` 唯一强调色）、[ADR 0005](./0005-agent-team-ux.md)（按 `role` 分组、未知只对账、TUI 仅作逃生口）、[ADR 0010](./0010-web-vnext-directory-tree-and-beeswarm.md) 决策三（混合蜂群协议与 `wake_mentions` 四重护栏）与 `AGENTS.md` #1–#8 硬约束。
- **契约真源**：Wave M0 已冻结的增量契约 `packages/contracts/src/mira-orchestration.ts`、`git-management.ts`、`ide-workbench.ts`、`richtext-and-media.ts` 为本 ADR 全部数据结构的唯一真源；本 ADR 只消费、不重定义。新增投影一律采用 `lares.<name>.v1` 版本化 schema 并保持纯增量、向后兼容。

## 决策

### 1. 悬浮胶囊壳层（Floating-Capsule App Shell）

1. **几何锁定**：
   - **32px 空拖拽条**（`data-testid="capsule-drag-bar"`）：横贯窗口顶部、高 `32px`，**不承载任何按钮、输入或文本**，仅作为窗口拖拽区域与两胶囊之间的留白；取代 ADR 0010 的 36px `TopHeader`（`hud-top-bar` 退场）。
   - **顶部钉住的 40px 左/右胶囊**：`capsule-left` 与 `capsule-right` 高度均为 `40px`，`top = 0` 钉在窗口顶缘，分别贴左、贴右；两胶囊在水平方向 MUST 不重叠，中间的拖拽条保持空白。
   - 主画布自 `y = 40` 起铺满剩余区域，继续由 `TwoSlotStage` 承载（主画布 + 至多 1 个上下文抽屉）。
2. **左胶囊 = `5+1` 主导航 + 模式切换**：左胶囊按 ADR 0009 顺序承载 `nav-inbox`、`nav-bots`、`nav-agents`、`nav-connectors`、`nav-assets`、`nav-system`（`nav-system` 为胶囊末位的分隔项），并承载 `shell-mode-switch`（`shell-mode-bots` / `shell-mode-herdr`）与 ADR 0010 的同步/对账状态点。原 `tree-*` 嵌套分支（活跃 Swarms、独立 Bots、automation/knowledge 子视图、Fleet 宿主叶节点）收敛为点击所在 `nav-*` 项后弹出的目录浮层，不再常驻占据宽度。
3. **右胶囊 = 8 个工作区工具的唯一真源**：右胶囊（`capsule-right`）是且仅是以下 8 个工作区工具的入口，每个工具恰好出现一次（**零重复标签页**：任何工具不得同时出现在左胶囊、拖拽条、页内标签条或抽屉中）：

   | # | `data-testid` | 工具 | 所属决策 |
   |---|---|---|---|
   | 1 | `tool-herdr` | Herdr 终端（Alma-Herdr 模式） | 决策 2 |
   | 2 | `tool-swarm` | 编排台（原生 Swarm / 子代理树 / `/btw`） | 决策 3 |
   | 3 | `tool-quota` | 7-Agent 原生配额 | 决策 4 |
   | 4 | `tool-machines` | 机器与唤醒（`RemoteMachineWakeRequest`） | 决策 3 |
   | 5 | `tool-ide` | 轻量 IDE | 决策 6 |
   | 6 | `tool-git` | 完整 Git + Worktree 生命周期 | 决策 6 |
   | 7 | `tool-studio` | 零 TipTap 双态富文本工作室 | 决策 6 |
   | 8 | `tool-media` | 6 类目媒体工作室 | 决策 6 |

   8 个工具与左胶囊的 `5+1` 目的地两两不相交：Bots 属于 `nav-bots`（Mira Bots 模式入口），不在右胶囊重复出现。
4. **响应式与移动端**：`>= 1100px` 同时显示左右胶囊；`< 1100px` 右胶囊收折为单个"工具"按钮并弹出工具表；390px 移动端保留 ADR 0009 的 `4+1` 底栏与目录抽屉，不渲染拖拽条。桌面宿主 `desktop/capsule.go` 默认路由 `"/inbox"` 与 `desktop/capsule_test.go` 契约不受影响。
5. **`data-testid` 卫生**：壳层仅新增 `capsule-drag-bar`、`capsule-left`、`capsule-right`、`shell-mode-*` 与 `tool-*` 五组标识；所有 `nav-*` 标识、顺序与 `aria-current` 语义保持不变，确保 `apps/web/tests/e2e/lares-ia.spec.ts` 既有顶层导航断言结构纯净。

### 2. Alma-Herdr 模式与 Mira Bots 模式

壳层维持 `ShellMode` 双产品上下文（ADR 0009），在 v7 中以用户语言命名为 **Mira Bots 模式**（原 `lares`）与 **Alma-Herdr 模式**（原 `herdr`），由左胶囊 `shell-mode-switch` 切换，切换动作只改变壳层上下文，不新建标签页：

1. **Mira Bots 模式**：默认上下文，承接 `5+1` 导航与 Bot/编队工作区，行为与 ADR 0010 保持一致。
2. **Alma-Herdr 模式（真实终端心智，非 scrollback）**：
   - **转录而非滚屏**：会话以结构化转录（`data-testid="herdr-transcript"`）呈现，每个 Agent 步骤对应一个可折叠的 `TranscriptStepDisclosure`（`herdr-step`，含 `label` / `detail` / `elapsed_ms`），默认折叠、点击展开，取代把 PTY 原始输出整屏倾倒给用户的呈现方式。
   - **一键 CLI 提示**：运行时出现的交互式提示（权限确认、分支选择等）映射为 `InteractiveCliPrompt`（`cli-prompt`），选项按顺序绑定数字键 `1` / `2` / `3`，`Escape` 等价于关闭/拒绝；提示卡片显示 `title`、`kind`、可选 `command` 与 `description`，`default_index` 对应默认高亮项。
   - **翻转真实终端（懒加载）**：仅在用户点击 `terminal-flip` 后，才按 ADR 0010 / `AGENTS.md` #2 的定向豁免懒加载 `@xterm/xterm` 并挂载 `apps/web/src/pages/fleet/TerminalView`（`fleet-terminal-view`），保留栅格回退；未翻转时页面 MUST 不加载终端模块。
   - 分诊状态沿用 `HerdrTriageState`（`needs_you` / `working` / `settled`），`needs_you` 时该会话在左胶囊状态点与 `/inbox` 的 `needsYou` 计数同源。
3. **模式切换不变量**：从 Alma-Herdr 切回 Mira Bots 时统一回到切换前的 Bots 目的地（无则回 `/inbox`）；两个模式共用同一条常驻控制面 SSE，不各自建立连接。

### 3. 能力诚实的多 Agent 编排

以 Wave M0 冻结的 `AGENT_RUNTIME_IDS = ['agy', 'kimi', 'claude_code', 'codex', 'gemini', 'pi', 'ollama']` 与 `SWARM_CAPABLE_RUNTIMES = ['agy', 'kimi']` 为唯一能力真源，UI 与服务端 MUST 按运行时如实呈现编排能力：

1. **原生 Swarm 严格独占**：`ExclusiveSwarmBoard`（`lares.exclusive_swarm.v1`）的 `runtime` 字段在 schema 层即限定为 `agy | kimi`；对其余 5 个运行时，`swarm-launch` 控件 MUST 处于禁用态并给出原因文案（"该运行时不具备原生群集能力"），服务端对非 Swarm 运行时的群集创建请求 MUST 拒绝（Fail-Closed），不得静默降级为伪群集。
2. **子代理树为通用默认**：所有运行时的默认编排方式为 `SubagentNode` 执行树，深度严格 `1 <= depth <= 2`（schema 层拒绝 `depth = 3`），每个节点携带 `role`、`runtime`、`model`、`workspace_mode`（`inherit | worktree | branch`）、`status`、`diff_stat` 与 `tokens_used`，在编排台以 `subagent-tree` 呈现。
3. **`/btw` 一次性旁路提问**：每个会话均可发起 `BtwEphemeralRequest`（`question <= 4000` 字符、`fast_model` 默认 `auto_fast`、`include_context_snapshot` 默认 `true`），返回 `BtwEphemeralResponse`（`lares.btw_ephemeral.v1`），其 `pollutes_main_context` 字段为字面量 `false`：`/btw` 的问答 MUST 不写入主会话上下文、不计入主会话的 `ContextXRay` 分段，且 schema 层拒绝任何 `pollutes_main_context: true` 的响应。
4. **机器与唤醒**：编排台的 `tool-machines` 以 `RemoteMachineWakeRequest`（`wol | cloud_vm | ssh_probe`，`auto_attach_herdr` 默认 `true`）承载多机节点唤醒与附着，继续遵守 `lares-node` 零监听端口与隧道默认仅限回环地址。
5. **与 ADR 0010 混合蜂群的关系**：`swarm_situational_brief` 只读态势脉搏与 `wake_mentions` 四重护栏（幂等键、设备锁 `423`、`max_auto_turns` 熔断、四级预算预检）保持不变；本决策只改变编排入口的如实呈现与默认方式，不改变协议护栏。

### 4. 纯 7-Agent 原生配额可见性

1. **唯一数据源**：配额面板（`quota-panel`）只消费 `NativeAgentQuotaSnapshot`（`lares.agent_quota.v1`），每个运行时一行（`quota-row-<runtime>`），恰好 7 行且与 `AGENT_RUNTIME_IDS` 一一对应；每行展示 `display_name`、`machine_ref`、`account_label`、`primary_window_label`、`primary_used_pct`（`0–100`）、可选 `resets_at`、`today_tokens` 与 `source`（`native_probe | session_counter | local_runtime`）。
2. **零第三方网关、零付费墙**：配额面板 MUST 不集成任何第三方聚合网关或转售额度，MUST 不渲染任何升级、解锁或购买控件；用量接近上限时只呈现真实百分比与重置时间，由用户自行到对应运行时的官方渠道处理。
3. **未知不归零**：探测失败的运行时行显示"未知"并标注 `source`，MUST 不把未知用量显示为 `0`（遵循 `AGENTS.md` #6）。

### 5. 修订 Owner 文件访问策略

对 **已鉴权的 Owner 本人会话**（`AGENTS.md` #4 允许范围的正式细化）：

1. **解锁**：工作区 `.env*` 与 `~/.ssh/config` 在轻量 IDE 中可读可写（`InlineFileWriteRequest` 携带 `expected_mtime_ms` 防覆盖）；`QuickOpenEntry.is_sensitive_config` 为 `true` 的条目在快速打开列表中带敏感标识。
2. **录屏遮罩**：读取上述文件时前端自动启用一键 **Screen-Share Mask**（`owner-file-mask`，默认开启），在屏幕共享/截图场景下遮蔽值内容；Owner 可显式关闭，关闭动作仅对本会话本地生效。
3. **外发 DLP**：外部公开分享与集成测试证据导出继续强制执行 DLP 脱敏，遮罩开关不影响导出结果。
4. **保持硬封禁**：内核与系统路径（`/etc/shadow`、`/proc`）及空字节注入对任何会话（含 Owner）一律拦截（`owner-file-blocked`），设备锁定态（`423 Locked`）下敏感文件读取 Fail-Closed。
5. **预览 Origin 隔离不变**：`AGENTS.md` #4 关于 Web 预览转发不得暴露 `pa_session` Cookie 或 `localStorage` 的条款完整保留。

### 6. 四根零重型壳工作台支柱

四根支柱均以 Wave M0 契约为数据真源，MUST 遵守 `AGENTS.md` #2（不引入 Monaco、CodeMirror、xterm、TipTap、Yjs、CopilotKit、TanStack、Redux、dnd-kit）：

| 支柱 | `data-testid` | 契约 | 关键边界 |
|---|---|---|---|
| **轻量 IDE** | `ide-workbench` | `QuickOpenEntry`、`WorkspaceSearchQuery`/`WorkspaceSearchHit`、`SymbolOutlineNode`、`DiagnosticItem`、`TestRunCase`、`InlineFileWriteRequest` | 只读审阅 + 有限内联写入（`expected_mtime_ms`）；代码以原生 `<pre>`/令牌化行渲染，一键拉起本地 VS Code / Cursor；工作区搜索 `max_results <= 500` |
| **完整 Git + Worktree 生命周期** | `git-workbench` | `GitChangesSnapshot`（`lares.git_changes.v1`）、`GitCommitGraphNode`、`GitBranchItem`、`GitStashEntry`、`GitMergeTreePreview`、`GitDangerousActionConfirm`、`GitWorktreeOverview` | 变更/暂存/冲突、提交图（SVG 泳道）、分支/上游 ahead-behind、stash、`merge-tree` 预检；危险动作（`force_push`、`reset_hard`、`force_discard_dirty_worktree`、`delete_unmerged_branch`）MUST 取得 `confirmed_by_owner: true`；Worktree 租约状态 `active / released / dirty_held / pruned / unmanaged` 全程可见 |
| **零 TipTap 双态富文本工作室** | `studio-workbench` | `RichDocument`（`lares.rich_document.v1`）、`RichDocumentBlock` | **双态**：`raw_markdown` 源码态与 `blocks`（heading / paragraph / callout / math / mermaid / code / table / checklist / details / image）渲染态一一对应、可双向切换；块级编辑用原生元素实现，不引入 TipTap / ProseMirror / Yjs；`toc` 与标题 `id` 稳定 |
| **6 类目媒体工作室** | `media-workbench` | `MediaCategory`、`MediaAnnotation`、`VideoCutSegment`、`AudioTranscriptCue` | 顶层导航固定 6 类目：`image`、`video`、`audio`、`pdf`、`table`、`svg`；契约枚举中的 `html` 与 `model3d` 保持可注册、可在工作区内打开，但不占顶层类目，归入"其他"溢出桶；标注（`rect / arrow / point`，百分比坐标）、视频剪切决策（`keep / review / cut`，`confidence 0–1`）与音频转录 cue 均以契约字段为准 |

## 考虑过的方案

- **采用：悬浮胶囊壳层（32px 空拖拽条 + 40px 左/右胶囊）。** 以固定、可预期的两处位置分别承载"去哪里"（左：`5+1` + 模式）与"做什么"（右：8 个工具），把 ADR 0010 的常驻 256px 侧栏宽度全部归还给主画布，同时保留 `nav-*` 契约与 `TwoSlotStage` 语义。
- **拒绝：在 ADR 0010 目录树侧栏内再加一节"工具"分组。** 工具与导航混排会让右胶囊与侧栏出现重复标签页，重现 ADR 0010 已清除的多轨互殴。
- **拒绝：把 8 个工具做成页内标签条或悬浮窗（`FloatHost` 式）。** 页内标签随路由消失，悬浮窗已在 ADR 0010 被实证为渲染抖动与维护成本来源。
- **采用：Alma-Herdr 模式以转录 + 折叠步骤 + 一键提示呈现，真实终端按翻转懒加载。** 让用户以"读复盘"而非"读滚屏"的方式跟进 Agent，同时保留栅格逃生口与 `AGENTS.md` #2 豁免边界。
- **拒绝：默认直接渲染 xterm 透传。** 违背"只在需要时加载终端"的既定豁免条件，且交互式提示在栅格中难以一键完成。
- **采用：原生 Swarm 严格独占 `agy` / `kimi`，子代理树为通用默认。** UI 能力口径与运行时真实能力一致，避免伪群集与静默降级。
- **拒绝：对所有运行时统一展示 Swarm 入口并在后台静默换成单会话。** 用户据错误的口径做编排决策，且失败难以归因。
- **采用：`/btw` 一次性旁路提问，`pollutes_main_context` 为字面量 `false`。** 以 schema 强制"零主上下文写入"，在不膨胀主会话的前提下提供快速旁路问答。
- **拒绝：把旁路问答作为普通消息插入主会话后再折叠。** 仍会占用上下文窗口并污染 `ContextXRay`。
- **采用：纯 7-Agent 原生配额，零第三方网关、零付费墙。** 配额是运行时的客观事实，不应被商业化解锁混淆。
- **拒绝：接入聚合网关或对接近上限的用量做升级引导。** 引入与配额事实无关的变现层，并可能把"未知"误显示为可用。
- **采用：Owner 本人会话解锁 `.env*` 与 `~/.ssh/config`，配录屏遮罩与外发 DLP，内核路径继续硬封禁。** Owner 对自己的工作区文件拥有最终处置权，风险由遮罩与 DLP 在"外发"环节收敛。
- **拒绝：继续对 Owner 一律封禁 `.env*`。** 迫使 Owner 离开工作台处理自己的文件，且并未提升实际安全性。
- **拒绝：解除 `/etc/shadow`、`/proc` 封禁。** 这些路径与工作区无关，属于内核系统面，保持硬封禁。

## 演进、兼容与回滚策略

1. **纯增量演进**：
   - 全部新增投影沿用 Wave M0 已冻结的版本化 schema（`lares.exclusive_swarm.v1`、`lares.btw_ephemeral.v1`、`lares.agent_quota.v1`、`lares.git_changes.v1`、`lares.rich_document.v1`），不修改既有字段语义；壳层只新增 `capsule-*`、`shell-mode-*`、`tool-*` 标识，`nav-*`、`tree-*` 标识保留。
   - 路由表不变：`/inbox`、`/bots`、`/teams`、`/agents`、`/connectors`、`/assets`、`/system`、`/stats`、`/fleet` 与 Wave 18 兼容重定向全部保留；工具目的地以 `/studio/:tool` 增量路由承载。
2. **回滚边界**：
   - 壳层为纯前端变更，不涉及数据库迁移；若胶囊壳层引发回归，可在单次提交内恢复 `DirectoryTreeSidebar` 常驻渲染并同步 `lares-ia.spec.ts`，`nav-*` 契约无需改动。
   - Owner 文件解锁以单一开关控制，关闭后回到 ADR 0010 时的一律封禁行为，无需回滚数据。
   - 媒体"6 类目 + 其他溢出桶"只是呈现层分组，契约枚举不变，调整分组不影响已注册资产。

## 影响与验收门禁

- **主要影响范围**：
  - 文档与规范：`docs/adr/0011-mira-studio-v7-floating-capsule-and-capability-honest-agents.md`、`docs/README.md`、`openspec/changes/mira-studio-v7/`；
  - Web 前端与验证：`apps/web/src/app-shell/`、`apps/web/src/pages/fleet/`、`apps/web/tests/e2e/lares-ia.spec.ts`；
  - 共享包与服务端（后续实施波次）：`packages/api-client/`、`packages/api-mocks/`、`server/src/{teams,runtime,http}/`。
- **必须通过的门禁（严禁运行 `go test -race`）**：
  - 文档索引与头校验：`node scripts/check-docs.mjs`；
  - 规格校验：`openspec validate --all --strict --no-interactive`；
  - 类型、样式与 UI 债：`bun run typecheck`、`node scripts/check-ui-selectors.mjs`、`node apps/web/scripts/check-primary-actions.mjs`、`bun run --cwd apps/web check:ui-debt`；
  - E2E：`apps/web/tests/e2e/lares-ia.spec.ts` 的 ADR 0011 用例（胶囊几何、模式切换、能力诚实编排、7-Agent 配额、四支柱、Owner 文件访问）全绿；
  - 全量验证与集成证据：合并前须通过 `bun run verify` 并在 `temp/integration-test-runs/<run-id>/summary.json` 产出 `status: "passed"`。
