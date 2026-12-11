# 设计：Lares Page Plugin v1

## Context

页面扩展需要在不复制宿主安全边界的前提下减少改代码。现有契约定义了 page slot、两种 kind、声明式 block 白名单、sandbox 通信、权限过滤、启用状态和 8/32 页配额。本设计不另创字段。

## 两条路径的取舍

### Declarative 优先

declarative 插件只提交 JSON，由宿主渲染 table、board、timeline、metrics、form、doc 六类白名单 block。它不执行插件代码，适合看板、清单、报表和受控表单，因此是默认路径。未知 block 不静默丢弃，显示未接入占位并记录控制台信息。

### Sandbox 受控补充

sandbox 插件提交单文件 HTML，宿主放入 iframe sandbox=allow-scripts。禁止 allow-same-origin、script src、外链 CDN 和宿主 DOM 访问。宿主通过 postMessage 注入已授权数据，插件只能发送 intent 请求。需要自定义交互、图表或装置可视化时才使用这条路径。

判定规则是能声明就不写代码，需要自定义渲染才使用 sandbox。

## 为什么不做 React 热加载

任意 React 组件可以接触 context、全局状态、cookie 和宿主生命周期。一个恶意插件即可突破全站边界，也会与只允许 allow-scripts 的 iframe 纪律冲突。React 热加载还会把插件版本、依赖、卸载和错误隔离变成宿主运行时问题。两条受控路径足以覆盖当前页面类型，故不开放组件注入。

## 数据流与边界

```mermaid
flowchart LR
  User[用户] --> Nav[工作组导航]
  Nav --> Registry[PageSlotRegistry]
  Registry --> Route[/p/:pluginId/:pageId]
  Route --> Declarative[DeclarativeRenderer]
  Route --> Sandbox[iframe sandbox=allow-scripts]
  API[GET /v1/page-slots] --> Registry
  Policy[服务端校验与权限过滤] --> API
  Policy --> Quota[8 per plugin / 32 global]
  Host[宿主授权数据] -->|postMessage data-feed| Sandbox
  Sandbox -->|postMessage intent| Host
```

服务端只返回 state=enabled 的 slot。disabled 或 faulted 不出现在列表中，深链需要显示页面已停用。manifest permissions 逐条校验，未授权字段不注入。插件不能直连控制面 API。

## 配额与安全边界

- 单插件最多 8 页，全局最多 32 页，超过时返回 page_slot_quota_exceeded。
- page_id 和 slot_ref 必须唯一，icon、layout、block type 和权限词必须命中白名单。
- sandbox entry_html 最大 256 KB，禁止 script src 和外链。
- iframe 只允许 allow-scripts，禁止 allow-same-origin。
- 数据只沿宿主到插件的 data-feed 方向注入，插件到宿主只发送 intent。
- 工作组侧栏最多显示 8 个插件页，超出折叠到更多插件页。隐藏偏好只在本地保存。
- page-slots 超时或 404 时只显示内置页，不阻塞也不弹错误对话框。

## Workbench 与插件边界

Workbench 是转正的内置页，挂在工作组首位并标记为 工坊。示例 sandbox 插件 lares-example-apparatus-lab 复用装置视觉进入 iframe，用于验证第三方扩展能力。内置 Workbench 不被插件路由替换。

## 回滚与演进

先以 capability 或 feature flag 隔离页面插件读取和导航合并。关闭能力后保留内置页，路由未知状态回到入口。服务端配额和 sandbox 红线保持 fail-closed，任何字段扩展必须沿既有契约演进并补兼容读取。
