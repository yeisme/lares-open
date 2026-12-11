# 技术与交互设计

## 一、总体架构与数据流

```mermaid
flowchart LR
  subgraph Client["agent/lares/apps/web + packages/*"]
    Shell["4+1 AppShell & Quiet TopBar<br/>(今天 / Bots / 工作 / 资料 + 设置)"]
    Today["今天 (DispatchPage)<br/>晨报向导 + 主动草稿分拣 + 队列抽屉"]
    Bots["Bots 工作台 (BotsPage + ThreadComposer)<br/>上下文水位条 + 记忆溯源卡 + 一键 Skillify"]
    Work["工作中心 (Quests + Tasks 6 视图融合)"]
    Deck["自适应右栏 (WorkspaceDeck + AdaptivePaneDeck)<br/>4D AmbientHud / 分镜锚点 / 剧本Diff / 沙箱Webapp"]
    Media["同线程多模态抽屉<br/>报价预检 + 生图三选一 + 视频单步对账"]
  end

  subgraph Contracts["@pa/contracts + original BFF client + @pa/client-core"]
    Api["Typed HTTP + SSE Cursor Transport<br/>(Fail-Closed Live / Deterministic ?mode=mock)"]
  end

  subgraph Hub["agent/lares/server (Bun + Drizzle PGlite/PostgreSQL)"]
    Http["Split HTTP Router (http/server.ts + responses.ts)"]
    Cli["AI-Native CLI & Compact MCP (cli.ts + cli-actions.ts)"]
    Steward["Steward Readiness & Proactive Scan"]
    Plugins["Durable PluginHost (office-persistence)"]
    V4["Lares v4 Engines<br/>media / scenarios / panes / commerce"]
    Fleet["Fleet Hub + Preview Origin Isolation"]
  end

  Shell --> Today & Bots & Work
  Bots --> Deck & Media
  Today & Bots & Work & Deck & Media --> Api
  Api <-->|"REST + /v1/ui/events SSE"| Http
  Http --> Steward & Plugins & V4 & Fleet
  Cli --> Steward & Plugins & V4 & Fleet
```

## 二、关键模块设计决策

1. **单仓 `server/` 拆分与功能超集合并**：
   - `server/src/http/responses.ts` 统一提供 `resolveDefaultWebDistDir()`（优先 `WEB_DIST_DIR`，其次单仓 `../../../apps/web/dist`，再次 `../../web-dist`）、静态资源安全读取、`CORS_HEADERS` 与 `instrumentRequest()`（对 WebSocket 升级返回 `undefined` 记 `101` 状态码且不抛错）。
   - `server/src/http/server.ts` 承载 `createServer()`，完整保留 `LARES_PREVIEW_DOMAIN` 泛域名 Origin 隔离预览入口与全部 v1–v4 路由分发。
   - `server/src/cli.ts` 结合 `cli-actions.ts` 桥接目录动作与 `lares fleet machines|ports|forwards` 子命令。

2. **插件持久化与日常闭环探针**：
   - 在 `office-persistence.ts` 中新增 `plugin:<owner>:<id>` 文档持久化，绑定 `PluginHost({ items: store.pluginItems })` 并在安装、启停、熔断（`kill`）、回滚时写穿 `PGlite`/`PostgreSQL`（剥离二进制 `content`，保留 `revision`、`state`、`digest_sha256`、`permissions`、`ui_slots`）。
   - `GET /v1/steward` 增加 `live_ready`（开关开启且模型地址/名称/密钥齐备且熔断未拉下）、`last_verified_at` 与 `budget_remaining_tokens`（未知或未配置时保持明确语义，绝不把未知花销归零）。
   - `GET /v1/capabilities` 的 `features` 明确声明 `proactive_drafts_v1`、`playbook_skillify_v1`、`multimodal_media_v1`、`scenario_crews_v1`、`adaptive_pane_deck_v1`、`commerce_entitlements_v1`。

3. **前端 4+1 信息架构与壳层降噪**：
   - `SCENES` 中 `rail: 'main'` 严格保留 `dispatch`（今天）、`bots`（Bots）、`quests`（工作）、`assets`（资料）四项，`rail: 'foot'` 保留 `system`（设置），通过 `lares-ia.spec.ts` 的严格断言。
   - `#/quests` 升级为统一「工作」中心：左侧分区导航首位整合「待办任务（6 视图：列表/看板/表格/日程/月历/时间线）」与「等你决定 / 目标 / 提醒 / 空间使命 / 口味规则」，`#/tasks` 与 `#/work` 支持无损参数保留与双向可达；`#/agents` 并发泳道既可独立路由访问（点亮「今天」），也可在「今天」页通过内联「队列与并发」视图直接操作。
   - 顶栏收敛为左区（当前场景与按需空间胶囊）、中区（仅 `needsYou > 0` 时高亮的待裁决计数与可收起同步细条）、右区（`⌘K` + 快捷看板、通知铃、锁屏/主题/更多三簇按钮），全部颜色走 `@theme` 语义变量，零裸 CSS 选择器、零硬编码 hex。

4. **自适应右栏与多模态安全护栏**：
   - `live_webapp_sandbox` 强制渲染 `<iframe sandbox="allow-scripts" referrerPolicy="no-referrer">`，严禁包含 `allow-same-origin`，仅经 `postMessage({ channel: 'lares:data-feed', payload }, '*')` 注入只读数据。
   - 生图默认使用像素尺寸（`1024x1024` / `1152x2048` / `1792x1024`）与 `openai/gpt-image-2.5-sunburst`，严禁传 `2k` 或宿主本地路径；`status === 'unknown'` 或 `reconcile_required === true` 时仅渲染单步「对账」按钮；`available_total === null` 时渲染「未设上限 / 未知」，绝不显示 `0`。
