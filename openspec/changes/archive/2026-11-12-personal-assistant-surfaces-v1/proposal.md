# Personal Assistant 客户端体验与 Web 工作台切片

## Why

根级规范 `personal-assistant-platform-v1` 与 `personal-assistant-hermes-bot-surfaces-v1` 已冻结个人智能助理平台的双 owner 布局与公共协议（`personal-assistant.v0.1` 及 `assistant.*.v1` 投影）。客户端需要一套严格只消费公共契约、绝不持有领域真源或凭据的共享核心包与冷静个人助理 Web 工作台，用以承载今日意图收件箱、长期目标与承诺闭环、Tier 2 Digest 绑定审批、Unknown 对账、Run/Bot/Herdr 生命周期投影、可信档案删除与安全开关探针。

## What Changes

- 建立 `client/personal-assistant` 本地工程基础、文档与技能治理边界。
- 实现 `packages/contracts`：对齐 `personal-assistant.v0.1` 与 `assistant.*.v1` 资源/事件包络、22 个标准错误码字典以及未知枚举 fail-closed 解析守卫。
- 实现 `packages/client-core`：提供纯函数投影 Store、`ui_snapshot` + SSE `cursor` 恢复状态机、`event_id`/`revision` 单调去重、Tier 2 审批 `revision + payload_digest` 强绑定校验、锁屏隐私脱敏选择器与零敏感内容本地 UI 偏好管理。
- 实现 原 BFF 客户端：封装原生 `fetch` + SSE 客户端、`Idempotency-Key` / `If-Match` 请求头注入、能力探针协商，以及仅在显式 `?mode=mock`（或测试环境）启用的契约派生多状态场景引擎。
- 实现 `packages/ui-kit` 与 `apps/web`：基于 Tailwind CSS v4 `@theme` 语义变量与 Radix 原语，交付冷静个人助理工作台（`#/today`、`#/goals`、`#/approvals`、`#/runs`、`#/archive`、`#/safety` + 右侧共享检查器 + `Cmd/Ctrl+K` 命令面板）。
- 建立单元/组件集成测试（Vitest + Testing Library + MSW）、多视口浏览器与无障碍验收（Playwright + Axe）及六件套证据生成脚本。

## Capabilities

### New Capabilities

- `web-workbench-projection`：定义客户端契约消费、Snapshot/Event 重同步、Tier 2 审批强绑定、Unknown 单步对账、会话权威分离、锁屏隐私脱敏与默认无后端 fail-closed 行为。

### Modified Capabilities

无既有本地 stable specs 修改。

## Impact

- 仅涉及 `client/personal-assistant/**` 与根仓 `.skills/profiles/targets/client/personal-assistant.txt`。
- 不修改 `agent/personal-assistant`、`backend-server/action-bridge` 或其他子项目，不执行远程建仓、push 或生产部署；真实跨端联调标记为 `INTEGRATION_PENDING`。
