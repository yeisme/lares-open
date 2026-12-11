# 统一资产治理与 /memory approval 写入闸门规格

## ADDED Requirements

### Requirement: `AssetAndMemoryService` SHALL 统一八类资产治理与不可变版本回滚
控制面 MUST 构建 `AssetAndMemoryService` 收敛 `memory/`、`assets-hub/`、`skills/`、`prompts/`、`artifacts.ts` 与 `office-bridge.ts`（并在旧模块保留向后兼容导出门面），全面落盘 `lares.asset_registry.v1` 的生命周期（`draft | active | deprecated | archived`）、`asset_acl_grants` 与不可变 `asset_versions`（`AssetVersionSnapshot`）。任何对 `active` 资产内容的修改或历史回滚 MUST 追加递增版本号的新快照，严禁原地覆写历史版本；仅 `active` 资产可被 Composer `@` 检索注入。

#### Scenario: 编辑活跃 Skill 并执行版本回滚
- **WHEN** 拥有 `edit` 权限的用户更新某个 `active` Skill 后在检查器中选择上一版本执行回滚
- **THEN** 服务端分别生成 `version_number = 2` 与恢复内容的 `version_number = 3` 两条不可变 `AssetVersionSnapshot`，历史版本内容保持完整可 Diff

### Requirement: `/memory approval` 写入闸门 SHALL 拦截非受信任记忆写入
控制面与对话指令 MUST 支持按 Workspace 或 Bot 配置 `/memory approval on | off`（高敏感默认 `on`）。当处于 `on` 状态时，来自外部 IM 渠道、网页抓取或非受信任子代理的长期记忆写入 MUST 被截获为 `pending_memory_proposal` 并投递至 `/inbox` 与 `/assets?tab=knowledge&kind=memory`；人类通过只读 Diff 审阅批准后方可晋升为 `active` 并记录 `approval_receipt_ref`。

#### Scenario: 非受信任子代理在 `/memory approval on` 时尝试写入长期记忆
- **WHEN** `/memory approval` 为 `on` 且外部 IM 会话触发子代理写入 `bot_core` 记忆
- **THEN** 控制面不直接覆写活跃记忆，而是创建 `pending_memory_proposal` 并在 `/inbox` 与 `/assets` 生成待审阅 Diff 提案

### Requirement: `POST /v1/assets/resolve` SHALL 对齐八前缀并执行 Fail-Closed ACL 与锁屏阻断
`server/src/assets-hub/uri-resolver.ts` 的 `BARE_OPAQUE_REF_RE` MUST 对齐 `@pa/contracts/src/asset-uri.ts` 八前缀（`art|ast|skl|mem|app|tpl|preset|cpk`）及可选 `@<version_id>` 锚点。`POST /v1/assets/resolve` MUST 校验调用方 Workspace 成员身份、`asset_acl_grants`（`read | use`）及 `deviceLocked` 状态；越权请求 MUST 返回 `permission_denied`，锁屏状态 MUST 返回 `locked`，且任何响应严禁包含宿主机绝对路径。

#### Scenario: 无权 Bot 解析其他团队私有记忆 URI
- **WHEN** 未获 `asset_acl_grants` 授权的 Bot 调用 `POST /v1/assets/resolve` 解析 `lares://asset/mem_secret123`
- **THEN** 接口对该条目返回 `status: 'denied'`（`error_code: 'permission_denied'`），不返回正文内容或宿主机路径

### Requirement: `@pa/client-core` 与 Web 资产/记忆界面 SHALL 完成合并并消除裸 `fetch()`
`packages/client-core/src/asset*.ts` 7 个资产辅助模块 MUST 合并为统一分域结构（保持 `@pa/client-core` 原导出签名兼容）；`@pa/api-client` 与 `@pa/api-mocks` MUST 补齐资产版本、ACL 与 `/memory approval` 提案传输契约；Web 端 `MemorySkillStudio.tsx` MUST 消除全部 8 处裸 `fetch()` 调用并与 `MemoryVaultPanel.tsx`、`SkillAssets.tsx` 收敛至 `/assets?tab=knowledge&kind=memory` 与 `/inbox` 审阅流，且全量通过 `node scripts/check-ui-selectors.mjs`。

#### Scenario: 在 `/assets` 与 `/inbox` 审阅记忆提案且零裸 `fetch()`
- **WHEN** 用户在 `/assets?tab=knowledge&kind=memory` 或 `/inbox` 审阅并批准一条 `pending_memory_proposal`
- **THEN** 前端完全通过 `@pa/api-client` 发起请求，只读 Diff 视图正常渲染，且 `MemorySkillStudio.tsx` 与相关页面不含任何直接 `fetch()` 或违规 CSS 选择器
