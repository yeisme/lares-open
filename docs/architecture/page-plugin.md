status: draft
owner: agent/lares
updated: 2026-11-22
openspec: —

# 页面插件架构

> 本文件证据等级：E2（架构与仓内实现对照）。
> 采集时间：2026-11-20。实现状态以代码、测试和提交证据为准，未知项保留为未知。

本架构以 [页面插件设计](../design/page-plugin.md) 为字段与安全契约，并与 [ADR 0004](../adr/0004-page-plugin.md)、[页面插件 OpenSpec](../../openspec/changes/lares-page-plugin-v1/proposal.md) 交叉引用。页面插件只能通过声明式 block 或无同源 sandbox iframe 进入宿主，不能注入任意 React 组件。

## 分层与渲染路径

```mermaid
flowchart TB
    Shell[宿主壳\nApp / AppShell / 内置导航]
    Registry[PageSlotRegistry\n缓存 revision、enabled slots、降级状态]
    Route[/p/:pluginId/:pageId?\nPluginPageRoute]
    Host[PageHost\n页面头部与状态边界]
    Declarative[声明式路径\nJSON blocks → block renderer]
    Sandbox[沙箱路径\niframe sandbox=allow-scripts]
    Blocks[table · board · timeline\nmetrics · form · doc]
    Frame[PluginSandboxFrame\nsrcDoc + postMessage 边界]
    Control[控制面\nGET /v1/page-slots]
    Policy[服务端校验与权限过滤\n状态、白名单、配额、HTML 红线]

    Shell --> Registry
    Control --> Registry
    Registry --> Route
    Route --> Host
    Host --> Declarative
    Host --> Sandbox
    Declarative --> Blocks
    Sandbox --> Frame
    Control --> Policy
    Policy --> Control
```

宿主壳拥有内置路由、工作组导航和锁屏边界。`PageSlotRegistry` 只接受 `schema === lares.page_slots.v1` 的快照，保留 `revision`，只向路由暴露 `state === enabled` 的 slot。`PageHost` 决定两条渲染路径，未知 `kind`、`layout` 或 block 必须显示升级占位。沙箱 iframe 的属性必须恰为 `sandbox=allow-scripts`，不允许 `allow-same-origin`。

## 数据流与生命周期

```mermaid
sequenceDiagram
    participant User as 用户
    participant Shell as 宿主壳
    participant API as GET /v1/page-slots
    participant Registry as PageSlotRegistry
    participant Route as /p/:plugin/:page
    participant Host as PageHost
    participant Plugin as 插件沙箱

    User->>Shell: 打开工作组或深链
    Shell->>Registry: load()
    Registry->>API: GET，带同源凭据
    API-->>Registry: schema、revision、enabled slots
    Registry-->>Shell: 导航合并或内置页降级
    User->>Route: 点击插件页
    Route->>Registry: resolve(pluginId, pageId)
    Registry-->>Route: slot 或不存在/停用状态
    Route->>Host: 渲染 PageHost(slot)
    Host->>Plugin: data-feed postMessage（仅获授权字段）
    Plugin-->>Host: intent postMessage（待宿主校验）
```

插件生命周期和页面投影共享同一状态机。

```mermaid
stateDiagram-v2
    [*] --> installed: install
    installed --> enabled: enable
    enabled --> disabled: disable
    disabled --> enabled: enable
    enabled --> killed: kill
    disabled --> killed: kill
    enabled --> rolled_back: rollback
    disabled --> rolled_back: rollback
    enabled --> faulted: 校验/运行故障
    disabled --> faulted: 校验/运行故障
    killed --> [*]
    rolled_back --> [*]
    faulted --> [*]
```

`install` 只写入已校验的 manifest。`enable` 后，`GET /v1/page-slots` 才能投影该插件页。`disable`、`kill`、`rollback` 或 `faulted` 状态都不得出现在 enabled slots，既有深链分别显示停用或不存在。当前仓内 `install/enable/disable/kill/rollback` 由 `server/src/plugins/index.ts` 提供，页面投影位于 `server/src/plugins/routes.ts`。

