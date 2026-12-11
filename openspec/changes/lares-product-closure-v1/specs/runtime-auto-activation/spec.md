## ADDED Requirements

### Requirement: 本机已安装外部运行时与本地 Ollama SHALL 全自动发现即启用

控制面运行时探测逻辑 MUST 自动检查本机 `PATH` 中的受支持外部运行时（Codex、Claude Code、Gemini CLI、OpenCode）与本地 Ollama 服务连通性：凡真实探测到可执行文件或本地服务存活的运行时，MUST 直接标记为 `ready` 并开放使用，无需用户手工在系统页二次点启用；未安装或不可达的运行时 MUST 如实返回 `not_installed` 或 `unreachable`，SHALL NOT 伪造可用状态。

#### Scenario: 探测到本机已安装 CLI 自动标为可用
- **WHEN** 本机 `PATH` 存在可执行的 `codex` 或 `claude` 二进制，或本地 Ollama 端口探活成功
- **THEN** 运行时探测接口 SHALL 将其状态返回为 `ready` 并在输入栏运行时菜单中立即可选

#### Scenario: 未安装的 CLI 保持 fail-closed
- **WHEN** 本机未安装某外部 CLI
- **THEN** 探测接口 SHALL 返回 `not_installed`，前端菜单 SHALL 显示中文「未安装」且禁止选中

### Requirement: 聊天输入栏 SHALL 支持直接切换当前 Bot 运行时与模型档位并持久化落盘

`RuntimeModelPicker` MUST 允许用户在对话输入栏直接点击任何 `ready` 运行时来持久化更新当前 Bot 的 `runtime_ref`，并直接切换 `模型档位`（`快速日常 / 均衡工作 / 深度推理`）与 `自主档位`。若当前 Bot 尚无基因配置，控制面/前端 MUST 自动补齐默认安全基因（`model_tier: 'balanced_work'`、`autonomy_ceiling: 1`）后保存，SHALL NOT 报「读不到这位 Bot 的设定，暂不能在这里改」。切换动作 MUST NOT 中断正在运行的 Run，并明确提示「下一轮生效」。

#### Scenario: 直接切换运行时不中断进行中的 Run
- **WHEN** 用户在 Bot 会话输入栏将运行时从 `Lares 原生内核 (Pi)` 切换为另一个 `ready` 运行时
- **THEN** 控制面 SHALL 持久化更新该 Bot 的 `runtime_ref`，当前进行中的 Run 保持不受中断，固定通知栏 SHALL 提示「已切换运行时，下一轮生效」

#### Scenario: 全中文化状态且隐藏未启用的模拟运行时
- **WHEN** 用户打开输入栏运行时菜单
- **THEN** 所有状态标签 SHALL 为中文（`可用 / 忙碌 / 降级 / 离线 / 不可用 / 未启用 / 未安装 / 待探测 / 异常`），且当 `rt_fake`（模拟运行时）处于 `disabled` 时 SHALL 默认隐藏

### Requirement: 系统页 SHALL 提供运行时与 BYOA 能力探测总览面板

`/system` MUST 内置 `RuntimeActivationPanel`，集中展示全部内置运行时与 BYOA 外部适配器的实时状态、版本号/探测详情与一键「重新探测」按钮，输入栏运行时菜单底部 MUST 提供直达该面板的入口。

#### Scenario: 一键重新探测刷新状态
- **WHEN** 用户在系统页点击「重新探测全部运行时」
- **THEN** 面板 SHALL 重新调用探测接口并更新各运行时的实时中文状态与详情
