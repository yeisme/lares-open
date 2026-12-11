# Lares Personal Asset Hub & Steward Patrol v1

## Why

面向「独立开发者 / 超级个体（One-Person Company）」的全能个人管家客户端，不能只调度 Agent 写代码或聊天，还必须能**主动汇总、看护与优化用户的核心数字资产与计算资源**：

- 当前仓内的资产数据分散在 `/assets`（AI 产物）、`/media`、`/fleet`（多机节点与端口）、`/usage`（LLM 消耗）与 `/system`，缺少统一的个人资产与资源总账视图。
- 用户缺少一位常驻的 **Steward（资产管家 Agent）** 定时巡检磁盘水位、闲置端口、超支 Bot、即将到期的个人订阅/域名/API Key 以及冗余临时目录，并以**只读简报 + 受控整理提案**的形式主动帮用户打理资源。
- 桌面端（`desktop/` MyGo）已有首次运行服务器选择，但尚未串联「探测本地模型 → 授权本机工作目录 → 一键雇佣 3 人创始团队 → 生成首份本机资产健康简报」的 3 分钟 Zero-to-Aha 体验。

## What Changes

- 新增能力 `asset-registry`：统一只读资产总账（`file_workspace` / `artifact_knowledge` / `compute_node` / `model_quota` / `subscription_custom`），标准化只读 `AssetCollector` 采集器、敏感路径硬阻断、跨 owner 隔离与幂等增量同步。
- 新增能力 `steward-patrol`：资产管家巡检服务（委托 `RoutineService` 定时触发，不自建调度循环），产出《资产健康简报》与异常告警；所有涉及删除、移动、停用、外部变更的整理动作 MUST 包装为《整理行动提案》并经 `Proactive` Hard-Stop 检查点由 Owner 显式批准后才执行。
- 新增能力 `desktop-asset-onboarding`：桌面端 3 分钟首次启动向导（探测模型/Ollama、经 `desktop/localbridge` 授权只读目录、一键创建 3 人创始团队与默认 Steward 巡检 Routine）。
- 契约与能力位：`packages/contracts/src/assets-hub.ts`，能力位 `asset_hub_v1`、`steward_patrol_v1`，总闸 `LARES_ASSET_HUB_ENABLED=false`（验收通过后在桌面默认开启）。

接口（列表统一 `{ items, total }` 信封，不破坏既有 `/v1/artifacts`、`/v1/fleet`、`/v1/usage` 投影）：
- `/v1/assets/summary`（四大资产域健康总览）
- `/v1/assets/records`、`/v1/assets/collectors`、`/v1/assets/sync`
- `/v1/assets/subscriptions`（个人订阅/域名/服务到期自定义账本）
- `/v1/steward/briefs`、`/v1/steward/proposals`、`/v1/steward/proposals/:ref/decision`

## Dependencies

既有规格与契约：`lares-routines-orchestration-v1`、`lares-proactive-agent-v1`、`lares-hiring-org-v1`、`lares-page-plugin-v1`、`personal-assistant-desktop-first-run-v1`。

## Non-goals

- 不在核心控制面硬编码银行/券商/交易所私钥直连；外部金融资产仅允许通过用户显式安装的只读社区插件（`server/src/plugins/`）或离线 CSV 导入接入。
- 不在未获 Owner 显式批准的情况下自动删除、移动或覆盖任何本机文件或终止远端进程。
- 不暴露主机绝对文件路径给 WebView；本机目录引用继续沿用 `desktop/localbridge` opaque token 与 `lares-node` 安全边界。

## Owner and boundary

Owner 是 `agent/lares`（`packages/contracts`、`server/src/assets`、`server/src/steward`、`desktop/`、`packages/api-client`、`apps/web`）。
