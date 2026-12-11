# Personal Assistant Bots 会话中心（Grok Bot 式多 agent 管理）

## Why

监控室能看见 agent，但「和 agent 打交道」的入口仍是表格与卡片，像一个打包的 HTML 演示。参照 xAI Grok Bot / Team Bots 的交互（每个 Bot 一份工作、一对一会话、多个 Bot 在群里由组长分派、每个 Bot 有一台「电脑」可以看它在跑什么），客户端需要一个以会话为中心的多 agent 管理面。根级合同 `openspec/changes/personal-assistant-bot-hub-v1/`（`assistant.bot_hub.v1`）已经给出会话记录、发消息、新建与编辑 Bot。

## What Changes

- 新增 `#/bots` 并设为默认首页：左边是 Bot 与群聊（编队）列表，中间是会话，右边是「电脑」面板（xl 以上常驻，以下改为对话框）。
- 会话把控制面事件渲染为审批卡、Run 卡、交接条与系统事件行；发消息带幂等键，不乐观追加，由 `chat.*` 事件触发重拉。
- 新建 Bot（名字 + 一份工作）与编辑 Bot（If-Match）；群聊里可派发任务给组长，电脑面板可暂停/恢复编队、停止 Run、派生 subagent、对 unknown 单步对账。
- 视觉改为 Grok 式：暖白表面、黑色胶囊主按钮、圆形色相头像、左灰右黑的气泡、胶囊输入条；仍只走 `@theme` 语义 token。
- `packages/contracts` / `bff-client` / `client-core` 增加会话类型、调用与 mock 会话引擎（`MockBotHub`）。

## Capabilities

### New Capabilities

- `bot-hub`：定义 Bots 会话中心的投影、写入与阻断规则。

### Modified Capabilities

无 stable spec 修改；首页由 `#/today` 改为重定向到 `#/bots`，原路由全部保留。

## Impact

- 只改 `client/personal-assistant/**`。合同真源在根级 `openspec/changes/personal-assistant-bot-hub-v1/`，后端在 `agent/personal-assistant` 的同名变更中实现。
- 不推送、不部署、不做真实外部写入。
