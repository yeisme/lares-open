# Design: personal-assistant-bot-hub-v1

## 参考

- xAI「Introducing Grok Bot」、`x.ai/bot` 产品页与「Team Bots」公告：一份工作一个 Bot、会话即管理面、Bot 有自己的电脑、群里由组长分派并在消息流中留下交接与派生。
- 截图存于 `temp/grok-ref/`（不入库）。

## 布局

| 区域 | md 以下 | md–xl | xl 以上 |
| --- | --- | --- | --- |
| 会话列表 `bots-list` | 无 `c` 参数时整屏 | 320px 常驻 | 320px 常驻 |
| 会话 `bots-thread` | 选中后整屏，带「返回会话列表」 | 自适应 | 自适应 |
| 电脑 `bots-computer-pane` | 对话框 | 对话框 | 384px 侧栏，可收起 |

`/bots` 在 AppShell 中为 full-bleed：根容器 `h-dvh`，会话自己滚动，输入条永远在视口内；检查器在本页隐藏。

## 数据流

- 列表只读快照：`snap.bots`、`snap.agent_teams`。红点只来自 Bot `blocked/unknown`、编队受阻 Run 或预算用尽。
- 会话：`loadChat({kind, ref})` 按 `[threadKey, chatVersions[key]]` 重拉。`chat.message_posted` 等事件只递增版本号，不在客户端拼接消息。
- 发消息：`postChat` 带 `Idempotency-Key`；成功后清空输入，最后一条用户消息下显示投递状态（queued 文案明确「排队 ≠ 完成」），30 秒内显示「正在想」。
- 新建：`createBot` 带幂等键，成功后打开新会话。编辑：`updateBot` 带 `If-Match` 与幂等键。

## 不变量

- Run 卡只显示「本次结束」，并注明「Run 结束不等于目标完成」。
- unknown Run 只给单步对账，没有重试按钮。
- 输入条在锁屏、写入开关关闭、Bot 忙碌、编队未激活时禁用并说明原因。
- 未声明 `features.bot_chat_history` 时显示「会话记录未由控制面声明」，不渲染输入条，不回退演示数据；未声明 `bot_create` 时新建按钮禁用。
- 锁屏时消息正文与列表预览被遮蔽。

## 视觉

- 新增 token：`bubble`、`attention`、`bot`（由 `--bot-hue` 驱动的头像色）。头像色相避开橙色。
- 原语（`packages/ui-kit/src/bots.tsx`）：`BotAvatar`、`StackedAvatars`、`GroupAvatar`、`ChatBubble`、`SystemEventLine`、`HandoffChip`、`ThinkingDots`、`ChoiceChips`、`Composer`。
- 动效只有气泡入场与思考点，reduced-motion 下即时出现。
