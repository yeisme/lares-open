# 设计：assistant.social_workos.v2

## 能力

```json
{ "features": { "social_workos_v2": true },
  "limits": { "max_spaces": 8, "max_auto_turns_cap": 6, "max_appearance_bytes": 16384,
              "max_glb_bytes": 12582912 } }
```

## 数据模型（Drizzle，PGlite 与 PostgreSQL 同构）

所有表含 `user_id`、`created_at`、`updated_at`；跨用户读取返回 404。

| 表 | 关键列 | 说明 |
| --- | --- | --- |
| `org_spaces` | `space_ref` PK、`kind`(company/family/town)、`display_name`、`skin`、`budget_pool_units`、`daily_serendipity_budget_units`(默认 1)、`revision` | 空间边界；一切查询带 `space_ref` |
| `bot_genomes` | `bot_ref` PK、`space_ref` FK、`genome_json`、`revision`、`rank`、`completed_quests`、`first_pass_accept_rate`、`taste_hits`、`spent_today_units`(可空=未知) | 六层基因；`genome_json` ≤16KB，写入前经 Zod 与密钥剥离 |
| `group_threads` | `group_ref` PK、`space_ref` FK、`mode`、`lead_bot_ref`、`max_auto_turns` | 群 |
| `orchestration_state` | `group_ref` PK、`state`、`consecutive_bot_turns`、`suspended_ruling_ref`、`floor_holder` | 编排状态机与发言锁 |
| `group_messages` | `message_ref`、`group_ref`、`seq`、`author_kind`、`ritual?`、`visibility`(group/whisper) | 单群单调 seq；whisper 仅参与者可读 |
| `market_blueprints` | `blueprint_ref`、`digest_sha256`、`manifest_json`、`source`(builtin/imported)、`signature?` | 声明式清单，无代码 |
| `market_installs` | `install_ref`、`blueprint_ref`、`space_ref`、`daily_budget_units`、`idempotency_key` UNIQUE(user,key) | 安装记录 |
| `canvas_docs` | `doc_ref`、`revision`、`content_json` | 画布文档 |
| `canvas_hunks` | `hunk_id`、`doc_ref`、`ord`、`proposal_ref`、`status`(proposed/accepted/rejected)、`reason?`、`author_bot_ref` | 有序 hunk |
| `missions` | `mission_ref`、`goal_ref`、`accountable_ref`('me')、`contributors`、`status`、`completion_evidence_ref?`、`view_hints` | 三层委托 |
| `approval_leases` | `lease_ref`、`space_ref`、`expires_at`、`count_cap`、`used`、`killed_at?` | Tier 1 会话授权 |
| `rhythm_briefs` | `brief_ref`、`space_ref`、`kind`、`day`、`body_json` UNIQUE(space,kind,day) | 晨报/EOD |
| `taste_rules` | `rule_ref`、`space_ref?`、`text`、`source`、`hits`、`enabled`、`promotion_proposed` | 透明可编辑 |
| `serendipity_ledger` | `entry_ref`、`space_ref`、`day`、`units`、`pair_json`、`spark_ref?` | 每日预算账 |

## 空间与记忆隔离

检索接口（`pa.search`、记忆读取、群摘要）强制附加 `space_ref` 过滤，不存在"全空间"检索入口。记忆域 `bot_private`、`team_shared`、`space_board`、`pinax_grounded`；家庭空间 `personal` 项只对本人可读，且永不被其他空间检索返回。Bot 不可跨空间被同时置于两个名册，除非复制安装为独立 `bot_ref`。

## 基因与薪酬护栏

- 写入 PATCH 需 If-Match=`revision`，不符 409 `revision_conflict`。
- 红线编译为系统约束，原文不进日志与事件。
- `spent_today_units` 为 NULL 表示未知；护栏在未知时按 `over_budget_policy` 的更保守分支处理（暂停并询问），不当作 0。
- 预算耗尽 → Bot 进入 `off_duty`，发出加班申请；批准前不派新任务。
- 晋升：`first_pass_accept_rate`、`completed_quests`、`taste_hits` 过阈值时生成 `promotion.proposed`；`promotion/approve` 之前不改 `rank`，不解锁 Lead 资格。

## 群编排状态机

