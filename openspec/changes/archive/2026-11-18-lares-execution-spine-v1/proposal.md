# Lares 执行脊柱 v1（Execution Spine）

## Why

`docs/product/lares-personal-bots-redesign-2026q4.md` 第二节列出的缺口里，本 change 只处理和「执行」有关的四条：

| redesign 缺口 | 现状 | 本 change 的回应 |
| --- | --- | --- |
| **第一缺口**：没有一个真 Bot 每天替我干真活 | Bot 回复默认是桩；即使开了 `PA_NATIVE_LIVE_LLM=1`，Run 过程只剩零散的 `herdr.*`、`run.*` 事件和最后一句回复，我无法确认它「真的干了什么」 | **Event Spine**：每个 Run 有一条统一、去重、只含元数据的事件流 |
| L2 验收「花费不超预算；零未经批准的外部写入」 | 预算预留只在 social 路径（`social-budget`）和队列 `budget_reserved` 里；Codex/Claude/Hermes 用自己的配置文件里的 key，花费和调用对控制面不可见 | **凭证网关**：执行器只拿短期 token，真实 key 不出控制面，每次调用都计量并回写 |
| L5「重活交给 Codex/Claude Code 在 worktree 里做；结果回到工作和资料」 | 有 `AgentTeam`/`TeamPlaybook`/`TeamHandoffPacket`/`WorktreeLease`/`Checkpoint`，但没有「交给执行器的那份说明」的规范，也没有「交付算不算数」的门禁 | **brief.v1 即契约**：一个 brief 一个 Run 一个租约，`completed` 必须附 `ExecutionReceipt` |
| 资产里的执行器（pa-native/Codex/Hermes/Claude）各说各话 | `RuntimeDriver` 只有 `probe/commands/sendTurn/runCommand/onApprovalDecided`，事件映射、取消语义、安装来源没有合同 | **执行器适配层最小公共契约** + 供应链硬门禁 |
| 「未知不当 0」 | `UsageCostState='unknown'` 已有，但只覆盖 usage 表，不覆盖执行器侧 | **克制的本地用量看板**：每 Bot 每日，unknown 单列，可导出，零外传 |

这五项机制取自 2026-11 对相邻产品 CrommaCode 0.3.3 的逆向（`temp/crommacode-brief/CROMMACODE-RE-NOTES.md`）。**只借机制，不借形态**。

## What Changes

1. **Event Spine**：定义 `assistant.run_event.v1`，作为 `Observation` 的执行类子类型。三层来源（执行器原生 > CLI hook 旁路 > transcript 回填），给出冲突优先级、去重键和回填窗口。正文和 diff 不落事件表，只留 blob 引用。
2. **模型凭证网关**：把已有的 `CredentialRefProxy`（地址 pinning、重定向逐跳校验）扩成 loopback 模型网关。签发 `lares.gateway_token.v1`，按 Bot 做预算 reserve/settle/release，usage 回写 `UsageEntry` 和 Event Spine，并给出 7 个拒绝码。
3. **brief.v1 契约**：`assistant.brief.v1` 有 6 个必填段，给出 brief → Run → `WorktreeLease` 映射、状态机、`ExecutionReceipt` 验收门禁、合并三步门禁，以及「三轮红灯转人工」。
4. **执行器适配层**：在 `RuntimeDriver` 上补 `capabilities` 探测、事件映射表、审批回传、取消语义，附接入清单。供应链缺 digest 即硬失败，不自举 Node，并分 4 级信任等级。
5. **本地用量看板**：在 `src/stats/rollup.ts` 上按 Bot × 日聚合 tokens/费用/成功率/平均时长，unknown 单列，支持 CSV/JSON 导出，不接任何第三方分析 SDK。

## Non-Goals

以下 7 条来自 CrommaCode 的产品形态或安全缺陷，**明确不学**：

1. **不做游戏化首页、虚拟办公室、小镇、像素场景、街区、精灵图**。2026-11-09 用户已否决基地类首页，剧场 `#/stage` 已冻结。事件可视化只进「工作」场景的 Run 回放和时间线。
2. **不做广告位、赞助位、竞价或任何付费展示面**（对应 CrommaCode 的 `sponsor/boards|quote|checkout`）。Lares 闭源、自托管、单人使用，没有这种商业模式。
3. **委派不默认无人审**。CrommaCode 的蜂群 worker 硬编码 `--dangerously-skip-permissions`。Lares 的委派审批必须冒泡。Bypass 只能是用户显式开启、有时效（默认 ≤ 1 小时）、逐次审计、作用于单个 brief 的模式。
4. **缺 sha256/签名不放行安装**。CrommaCode 遇到这种情况会 `no sha256 … installing unverified`。Lares 硬失败，也不从网络自举 Node 或 `npm install`。
5. **不外发正文**。事件、遥测、用量只含元数据；对话正文、prompt、diff 和工具参数正文只存在本地 blob。
6. **不静默读取其他 CLI 的凭据**。CrommaCode 用 `security find-generic-password -s "Claude Code-credentials"` 读取。Lares 只做显式导入，要逐次征询、标明作用域、可撤销。
7. **不自造加密隧道，也不开没有 TLS pinning 的公网通道**。跨网访问走既有反代约定（HTTPS + 设备配对码），Fleet 走 SSH（`fleet-hub` 已规定）。`cromma-tunnel` 不移植，理由见 design.md §7。

另外：

- 不改 `server/`、`apps/`、`packages/` 的实现代码（本 change 只是设计）。
- 不动 L6 目录迁移。
- 不调用真实付费模型。
- 不放开 `max_subagent_depth = 2`。
- 不新增客户端 owner。

## Owners

| 范围 | owner | 说明 |
| --- | --- | --- |
| Event Spine、凭证网关、brief.v1、执行器适配层、看板 API | `agent/personal-assistant`（L6 后为 `agent/lares/server`） | 唯一控制面 |
| 「工作」场景 Run 回放、看板页 | `client/personal-assistant`（L6 后为 `agent/lares/apps`） | 只消费投影，不进 canonical state |
| lares-node 侧 hook 安装与 transcript 读取 | `agent/personal-assistant` `src/fleet` + lares-node | 沿用 `lares.node.v1` 合同 |
| 战略文档 | 根仓 `docs/product/lares-execution-spine-2026q4.md` | 只记判断和路线嵌套 |

## Impact

- **新合同**：
  - `assistant.run_event.v1`（Observation 子类型）；
  - `lares.gateway_token.v1`；
  - `assistant.brief.v1`；
  - `assistant.runtime.v1.capabilities` 扩展字段；
  - `assistant.usage_board.v1`。
- **复用不改名**：
  - `Observation`、`ProductRun`、`Approval`、`ExecutionReceipt`、`WorktreeLease`、`CheckpointItem`、`AgentTeam`、`TeamPlaybook`、`TeamHandoffPacket`、`UsageEntry`、`CredentialRefProxy`；
  - `rt_pa_native`、`rt_herdr_core`。
- **依赖关系**：
  - W0 收口等同 L0；
  - W1 和 W2 是 L2「7 天真实使用」能被验收的前提；
  - W3 和 W4 是 L5 的前提；
  - 与 Fleet F1–F5 共用事件和凭证合同，不冲突。
- **风险**：
  - hook 旁路依赖第三方 CLI 的 hook 格式，格式变化时降级为「只有原生事件 + transcript」，不判失败；
  - 网关成为单点：网关不可达时 Run 进 `unknown`，不自动改为直连 provider。
