## ADDED Requirements

### Requirement: 页面插件 SHALL 通过受控 page slot 注册

系统 SHALL 提供 GET /v1/page-slots，响应使用 schema lares.page_slots.v1、revision 和 slots。每个 slot SHALL 使用既有契约字段 slot_ref、plugin_id、page_id、title、icon、nav_group、kind、layout、entry_html、height、permissions、tier、state。响应只包含 state=enabled 的 slot。

#### Scenario: 读取启用页面

- **WHEN** 客户端请求 GET /v1/page-slots
- **THEN** 系统 SHALL 返回 enabled slot，包含 schema 和 revision

#### Scenario: 停用页面深链

- **WHEN** 用户打开 disabled 或 faulted slot 的深链
- **THEN** 系统 SHALL 显示该插件页已停用，并提供返回入口

### Requirement: Declarative 页面 SHALL 只渲染白名单 block

kind=declarative 的页面 SHALL 只接受 table、board、timeline、metrics、form、doc block。未知 block type SHALL 显示“该块未接入 · 请升级客户端”占位，并在控制台记录一次。

#### Scenario: 渲染六类 block

- **WHEN** declarative 页面包含六类白名单 block
- **THEN** 宿主 SHALL 使用内置组件渲染每一类 block

#### Scenario: 未知 block

- **WHEN** 页面包含未登记的 block type
- **THEN** 宿主 SHALL 显示未接入占位，不得静默丢弃

### Requirement: Sandbox 页面 SHALL 在隔离 iframe 中运行

kind=sandbox 的页面 SHALL 使用 iframe sandbox=allow-scripts，且 MUST NOT 使用 allow-same-origin。entry_html SHALL 不超过 256 KB，不得含 script src 或外链 CDN。宿主 SHALL 通过 postMessage({channel:'lares:data-feed',payload}) 单向注入已授权数据，插件 SHALL 只能发送 {channel:'lares:intent',intent:{kind,...}} 请求。

#### Scenario: 沙箱属性

- **WHEN** 宿主渲染 sandbox 页面
- **THEN** iframe 的 sandbox 属性 SHALL 恰为 allow-scripts

#### Scenario: 未授权数据

- **WHEN** 插件 manifest 未声明某权限
- **THEN** 宿主 SHALL 不注入该权限对应字段

### Requirement: 页面插件 SHALL 遵守服务端红线和配额

服务端 SHALL 拒绝重复 page_id 或 slot_ref、非白名单 icon/layout/block/permission、单插件超过 8 页和全局超过 32 页。配额错误 SHALL 使用 page_slot_quota_exceeded，重复错误 SHALL 使用 page_slot_duplicate，icon 错误 SHALL 使用 page_slot_icon_not_allowed，HTML 红线 SHALL 使用 page_slot_inline_script_forbidden，layout 或 block 错误 SHALL 使用 page_slot_layout_unknown。

#### Scenario: 第九页

- **WHEN** 单个插件注册第 9 个页面
- **THEN** 服务端 SHALL 拒绝并返回 page_slot_quota_exceeded

#### Scenario: 第三十三页

- **WHEN** 全局已注册 32 页后再注册页面
- **THEN** 服务端 SHALL 拒绝并返回 page_slot_quota_exceeded

### Requirement: 页面插件失败 SHALL 降级到内置页

前端路由 SHALL 使用 /p/:pluginId/:pageId?，未知页面显示页面不存在并提供返回入口。nav_group=work 的页面 SHALL 合入工作组，侧栏最多显示 8 项，超出折叠到更多插件页。/v1/page-slots 超时或 404 时 SHALL 只显示内置页，不阻塞也不弹错误对话框。

#### Scenario: 服务不可用

- **WHEN** GET /v1/page-slots 超时或返回 404
- **THEN** 内置页面 SHALL 照常显示，插件失败 SHALL 不弹错误对话框
