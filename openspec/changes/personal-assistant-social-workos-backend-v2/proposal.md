## Why

控制面现在只有单一名册。社交化 WorkOS v2 需要多空间（公司/家庭/小镇）、Bot 基因、有熔断的群编排、声明式人才市场、画布提案、任务租约、晨报和口味飞轮。这些必须由控制面持有真源，并保持失败闭合：未知只能对账，Goal 完成必须有证据，导入恶意蓝图返回 400。

## What Changes

- 能力 `social_workos_v2` 写入 `GET /v1/capabilities`，契约 surfaces 为 `assistant.surfaces.v3`。
- 新实体：OrgSpace、BotGenome、GroupThread/OrchestrationState、MarketBlueprint/Install、CanvasDoc/Hunk、Mission、ApprovalLease、RhythmBrief、TasteRule、SerendipityLedger。
- 新路由（基路径 `/v1`）：
  - `GET|POST /social/spaces`、`GET /social/spaces/:space_ref`、`GET /social/spaces/:space_ref/stage`
  - `GET|PATCH /social/bots/:bot_ref/genome`（If-Match）、`POST /social/bots/:bot_ref/promotion/approve`
  - `POST /social/groups/:group_ref/messages`、`GET /social/groups/:group_ref/orchestration`、`POST /social/groups/:group_ref/rulings`
  - `POST /social/spaces/:space_ref/serendipity/tick`
  - `GET /market/blueprints`、`GET /market/org-packs`、`POST /market/import`、`POST /market/tryout`、`POST /market/install`（Idempotency-Key）
  - `POST /canvas/:doc_ref/proposals`、`POST /canvas/:doc_ref/hunks/:hunk_id/decision`（If-Match）
  - `POST|GET /missions`、`POST /leases`、`POST /leases/kill`
  - `GET /rhythm/brief?space_ref=&kind=morning|eod`
  - `GET|POST|PATCH /taste/rules`、`POST /playbooks/extract`
- 群编排：Lead 主持、`max_auto_turns = 4`（可配 1–6）硬熔断、六个仪式、偶遇预算。
- 内置 18+ 人才蓝图与 4 个旗舰组织包（纯声明式 + SHA-256 摘要）。
- 新事件：`space.created`、`genome.updated`、`promotion.proposed`、`group.breaker_tripped`、`group.ruled`、`serendipity.spark`、`market.installed`、`canvas.hunk_decided`、`lease.killed`、`brief.generated`、`taste.rule_changed`。

## 已砍范围

主人于 2026-11-19 决定不对接 Hermes。原计划中与 Hermes client、Hermes live 依赖和 Hermes 外部执行链绑定的实现与验收不再属于本 change；替代路径是 Herdr + ACP 与 owner-scoped SSE。历史任务和决定日期保留用于追溯，但不把 Hermes 当作未完成项。任务 1.12 仍保留 A/X 键盘交互、部署后 SSE cursor replay 和 live Gateway/Herdr 验收等真实缺口。

## Impact

- 全部为新增表、新路由、新事件与可选字段，旧客户端不受影响；`social_workos_v2` 为 false 时新路由返回 404 `not_found`。
- 不改变既有不变量：Run 终态不改写 Goal；`unknown` 只能 `reconcile`。
- Drizzle 迁移需同时通过 PGlite 与 PostgreSQL。
- 不集成 open-connector；不允许可执行脚本市场；不做真实付费 LLM 调用；不推送、不部署。
- 与 `backend-server/template-registry` 的摘要/CAS 对齐仅为合同，不在本变更实现。
