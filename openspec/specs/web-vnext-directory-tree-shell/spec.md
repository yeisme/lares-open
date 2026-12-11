# web-vnext-directory-tree-shell Specification

## Purpose

规定 Web 用户如何从能力台定位 Bot、编队及待决事项，以及固定画布在窄屏、数据缺失和不可信预览条件下的行为。

## Requirements

### Requirement: 单一目录树与稳定的导航标识

Web 根路由和未知路径 SHALL 落到 `/bots`。桌面 SHALL 使用单一 256px 目录树，五个主入口与系统入口使用 `nav-inbox`、`nav-bots`、`nav-agents`、`nav-connectors`、`nav-assets`、`nav-system`。嵌套项 MUST 使用 `tree-*`，Fleet 保持叶节点。

#### Scenario: 从能力台进入编队
- **WHEN** 用户从根入口选择目录中的编队成员
- **THEN** 在同一壳层打开成员的工作区，收件箱仍为第一导航项。窄桌面使用 52px 图标轨，手机提供目录抽屉及 4+1 导航。

### Requirement: 双槽固定画布与产品工作区

Two-Slot Fixed Stage SHALL 只承载主画布和至多一个上下文抽屉。`/bots` 的 Living Bot Capability Deck SHALL 展示控制面返回的能力与运行状态，待人工处理时提供决策入口。`/teams/:ref` 的 Swarm Command Room SHALL 提供按角色分组的成员、Compact HUD、协作仪式和共享黑板。

#### Scenario: 查看上下文时保留当前任务
- **WHEN** 用户从编队打开黑板，再打开另一份上下文
- **THEN** 新内容占用同一个抽屉槽，主画布保持可辨认。Bot 与编队页不另建第二棵导航树或自由窗格。

### Requirement: 纯 SVG 遥测与 UI 债门禁

`/stats` SHALL 以 SVG 呈现用量、可靠性与预算投影，标识数据缺口。Web 壳层 MUST 排除旧 3D 场景、ECharts 和自由窗格引擎依赖。UI 债扫描中，任何一项超出已签入基线 MUST 使门禁失败。

#### Scenario: 轻重主题及高密度能力台
- **WHEN** 以 30 个以上 Bot 检查 1440、768、390px 视口并在浅色、深色主题检查核心路由
- **THEN** 能力台无需 WebGL 或 canvas，页面无横向溢出；遥测使用可读标签，颜色对比接受 Axe 检查。

### Requirement: Fleet 按需终端与预览 Origin 隔离

Web SHALL 仅在 Fleet 终端透传场景按需加载 xterm 并提供栅格回退。服务预览 MUST 使用隔离的预览 Origin 和无 `allow-same-origin` 的沙箱。

#### Scenario: 在 Fleet 打开被转发的服务
- **WHEN** 用户打开服务预览
- **THEN** 预览文档的有效 Origin 为 null，无法读取 Hub 的 `pa_session`、localStorage 或父窗口文档。打开普通 Bot 页面无需加载终端。
