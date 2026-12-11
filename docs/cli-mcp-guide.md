status: draft
owner: agent/lares
updated: 2026-12-09
openspec: openspec/changes/lares-web-vnext-beeswarm-v1

# Personal Assistant CLI (`pa`) 与 MCP 操作指南

本文档定义 `agent/lares` 的 **AI-Native CLI (`pa`)**、**紧凑型 MCP 服务 (`pa.search` + `pa.execute`)**、**Agent Team 协作剧本 (Playbooks)** 以及 **无本机 CLI 的 MCP 客户端操作契约**。

---

## 1. 客户端环境与入口矩阵

| 客户端环境 | 发现与执行方式 | 边界说明 |
| --- | --- | --- |
| **已连接 MCP，未安装本机 `pa` CLI** | 读取 `pa://capabilities`、`pa://action-catalog`、`pa://agent-teams/playbooks`、`pa://herdr/templates`、`pa://guide/mcp-client-without-cli`；调用 `pa.search` 发现动作卡与实时资源引用，再调用 `pa.execute` | 不以 CLI `help/doctor/capabilities` 为前置条件；不把客户端本地路径当远端可读文件 |
| **已安装本机 CLI (`bun run cli --` / `pa`)** | 直接运行 `pa <group> <sub> [flags]`，支持默认 `summary`、`--agent`、`--json`、`--events`、`--explain` 五种同源输出模式 | 与 HTTP / MCP 共享同一 `ControlPlane` 应用层契约与 `ACTION_CATALOG` |
| **HTTP API / Web BFF 客户端** | 调用 `/v1/agent-teams`、`/v1/runs/:ref/subagents`、`/v1/runs/:ref/handoff`、`/v1/runs/:ref/tree`、`/v1/worktrees`、`/v1/triage/:kind/:ref/settle`、`/v1/mcp` | 写操作要求 `Idempotency-Key`；恢复 Checkpoint 要求服务端签发的 `confirm_digest` |

---

## 2. Agent Team 预设协作剧本 (Playbooks)

通过 `pa team playbooks --json`、`GET /v1/teams/playbooks` 或读取 MCP 资源 `pa://agent-teams/playbooks` 获取：

1. **`research-implement-review`（标准研发三阶段流水线，推荐深度 2）**：
   - `lead-plan`（`lead` / `pa-lead` / `inherit_readonly`）：拆解任务、核对预算与并发配额、分配分支租约。
   - `scout-research`（`researcher` / `pa-researcher` / `inherit_readonly`）：只读代码与合同取证。
   - `isolated-implement`（`implementer` / `pa-implementer` / `isolated_worktree`）：在独占 `~/.herdr/worktrees/<repo>/<branch>` 中实现并捕获 `refs/pa/checkpoints/<run>/<seq>`。
   - `independent-review`（`reviewer` / `pa-reviewer` / `inherit_readonly`）：只读审查 Checkpoint Diff 与验证证据，严禁写入者自审。
2. **`parallel-scout-synthesize`（多路并行调研与汇总，推荐深度 1）**：
   - 并行派生多个 `researcher`（`inherit_readonly`），Lead 通过 `run.wait` (`children_all`) 汇聚交接包。
3. **`bug-hunt-verify`（缺陷定位 -> 最小修复 -> 确定性验证，推荐深度 2）**：
   - `researcher` 定位根因 -> `implementer` 独立 Worktree 修复并打 Checkpoint -> `verifier` 运行聚焦验证（严禁 race 检测）。
4. **`daily-triage-digest`（日常收件箱注意力分诊）**：
   - 扫描 `needs_you=true` 的 Run 与 Herdr Pane，协助操作者完成 `Settle` 或 `Snooze`。

---

## 3. AI-Native CLI (`pa`) 命令速查

