status: draft
owner: agent/lares
updated: 2026-11-22
openspec: openspec/changes/lares-agent-team-ux-v1

# 开发说明（client/personal-assistant）

Personal Assistant 统一客户端体验仓库（当前交付：共享契约与状态核心包 `packages/*` + 「调度台」Web 客户端 `apps/web`）。

## 工作区结构

- `packages/contracts`：对齐 `personal-assistant.v0.1` 与 `assistant.*.v1` 的只读契约类型、错误字典与未知枚举 fail-closed 解析器。
- `packages/client-core`：Snapshot + SSE Cursor 重同步状态机、`event_id`/`revision` 幂等去重、Tier 2 Digest 审批守卫、锁屏隐私脱敏选择器与安全本地偏好。
- `packages/api-client`：原生 `fetch` + SSE 客户端、`Idempotency-Key` / `If-Match` 请求头封装，以及显式 `?mode=mock` 契约派生场景引擎。
- `packages/ui-kit`：基于 Tailwind CSS v4 `@theme` 语义变量与 Radix UI 的无障碍原语、HUD 原语（`hud.tsx`）、多媒体查看器（`media.tsx`）与步骤轨（`replay.tsx`）。
- `apps/web`：React 19 + Vite + HashRouter Web 工作台（默认端口 `4238`）。

## 产品形态：调度台

首页是**调度台**：打开就知道现在该做什么、谁在干活、谁卡住了、活该派给谁。外壳是 HUD（左侧场景导航、顶部胶囊与 Agent 输入坞 `⌘J`、`Esc` 系统菜单、`⌘K` 命令面板）。

| 场景 | 路由 | 内容 |
| --- | --- | --- |
| 调度台（首页） | `#/dispatch?show=inbox\|live\|stale\|free&bot=<ref>` | 四个计数（等你处理 / 运行中 / 可能卡住 / 空闲可派，点一下即筛选）；收件箱按紧急程度排（运行审批 → 动作意图 → 方案 → 对账 → 24 小时内失败 → 待你确认交付），每行一个就地动作；运行中（10 分钟没动静标「可能卡住」，可停止）；最近结束；待派发队列（推荐空闲 Bot，一键派发）；Bot 负载（点 Bot 只看它的事，任务卡可拖到 Bot 行派发） |
| 会话 | `#/bots?c=bot:<ref>` / `?c=team:<ref>` | Bot 与群聊会话，「工作进程」面板，消息内嵌成果；输入框里选中的 `@提及` / `#待办` / 行首 `/命令` 直接染成芯片 |
| 任务回放 | `#/runs/<ref>` | 步骤轨、步骤卡、成果条；本次结束不等于目标完成 |
| 任务板 | `#/quests?tab=todos\|decide\|goals\|reminders` | 待办、等你决定、目标任务线、提醒 |
| 审计 | `#/audit` | 方案决策与记录 |
| 资产库 | `#/assets?tab=transcripts` | 图片 / 音频 / 视频 / 文档 / 代码 / 表格 / 链接查看器，会话档案 |
| 系统 | `#/system` | 安全开关、设备、连接器、偏好 |

旧路由（`#/base`、`#/runs`、`#/today`、`#/goals`、`#/approvals`、`#/library`、`#/archive`、`#/safety`）都会重定向到新场景；`#/base` 与其它未知路由回到调度台。

## 运行模式

1. **正式连接模式（默认）**：
   - 同源托管入口：由 `agent/personal-assistant` 直接提供 `apps/web/dist`，访问其端口根路径即可。
   - 独立前端开发代理模式：`bun run dev:live`，访问 `http://127.0.0.1:4238/`（代理 `/v1` 与 `/api/v1` 到本机控制面）。
   - 控制面未启动或能力未声明时，诚实展示阻断态，不混入演示数据。
2. **契约模拟验收模式（显式开发态）**：`http://127.0.0.1:4238/?mode=mock#/dispatch`。顶部胶囊常驻「模拟 · 非真实控制面」并可切换场景（正常闭环、空态、离线、锁屏脱敏、`unknown` 对账、`revision_conflict`、`events_lost`、`cursor_expired`、Tier 3 拦截、Pinax `ungrounded`、编队运营等）。
   - `scenario=agent_team_ops`：编队、subagent、步骤推进与成果落下；派发后约每秒推进一步。
   - `scenario=agent_team_legacy`：旧控制面，会话、步骤与成果能力阻断。

## 常用命令

```bash
cd client/personal-assistant
bun install
bun run dev
bun run typecheck
bun run lint
bun run test:unit
bun run build
bun run test:e2e
bun run verify
```