## 校验红线判定树

判定顺序固定为：请求形状与插件状态 → 单插件页集合 → 单 slot 字段 → kind 专属内容 → 跨插件全局配额 → 投影。命中第一条红线即停止，客户端不得自行猜测或降级成可执行内容。

```mermaid
flowchart TD
    Start[收到 install 或 page-slot 投影请求] --> Shape{插件 id、tier、slot 字段是否合法？}
    Shape -- 否 --> Invalid[invalid_argument\n拒绝请求，显示字段错误]
    Shape -- 是 --> CountPlugin{单插件是否超过 8 页？}
    CountPlugin -- 是 --> Quota[page_slot_quota_exceeded\n拒绝安装/投影]
    CountPlugin -- 否 --> Identity{page_id 与 slot_ref 是否唯一且匹配？}
    Identity -- 否 --> Duplicate[page_slot_duplicate\n拒绝该 manifest]
    Identity -- 是 --> Icon{icon 是否在白名单？}
    Icon -- 否 --> IconError[page_slot_icon_not_allowed\n拒绝该 manifest]
    Icon -- 是 --> Layout{layout 与 declarative block type 是否在白名单？}
    Layout -- 否 --> LayoutError[page_slot_layout_unknown\n拒绝该 manifest]
    Layout -- 是 --> Kind{kind 是 sandbox？}
    Kind -- 否 --> Perm[permissions 是否全部在词表？]
    Kind -- 是 --> Html{HTML ≤ 256 KB、无 script src、无外链？}
    Html -- 否 --> HtmlError[page_slot_inline_script_forbidden\n拒绝该 manifest]
    Html -- 是 --> Perm
    Perm -- 否 --> Invalid
    Perm -- 是 --> CountGlobal{全局 enabled 页是否超过 32？}
    CountGlobal -- 是 --> Quota
    CountGlobal -- 否 --> Project[投影 enabled slot]
```

| 错误码 | 前置条件 | 触发顺序 | 客户端表现 |
| --- | --- | --- | --- |
| `invalid_argument` | id、tier、必填字段、`nav_group`、kind、height 或 permission 形状不符合契约 | 形状检查或权限词表检查 | 安装表单定位字段错误；不重试、不生成 slot；保留已安装插件状态 |
| `page_slot_quota_exceeded` | 单插件页数 `>8`，或投影的全局页数 `>32` | 单插件计数先于字段检查；字段通过后做全局计数 | 显示配额与当前计数；不自动删除旧页、不静默截断；管理面板可发起提额流程 |
| `page_slot_duplicate` | 同一 manifest 的 `page_id`/`slot_ref` 重复，或 `slot_ref` 不匹配 `page:<plugin_id>:<page_id>` | 身份检查 | 指出冲突值；要求修改 manifest；不覆盖已有页面 |
| `page_slot_icon_not_allowed` | icon 不在服务端和客户端共同白名单 | 身份之后、layout 之前 | 显示不支持的图标值；不回退任意外链图标 |
| `page_slot_layout_unknown` | layout 或 declarative block type 不在白名单 | icon 之后 | 安装拒绝；已存旧数据在前端显示「该布局/块未接入 · 请升级客户端」，不能静默丢失 |
| `page_slot_inline_script_forbidden` | sandbox HTML 超过 256 KB，含 `script src`，或含外链 `src/href` | sandbox 内容检查 | 拒绝安装；不在 iframe 中尝试修剪、执行或加载外部资源 |

`GET /v1/page-slots` 超时、404、非 JSON 或 schema 不认识不是校验错误。前端必须进入 `degraded=true`，只保留内置页且不弹错误对话框。深链的未知页显示「该插件页不存在」，已安装但停用的插件显示「该插件页已停用」。未知状态保持未知，不能转成 0，也不能盲目重试写操作。

## 权限过滤