```bash
# 1. 能力与健康检查（五种模式同源）
bun run cli -- capabilities
bun run cli -- capabilities --agent
bun run cli -- capabilities --json
bun run cli -- capabilities --events
bun run cli -- capabilities --explain

# 2. 编队与剧本管理
bun run cli -- team list
bun run cli -- team playbooks
bun run cli -- team dispatch team_daily_steward --brief "Implement worktree slice" --runtime rt_herdr_core --playbook research-implement-review --worktree isolated_worktree --branch feature/wt-slice --idempotency-key idem_01 --json
bun run cli -- team tree run_team_lead_04 --json

# 3. 子任务派生、阶段交接、运行中引导与等待
bun run cli -- run spawn run_team_lead_04 --role implementer --brief "Write adapter" --worktree isolated_worktree --branch feature/adapter --idempotency-key idem_sub_01 --json
bun run cli -- run handoff run_sub_research_05 --to-role reviewer --summary "Adapter implemented and tested" --spawn-next --idempotency-key idem_ho_01 --json
bun run cli -- run steer run_sub_research_05 --message "Focus on error codes first" --idempotency-key idem_steer_01 --json
bun run cli -- run wait run_team_lead_04 --mode children_all --json

# 4. 产品级 Worktree 租约与无污染 Hidden Ref Checkpoints
bun run cli -- worktree list
bun run cli -- checkpoint create run_team_lead_04 --label "Before review" --idempotency-key idem_chk_01 --json
bun run cli -- checkpoint list run_team_lead_04
bun run cli -- worktree cleanup wt_seed_research_01 --json

# 5. T3 式收件箱分诊（Settle / Snooze）与冒泡审批决策
bun run cli -- triage list --needs-you
bun run cli -- triage settle pane pane_pa_research_03 --json
bun run cli -- triage snooze pane pane_pa_research_03 --minutes 30 --json
bun run cli -- approval decide apr_outbound_01 --decision denied --feedback "Keep changes inside src/mcp.ts" --json

# 6. 补全快照（<250ms，最多 50 项）
bun run cli -- completion team_

# 7. 队列 / 收件箱 / 工作区 pane / 统计 / 技能 / 连接器（目录驱动，与 MCP 动作一一对应）
bun run cli -- queue lanes --json
bun run cli -- queue pause --bot-ref bot_1 --idempotency-key idem_q1 --json
bun run cli -- inbox list --state unread --json
bun run cli -- pane set --thread-kind bot --thread-ref bot_1 --kind agent_markdown --title 进度 --content "# 今日" --idempotency-key idem_p1 --json
bun run cli -- stats rollup --range 7d --json
bun run cli -- skill asset tag imported-demo --tags video,short --idempotency-key idem_s1 --json
```

这些命令由 `server/src/cli-actions.ts` 按 `ACTION_CATALOG[].cli_equivalent` 的命令词解析：`--<param-name> <值>`（连字符转下划线）、`--params '<json>'` 或按顺序填入必填参数的位置参数都可用；`tags/order/item_ids` 等列表参数接受逗号分隔。变更类动作（`idempotency_required: true`）必须带 `--idempotency-key`，缺失返回 `idempotency_key_required`。`pa plugin ...` 沿用独立的插件 CLI（`install --manifest <json>`、`enable|disable|kill <id> [--if-match <rev>]`）。

---

### 登录设备恢复（`pa auth`，仅 `PA_AUTH_MODE=session`）

`pa auth` 直接读写服务端的认证库（按 `PA_PERSISTENCE` / `DATABASE_URL` / `PA_DATA_DIR` 打开），用于设备全丢或要远程踢掉某台设备时：

```bash
bun run cli -- auth status            # 是否已开通、设备数、未过期配对码数
bun run cli -- auth devices           # 列出登录设备
bun run cli -- auth revoke <device_id>
bun run cli -- auth pairing-code      # 一次性配对码，5 分钟有效，在登录页「用配对码」里输入
```

- 服务进程把认证状态放在内存里，启动时才读库：先停服务再执行，改动在下次启动时生效（PGlite 也不允许第二个进程同时打开）。
- `PA_PERSISTENCE=memory` 时认证只存在于运行中的服务里，命令会拒绝并提示改用网页「系统 → 设备与唤醒 → 登录设备」。
- 设备令牌不会被打印；库里只存令牌与配对码的哈希。

