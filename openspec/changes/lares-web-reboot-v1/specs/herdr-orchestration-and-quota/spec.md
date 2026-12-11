## ADDED Requirements

### Requirement: Alma-Herdr 结构化转录与按需翻转终端
Alma-Herdr 模式 SHALL 以注意力顺序（`Needs you → Working → Settled`）排序会话，并默认渲染解析后的折叠步骤转录与受实时转录校验保护的 `1 / 2 / 3 / Esc` CLI Prompt 卡片。`@xterm/xterm` MUST 仅在用户点击 `terminal-flip` 后懒加载，关闭终端时 MUST 销毁连接。

#### Scenario: 未翻转终端时不加载 xterm
- **WHEN** 用户打开 Herdr 会话列表与转录视图但未点击 `terminal-flip`
- **THEN** 网络请求与已加载模块中不包含 `@xterm/xterm` chunk
- **AND** 遇到 `prompt_not_open` 或 `agent_blocked` 时明确提示刷新或使用数字选项且不自动重发

### Requirement: 能力诚实的多 Agent 编排与零污染 /btw
所有运行时默认使用角色泳道组织的 Subagent Tree（深度 `1..2`，MUST 拒绝深度 `3`）。Native Swarm SHALL 严格仅对 `agy` 与 `kimi` 开放，其他运行时 MUST 禁用 Swarm 入口并说明「该运行时不具备原生群集能力」。`/btw`（`⌘/`）SHALL 对所有运行时可用且严格保持 `pollutes_main_context: false`，不写入主转录也不计入 `ContextXRay`。

#### Scenario: 非 AGY/Kimi 运行时禁用 Native Swarm
- **WHEN** 当前运行时为 `claude_code`、`codex`、`gemini`、`pi` 或 `ollama`
- **THEN** Native Swarm 入口处于 `disabled` 状态并展示「该运行时不具备原生群集能力」与子代理树引导

#### Scenario: /btw 零主上下文污染
- **WHEN** 用户通过 `⌘/` 发起 `/btw` 提问并关闭浮层
- **THEN** 主会话转录条目数与 `ContextXRay` token 分段均保持不变

### Requirement: 纯 7-Agent 原生配额表与机器唤醒
配额工作台 SHALL 按 `AGENT_RUNTIME_IDS` 固定顺序渲染恰好 7 行原生配额对账表，禁止出现 Magpie、购买、升级或解锁按钮。机器工作台 SHALL 展示 SSH 主机、WoL/Cloud VM/SSH 探测唤醒、`auto_attach_herdr`、仅回环远程桌面状态，并在 `423 Locked` 时展示解锁恢复说明。

#### Scenario: 7 行固定顺序与零商业化门禁
- **WHEN** 打开 `tool-quota`
- **THEN** 渲染恰好 7 行（顺序为 `agy`, `kimi`, `claude_code`, `codex`, `pi`, `gemini`, `ollama`）
- **AND** 页面文本不含 Magpie、Upgrade 或 Pricing 字样