页面数据在服务端 slot 投影边界过滤。唯一映射源是 `server/src/plugins/index.ts` 的 `PAGE_SLOT_FIELD_PERMISSIONS`，它把字段键映射到所需权限。`event`、`events`、`event_ref`、`event_type`、`event_kind`、`event_payload`、`events_count` 需要 `event.read`；`todo`、`todos`、`todo_ref`、`todo_title`、`todo_status`、`todos_count` 需要 `todo.read`；`artifact`、`artifacts`、`artifact_ref`、`artifact_kind`、`artifacts_count` 需要 `artifact.read`。`todo.read` 兼容既有词 `read:todos`。

投影权限是插件 manifest `permissions[]` 与 slot `permissions[]` 的交集，页面声明不能扩大插件权限。字段没有对应权限时从对象中完全省略，数组元素保留但其中受限字段递归省略，不写入 `null`、空字符串、空数组或 `0`。映射表外的权限在投影时抛出 `invalid_argument`，不产生部分数据。

## 配额提额流程

默认上限为单插件 8 页、全局 32 页，工作组侧栏仍只展示 8 个插件页，超出的页折叠到「更多插件页」。上限是服务端安全约束，客户端不能通过 manifest 字段、重复安装或分页绕过。

提额采用显式管理流程：插件所有者在 `/system` 页面插件管理面板提交申请，填写插件 id、目标上限、用途、预计数据权限和回滚联系人。Tier 1/声明式插件的单插件提额由 Lares 管理员审核；涉及 `ui_sandbox`、新增权限或全局超过 32 页的申请必须由安全负责人和产品负责人双签。批准结果写入控制面配额策略并带 revision，服务端随后重新校验 manifest；拒绝时保留原上限。

当前仓内已实现 8/32 的拒绝校验，尚未发现提额申请 API、审批持久化或管理面板的专用 page-slot 提额操作。上述审核人、策略存储和 API 属于待实现设计，不能在验收中标记为已完成。

## 插件页与内置页判据

满足以下任一条件时选择内置页：

1. 页面需要访问宿主 React context、实时控制面写接口、锁屏策略、全局快捷键或跨页面事务。
2. 页面是核心导航、计费、审批、鉴权、错误恢复或必须与版本发布同步的能力。
3. 页面需要保证无插件时仍可用，或其状态会改变宿主路由和数据模型。

满足以下全部条件时才选择插件页：

1. 页面是可独立安装、启停、卸载和回滚的增量能力。
2. 能用六类 declarative block 表达时优先 declarative；只有确需自定义交互、图表或装置可视化才用 sandbox。
3. 数据可以由宿主按 manifest permissions 过滤后通过 `postMessage` 注入，插件不需要 cookie、宿主 DOM、同源 storage 或直连控制面 API。
4. 页面可以接受停用、超时和未知版本的 fail-closed 行为。

Workbench/工坊属于内置页，原因是它是工作组首位的核心工作面、依赖宿主镜头与遥测上下文，并承担无插件时的基础入口。`lares-example-apparatus-lab` 仅作为 sandbox 示例插件，不替换 `/workbench`。

## 实现证据与未知项

- 服务端注册表与校验：`server/src/plugins/index.ts`、`server/src/plugins/routes.ts`；测试：`server/tests/page-slots.test.ts`。
- 前端注册表、降级与导航：`apps/web/src/app-shell/page-slots.ts`、`PluginNav.tsx`；测试：`apps/web/tests/unit/page-slots.test.tsx`。
- block 与 sandbox 宿主：`apps/web/src/pages/plugin-pages/PageHost.tsx`、`apps/web/src/pages/plugin-pages/blocks/`、`apps/web/src/pages/office/PluginSandboxFrame.tsx`。
- 示例装置插件：`fixtures/plugins/lares-example-apparatus-lab/`；装置抽取提交：`d096118`。
- 仍未知或未闭环：按 manifest permissions 注入字段的真实运行时过滤、page-slot 专用管理面板、data-feed/intent 双向端到端测试、配额提额 API 与审批持久化。