## 4. Compact MCP (`pa.search` + `pa.execute`) 协议说明

### 4.1 启动方式
- **Stdio 模式**：`bun run mcp`（仓根运行）
- **HTTP JSON-RPC 2.0 端点**：`POST /v1/mcp`（携带 `X-User-Ref`）

### 4.2 工具定义
1. **`pa.search`**：
   - 输入：`{ "query"?: string, "domain"?: string, "include_live_resources"?: boolean }`
   - 输出：匹配的动作卡列表（含 `digest_sha256_16`、`required_params`、`exec_example`、`cli_equivalent`、`recovery_hint`）、协作剧本、受控 Herdr 模板及当前用户名下的实时资源摘要（`teams`、`active_runs`、`worktrees`、`needs_you_count`）。
2. **`pa.execute`**：
   - 输入：`{ "action": string, "params"?: object, "idempotency_key"?: string, "confirm_digest"?: string }`
   - 规则：所有 `idempotency_required: true` 的写动作必须提供 `idempotency_key`；`checkpoint.restore` 先不带 `confirm_digest` 调用获取服务端摘要，经确认后再携带 `confirm_digest` 执行。

## 5. 蜂群简报、编队视图与黑板发布（Wave R6）

以下入口随 R6 蜂群 CLI/MCP 提供。先用 `pa --help` 或 MCP 动作发现核对部署版本。仅有 R5 的部署可使用表中的 HTTP 路由。[蜂群规格](../openspec/specs/swarm-situational-brief/spec.md)

| 操作 | CLI | MCP 动作 | 对应 HTTP 语义 |
| --- | --- | --- | --- |
| 全局或单队简报 | `pa swarm brief [--team <ref>] [--compact]` | `swarm.brief`（可选 `team_ref`、`compact`） | `GET /v1/swarm/situational-brief`，可传 `team_ref`、`compact=1` |
| 核对成员与黑板 | `pa swarm view <team_ref>` | `swarm.view`（`team_ref`） | `GET /v1/teams/:ref/swarm-view` |
| 留言或请求唤醒 | `pa swarm post <team_ref> --body <text>` | `swarm.post`（`team_ref`、`body`） | `POST /v1/teams/:ref/swarm-board/post` |

默认输出给人阅读，`--agent` 输出逐行 key=value，`--json` 返回含 `status`、`command`、`data` 的封套。先从简报的 `active_teams[].team_ref` 选定编队，再从 `view` 的 `workers[].handle` 选成员。以下示例假设环境变量 `TEAM_REF` 已设为实际编队引用，`@scout` 是该队成员。

```bash
pa swarm brief
pa swarm brief --team "$TEAM_REF" --compact --agent
pa swarm view "$TEAM_REF" --json
pa swarm post "$TEAM_REF" --body '验收清单已就绪。' --kind user
pa swarm post "$TEAM_REF" --body '@scout 请复核验收清单。' --wake-mentions --idempotency-key review-checklist-01 --json
```

`--kind` 对应作者类型 `user|bot|system`。普通留言只产生黑板记录；主动唤醒必须提供稳定幂等键。用 `data.seq_label` 定位留言，查看 `data.woken_bots` 判断各成员是否入队。同一次唤醒重放须保留键和原载荷；409 冲突先核对原留言。锁屏可读取脱敏简报，但发布会收到 423。遇到 `ruling_pending`、预算不足或结果未知，分别进入裁决、预算检查或只读对账。

### 无本机 CLI 的 MCP 客户端

`resources/list` 列出 `pa://swarm/brief` 后，调用 `resources/read` 获取当前 owner 的简报。需要紧凑版、单队查询或写黑板时，使用工具发现与执行。下列每行是一条独立的 JSON-RPC 请求；将示例中的 `team_example` 和成员 handle 替换为查询得到的值。

