## ADDED Requirements

### Requirement: 零 TipTap 双态富文本工作室
`studio-workbench` SHALL 消费 `RichDocument`（`lares.rich_document.v1`），`raw_markdown` 源码态与 `blocks` 渲染态 SHALL 一一对应并可双向切换。块编辑 MUST 以原生元素实现，MUST 不引入 TipTap、ProseMirror 或 Yjs。`toc` 与标题 `id` SHALL 在两次切换间保持稳定。

#### Scenario: 源码态到渲染态
- **WHEN** 用户把含 callout、math 与 mermaid 的 `raw_markdown` 切换到渲染态
- **THEN** 对应 `blocks` 依次渲染，`toc` 的标题锚点不变

#### Scenario: 无富文本框架 DOM
- **WHEN** 用户打开 `studio-workbench`
- **THEN** DOM 中不存在 `.ProseMirror` 或 `.tiptap`

### Requirement: 6 类目媒体工作室
`media-workbench` 顶层 SHALL 恰好呈现 `media-category-image`、`media-category-video`、`media-category-audio`、`media-category-pdf`、`media-category-table`、`media-category-svg` 六个类目。契约枚举中的 `html` 与 `model3d` MUST 保持可注册、可打开，但归入"其他"溢出桶而不占顶层类目。标注、剪切决策与转录 cue SHALL 分别遵循 `MediaAnnotation`、`VideoCutSegment` 与 `AudioTranscriptCue`。

#### Scenario: 顶层类目数量
- **WHEN** 用户打开 `media-workbench`
- **THEN** 可见的 `data-testid^="media-category-"` 元素恰好为 6 个

#### Scenario: 打开 html 资产
- **WHEN** 用户从"其他"桶打开一个 `html` 资产
- **THEN** 资产在沙箱预览中打开，顶层类目仍为 6 个

### Requirement: 纯 7-Agent 原生配额面板
`quota-panel` SHALL 只消费 `NativeAgentQuotaSnapshot`（`lares.agent_quota.v1`），并恰好渲染 `quota-row-agy`、`quota-row-kimi`、`quota-row-claude_code`、`quota-row-codex`、`quota-row-gemini`、`quota-row-pi`、`quota-row-ollama` 七行。面板 MUST 不集成任何第三方配额网关，MUST 不渲染升级、解锁或购买控件。

#### Scenario: 七行一一对应
- **WHEN** 用户打开 `quota-panel`
- **THEN** 可见的 `quota-row-*` 恰好为 7 个且与 `AGENT_RUNTIME_IDS` 一一对应，每行 `primary_used_pct` 介于 0 与 100 之间

#### Scenario: 零付费墙
- **WHEN** 任一运行时的 `primary_used_pct` 超过 90
- **THEN** 面板只显示真实百分比与 `resets_at`，页面上不存在 `quota-upsell`

#### Scenario: 未知不归零
- **WHEN** 某运行时的探测失败（`source` 为 `session_counter` 以外的降级来源或快照过期）
- **THEN** 该行显示"未知"并标注来源，而不是 `0`
