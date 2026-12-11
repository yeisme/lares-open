status: draft
owner: agent/lares
updated: 2026-11-22
openspec: —

# P1 列表行与卡片主按钮审计

审计范围为 Web 源码中的列表行、卡片动作区和同类工具栏。逐一核对实心 Button、Keycap 和自带实心样式的链接或按钮，并结合条件分支、列表数据和桌面能力判断按钮能否同时出现。表单提交区不在本规则范围内。

| 位置 | 同行触发条件 | 收敛决定与理由 |
| --- | --- | --- |
| [待办详情侧栏 · TodoSideView](../../../apps/web/src/components/tasks/TodoSideView.tsx) | 可派发的待办同时允许「指派并开工」和「标记完成」，原来两项都是实心。 | 派发保留实心，手动标记完成用描边。没有派发入口时，完成仍可作为主动作。状态未知时保留「对账」为唯一主动作。 |
| [桌面端口转发 · PortForwardsPane](../../../apps/web/src/pages/fleet/PortForwardsPane.tsx) | 活跃 HTTP／WS 转发已有本机绑定，且工作区提供预览时，「工作区预览」和「解绑本机」原为实心。 | 工作区预览保留实心。无工作区预览入口时，以「浏览器打开」为主。绑定和解绑统一用描边，悬停说明本机绑定的影响。 |
| [Bots 会话工具栏 · ThreadHeader](../../../apps/web/src/pages/bots/BotsPage.tsx) | 非纯聊天分栏与电脑面板可同时激活，两个开关都曾用实心显示激活。 | 分栏改为带选中态的幽灵按钮，保留按下状态和原有提示。电脑面板维持现有强调。 |

| 静态检查发现的可疑形态 | 核对与处理 |
| --- | --- |
| [待办列表](../../../apps/web/src/components/tasks/TodoRow.tsx)和[卡片](../../../apps/web/src/components/tasks/TodoCard.tsx) | 「确认完成」只在待复核状态出现，派发只在待开始或受阻状态出现。把主动作从循环中提取，保留相关状态的原有主动作。 |
| [审计决策与审批卡](../../../apps/web/src/pages/audit/DecideCards.tsx) | 多选时只采纳所选方案，原单选分支虽然使用循环却最多渲染一次。合并为一个「采纳」按钮。审批卡仍以「批准」为唯一实心动作，拒绝继续保留风险提示。 |
| [通知审批行](../../../apps/web/src/app-shell/NotificationCenter.tsx) | 每条通知最多对应一个审批和一个暂缓目标。直接取出这两个动作，保留「批准」为实心、「暂缓」为幽灵。 |
| [管家预算预设](../../../apps/web/src/pages/system/StewardWizard.tsx) | 单选预设原来借用主按钮样式表达选中。改用描边和选中态，步骤的「继续」仍是主动作。 |

## lint 守卫

从仓库根目录执行以下命令。

~~~sh
node apps/web/scripts/check-primary-actions.mjs
node apps/web/scripts/check-primary-actions.mjs --self-test
~~~

`bun run lint` 自动运行同一检查。守卫从 JSX 识别表格行、列表项、Row/Card 组件、可识别的测试 ID 和横排容器。多层组件或不易识别的布局可以在承载按钮的行上加 `data-primary-actions`。独立行分别检查，表单提交区跳过。违规输出文件、行容器行号和按钮行号，进程返回 `1`。

条件分支按字面量比较及布尔互斥检查。守卫能追踪同文件的局部 JSX 常量和 `.map()` 渲染。通过组件属性、跨文件组件或复杂样式计算生成的动作需要在其定义处保留可识别的行容器。需要互斥的主动作优先通过一个 JSX 按钮或显式分支表达。
