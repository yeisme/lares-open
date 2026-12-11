## ADDED Requirements

### Requirement: 服务端垂直行业域（`commerce`、`media`、`scenarios`）SHALL 受扩展开关门控并覆盖全部静态调用方

`server/src/{commerce,media,scenarios}/` 及其在 `http/server.ts`、`cli.ts`、`mcp.ts` 与 7 个静态调用方（`main.ts`、`db/schema.ts`、`office-bridge.ts`、`onboarding/routes.ts`、`runtime/native-tools.ts`、`demo-live.ts`、`panes/index.ts`）中的挂载点 MUST 受垂直扩展开关门控，关闭时 Fail-Closed 返回 `501 extension_disabled`。

#### Scenario: 关闭垂直扩展时访问对应 HTTP/CLI/MCP 入口
- **WHEN** `vertical_commerce`、`vertical_media`、`vertical_scenarios` 均处于关闭状态且外部请求调用 `/v1/commerce/*`、`/v1/media/*`、`/v1/aigora/media/*`、`/v1/scenarios/*` 或对应 MCP/CLI 动作
- **THEN** 服务端 SHALL 返回明确的结构化 `extension_disabled` 响应（HTTP `501`），且核心控制面启动、健康检查 `/readyz` 与通用 Bot/Team 对话链路不受影响

### Requirement: 前端重视觉与垂直插件（`OfficeScene`/`three`、`photos`/`spatial`、`market`/`media`）SHALL 隔离出主入口 Chunk 并安全降级

`OfficeScene.tsx`（含 `lib/iso-scene.ts`）、`library/photos/`、`library/spatial/`、`components/market/`（含重锚定 `bots-persona-market.spec.ts`）与 `components/media/`（含 `ThreadComposer.tsx`、`InlineMediaCard.tsx`、`BotChat.tsx` 与 `AigoraOAuthCallbackPage.tsx`）MUST 经能力开关与动态导入边界隔离；关闭时主入口 Chunk 零 `three` 字节且跳过未门控 `/v1/media/jobs` 裸请求。

#### Scenario: 关闭 `visual_office_3d` 与 `vertical_media` 时的主包构建与降级渲染
- **WHEN** 执行 `bun run build:web` 且在客户端以 `visual_office_3d=false`、`visual_gallery_spatial=false`、`vertical_commerce=false`、`vertical_media=false` 运行
- **THEN** 主入口 JS Chunk SHALL 不包含 `three` 模块字节，`AuditPage` 与 `TeamInspector` 渲染 2D 结构化视图，`AssetsBrowser` 默认停留在 `?lens=registry` 注册表视图，且 `BotChat` 与 `ThreadComposer` SHALL NOT 发起未门控 `/v1/media/jobs` 或 Aigora STT 裸请求