```jsonl
{"jsonrpc":"2.0","id":1,"method":"resources/read","params":{"uri":"pa://swarm/brief"}}
{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"pa.search","arguments":{"query":"swarm"}}}
{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"pa.execute","arguments":{"action":"swarm.brief","params":{"team_ref":"team_example","compact":true}}}}
{"jsonrpc":"2.0","id":4,"method":"tools/call","params":{"name":"pa.execute","arguments":{"action":"swarm.view","params":{"team_ref":"team_example"}}}}
{"jsonrpc":"2.0","id":5,"method":"tools/call","params":{"name":"pa.execute","arguments":{"action":"swarm.post","params":{"team_ref":"team_example","body":"@scout 请复核验收清单。","kind":"user","wake_mentions":true},"idempotency_key":"review-checklist-01"}}}
```

执行参数中 `idempotency_key` 与 `action` 同级，`wake_mentions` 位于业务 `params` 内。工具响应的 `structuredContent.data` 携带投影或发布回执，资源读取则从 `contents` 取简报 JSON。

## 6. Gemini Decision 1 与视频裁片

以下是 GD1 的冻结接口。使用已集成该功能的部署时，先用 `pa.search` 核对动作卡的 `cli_equivalent`、`required_params` 和 `exec_example`。通用评估使用服务端 Google BYOK 或 `GEMINI_API_KEY`，视频命令还要求 `vertical_media` 已开启。[交付进度](../openspec/changes/lares-gemini-decision-video-edit-v1/tasks.md)

| CLI | MCP 动作 | 用途与对应 HTTP 路由 |
| --- | --- | --- |
| `pa decision status` | `decision.status` | `GET /v1/decisions/status` 检查模型就绪、掩码凭据提示及媒体能力。 |
| `pa decision evaluate` | `decision.evaluate` | `POST /v1/decisions/evaluate` 就同一份输入提交 1–1,000 个带键问题。 |
| `pa video presets` | `video.decision.presets` | `GET /v1/media/video-decisions/presets` 列出预设与每段题数。 |
| `pa video decide` | `video.decision.analyze` | `POST /v1/media/video-decisions/analyze` 提交素材和预设，得到带版本的裁片计划。 |
| `pa video ruling` | `video.decision.ruling` | `POST /v1/media/video-decisions/:plan_ref/ruling` 按当前版本逐段拍板。 |
| `pa video execute` | `video.decision.execute` | `POST /v1/media/video-decisions/:plan_ref/execute` 对就绪计划确认目标并取得回执。 |

例如，让模型从两个角色中选择一句口播的用途。CLI 接受 `--input <text|@file>` 和 `--questions <json|@file>`。单选与评分题的 `criteria` 都是含 2–255 项的键值对象。

```bash
pa decision status --agent
pa decision evaluate --input '最后，用一句话总结今天的实验。' \
  --questions '{"role":{"type":"choice","instructions":"这句更适合哪个位置？","criteria":{"intro":"引入话题","outro":"结尾总结"}}}' \
  --idempotency-key transcript-role-01 --json
pa video presets --json
```

MCP 客户端可先搜索两组动作，再用 `pa.execute` 调用。下面的分析示例中请把 `artifact_example` 换为当前 owner 有权读取的视频引用。客户端本地路径只有在控制面也能授权读取时才可用。

```jsonl
{"name":"pa.search","arguments":{"query":"decision."}}
{"name":"pa.search","arguments":{"query":"video.decision."}}
{"name":"pa.execute","arguments":{"action":"decision.status","params":{}}}
{"name":"pa.execute","arguments":{"action":"video.decision.analyze","params":{"source":{"kind":"artifact_ref","artifact_ref":"artifact_example"},"preset_id":"short_form_retention"},"idempotency_key":"rough-cut-01"}}
```

每行是 `tools/call` 的 `params`。保留返回的 `plan_ref` 与 `version`。例如，将某段设为开场的拍板正文为 `{"rulings":[{"segment_id":"seg_001","action":"hook"}]}`，提交时使用实际片段 ID 和该计划的当前版本（HTTP `If-Match`）。409 表示版本已变化，应先读取 `GET /v1/media/video-decisions/:plan_ref` 再审阅。解决待定段并核对目标后，执行正文如 `{"target":"fcpxml","confirmed":true}`。每个独立写操作使用自己的幂等键。MCP 的 `idempotency_key` 与 `action` 同级。

