## ADDED Requirements

### Requirement: 重型资产预览 SHALL 采用双层按需加载架构并保持 Web 主包零膨胀

`AssetPreview` 与 `AppMediaViewer` MUST 经 `AssetPreviewSlotRegistry` 按 `(kind, mime, extension)` 路由预览器：内置轻量格式直接渲染；Tier A（3D GLB、音视频、PDF）MUST 通过 `React.lazy` 与独立 Vite `manualChunks` 懒加载，首屏图谱 SHALL NOT 静态引入 `three`；Tier B（Lottie、Rive 等）MUST 经 `ui_sandbox` 插件槽位承载，SHALL NOT 在 `apps/web/package.json` 引入 `lottie-web` 或 `@rive-app/*`。

#### Scenario: 打开普通图片资产时不加载重型预览分包
- **WHEN** 用户打开资产库并仅浏览静态图片或 Markdown 资产
- **THEN** 浏览器 SHALL NOT 请求 `vendor-three`、`preview-pdf` 或插件沙箱 iframe，主包首屏体积不受重型预览器影响

#### Scenario: 未安装对应格式插件槽位时平滑降级静态卡片
- **WHEN** 用户选中 `.riv` 或 `.lottie` 资产且当前 owner 未启用匹配的 `asset_preview` 插件槽位
- **THEN** 预览区 SHALL 展示安全静态文件信息卡片与下载入口，不崩溃也不自动拉取远端脚本

### Requirement: 插件预览槽位契约 SHALL 强制 ui_sandbox 隔离与内联 HTML 校验

系统 MUST 冻结 `lares.asset_preview_slot.v1` 并通过 `GET /v1/asset-preview-slots` 仅返回当前 owner 已启用且摘要通过的槽位（单 owner 上限 32）。槽位 MUST 声明 `slot_kind: 'asset_preview'`、`slot_ref: 'asset_preview:<plugin_id>:<viewer_id>'`、`tier: 'ui_sandbox'`、精确 `mime_types`/`extensions` 白名单（禁 `*/*`）、`max_bytes`（1 KiB–32 MiB，默认 12 MiB）、包含 `artifact.read` 的权限以及 `<=256 KiB` 无外链脚本的内联 `entry_html`。

#### Scenario: 拒绝外链脚本或非 ui_sandbox 类型的预览槽位
- **WHEN** 插件清单注册 `tier: "declarative"`、`permissions` 缺少 `artifact.read` 或 `entry_html` 包含 `<script src="https://cdn.example.com/lottie.js">` 的预览槽位
- **THEN** 契约校验与 `PluginHost` SHALL 拒绝注册该槽位且不将其暴露给 `GET /v1/asset-preview-slots`

#### Scenario: 沙箱 iframe 严格禁用同源与外联
- **WHEN** 宿主挂载已启用的 Tier B 预览槽位
- **THEN** 宿主 SHALL 使用 `<iframe sandbox="allow-scripts">`（严格禁用 `allow-same-origin`）与 `default-src 'none'; connect-src 'none'` CSP 渲染沙箱

### Requirement: 跨帧资产投递 SHALL 执行锁屏阻断、零凭据传输与 8 秒超时熔断降级

宿主与预览沙箱之间 MUST 遵循 `lares.asset_preview_frame.v1` 信封（`ready`、`host:load_asset`、`rendered`、`error`、`resize`）。宿主校验 `event.source` 与 `byte_length <= slot.max_bytes` 后，仅通过 Transferable `ArrayBuffer` 投递字节与脱敏元数据（严禁传 cookie、token、`owner_ref` 或宿主路径）。锁屏隐私资产 MUST 阻断投递；8 秒无响应或报错 MUST 卸载 iframe 并降级静态预览与下载。

#### Scenario: 沙箱超时或报错触发自动熔断降级
- **WHEN** 已挂载的 `ui_sandbox` 预览插件在 8,000ms 内未完成 `rendered` 握手或回传 `type: "error"`
- **THEN** 宿主 SHALL 卸载该 iframe 并无损降级为静态文件预览与原文件下载按钮，不影响主工作台运行

#### Scenario: 锁屏或超体积资产阻止投递字节至沙箱
- **WHEN** 设备已锁屏且资产为 `private`，或资产字节数超过槽位声明的 `max_bytes`
- **THEN** 宿主 SHALL 拒绝向沙箱发送 `host:load_asset` 字节载荷并展示明确锁定或超限降级提示
