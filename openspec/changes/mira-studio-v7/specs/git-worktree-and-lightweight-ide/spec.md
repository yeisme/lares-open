## ADDED Requirements

### Requirement: 轻量 IDE 以契约驱动且零重型壳
`ide-workbench` SHALL 消费 `QuickOpenEntry`、`WorkspaceSearchQuery`、`SymbolOutlineNode`、`DiagnosticItem`、`TestRunCase` 与 `InlineFileWriteRequest`。代码 SHALL 以原生元素渲染，MUST 不引入 Monaco 或 CodeMirror；编辑能力限于带 `expected_mtime_ms` 的内联写入，并提供一键拉起本地 VS Code 或 Cursor。

#### Scenario: 工作区搜索
- **WHEN** 用户提交 `regex: true` 的 `WorkspaceSearchQuery`
- **THEN** 返回按 `path`、`line`、`column` 定位的命中，数量不超过 `max_results`（最大 500）

#### Scenario: 无重型编辑器 DOM
- **WHEN** 用户打开 `ide-workbench`
- **THEN** DOM 中不存在 `.monaco-editor`、`.cm-editor` 或 `.xterm`

### Requirement: 完整 Git 与 Worktree 生命周期
`git-workbench` SHALL 呈现 `GitChangesSnapshot`（`lares.git_changes.v1`）、`GitCommitGraphNode`、`GitBranchItem`、`GitStashEntry`、`GitMergeTreePreview` 与 `GitWorktreeOverview`。提交图 SHALL 以 SVG 绘制，Worktree 的 `lease_status` MUST 全程可见。

#### Scenario: 合并预检
- **WHEN** 用户对 `feat/x` 发起向 `develop` 的 `merge-tree` 预检
- **THEN** 返回 `clean` 与 `conflict_files`，冲突文件可在变更列表定位

#### Scenario: Worktree 租约状态
- **WHEN** 某工作树处于 `dirty_held`
- **THEN** `git-workbench` 显示该状态与 `dirty_count`，不提供一键清理

### Requirement: 危险动作需 Owner 显式确认
`force_push`、`reset_hard`、`force_discard_dirty_worktree` 与 `delete_unmerged_branch` SHALL 要求 `GitDangerousActionConfirm` 且 `confirmed_by_owner` 为 `true`，否则服务端 MUST 拒绝执行。

#### Scenario: 未确认的强推被拒绝
- **WHEN** 请求携带 `confirmed_by_owner: false` 的 `force_push`
- **THEN** schema 校验失败，远端分支未被改写

### Requirement: Owner 文件访问与硬封禁边界
已鉴权的 Owner 会话 SHALL 可读写工作区 `.env*` 与 `~/.ssh/config`，`is_sensitive_config` 条目 SHALL 带敏感标识。读取时前端 SHALL 默认启用 `owner-file-mask`。`/etc/shadow`、`/proc` 与空字节注入 MUST 对任何会话硬封禁（`owner-file-blocked`）；设备锁定态 MUST 返回 `423 Locked`。外部公开分享与证据导出 SHALL 继续执行 DLP 脱敏，不受遮罩开关影响。

#### Scenario: Owner 读取 .env
- **WHEN** Owner 在 `ide-workbench` 打开 `.env.local`
- **THEN** 文件内容可读，`owner-file-mask` 处于开启态，本会话可显式关闭

#### Scenario: 内核路径被拦截
- **WHEN** 任意会话尝试读取 `/etc/shadow` 或 `/proc/self/environ`
- **THEN** 请求被拒绝并呈现 `owner-file-blocked`

#### Scenario: 导出不受遮罩开关影响
- **WHEN** Owner 关闭 `owner-file-mask` 后触发证据导出
- **THEN** 导出产物中的敏感值仍被 DLP 脱敏