默认输出面向人阅读，`--agent` 逐行输出 `key=value`，`--json` 的 stdout 只有一个封套，诊断走 stderr。从 CLI 的 `data` 或 MCP 的 `structuredContent.data` 读取下列业务字段。

- **评估。** `lares.gemini_decision_eval.v1` 按原题键返回 `results`，例如 `results.role.choice` 和 `results.role.confidence`。成功时 `usage.prompt_token_count` 是已知输入用量，`usage.candidates_token_count` 为 0。记账分 `ok | failed | unknown`，确定失败走错误响应，未知消费等待对账。
- **裁片。** `lares.video_cut_plan.v1` 的 `summary` 提供三区计数与费用估算，`execution_receipts` 记录执行结果。MP4 可查看 `output_artifact_ref`，交换工程可查看 `fcpxml_content` 或 `edl_content`。锁屏写入返回 423，扩展关闭返回 501。执行结果为 `unknown` 时，用 `POST /v1/media/video-decisions/:plan_ref/reconcile` 只读核对原操作。

## 7. 原生调研、哨兵与业务孵化

下表用于已集成该功能的部署。本分支已冻结 HTTP 数据契约。先用 `pa.search` 搜索 `research.`、`watch.` 或 `venture.`，按部署返回的动作卡核对参数。CLI 默认给出摘要，`--agent` 输出逐行 `key=value`，`--json` 返回结构化封套。[交付进度](../openspec/changes/lares-native-research-watch-venture-v1/tasks.md)

| CLI | MCP 动作 | HTTP 与操作结果 |
| --- | --- | --- |
| `pa research ingest <urls...>` | `research.batch_ingest` | `POST /v1/research/batch-ingest`。提交链接或原文，读取证据包的 `bundle_ref` 和逐项状态。 |
| `pa research rank <bundle_ref>` | `research.opportunity_matrix` | `POST /v1/research/opportunity-matrix`。从结果取 `matrix_ref` 和 `top_pick_ids`，按 `candidate_id` 查看来源和执行计划。 |
| `pa watch list` | `watch.list` | `GET /v1/watchers`。从 `items` 选定本 owner 的 `watch_ref`。 |
| `pa watch create` | `watch.create` | `POST /v1/watchers`。提供 `display_name`、`kind`、`url`，按需指定 `condition` 与 `on_change`。 |
| `pa watch check` | `watch.check` | `POST /v1/watchers/:ref/check`。根据 `check_ref`、`status`、`llm_tokens_used` 和 `actions_dispatched` 核对此次结果。 |
| `pa watch toggle` | 通过 CLI 或 HTTP 操作 | `POST /v1/watchers/:ref/toggle`。暂停或恢复后读取规则的 `state`。 |
| `pa venture preview` | `venture.preview` | `POST /v1/ventures/preview`。提供 `matrix_ref`、`candidate_id`，审阅 `task_titles`、成员、`watch_preview`、`routine_cron` 和 `approval_digest`。 |
| `pa venture launch` | `venture.launch` | `POST /v1/ventures/launch`。在 Tier-2 人工确认后提交相同选择、预览摘要、`confirmed: true` 和独立幂等键，保存孵化回执。 |

例如，先提交两个公开仓库，再将返回的 `data.bundle_ref` 赋给 `BUNDLE_REF`。以下两条命令分别用各自的幂等键标识一次操作。

```bash
pa research ingest https://github.com/n8n-io/n8n https://github.com/sindresorhus/awesome --idempotency-key scout-post-01 --json
pa research rank "$BUNDLE_REF" --idempotency-key scout-matrix-01 --json
```

没有本机 CLI 时，以下每行是一次 MCP `tools/call` 的 `params`。发现动作后，从规则列表取得真实的 `watch_ref` 再执行巡检。写动作的 `idempotency_key` 与 `action` 同级，业务字段放入 `params`。

