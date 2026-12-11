# Lares Spatial Asset Canvas & Agent Native URI v1

## Why

Lares 当前的双轨资产体系（`/assets` 产物工作台与 Personal Asset Hub 五域只读总账）在面对规模化视觉/多模态资产与多 Agent 协作时存在三处关键缺口：

- **空间浏览与万级规模缺口**：[AssetsBrowser.tsx](../../../apps/web/src/pages/library/AssetsBrowser.tsx) 仅提供 `grid` / `list` 两种视图且无虚拟化、无间隙与圆角的连续密度调节，缺少以原点向外生长的无限空间画布、`<55%` Overview LOD、双语义 `⌘0` 相机复位以及半遮挡卡片的无裁切 Hero Zoom 飞出过渡。
- **Agent 原生资产引用缺口**：Asset Hub 已建立敏感路径阻断与 `opaque_ref` 机制，但缺少跨 Web、Bots/Teams 聊天输入框、Control Plane、MCP 与 `pa` CLI 的统一不透明资产引用协议（`lares://asset/<ref>`），无法在「零宿主机绝对路径泄露、锁屏 423 Fail-Closed、owner 强隔离」前提下实现一键复制并交给 Agent 解析消费。
- **重型格式按需预览缺口**：3D 模型、音视频、PDF、Lottie、Rive 等重型媒体若直接静态打入 Web 主包会导致首屏膨胀；需要统一的双层按需预览槽位协议（第一方代码分割懒加载 + 零同源 `ui_sandbox` 插件槽位），保证主包零膨胀、无同源泄露与超时自动熔断降级。

## What Changes

- 新增能力 `spatial-asset-canvas`：
  - 将资产视图体系增量扩展为五视图（`⌥1` `waterfall` / `⌥2` `grid`（默认，零回归）/ `⌥3` `justified` / `⌥4` `list` / `⌥5` `infinite`），其中 `infinite` 画布以 `(0,0)` 为中心向四周均匀径向生长、同宽保比例、支持 25%–250% 缩放、`<55%` 自动切换分块 Canvas Overview LOD、按列二分裁剪支持 10,000–100,000 条资产、支持边界回弹、`⇧` 框选与原生 HTML5 拖拽归类，并将子目录/筛选收进页头铺满视口。
  - 新增单滑块与手势（`⇧+捏合` / `⌘+滚轮` / 顶栏滑块，双击复位 `8px`）驱动的 `gap ↔ 圆角` 连续几何联动（0–48px，有效间隙 `<8px` 时卡片圆角、选中环偏置/内嵌态、堆叠边与 Hero Zoom 起始圆角同步平滑收敛至 `0px`）。
  - 新增 `⌘0` 双语义相机复位（有选中飞回选中包围盒，无选中回原点 `(0,0)@100%`）与顶层 Portal 无裁切 Hero Zoom（严格支持 `prefers-reduced-motion` 与焦点回收）。
  - Infinite 画布默认聚焦 `tab=artifacts` 的 `ArtifactItem`（经 `GET /v1/artifacts/spatial-index` 与 `GET /v1/artifacts/:ref/thumb` 流式索引），同时 `tab=hub` 同步获得 `lares://asset/ast_...` 复制与解析能力；P3 可选开关支持只读纳入已授权本机工作区媒体。
- 新增能力 `agent-asset-uri`：
  - 冻结规范不透明资产 URI 协议 `lares.asset_uri.v1`（`lares://asset/art_<opaque>` / `lares://asset/ast_<opaque>` + 可选安全锚点 `#(page|t|line|slot)=...`），严格拒绝宿主机绝对路径、`..`、斜杠、URL 编码遍历、控制字符与 `ALL_SENSITIVE_PATH_DENYLIST` 敏感模式。
  - 建立服务端唯一安全解析真源 `AgentAssetResolver` 与 `POST /v1/assets/resolve`，全链路贯通 Web「Copy link for agents」（默认复制纯 `lares://asset/<ref>`，多选按行分隔；右键菜单提供次级 Markdown 引用项）、Bots/Teams `ThreadComposer` 芯片解析、MCP `resources/templates/list` + `resources/read` + `asset.*` Action、`pa asset` CLI 五态输出及桌面 `localbridge` 只读 `?meta=1` 元数据嗅探。
