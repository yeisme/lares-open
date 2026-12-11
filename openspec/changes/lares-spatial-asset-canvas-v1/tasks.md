# 任务：Lares Spatial Asset Canvas & Agent Native URI v1

遵循 `delivery-phase-contract` 分阶段交付，每期独立可验证、均位于能力位之后；全仓禁止使用 `-race`。

## P0 规格、契约与纯空间算法冻结（CONTRACT）

- [x] P0 `T-lares-spatial-contract`：冻结 OpenSpec 变更（`proposal.md`、`tasks.md`、3 份 `specs/*/spec.md`）与 `packages/contracts/src/asset-uri.ts`（`lares.asset_uri.v1`、`lares.spatial_index.v1`、`lares.asset_preview_slot.v1`、`lares.asset_preview_frame.v1`），并在 `packages/contracts/src/index.ts` 增量导出、扩展 `ArtifactPreview`（`dominant_hsl` / `thumb_path`）与三项能力位。验收：`openspec validate lares-spatial-asset-canvas-v1 --strict --no-interactive`；`bun test packages/contracts/tests/`；`node scripts/check-ui-selectors.mjs`。
- [x] P0 `T-lares-spatial-math`：实现 `packages/client-core/src/asset-spatial.ts` 纯数学零依赖空间引擎（五视图常量、`computeAssetGapGeometry`、中心径向双前沿排布、`O(cols·log N)` 视口裁剪、框选查询、`⌘0` 双语义复位目标、边界阻尼回弹）与 100,000 项性能基准测试；增量拓宽 `SafeUiPreferences`（默认 `'grid'`、`assetsGap=8`）。验收：`bun test packages/client-core/tests/`；`bun run typecheck`。

## P1 服务端空间索引、Agent URI 解析器、插件槽位与桌面桥（BACKEND）

- [x] P1 `T-lares-asset-uri-resolver`：实现 `server/src/assets-hub/uri-resolver.ts`（`AgentAssetResolver` 强 owner 隔离、锁屏 423 Fail-Closed、敏感路径 403、零宿主机路径断言、有界读取与密钥擦除），接入 `POST /v1/assets/resolve`、`GET /v1/artifacts/spatial-index`、`GET /v1/artifacts/:ref/thumb` 及 `ArtifactService` 主色 HSL/宽高提取。验收：`bun test server/tests/asset-uri-resolver.test.ts server/tests/asset-hub.test.ts`。
- [x] P1 `T-lares-asset-mcp-cli`：在 `server/src/mcp.ts` 新增 `resources/templates/list`（`lares://asset/{asset_ref}`）、`resources/read` 路由与 `asset.resolve/read/search/link/organize` 动作；在 `server/src/cli.ts` 接入 `pa asset link|resolve|read|search|organize` 五态输出与 `--asset` 旗标；聊天/派发链路自动解析并注入脱敏资产上下文。验收：`bun test server/tests/mcp-asset-uri.test.ts server/tests/cli-asset-contract.test.ts`。
- [x] P1 `T-lares-preview-slot-server`：在 `server/src/plugins/index.ts` 与 `routes.ts` 增量实现 `validateAssetPreviewSlot` 与 `GET /v1/asset-preview-slots`（强制 `ui_sandbox`、内联 HTML 校验、`artifact.read` 权限交集、单 owner 32 配额与 SHA-256 校验）。验收：`bun test server/tests/plugin-asset-preview-slot.test.ts`。
- [x] P1 `T-lares-localbridge-meta`：在 `desktop/localbridge.go` 为 `serveWorkspace` 增量支持只读 `?meta=1` 头部 MIME 与图片宽高嗅探，保持 423 锁屏、403 敏感路径与符号链接逃逸阻断且绝不返回 `rootPath`。验收：`(cd desktop && CGO_ENABLED=0 go test -count=1 ./...)`。

## P2 Web 五视图、Infinite 画布、gap↔圆角与 Hero Zoom（FRONTEND）

- [x] P2 `T-lares-spatial-canvas-ui`：扩展 `packages/api-client/src/run-artifacts.ts` 与 `packages/ui-kit/src/media*.tsx`；在 `apps/web/src/pages/library/spatial/` 实现五视图切换（`⌥1`–`⌥5`，默认 `'grid'`）、Web Worker 径向布局、`<55%` 分块 Canvas Overview LOD、Infinite 全视口页头收拢、`AssetGapSlider`（0–48px，双击复位 8px，`⇧+捏合`/`⌘+滚轮`）、`⌘0` 双语义复位、无裁切 `HeroZoomPortal`（支持 `prefers-reduced-motion`）与 `⇧` 框选/原生拖拽归类。验收：`node scripts/check-ui-selectors.mjs`；`bun run --cwd apps/web test:unit`；`bun run --cwd apps/web build`。

## P3 Agent 出口、聊天芯片与重型预览插件槽位（FRONTEND）

- [x] P3 `T-lares-agent-link-preview-ui`：在 Web 资产库与 Asset Hub 全面接入「Copy link for agents」（默认复制纯 `lares://asset/<ref>`，多选按行分隔；次级 Markdown 复制项）；在 `ThreadComposer` 实现粘贴 `lares://asset/...` 自动解析芯片与可选本机已授权媒体开关；在 `apps/web/src/pages/library/preview-slots/` 实现 Tier A 懒加载与 Tier B 无同源 `AssetPluginPreviewFrame`（8 秒超时熔断、锁屏阻断、零静态重型 npm 依赖）。验收：`node scripts/check-ui-selectors.mjs`；`bun run --cwd apps/web test:unit`；`bun run --cwd apps/web build`。

## P4 端到端联调、门禁验收与脱敏证据落盘（INTEGRATION）

- [x] P4 `T-lares-spatial-integration-evidence`：完成 P0–P3 联调（万级 Infinite 画布性能、`gap=24/8/4/0` 视觉回归、半遮挡 Hero Zoom + `prefers-reduced-motion`、`Copy link for agents` → Chat → MCP → CLI 闭环、锁屏 423 与 `.env`/`.ssh` 403 实测、沙箱预览插件渲染与超时熔断），执行 `bun run verify` 并将脱敏证据写入 `temp/integration-test-runs/<run-id>/`（含 `summary.json` 且 `status: "passed"`）。
