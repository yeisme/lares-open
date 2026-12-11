## Why

调度台之后的界面仍是"冷表单"：没有群聊的社交感，没有可点击的实时舞台，Bot 的角色只是一行文字，市场只有 PromptApps。后端的 `social_workos_v2` 能力引入多空间、基因、群编排、市场、画布提案、任务租约和晨报，客户端需要对应的消费界面，并保持失败闭合。

## What Changes

- **S0 能力与契约消费。** `capabilities.features.social_workos_v2` 才显示新入口；`@pa/contracts` 的 bot_genome、live_stage、social_org、group_orchestration、marketplace、genui、canvas_collab、mission、rhythm、taste 解析器在客户端失败闭合（未知枚举回落、密钥剥离、locked 脱敏）。
- **S1 基因工坊。** 六层表单、懒加载 three.js 转台（复用 `ModelTurntable`，关闭即 dispose）、晋升提案卡。
- **S2 等距舞台。** strip 44px / split 220px / theater 全屏；六个区；拖放指派；减少动效降级；新增 `#/stage`。
- **S3 空间与群聊。** 空间切换器与公司/家庭/小镇皮肤和面板；仪式 chip、私语栏、熔断横幅、裁决卡。
- **S4 GenUI 与画布。** 八张白板卡 `GenUiRenderer`；纯函数块级 diff；双光标画布、`⌘K`、`[ ] A X`、修订滚动条、Tier 2 外部写回门。
- **S5 任务、市场与节律。** `#/quests` 三视图与租约条；`#/market`（`#/apps` 重定向）与面试抽屉；晨报/小记/口味中心；桌面胶囊 360×64；移动 390。
- 规格文档：`docs/design/social-workos-v2-ui-spec.md`。

## Impact

- `packages/client-core`、`packages/api-client`、`packages/ui-kit`、`apps/web`、`apps/mobile`、`desktop/`。
- 不新增依赖；不改变既有 `#/dispatch`、`#/bots`、`#/quests` 的默认行为（能力未声明时保持原样）。
- 后端合同来自 `agent/personal-assistant` 的 `personal-assistant-social-workos-backend-v2`；本变更不创建后端实现，未执行的联调标记 `INTEGRATION_PENDING`。
- 不恢复 yeisme-workbench、scaena-studio，不引入 open-connector。