```mermaid
stateDiagram-v2
  [*] --> idle
  idle --> lead_split: 人发言
  lead_split --> members_answering: Lead 点名
  members_answering --> members_answering: bot 轮次 (n<max_auto_turns)
  members_answering --> lead_close: 全部回答
  members_answering --> suspended_for_ruling: n==max_auto_turns 或 分歧 或 越权
  suspended_for_ruling --> lead_close: POST rulings
  lead_close --> idle
  members_answering --> lead_split: 人发言(计数清零)
```

- `consecutive_bot_turns` 只在 bot 对 bot 连续轮次累加；人发言清零。
- 到达 `max_auto_turns`（默认 4，可配 1–6）：写 `suspended_ruling_ref`，Lead 产出 `decision_matrix`，发 `group.breaker_tripped`。**暂停后任何调度器路径都不得入队第 5 个后台轮次**；该检查在入队处同事务进行，不依赖 UI。
- 发言锁 `floor_holder`：同一时刻一个说话人；`lead_moderated` 下 Lead 分配，`round_robin` 按序，`free_mention` 被 @ 者可答但仍受计数约束。
- 仪式：`/standup`、`/split`、`/debate`（2–3 Bot，共用同一上下文快照）、`/handoff`、`/whisper`（`visibility=whisper`，结论同步回群需显式勾选）、`/hire`（仅返回打开市场抽屉的指令，不安装）。

## 偶遇

`serendipity/tick`：仅当空间有额度、`daily_serendipity_budget_units > 已用`、且两 Bot 空闲时写账并产出一张 Spark Card，放入当日晨报；预算为 0 时返回 `{ produced: 0 }` 且不写账。不推送、不产生群消息。

## 市场

- 蓝图/组织包为声明式清单：只允许白名单字段与枚举；出现脚本字段、未知权限枚举、`appearance` >16KB、疑似密钥（`sk-` 等）一律 400 `invalid_argument` 并带字段路径，整体拒绝，不部分导入。
- 摘要：规范化 JSON 的 SHA-256；导入时重算并比对 `digest`，不符 400。
- `tryout`：只读沙盒，返回样式、骨骼动画、工具计划预览；任何 external write 工具在计划中标记 `blocked`，不产生副作用。
- `install`：Idempotency-Key 必填；同键同载荷 200 返回原记录，同键异载荷 409 `idempotency_conflict`。缺失连接器/MCP 随响应返回 `readiness[]`，不阻断安装。
- 内置 ≥18 蓝图、4 个旗舰包（5/6/5/5 个 Bot）。

## 画布

`proposals` 生成有序 hunk（`ord`），状态 `proposed`。`hunks/:id/decision` 需 If-Match=文档 `revision`；接受则应用并 revision+1，拒绝记录 `reason` 并写 `taste_rules` 候选与 `preference_nudge`。外部写回（Pinax/DriveBridge/飞书）必须有 Tier 2 审批且 `payload_digest` 一致，否则 403 `approval_required`。

## 任务、租约、节律

- Mission 三层：Goal → Quest → Run；`accountable_ref` 恒为 `me`。
- Goal 转 `completed` 必须提交 CompletionEvidence，否则 409 `completion_evidence_required`；Run/Subagent/Todo/终端完成均不改 Goal。
- 租约：`expires_at`、`count_cap`、`used`；每次使用同事务自增；到期、次数用尽或 `leases/kill` 后返回 403 `lease_inactive`，回落逐次审批。
- 晨报/EOD 由确定性模板 + 已有事件组装，不调用付费 LLM；同 (space, kind, day) 幂等。
- `unknown` 状态的 Run/动作只暴露 `reconcile`；`confirmed_not_applied` 后才允许原幂等身份重提。

## 脱敏与失败闭合

出站投影：`locked` 时非 public 文本替换为 `redacted_preview`；入站与存储前统一密钥剥离；未知枚举落到最保守默认。

## 测试

`tests/social-workos-v2.test.ts` 覆盖：4 轮熔断、预算 off_duty、三空间记忆隔离、恶意蓝图 400、Goal 证据门、unknown 仅对账、租约、If-Match；迁移在 PGlite 与 PostgreSQL 双跑；不使用 `-race`；不做真实 LLM 调用。
