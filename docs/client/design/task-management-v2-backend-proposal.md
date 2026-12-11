status: superseded
owner: agent/lares
updated: 2026-11-19
openspec: —

# 任务管理 v2：后端提案

状态：`INTEGRATION_PENDING`。客户端合同、HTTP 传输与 mock 已实现；`agent/personal-assistant` 未改。真实 BFF 不声明下面的 capability 时，客户端对应入口隐藏，行为与 v1 相同。

## Capability（`features.*`，缺省 false）

| 名称 | 打开的界面 |
| --- | --- |
| `todo_projects` | 项目树、分区、项目设置、项目 / 分区列与分组 |
| `todo_subtasks` | 子任务缩进、进度、父任务链接 |
| `todo_schedule` | 时间线、开始日期列 |
| `todo_props` | 项目属性定义与属性列、表单式新建 |
| `todo_breakdown` | 「让助手拆解」（还需 `todo_subtasks`） |
| `todo_view_describe` | 「一句话描述视图」走助手（否则本机关键词理解） |

## `TodoItem` 新可选字段

| 字段 | 规则 |
| --- | --- |
| `project_ref` / `section_ref` | 分区必须属于该项目；换项目时清分区 |
| `parent_ref` | 只允许一层；父任务不能是子任务；不能把有子任务的任务设为子任务 |
| `start_at` | ISO 时间；不能晚于 `due_at` |
| `props` | `Record<string, string\|number\|boolean>`，键 ≤20，须在项目 `prop_defs` 里，字符串 ≤200 |
| `completed_at`（建议新增） | 完成时写入；统计目前用 `updated_at` 近似 |

旧字段与语义不变；`goal_ref` 仍表示目标。

## 端点

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/v1/todo-projects` | `{ projects: TodoProject[] }` |
| POST | `/v1/todo-projects` | `Idempotency-Key`；`{ project }` |
| PATCH | `/v1/todo-projects/:ref` | `If-Match: <revision>`；409 `revision_conflict` |
| DELETE | `/v1/todo-projects/:ref` | `If-Match`；项目内任务移回收件箱并返回受影响任务 |
| POST | `/v1/todos/:ref/breakdown` | body `{ hint? }` → `TodoBreakdownProposal { todo_ref, steps[{title,priority,assignee?,due_at?}] ≤12, note? }`；**不落库**；子任务 / 笔记 400 `invalid_argument` |
| POST | `/v1/todo-views:describe` | body `{ text }` → `TodoViewProposal { name, query, layout?, group_by?, sort_by?, sort_dir?, show_done?, note? }`；`query` 用客户端过滤语法；不得含任务内容 |
| POST | `/v1/todos:batch`（可选） | 批量 patch，每项带 revision，逐项返回结果；当前客户端逐条 PATCH |

`TodoProject`：`{ project_ref, name, color(语义色名), icon?, parent_ref?, sections[{section_ref,name,rank}], prop_defs[{key,label,type:text|number|select|checkbox|date,options?}] ≤20, archived, revision }`。

## 错误

沿用现有：400 `invalid_argument`（带可读 message，客户端原样显示）、404、409 `revision_conflict`（客户端回滚并提示刷新）、423 锁屏。创建类请求按 `Idempotency-Key` 重放返回同一结果。

## 拆解与描述的模型调用

拆解与描述都只返回提案，由客户端预览、用户批准后才调用已有的创建 / 保存路径；服务端不得在这两个端点里写任务或视图。模型输入只含该任务的标题 / 说明（拆解）或用户这句话加可选的 Bot / 项目 / 标签名（描述）。
