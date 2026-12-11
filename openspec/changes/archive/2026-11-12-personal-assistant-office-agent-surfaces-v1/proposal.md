# Personal Assistant 全平台体验升级：Alma 级办公工作台、MyGo 原生桌面端、移动端配对与 DSH 桥接插件（v1）

## Why

当前 `client/personal-assistant` 已具备冷静调度台 Web 基础，但对标 `alma.now` 与个人办公市场主力需求，仍需补齐：新增契约投影（原生内核、记忆库、Prompt Apps、插件沙箱 UI、实时多模态、设备配对、交互式成果）、Alma 级会话与分屏 Office Canvas 体验、`mygo v0.6.3` 三平台原生桌面宿主、手机端扫码配对伴侣壳，以及融入 DeepSeek Harness 的 `@yeisme/dsh-personal-assistant` 插件。

## What Changes

- **`packages/contracts` & `packages/client-core` & 原 BFF 客户端**：冻结 `rt_pa_native`、`assistant.memory.v1`、`assistant.prompt_app.v1`、`assistant.plugin.v1`、`assistant.pairing.v1`、`assistant.realtime.v1` 与交互式 Artifact/Office Canvas 契约及 fail-closed 解析器、mock 场景覆盖。
- **`apps/web` Alma 级办公工作台升级**：
  - 统一 `Needs You` 置顶侧栏、Herdr 窗格「结构化会话 ↔ 真实终端」一键翻转、Agent 结构化提问可点击选项按钮；
  - 会话右侧分屏 **Interactive Office Canvas & Live Artifacts**（沙盒 HTML/React/Mermaid/SVG/Markdown/CSV 数据透视表/代码 Diff 预览、源码切换、全屏与下载）；
  - **Prompt Apps 中心**（`#/apps` 与 `⌘K` 快捷唤起、参数化动态表单、模型/工具/无痕开关、执行历史与 JSON 导入导出）；
  - **透明可编辑 Memory 中心**（`#/assets?tab=memory`：搜索、标签筛选、重要度/持久性编辑、单条遗忘、会话工具栏无痕开关）；
  - **纯云端实时语音对讲条与截屏视觉卡片**（流式波形、随时打断、锁屏自动静音文字敏感正文）及 **CSP 隔离插件 UI 槽**（`sandbox="allow-scripts"` + typed `postMessage`）。
- **`desktop/` MyGo 原生桌面宿主**：基于 `mygo v0.6.3`（`CGO_ENABLED=0`）嵌入前端构建产物并拉起本机 `agent/personal-assistant`（默认 `PGlite`），提供全局热键 Spotlight 悬浮条、系统托盘（Needs You 计数与快速批准）、原生区域截屏、`pa-local://` 不透明文件/媒体回环桥与系统锁屏状态同步。
- **`apps/mobile` 移动端伴侣壳**：响应式移动工作台（Needs You 首页、一键点按回答与 Tier 2 审批、移动窄屏终端条、局域网直连 / E2EE 中继扫码配对、多电脑切换）。
- **`packages/dsh-plugin`（`@yeisme/dsh-personal-assistant`）**：严格遵循 DSH `0.2.x` 官方表面（`sidebar.panellist` + `main` 全局页、会话右栏 `dockkit` Companion、精确 `/api/pa-bridge/rpc` 路由、中英双语 `locale` 与 `ctx.effect` 干净卸载）。

## Non-Goals

- 客户端绝不持有风险分级真源、Provider 明文密钥、业务持久化或未对账副作用自动重试按钮。
- 严禁新增裸 CSS 选择器或硬编码十六进制颜色，全部复用 `tailwind.css` `@theme` 语义变量。
- 不自建 DSH 窗口/拖拽 tab 系统。
