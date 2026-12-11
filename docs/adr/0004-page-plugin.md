status: frozen
owner: agent/lares
updated: 2026-11-20
openspec: openspec/changes/lares-page-plugin-v1

# ADR 0004：页面插件扩展路径与配额

## 决策

页面以插件形式扩展，新增页面通过 page slot 注册，优先走 declarative JSON，需要自定义渲染时走 sandbox HTML。Workbench 保持内置页身份，挂在「工作」组首位并使用 label「工坊」。单插件最多 8 页，全局最多 32 页。

## 为什么页面以插件形式扩展

当前 39 条路由硬编码在宿主内，新增页面必须改路由、导航和渲染器。page slot 把新增页面变成可校验、可启停、可卸载的安装单元，让内置页面保持稳定，也让第三方页面能够沿既有权限和降级边界接入。Workbench 不转成插件，因为它是宿主的正式三栏工作表面。

## 为什么只有两条路径

Declarative 页面覆盖看板、清单、报表、时间线、指标、受控表单和文档，且不执行插件代码，默认安全。Sandbox 页面覆盖自定义交互、图表和装置可视化，通过 iframe sandbox=allow-scripts、无同源、无 cookie、无宿主 DOM 和 postMessage 权限过滤隔离风险。开放任意 React 热加载会暴露 context、全局状态和 cookie，等价于拆掉宿主安全边界，因此不采用第三条路径。

## 为什么配额是 8/32

单插件 8 页足以覆盖一组连贯功能，超过后会把一个插件变成侧栏中的完整产品。全局 32 页为所有插件保留扩展空间，同时避免导航和管理面板成为垃圾场。工作组侧栏另有 8 项可见上限，超出折叠到更多插件页。提高配额必须经管理面板和新的容量评估，不由单个插件自行突破。

## 影响

服务端必须校验 page_id、slot_ref、icon、layout、block type、权限词、HTML 红线和配额。前端未知插件页、停用页和 page-slots 超时都必须 fail-closed 到内置页。字段和错误码以 docs/design/page-plugin.md 为唯一契约来源。
