# 设计：双模存储、Pi 原生内核、双通道办公连接器、插件沙箱与实时多模态网关

## 1. 模块架构与执行流

```mermaid
flowchart TB
    subgraph Ingress [HTTP / SSE / Pairing / Connector Ingress]
      HTTP[HTTP /v1 & /api/v1 + SSE Stream]
      PairWS[Mobile Pairing LAN & E2EE Relay]
      ConnIn[Feishu WS & Card / WeCom / DingTalk / IMAP / Webhook / Chrome Relay WS]
    end

    subgraph Core [ControlPlane & Governance]
      Policy[Risk Tier 0-3 + Revision/Digest Approval Gate]
      Hooks[HookBus: chat.* / tool.* / run.* / connector.*]
      Outbox[CommandReceipt + OutboxEffect + Reconciler]
      Memory[Memory Vault + Incognito Guard + Pinax Proposal Bridge]
      PromptApp[PromptApp Registry & Template Runner]
      Tooling[StatsRollup + Skills + MCP + BotToolPolicy]
    end

    subgraph Execution [Runtimes & Sandboxes]
      PiNative[rt_pa_native: Embedded Pi AgentSession + Controlled Tools]
      Workers[Bun Worker Plugin Sandbox + credential_ref HttpProxy]
      Delegators[Eikona / Sonora / Anatomia / Scaena / Auctra / DriveBridge / mcp-gateway]
      MM[Cloud Realtime Multimodal Ticket & Vision Extractor]
    end

    subgraph Store [Dual-Mode Drizzle Persistence]
      Drizzle[Unified Drizzle Schema & Migrator]
      PGlite[(PGlite Local Data Dir)]
      PG[(PostgreSQL Server)]
    end

    HTTP --> Policy
    PairWS --> Policy
    ConnIn --> Hooks --> Policy
    Policy --> Outbox
    Policy --> PiNative
    PiNative <--> Hooks
    PiNative --> Memory
    PiNative --> Delegators
    Hooks <--> Workers
    Policy --> PromptApp
    Policy --> Tooling
    Policy --> MM
    Outbox --> Drizzle
    Drizzle --> PGlite
    Drizzle --> PG
```

## 2. 关键子系统设计

### 2.1 双模 Drizzle 数据库层（`src/db/`）
- `PA_PERSISTENCE=pglite`（默认单机模式，目录 `PA_DATA_DIR` 默认 `~/.local/share/personal-assistant/pgdata`，测试支持 `memory://`）与 `PA_PERSISTENCE=postgres`（`DATABASE_URL`）通过统一 `AssistantDatabase` 适配器暴露同构 Drizzle 实例。
- 新增表：`assistant_memories`、`assistant_prompt_apps`、`assistant_plugins`、`assistant_connectors`、`assistant_paired_devices`、`assistant_audit_entries`，与既有 `assistant_runs`、`assistant_state`、`assistant_command_receipts`、`assistant_outbox_effects`、`assistant_worktree_leases` 同构迁移。

### 2.2 `rt_pa_native` 与 `pa migrate`（`src/runtime/pa-native.ts`、`src/migrate-legacy.ts`）
- 基于 `@earendil-works/pi-coding-agent` 的会话管理与模型抽象封装 `PaNativeRuntime`（`chat = true`），支持线程级模型切换（`/model`）、上下文压缩（`/compact`）、新话题（`/new`）、计划模式（`/plan`）及流式 `run.step_started` / `run.step_finished` 事件映射。
- 内置办公工具（`todos`、`goals`、`memory_recall`、`memory_save`、`artifacts_create`、`office_connector_send`、`chrome_relay_*`、`ecosystem_delegate`）在执行写动作前强制回调控制面风险分级：Tier 1 记录回执直行，Tier 2 挂起 Run 并生成带 `payload_digest` 的 `Approval`，批准后恢复，拒绝带 `feedback` 则转向继续。
- `/readyz` 仅检查认证、持久化、调度器与默认运行时（`rt_pa_native`），不再因未配置 `HERMES_API_KEY` 阻断启动。
- `pa migrate --from hermes|openclaw [--dry-run]` 扫描历史状态文件，幂等生成 Bot、连接器占位配置（标记 `needs_credential`）与脱敏会话摘要。

### 2.3 第一方办公连接器宿主与生态委托（`src/connectors/`、`src/ecosystem/`）
- **明确不引入 `@oomol-lab/open-connector`**。
- 原生框架目录（`GET /v1/connector-frameworks`）：`fw_feishu_native`（WebSocket 长连接免公网 IP + 交互式审批卡片）、`fw_wecom_stream`、`fw_dingtalk_stream`、`fw_slack_socket`、`fw_mail_calendar`（IMAP/SMTP/CalDAV）、`fw_webhook`（HMAC 签名回调）、`fw_chrome_relay`（本地鉴权 WS 桥接真实 Chrome 标签页）；保留 `fw_hermes_gateway` / `fw_openclaw` 仅作可选旧版兼容探测并标为 `legacy_optional`。
- 生态委托器：`Eikona` 强制使用 `openai/gpt-image-2.5-sunburst` + 像素 `WxH` + `high` 质量；`Pinax` 走 `proposal` 审阅写入；`DriveBridge`、`Sonora`、`Anatomia`、`Scaena`、`Auctra`、`mcp/gateway` 通过公开 CLI/HTTP/MCP 合同调用，本机未安装对应工具时在图片/语音/理解场景平滑回退至配置的云端 Provider。

### 2.4 `assistant.plugin.v1` 四层插件沙箱与实时多模态网关（`src/plugins/`、`src/realtime/`）
- Tier 2 代码插件运行于独立 Bun `Worker`，通过结构化消息 RPC 访问受限 `PluginContext`（对齐 Alma：`logger`、`storage.local/workspace/secrets(ref-only)`、`tools`、`commands`、`events`、`ui`、`httpProxy`）。
- Hook 管线支持优先级排序、超时熔断（5000ms）、`chat.message.willSend` / `tool.willExecute` 可修改与可取消语义；任何工具参数改写后控制面重新计算风险等级与 `payload_digest`。
- 云端实时多模态：`POST /v1/realtime/sessions` 签发短期脱敏会话票据（绑定 `assistant_session_id`、语音角色、打断策略、锁屏敏感度降级），不存储原始音频流；`POST /v1/multimodal/vision-extract` 支持截屏/票据/白板结构化提取为待办、表格或 Markdown 成果。
