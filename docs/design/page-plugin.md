status: draft
owner: agent/lares
updated: 2026-11-22
openspec: —

# 页面插件（Page Slots）设计

> 2026-11-20。触发：主人「希望将这样页面设计为插件，允许应用无限添加各种不同页面」。
> 状态：契约草案 v1，P0 后端与 P1/P2 前端共同依据本文。

## 0. 一句话结论

把「新页面」从**改代码**变成**装插件**：应用内置页面不动，插件通过两条受控路径注入新页——
声明式页（交 JSON，最安全，优先）与沙箱页（交单文件 HTML，跑在 `allow-scripts` iframe 里）。
**不做**「插件注入任意 React 组件」：那等于拆掉应用的安全边界。

## 1. 为什么不放开 React 热加载

| 方案 | 能力 | 代价 |
| --- | --- | --- |
| 插件注入 React 组件（不做） | 最强 | 能摸 context / 全局状态 / cookie；一次恶意插件 = 全站失守；与既有纪律（沙箱只给 `allow-scripts`、禁 `allow-same-origin`）冲突 |
| **声明式页（采用）** | 看板 / 清单 / 报表 / 表单 | 无代码执行，最安全 |
| **沙箱页（采用）** | 自定义交互、图表、装置可视化 | 无同源、无 cookie、无宿主 DOM；数据经 `postMessage` 单向注入 |

判定规则：**能声明就别写代码**。需要自定义渲染才走沙箱页。

## 2. 两条路径

### 2.1 声明式页（`kind: 'declarative'`）

插件只交 JSON，宿主用自己的组件渲染。block 类型白名单：

| type | 用途 | 关键字段 |
| --- | --- | --- |
| `table` | 列表 / 报表 | `columns[]`, `rows[]`, `empty_copy` |
| `board` | 看板（按状态分列） | `columns[]`, `cards[]` |
| `timeline` | 时间线 | `items[{at,title,detail}]` |
| `metrics` | 指标卡组 | `items[{label,value,unit,hint}]` |
| `form` | 受控表单（提交走 intent） | `fields[]`, `submit_intent` |
| `doc` | 图文说明 | `blocks[{type:'p'\|'h2'\|'code'\|'list'}]` |

**未知 block type 不许静默丢弃**：前端渲染「该块未接入 · 请升级客户端」占位，并在控制台留一行。

### 2.2 沙箱页（`kind: 'sandbox'`）

插件交单文件 HTML，宿主塞进 `<iframe sandbox="allow-scripts">`（**禁** `allow-same-origin`，有守卫 `apps/web/scripts/check-iframe-sandbox.mjs` 兜底）。

- 上传限制：`entry_html` ≤ 256 KB；禁 `<script src`；禁外链 CDN
- 通信：宿主 → 插件 `postMessage({channel:'lares:data-feed', payload})` 单向注入；插件 → 宿主 `{channel:'lares:intent', intent:{kind, ...}}`
- 权限：插件在 manifest 声明 `permissions[]`，宿主**逐条校验后**才注入对应数据；未授权字段不注入（不是注入空值）

## 3. 契约

### 3.1 `GET /v1/page-slots`

```json
{
  "schema": "lares.page_slots.v1",
  "revision": 12,
  "slots": [{
    "slot_ref": "page:lares-example-apparatus-lab:lab",
    "plugin_id": "lares-example-apparatus-lab",
    "page_id": "lab",
    "title": "装置实验室",
    "icon": "flask-conical",
    "nav_group": "work",
    "kind": "sandbox",
    "layout": "custom",
    "entry_html": "<!doctype html>…",
    "height": 720,
    "permissions": ["event.read"],
    "tier": "ui_sandbox",
    "state": "enabled"
  }]
}
```

只返回 `state === 'enabled'` 的插件所声明的页；`disabled` / `faulted` 不出现（深链进入应给「该插件页已停用」）。

### 3.2 校验红线（服务端强制）

| 规则 | 错误码 |
| --- | --- |
| `page_id` / `slot_ref` 唯一 | `page_slot_duplicate` |
| 单插件 ≤ 8 页 | `page_slot_quota_exceeded` |
| 全局 ≤ 32 页 | `page_slot_quota_exceeded` |
| `icon` 命中白名单 | `page_slot_icon_not_allowed` |
| `entry_html` ≤ 256 KB 且禁 `<script src`、禁外链 | `page_slot_inline_script_forbidden` |
| `layout` / block `type` 命中白名单 | `page_slot_layout_unknown` |
| 权限词表命中 | `invalid_argument` |

## 4. 前端行为

- 路由：`/p/:pluginId/:pageId?`，由 `PageSlotRegistry` 解析；未知 → 「该插件页不存在」+ 返回入口
- 侧栏：`nav_group: 'work'` 的页合入「工作」组，**上限 8 项**，超出折叠进「更多插件页」；可右键隐藏（本地偏好，不同步）
- 管理：`/system` → 「页面插件」面板，列 / 启停 / 隐藏 / 卸载
- 失败降级：`/v1/page-slots` 超时或 404 → **只显示内置页**，不阻塞、不报错弹窗

## 5. 化学工坊（ATELIER）的定位

