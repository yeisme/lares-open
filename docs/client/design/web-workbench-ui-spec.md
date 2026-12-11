status: frozen
owner: agent/lares
updated: 2026-12-08
openspec: openspec/changes/lares-web-vnext-beeswarm-v1

# Lares Web vNext 工作台 UI 规格

本规格覆盖 Web 能力台、团队协作与 Fleet 预览。控制面拥有业务状态；界面以选择器订阅投影。旧工作台的 3D 办公场景、ECharts、自由窗格和浮窗布局已经退场。[ADR 0010](../../adr/0010-web-vnext-directory-tree-and-beeswarm.md) · [OpenSpec 变更](../../../openspec/changes/lares-web-vnext-beeswarm-v1/)

## 导航与画布

| 表面 | 可验证行为 |
| --- | --- |
| 路由 | 根入口与未知地址进入 `/bots`。收件箱保留首个导航位。旧 `/dispatch`、`/workbench` 书签转到 `/inbox`；`/automation` 转到 `/agents?mode=automation`。 |
| 目录树 | 桌面展开宽 256px，窄桌面为 52px。五个主分支与系统入口使用 `nav-inbox`、`nav-bots`、`nav-agents`、`nav-connectors`、`nav-assets`、`nav-system`，所有嵌套项使用 `tree-*`。Fleet 作为树叶出现。 |
| 主区 | TwoSlotStage 保持一个主画布和至多一个右侧抽屉。打开另一上下文替换现有抽屉，关闭后继续当前任务。Bot 或编队页面共用同一目录树。 |
| 手机 | 390px 保留收件箱、Bots、Agents、资产四个常用项与「更多」入口。页面可纵向滚动，30 个 Bot 的能力台不得产生横向页面滚动。 |

## 页面任务与反馈

- **Bot 能力台**。卡片与紧凑列表均支持定位 Bot；待拍板或状态不明的事项可直达收件箱。1:1 工作区显示蜂群、外部受控或无痕上下文。
- **编队指挥室**。默认单行 Compact HUD 为对话保留空间。角色、黑板与决策位于同一抽屉；主动唤醒单独选择，发出后按成员呈现入队、跳过或待裁决回执。
- **收件箱和遥测**。Tier 2 审批先展示待批准内容。未知执行提供只读对账；费用、预算及趋势缺数据时标明缺口。`/stats` 用带标签的纯 SVG 表达趋势、可靠性与预算。
- **Fleet**。终端透传按需加载 xterm，保留栅格视图。服务预览必须隔离 Hub Origin，并使用无 `allow-same-origin` 的 iframe 沙箱。
- **商业引导**。R6 的引导由用户打开。运行时自检、配置包导入和安全确认分别呈现真实读取或写入结果；只有 `?mode=mock` 可展示演示数据。

样式沿用语义 token。每张卡片或行至多一个主操作，交互保留键盘焦点与减少动效支持。R5 门禁检查双主题对比度、预览隔离、能力台多视口与 UI 债计数。[设计系统](../design-system.md) · [发布验证](../../operations/cicd-and-release.md)
