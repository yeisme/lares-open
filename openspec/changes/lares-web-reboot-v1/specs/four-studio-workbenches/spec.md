## ADDED Requirements

### Requirement: 零重型壳轻量 IDE 与 Owner 敏感文件遮罩
IDE 工作台 SHALL 在桌面端采用三段布局（`208px` File Tree、`minmax(0, 1fr)` 原生 `<pre><code>` 只读/受限编辑、`208px` Outline），支持 `⌘P` Quick Open、`⌘⇧F` Regex Search（上限 500 条）、`⌘S` 带 `expected_mtime_ms` 冲突检测写回与 VS Code/Cursor 跳转。Owner 读取 `.env*` 与 `~/.ssh/config` 时 MUST 默认开启 `ScreenShareMask`，严禁引入 Monaco 或 CodeMirror。

#### Scenario: .env 默认打码与 mtime 冲突保护
- **WHEN** Owner 打开工作区 `.env.local`
- **THEN** 敏感值默认处于 `ScreenShareMask` 遮罩态，可由本会话显式切换显示
- **AND** 若写回时 `expected_mtime_ms` 不一致则阻断覆盖并提示差异

### Requirement: Git 源码控制、SVG 提交图与 Worktree 三道删除门
Git 工作台 SHALL 支持文件与 `hunk_id` 级 stage/unstage、`merge-tree` 预检、原生 SVG 多泳道提交图（禁止 ECharts）、分支与 Stash 管理，并显式展示 Worktree 三道删除门（活跃写租约阻断、脏工作区需 `confirm_destructive: true`、未合并提交禁止销毁）。所有破坏性操作 MUST 经 `confirmed_by_owner` 明确确认。

#### Scenario: 活跃写租约与脏工作区门禁
- **WHEN** 用户尝试删除带有 active writer lease 或未合并提交的 Worktree
- **THEN** UI 明确展示阻断原因并禁用销毁动作，不静默强制删除

### Requirement: 零 TipTap 双态富文本工作室与按需清洗 Mermaid
Rich Text Studio SHALL 支持 `raw_markdown ⇄ blocks` 双向切换（Read Mode、原生分块 Edit Mode、原生 `textarea` 源码 Mode），保持标题 ID 稳定，禁止引入 TipTap、ProseMirror 或 Yjs。Mermaid MUST 按需懒加载并对输出 SVG 进行安全白名单清洗，渲染失败时降级展示源码与错误信息。

#### Scenario: Mermaid 按需加载与安全清洗
- **WHEN** 文档不含 Mermaid 块时打开 Rich Text Studio
- **THEN** 不加载 Mermaid chunk；包含 Mermaid 块时懒加载并剥离任何脚本或事件属性

### Requirement: 六类顶层媒体工作室与 Other 溢出桶
Media Studio 顶层 SHALL 严格仅展示六类（`image`、`video`、`audio`、`pdf`、`table`、`svg`），`html` 与 `model3d` MUST 归入 `Other` 溢出桶。图片支持缩放/平移/棋盘格/Before-After 滑块与百分比坐标 `rect/arrow/point` 标注（`@media` 附着给 Agent）；视频支持 `±1f`、倍速、A-B 循环、抓帧与 Gemini Decision `keep/review/cut` 时间轴；音频支持 SVG 波形与可点击 `AudioTranscriptCue` 联动。

#### Scenario: 顶层分类与百分比标注契约
- **WHEN** 打开 `tool-media`
- **THEN** 顶层分类恰好为 6 类（`image / video / audio / pdf / table / svg`），`html` 与 `model3d` 位于 `Other` 桶内
- **AND** 图片标注提交给 Agent 时坐标严格为 `0..100` 百分比值
