## Why

根级合同 `personal-assistant-bot-appearance-v1` 要求控制面存储 Bot 的角色外观与自定义动作，并允许通过 `PATCH /v1/bots/{ref}` 修改它和 `avatar_hue`。

## What Changes

- `src/appearance.ts`：严格校验器 `validateAppearance`。
  - 校验枚举、数值边界、动作、轨道、关键帧和绑定，大小上限 16KB；可选字段补默认值，多余字段丢弃。
  - 任何违规都返回 `400 invalid_argument`。
- `updateBot` 接受 `appearance`（传 `null` 表示清空）和 `avatar_hue`（0–359 的整数）。有变化时修订号递增，并发出 `bot.updated` 事件，`changed` 里带字段名；无变化时不产生写入。
- 能力 `features.bot_appearance = true`。
- 种子数据：为 Hermes 管家和 Pinax 档案员各设置一套示例外观，管家附带一个自定义动作「挥手致意」。

## Impact

- 持久化保存整个 Bot 对象，不需要迁移；旧数据没有 `appearance` 字段，也能照常读取。
- 外部 Bot 不可编辑（`permission_denied`）；跨用户访问返回 `404`。
