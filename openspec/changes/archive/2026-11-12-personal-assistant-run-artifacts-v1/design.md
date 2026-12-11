# 设计：assistant.run_artifacts.v1

## 能力

```json
{ "features": { "run_steps": true, "artifacts": true },
  "limits": { "max_artifact_bytes": 8388608 } }
```

## 实体 `assistant.run_step.v1`

| 字段 | 说明 |
| --- | --- |
| `schema` | `assistant.run_step.v1` |
| `step_ref` / `run_ref` / `seq` | 身份；`seq` 在 Run 内从 1 单调递增 |
| `kind` | `plan \| think \| search \| read \| tool_call \| write \| approval_wait \| handoff \| subagent \| output`；未知值客户端按通用步骤显示 |
| `title` | 安全摘要，≤120 字；不得含原始提示词、推理、凭据、provider 载荷 |
| `status` | `running \| done \| failed \| skipped \| unknown`；`unknown` 只允许对账 |
| `started_at` / `ended_at?` | ISO 时间；`running` 时无 `ended_at` |
| `tool_name?` | 工具名（安全标识，如 `web.search`） |
| `artifact_refs` | 本步产出的成果 ref 列表 |
| `source` | `hermes`（运行时上报，fake 模式模拟）\| `control_plane_synth`（控制面按 Run 状态合成） |

Run 投影新增可选 `step_summary: { current_kind?, current_title?, done, total?, source }`；`total` 只在脚本已知时给出。

## 实体 `assistant.artifact.v1`

| 字段 | 说明 |
| --- | --- |
| `schema` | `assistant.artifact.v1` |
| `artifact_ref` | 身份 |
| `kind` | `image \| audio \| video \| document \| markdown \| code \| table \| web_link \| file`；未知值客户端按 `file` 显示 |
| `title` / `mime` / `size_bytes` / `created_at` | 元数据 |
| `run_ref?` / `step_ref?` / `bot_ref?` / `team_ref?` / `goal_ref?` | 归属 |
| `sensitivity` | `public \| private` |
| `preview` | `width?`、`height?`、`duration_ms?`、`peaks?`（0–1，≤64 个）、`excerpt?`（≤280 字）、`language?`、`row_count?`、`site?`、`url?`（仅 web_link） |
| `content_path` | 固定 `/v1/artifacts/{ref}/content`；`web_link` 没有内容时仍给出（返回 404 `no_content`） |

设备锁定时，`private` 成果在快照、列表与详情中省略 `preview.excerpt` 与 `preview.peaks`。

## 路由

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/v1/runs/{ref}/steps` | `{ run_ref, steps, step_summary }`，按 seq 升序；跨用户 404 |
| GET | `/v1/artifacts` | `?run_ref=&bot_ref=&team_ref=&kind=&cursor=&limit=`（默认 50，上限 100），按 `created_at` 降序；`{ artifacts, next_cursor }`；未知 kind 400 |
| GET | `/v1/artifacts/{ref}` | 单个成果；跨用户 404 |
| GET | `/v1/artifacts/{ref}/content` | 内容；支持单段 `Range: bytes=a-b`（206 + `Content-Range`，越界 416）；`X-Content-Type-Options: nosniff`；SVG/HTML 加 `Content-Security-Policy: sandbox`；`private` 且设备锁定时 423 `device_locked`；`Cache-Control: private, max-age=300` |

所有路由按 owner 隔离；内容路由在 dev_owner 模式下可用 `?user_ref=`（供 `<img>` / `<audio>` 直接引用）。

## 会话附件

`assistant.chat_message.v1` 新增可选 `attachments: artifact_ref[]`。fake 模式 Bot 回复按关键词附带一个成果（图 / 音 / 视频 / 表 / 代码，否则 Markdown 笔记）。

## 事件

- `run.step_started` / `run.step_finished`：aggregate=run_ref，correlation 含 `run_ref`、`goal_ref`、`owner_ref`（及 `team_ref`、`parent_run_ref`）；data：`{ step_ref, seq, kind, status, title }`。
- `artifact.created`：aggregate=artifact_ref，correlation 同上并含 `artifact_ref`、`bot_ref?`；data：`{ kind, title, run_ref?, step_ref? }`。

## fake 模式脚本

`HERMES_MODE=fake` 时，`startRun` 受理后按脚本推进步骤（每步约 0.8–2s，`fakeStepDelayMs` 可调，测试设小值）：

- lead / 派发：计划 → 搜索 → 阅读 → 调用工具（产出图片）→ 写作（产出 Markdown 报告）→ 输出（产出音频或表格）。
- researcher / 子 Agent：搜索（产出网页链接）→ 阅读 → 写作（产出表格）→ 输出。

脚本结束时 Run 置 `completed`，summary 写「本次结束」，发 `run.status_changed`；Goal 不变。Run 被停止或进入非活动状态后，脚本停止并把运行中的步骤记为 `skipped`。

## 真实模式合成步骤

非 fake 模式下，控制面监听本 Run 的状态变化：受理 → `plan`「控制面受理」done；`running` → `tool_call`「Hermes 运行中」running；终态 → 运行中步骤结束（completed→done，failed/cancelled→failed/skipped，unknown/reconcile_required→unknown），再追加 `output`「本次结束」。全部 `source = control_plane_synth`。不合成成果。

## 媒体夹具

`fixtures/media/` 含 PNG×4、SVG×1、WAV×1、MP3×1、MP4×1（5s）、Markdown×2、代码×1、CSV×1，以及 `catalog.json`（kind、mime、title、preview 元数据，peaks 由生成脚本计算）。每个文件 ≤200KB。种子数据为已有种子 Run 生成步骤与成果，让基地与成果库开箱可见。