`/workbench` 不改成插件，而是：
1. **转正为内置页**，`scenes.ts` 加场景挂在「工作」组首位，label「工坊」（推翻 6.2 原「仅固化入口」的决策，原因：主人明确要能点进去）
2. `Apparatus.tsx` / `PaperTape.tsx` 抽成可复用 `<ApparatusStage>`
3. 提供一个**示例沙箱页插件** `lares-example-apparatus-lab`：把装置视觉装进 iframe，证明「第三方也能加一个化学实验页」

## 6. 不做什么

| 不做 | 原因 |
| --- | --- |
| 插件注入 React 组件 | 拆安全边界 |
| 插件页直连控制面 API | 只经宿主 `postMessage` 转发，权限在宿主侧校验 |
| 单插件 > 8 页 / 全局 > 32 页 | 无限加页 = 侧栏垃圾场；提额走管理面板显式操作 |
| 把 39 条内置路由插件化 | 零收益、高回归风险 |
| 改 tokens / tailwind 既有值 | `tokens.test.ts` 抓漂移 |

## 7. 验收方式

- 声明式页：装一个 `page_declarative` 插件 → 侧栏出现 → 六种 block 渲染正确 → 未知 block 显示「未接入」
- 沙箱页：装示例插件 → 侧栏出现 → iframe 的 `sandbox` 恰为 `allow-scripts`（axe + 属性断言）→ 390 不溢出
- 降级：断开 `/v1/page-slots` → 内置页照常、无报错
- 配额：第 9 页被拒且错误码正确

## 8. 校验红线可执行判定树

服务端按固定顺序判定请求，命中第一条红线即停止。客户端不能把拒绝结果改写成可执行内容。

```mermaid
flowchart TD
    A[收到 manifest / page-slot 请求] --> B{形状、id、tier、必填字段合法？}
    B -- 否 --> E1[invalid_argument
字段错误，停止]
    B -- 是 --> C{单插件页数 <= 8？}
    C -- 否 --> E2[page_slot_quota_exceeded
拒绝，不截断]
    C -- 是 --> D{page_id / slot_ref 唯一且匹配？}
    D -- 否 --> E3[page_slot_duplicate
要求修改 manifest]
    D -- 是 --> E4{icon 在白名单？}
    E4 -- 否 --> E5[page_slot_icon_not_allowed
拒绝外链图标]
    E4 -- 是 --> F{layout 与 block type 在白名单？}
    F -- 否 --> E6[page_slot_layout_unknown
安装拒绝或旧数据占位]
    F -- 是 --> G{kind = sandbox？}
    G -- 是 --> H{HTML <= 256 KB 且无 script src / 外链？}
    H -- 否 --> E7[page_slot_inline_script_forbidden
不修剪、不加载]
    H -- 是 --> I{permissions 全部在词表？}
    G -- 否 --> I
    I -- 否 --> E1
    I -- 是 --> J{全局 enabled 页数 <= 32？}
    J -- 否 --> E2
    J -- 是 --> K[投影 enabled slot]
```

客户端行为固定如下。`invalid_argument` 定位 manifest 字段并停止；`page_slot_duplicate` 显示冲突值并要求修订；`page_slot_icon_not_allowed` 不加载外链图标；`page_slot_layout_unknown` 对安装请求拒绝，对已经存储的未知布局或 block 显示「该块未接入 · 请升级客户端」；`page_slot_inline_script_forbidden` 拒绝 sandbox，不在浏览器中清理或执行；`page_slot_quota_exceeded` 显示单插件 8 页或全局 32 页的计数，不自动删除、截断或重试。`GET /v1/page-slots` 超时、404、非 JSON 和未知 schema 走前端降级，只显示内置页且不弹错误。未知状态保持未知。

## 9. 配额提额流程

单插件最多 8 页、全局最多 32 页是服务端安全红线，manifest、重复安装和分页都不能绕过。提额必须由插件所有者在 `/system` 页面插件管理面板发起，提交插件 id、目标上限、用途、数据权限和回滚联系人。声明式/Tier 1 提额由 Lares 管理员审核；`ui_sandbox`、新增权限或全局超过 32 页需要安全负责人和产品负责人双签。批准写入带 revision 的控制面配额策略，随后重新校验 manifest；拒绝保留原上限。

当前仓内证据只覆盖 8/32 的拒绝校验（`server/src/plugins/index.ts`、`server/src/plugins/routes.ts`、`server/tests/page-slots.test.ts`）。未发现提额 API、审批持久化或 page-slot 专用管理操作，因此该流程是待实现设计，不得标记为已完成。

## 10. 插件页与内置页判据

页面满足任一条件即选内置页：依赖宿主 context、锁屏、全局快捷键、跨页事务或实时写接口；属于核心导航、计费、审批、鉴权、错误恢复；或无插件时仍必须可用并改变宿主路由/数据模型。

页面只有在可独立安装、启停、卸载和回滚，且可接受停用、超时、未知版本的 fail-closed 行为时才选插件页。能由 table、board、timeline、metrics、form、doc 表达的能力优先 declarative；确需自定义交互、图表或装置可视化才用 sandbox。插件数据必须能按 manifest permissions 过滤后经 `postMessage` 注入，不能要求 cookie、宿主 DOM、同源 storage 或直连控制面 API。

Workbench/工坊是工作组首位的核心内置页，依赖宿主镜头和遥测上下文。`lares-example-apparatus-lab` 是验证第三方扩展能力的 sandbox 样板，不替换 `/workbench`。
