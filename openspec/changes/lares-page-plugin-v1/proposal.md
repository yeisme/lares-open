# Lares Page Plugin v1

## Why

Lares 当前有 39 条硬编码路由。新增页面必须修改宿主代码、导航和渲染器，无法由应用安装新的页面能力。Workbench 已有三栏设计，却没有稳定的可导航入口，使用者不能从工作组直接进入它。

## What changes

本 change 把新增页面定义为受控 page slot 插件能力。插件通过两条路径注入页面，优先使用不执行代码的 declarative 页面，需要自定义交互时使用 allow-scripts iframe 中的 sandbox 页面。页面插件由 GET /v1/page-slots 返回，前端通过 PageSlotRegistry 解析 /p/:pluginId/:pageId? 路由并合入工作组导航。

Workbench 保持内置页身份，转正为工作组首位、label 为 工坊。它不通过插件替换宿主页面。示例 sandbox 插件 lares-example-apparatus-lab 只作为装置样板，证明第三方可以增加页面。

## Scope

- P0 后端注册、校验、配额和权限过滤。
- P1 PageSlotRegistry、导航合并、管理面板和降级。
- P2 declarative block 渲染与 sandbox iframe 通信。
- P3 装置实验室示例插件样板。
- capability 规格位于 specs/page-plugin/spec.md。

## Non-goals

- 不允许插件注入任意 React 组件，不做 React 热加载。
- 不把 39 条内置路由整体插件化。
- 不改变既有 tokens 或 Tailwind 值。
- 不让插件直接访问控制面 API、cookie、宿主 DOM 或同源存储。

## Dependencies and owner

Owner 是 agent/lares。页面契约以 docs/design/page-plugin.md 为唯一字段来源。Workbench 的三镜头选择上下文以 docs/design/workbench-ia.md 为真源。实现必须沿用既有权限校验、postMessage 通道和 iframe sandbox 守卫。