```jsonl
{"name":"pa.search","arguments":{"query":"watch."}}
{"name":"pa.execute","arguments":{"action":"watch.list","params":{}}}
```

用 `GET /v1/research/matrices/:ref` 重读矩阵，用 `GET /v1/watchers/:ref/receipts` 核对巡检。孵化时将预览返回的摘要作为业务字段 `approval_digest` 回传。设备锁定返回 `423 Locked`。若提交后断线，先用 `GET /v1/ventures` 核对原 `idempotency_key` 和 `goal_ref`、`todo_refs`、`bot_ref`、可选 `team_ref`、`watch_refs`、`routine_refs`、`artifact_ref`；结果未知时继续只读对账。

## 8. Wave P1 商业操作

以下命令面向已集成商业运行时的部署。本分支冻结了 HTTP 和数据契约，CLI/MCP 接线及回执仍需在合流版本核验。使用当前 owner 的控制面。先用 `pa.search` 核对动作卡的 `required_params`、`cli_equivalent`、`exec_example` 和幂等要求，再用 `pa.execute` 调用。写操作要求幂等键时将 `idempotency_key` 放在 `action` 同级。[交付清单](../openspec/changes/lares-commercial-growth-launch-v1/tasks.md)

| CLI | MCP 动作 | HTTP 与操作结果 |
| --- | --- | --- |
| `pa license status` | `commercial.license.status` | `GET /v1/commercial/license` 返回计划、状态、有效权益、离线验签及宽限天数。 |
| `pa license activate <license_key>` | `commercial.license.activate` | `POST /v1/commercial/license/activate` 接收 `license_key`。粘贴完整签发串后重读状态，诊断与工单仅保留掩码信息。 |
| `pa pack trial <pack_id>` | `pack.trial` | `POST /v1/packs/:pack_id/trial` 可带 `sample_input`、`locale`。核对 `dry_run`、样例 Markdown 与已用次数。第四次免费试跑返回限额错误。 |
| `pa share create` | `share.create` | `POST /v1/shares` 需要 `kind` 和属于当前 owner 的 `source_ref`。仅下载文件时显式传 `publish_public_route: false`。成功返回 `share_ref`、DLP 报告、`standalone_html` 和按需生成的公开 URL。 |
| `pa share list` | `share.list` | `GET /v1/shares` 返回本 owner 的 `items` 和 `total`。部署尚未提供列表动作时用该只读接口。 |
| `pa share revoke <share_ref>` | `share.revoke` | `DELETE /v1/shares/:share_ref` 使用列表中的 `share_ref`。撤回后重新打开公开 URL 应得到 `410 Gone`。 |
| `pa roi` | `stats.roi_ledger` | `GET /v1/stats/roi-ledger?days=7` 返回窗口和假设、实际模型支出、估算节省金额及逐日序列。 |
| `pa audit procurement-kit` | `audit.procurement_kit` | `GET /v1/audit/procurement-kit` 返回部署模式、审计链核验与控制证据。对外交付使用 `redacted_markdown`。 |

已集成版本可用以下只读命令核对当前授权、分享与运营数据。

```sh
pa license status --json
pa share list --json
pa roi --json
pa audit procurement-kit --json
```

没有本机 CLI 时，每行是一次 MCP `tools/call` 的 `params`。先发现授权动作，再读取无需签发凭据的状态。查询分享时优先使用发现结果里的动作名。

```jsonl
{"name":"pa.search","arguments":{"query":"commercial.license"}}
{"name":"pa.execute","arguments":{"action":"commercial.license.status","params":{}}}
{"name":"pa.search","arguments":{"query":"share."}}
```

若试跑或发布后响应中断，先以 `GET /v1/packs/:pack_id/trial` 的 `last_receipt` 或分享列表对账。DLP 阻断时先处理命中项，锁屏返回 423 时先解锁。正式运行从服务端读取数据，演示须显式进入 mock 模式。[操作指南](./USER_GUIDE_UPGRADE.md#wave-p1-商业版操作)
