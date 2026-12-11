# Personal Assistant 办公 Agent 内核、双模存储、原生连接器、插件沙箱与实时多模态后端（v1）

## 目标

升级 `agent/personal-assistant` 为可独立运行、零外部依赖冷启动、完整替代 Hermes 与 OpenClaw 的第一方个人办公 Agent 控制面与执行宿主，同时严格保持既有 Goal 证据门、Tier 0–3 审批、Outbox 与 `unknown/reconcile` 全部治理不变量。

## 边界

- **本项目拥有（owner = `agent/personal-assistant`）**：
  - **双模同构持久化**：`PA_PERSISTENCE=pglite`（单机桌面/CLI 默认，零外部数据库配置）与 `PA_PERSISTENCE=postgres`（内网/服务端）共享同一套 Drizzle Schema、CAS 乐观锁、Outbox 与 CommandReceipt。
  - **第一方 `rt_pa_native` Agent 内核**：内嵌 `@earendil-works/pi-coding-agent` SDK，支持多模型实时切换、会话树分支/压缩、受控内置办公工具集、流式步骤与交互成果生成；解除 `HERMES_API_KEY` 对 `/readyz` 的硬阻塞；提供 `pa migrate --from hermes|openclaw` 幂等迁移导入器。
  - **同仓双通道办公连接器宿主（明确排除 `@oomol-lab/open-connector`）**：内置飞书长连接与交互卡片审批回调、企业微信/钉钉 Stream、Slack/Telegram/Discord、IMAP/SMTP/CalDAV 邮件日历、通用签名 Webhook、Chrome Browser Relay 本地鉴权 WebSocket 服务端，以及 `mcp/gateway` 与 Yeisme 生态委托器（`Pinax`、`DriveBridge`、`Eikona`、`Sonora`、`Anatomia`、`Scaena`、`Auctra`）。
  - **`assistant.tooling.v1`、Memory 与 Prompt Apps 真源**：补齐统计汇总、Skills 注册表、MCP 服务管理、Bot 工具策略、连接器框架配置后端接口，新增透明可读可编辑 `assistant.memory.v1`（支持 Incognito 无痕会话）与参数化 `assistant.prompt_app.v1`。
  - **`assistant.plugin.v1` 四层插件宿主与云端实时多模态网关**：基于 Bun Worker 沙箱运行第三方插件（SHA-256 校验、能力白名单、`credential_ref` 零明文代理、Alma 兼容生命周期 Hooks、Kill Switch），并提供纯云端流式语音/视觉实时会话短期票据与移动端 E2EE 配对中继端点。
- **本项目禁止拥有**：
  - 严禁引入 `@oomol-lab/open-connector`；
  - 严禁把明文 API Key、Bot Token、原始提示词、完整推理链或原始音频字节写入 `assistant_state`、事件流、日志或测试证据；
  - 严禁绕过 `CompletionEvidence` 自动完成 `Goal`，或对 `unknown` 副作用自动盲目重试。

## 兼容性与 Rollback

- 纯增量契约扩展：`GET /v1/capabilities` 新增 `native_harness`、`memory_vault`、`prompt_apps`、`plugins_v1`、`chrome_relay`、`realtime_multimodal`、`mobile_pairing` 等特性开关，并点亮 `stats_rollup`、`skills_registry`、`mcp_servers`、`bot_tools`、`connector_setup`。
- 回滚策略：通过环境变量或特性开关可独立降级任一新子系统；`PA_PERSISTENCE=postgres` 保持与既有内网 PostgreSQL 部署完全兼容。