- 新增能力 `asset-preview-plugin-slots`：
  - 冻结 `lares.asset_preview_slot.v1` 与 `lares.asset_preview_frame.v1` 契约以及 `GET /v1/asset-preview-slots`。
  - 建立双层按需预览路由（Tier A 第一方 `React.lazy` 独立分包：3D / 音视频 / PDF；Tier B `ui_sandbox` 无同源 iframe 插件槽位：Lottie / Rive / 社区扩展，不在 `apps/web` 引入重型静态 npm 依赖），执行 SHA-256 摘要校验、`connect-src 'none'` CSP、体积上限（1 KiB–32 MiB，默认 12 MiB）与 8 秒超时熔断降级。
- 契约与能力位：
  - 新增 `packages/contracts/src/asset-uri.ts` 并由 `packages/contracts/src/index.ts` 增量导出；`ArtifactPreview` 新增可选 `dominant_hsl` 与 `thumb_path`；能力位 `features.spatial_canvas_v1`、`features.agent_asset_uri_v1`、`features.asset_preview_plugins_v1`（缺省 `false` fail-closed）。

## Compatibility & Rollback

- **演进分类（`yeisme-evolutionary-change-policy`）**：100% `additive`，`breaking_surfaces: []`，零断代变更。
  - HTTP API：仅新增 `GET /v1/artifacts/spatial-index`、`GET /v1/artifacts/:ref/thumb`、`POST /v1/assets/resolve`、`GET /v1/asset-preview-slots`；既有 `/v1/artifacts` 与 `/v1/assets/*` 路径、状态码、载荷字段保持完全不变。
  - 共享契约：新增文件与可选字段，旧客户端可安全忽略；`SafeUiPreferences.assetsView` 保持默认 `'grid'`，`assetsGap` 默认 `8`，既有 localStorage 配置零破坏。
  - 插件宿主：`ui_slots` 按 `slot_kind === 'asset_preview'` 增量分流，既有 `lares.page_slot.v1` 零变更。
  - MCP 与 CLI：增量新增 `resources/templates/list`、`lares://asset/*` 解析、`asset.*` 动作与 `pa asset` 子命令，既有 `pa://` 与动作摘要不变。
- **回滚策略（Rollback）**：将能力位 `spatial_canvas_v1`、`agent_asset_uri_v1`、`asset_preview_plugins_v1` 置为 `false` 即可瞬间 fail-closed 关闭全部新增入口并回退至既有 `grid`/`list` 资产视图；亦可直接回滚提交，无破坏性数据库迁移。

## Dependencies

既有规格与契约：`lares-asset-hub-v1`、`lares-page-plugin-v1`、`lares-proactive-agent-v1`、`personal-assistant-desktop-first-run-v1`。

## Non-goals

- 不引入任何 `AGENTS.md` 禁止依赖（`@tanstack/react-virtual`、`dnd-kit`、`Redux`、`Monaco`、`CodeMirror`、`TipTap`、`Yjs`、`CopilotKit`、`xterm`）。
- 不在 `apps/web` 静态引入 `lottie-web` 或 `@rive-app/*` 重型依赖；Lottie / Rive 预览统一走按需 `ui_sandbox` 插件槽位。
- 不在任何 API、MCP、CLI、前端芯片或桌面桥响应中暴露宿主机绝对路径；不绕过锁屏 423 门禁与敏感路径黑名单。
- 不改变资产页默认视图 `'grid'`，不执行破坏性数据库列删除或类型收窄。

## Owner and boundary

Owner 是 `agent/lares`（`openspec/changes/lares-spatial-asset-canvas-v1`、`packages/contracts`、`packages/client-core`、`packages/api-client`、`packages/ui-kit`、`server/`、`desktop/`、`apps/web`）。
