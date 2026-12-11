## ADDED Requirements

### Requirement: 规范不透明资产 URI 协议 SHALL 仅允许合法不透明引用并硬阻断宿主路径与敏感模式

系统 MUST 在 `@pa/contracts` 冻结 `lares.asset_uri.v1`：合法 URI 仅接受 `lares://asset/((?:art|ast)_[A-Za-z0-9_-]{3,80})` 及可选安全锚点 `#(page|t|line|slot)=[A-Za-z0-9._-]{1,32}`。解析器与提取器（上限 32 条去重）MUST Fail-Closed 拒绝任何宿主机绝对路径、`..`、`/`、`\`、`%2f`、`%5c`、控制字符及 `ALL_SENSITIVE_PATH_DENYLIST` 命中项。

#### Scenario: 合法 Artifact 与 AssetRecord URI 解析与去重提取
- **WHEN** 调用 `extractLaresAssetUris` 扫描包含重复 `lares://asset/art_demo01#page=3`、Markdown 链接中的 `lares://asset/ast_file_1234567890abcdef` 及恶意路径 `lares://asset/art_demo01/../.env` 的文本
- **THEN** 提取器 SHALL 仅返回去重后的 2 条合法 URI，恶意路径遍历条目 SHALL 被完整拒绝而不会误提取前缀

#### Scenario: 拒绝宿主机绝对路径与敏感文件锚点
- **WHEN** 调用 `parseLaresAssetUri` 解析 `lares://asset//Users/alice/.env`、`lares://asset/art_001%2f..%2fetc` 或 `lares://asset/art_001#slot=server.pem`
- **THEN** 解析器 SHALL 返回 `{ ok: false, code: "invalid_argument" }`

### Requirement: AgentAssetResolver SHALL 作为唯一安全解析真源强制执行隔离、锁屏与脱敏边界

服务端 `AgentAssetResolver` 与 `POST /v1/assets/resolve` MUST 对 HTTP、Bots/Teams、MCP 与 CLI 解析强制执行六重门禁：URI 语法校验（`400`）、`owner_ref` 隔离（跨 owner 返回 `404`）、锁屏门禁（`private` 成果或 `file_workspace` 记录返回 `423 device_locked` 且正文禁读）、敏感路径硬阻断（`403 sensitive_path_blocked`）、响应全字段零宿主机绝对路径断言，以及有界读取与疑似密钥擦除。

#### Scenario: 跨 owner 与锁屏态解析均 Fail-Closed
- **WHEN** owner B 解析 owner A 的 `lares://asset/art_ownerA`，或锁屏态下 owner A 解析自己的 `private` 资产
- **THEN** 跨 owner 请求 SHALL 返回 `status: "not_found"`（HTTP 404 语义），锁屏请求 SHALL 返回 `status: "locked"`（HTTP 423 语义）且不返回正文或摘要

#### Scenario: 响应载荷严禁泄露宿主机路径字段
- **WHEN** 任何解析响应或 `ResolvedAssetView` 包含 `host_path`、`rootPath` 或形如 `/Users/...`、`C:\...` 的路径字符串
- **THEN** 契约校验与服务端响应断言 SHALL 直接拒绝该载荷，绝不透传至客户端或 Agent 上下文

### Requirement: Web 与对话输入框 SHALL 支持默认纯 URI 复制与自动芯片解析

Web 资产工作台（`tab=artifacts`）与 Asset Hub（`tab=hub`）的「Copy link for agents」默认动作 MUST 复制纯不透明 URI `lares://asset/<ref>`（多选按行分隔），右键菜单提供次级 Markdown 引用复制项。粘贴或拖拽 `lares://asset/...` 进入 Bots/Teams `ThreadComposer` 时 MUST 调用 `POST /v1/assets/resolve` 展示可视化只读芯片并在发送时注入脱敏引用上下文。

#### Scenario: Web 多选复制纯 URI 并在聊天框自动解析为芯片
- **WHEN** 用户在资产库多选两条资产执行「Copy link for agents」并粘贴至 Bot 聊天输入框
- **THEN** 剪贴板 SHALL 写入两行换行分隔的纯 `lares://asset/<ref>`，输入框 SHALL 调用 `/v1/assets/resolve` 展示两张只读状态芯片且不含任何宿主机路径

### Requirement: MCP、CLI 与桌面桥 SHALL 复用同一安全解析边界

MCP Server MUST 暴露 `resources/templates/list`（`lares://asset/{asset_ref}`）、`resources/read` 与 `asset.resolve/read/search/link/organize` 动作；`pa asset` CLI MUST 遵循 `ai-native-cli-output-contract` 提供五态输出并在派发命令支持 `--asset`；桌面 `desktop/localbridge` MUST 仅以只读 `?meta=1` 嗅探非敏感图片 MIME 与宽高，严格维持锁屏 423、敏感路径 403 且绝不返回 `rootPath`。

#### Scenario: MCP 与 CLI 通过同一 URI 解析结果一致
- **WHEN** 外部 Agent 调用 MCP `resources/read` 读取 `lares://asset/art_demo01` 或运行 `pa asset resolve lares://asset/art_demo01 --json`
- **THEN** 两者 SHALL 返回同一 `AgentAssetResolver` 产出的 owner 隔离、脱敏元数据且不含宿主机路径
