status: draft
owner: agent/lares
updated: 2026-12-03
openspec: —

# Lares 核心半成品模块收敛、组件复用解耦与连接器 Mock 规范设计（R2）

> 本文档为 **Lares 通用 Agent Team 与 Agent Bots 控制面** 的生产级改造设计规范（对应 R2 任务域），覆盖三大核心半成品模块：
> 1. **资产管理（`apps/web/src/pages/library/` 与通用 Agent 资产注册表）**；
> 2. **Agent 输入框与悬浮 Agent（`PromptComposer.tsx`、`ThreadComposer.tsx` 与 `CenteredAgentBar.tsx`）**；
> 3. **连接器契约统一、Mock 预设矩阵（`packages/api-mocks/`）与非 `?mode=mock` Fail-Closed 强约束**。
>
> 本文档仅定义现状诊断与目标架构/契约/UX 规范，**不改动仓库业务源码**；所有结论严格遵守 `/Users/yeisme/workspace/lares/AGENTS.md` 硬性不变量（禁用 `-race`、禁用受限重型编辑器/状态壳、`lares-node` 零监听端口、`scripts/check-ui-selectors.mjs` 零裸 CSS / 零硬编码 hex / 零原生 `<select>`、非 `?mode=mock` Fail-Closed、`unknown` 只对账不盲重试）。

---

## 目录

- [1. 资产管理重构：从半成品双版本堆叠到统一 Agent 资产中心](#1-资产管理重构从半成品双版本堆叠到统一-agent-资产中心)
  - [1.1 现状缺陷与代码取证](#11-现状缺陷与代码取证)
  - [1.2 通用 Agent Team / Bots 缺失能力与竞品参照](#12-通用-agent-team--bots-缺失能力与竞品参照)
  - [1.3 目标数据模型：统一 Agent 资产注册表（`lares.asset_registry.v1`）](#13-目标数据模型统一-agent-资产注册表laresasset_registryv1)
  - [1.4 目标信息架构与 `LibraryPage` UX 收敛](#14-目标信息架构与-librarypage-ux-收敛)
  - [1.5 迁移顺序与冲突消解清单](#15-迁移顺序与冲突消解清单)
- [2. Agent 输入框与悬浮 Agent 解耦：三层共享架构](#2-agent-输入框与悬浮-agent-解耦三层共享架构)
  - [2.1 四套输入实现冲突与死代码诊断](#21-四套输入实现冲突与死代码诊断)
  - [2.2 目标三层架构总览（L1 Primitive / L2 Session Engine / L3 Thin Shells）](#22-目标三层架构总览l1-primitive--l2-session-engine--l3-thin-shells)
  - [2.3 L1 `@pa/ui-kit` `PromptComposer` 核心收敛设计](#23-l1-pa-ui-kit-promptcomposer-核心收敛设计)
  - [2.4 L2 `useComposerSession`：命令、安全确认、对账与运行时统一引擎](#24-l2-usecomposersession命令安全确认对账与运行时统一引擎)
  - [2.5 L3 轻薄外壳：`ThreadComposer`、`CenteredAgentBar` 与遗留输入器迁移](#25-l3-轻薄外壳threadcomposercenteredagentbar-与遗留输入器迁移)
- [3. 连接器契约收敛、Mock 预设矩阵与 Fail-Closed 强约束](#3-连接器契约收敛mock-预设矩阵与-fail-closed-强约束)
  - [3.1 三套割裂契约与 Fail-Closed 违规点诊断](#31-三套割裂契约与-fail-closed-违规点诊断)
  - [3.2 统一规范连接器契约与状态机（`lares.connector.v2`）](#32-统一规范连接器契约与状态机laresconnectorv2)
  - [3.3 `packages/api-mocks/` 连接器 Mock 预设矩阵（9 大核心场景）](#33-packagesapi-mocks-连接器-mock-预设矩阵9-大核心场景)
  - [3.4 非 `?mode=mock` Fail-Closed 强制执行规范](#34-非-modemark-fail-closed-强制执行规范)
- [4. `AGENTS.md` 硬性不变量与门禁合规核查](#4-agentsmd-硬性不变量与门禁合规核查)

---

## 1. 资产管理重构：从半成品双版本堆叠到统一 Agent 资产中心

### 1.1 现状缺陷与代码取证

通过对 `/Users/yeisme/workspace/lares` 静态审计，当前 `apps/web/src/pages/library/` 及周边 Agent 资产链路存在 **UI 双版本堆叠冲突** 与 **底层数据面五分五裂** 两大结构性缺陷：

| 缺陷类别 | 精确代码位置与符号 | 实际故障表现与根因 |
|---|---|---|
| **v1/v2 `data-testid` 碰撞** | `apps/web/src/pages/library/AssetsBrowser.tsx:1069, 1074` (`panelToggles`) vs `apps/web/src/pages/library/v2/LibraryTopBar.tsx:5`（挂载于 `AssetsBrowser.tsx:1543`） | 当 `assetV2` 启用且处于宽屏非无限画布态时，页面同时渲染两套 `data-testid="assets-toggle-tree"` 与 `data-testid="assets-toggle-preview"` 按钮，导致自动化定位与焦点/无障碍语义冲突。 |
| **v2 侧栏切换按钮失效与 `AssetTree` 被架空** | `AssetsBrowser.tsx:1509-1528`, `1543`；`apps/web/src/pages/library/v2/LibrarySidebar.tsx`；`apps/web/src/pages/library/AssetTree.tsx:1-286` | `LibraryTopBar` 的 `onToggleSidebar` 调用 `toggleCollapsed('assets_tree')`（修改 `prefs.collapsed`），但 `AssetsBrowser.tsx:1511` 在 `assetV2 && v2Prefs.sidebarOpen` 为真时直接渲染 `<LibrarySidebar />` 而不消费 `treeCollapsed`，导致顶栏目录按钮点击无效，同时具备拖拽归集与 Bot/Team/Run 分支的 v1 `AssetTree` 在 v2 模式下完全不可达。 |
| **`ViewPopover` 排序失灵与非浮层容器** | `apps/web/src/pages/library/v2/ViewPopover.tsx:19`；`AssetsBrowser.tsx:365, 464, 1561` | ① `ViewPopover.tsx:19` 使用内联 `<div hidden={!open} role="dialog">`，直接塞在 `PageBar` 的 `actions` 行内，未走 `@pa/ui-kit` / Radix `Popover.Portal`；② `AssetsBrowser.tsx:1561` 将 `ViewPopover.onSort` 写入 `updatePrefs({ assetsSort })`（即 `v2Prefs.sort`），而主列表排序 (`AssetsBrowser.tsx:464`) 读的是 URL 参数 `filters.sort`（`parseAssetSort(params.get('sort'))` at `:365`），导致用户在视图弹窗中切换排序完全不生效。 |
| **双套 URL 筛选管线并行** | `AssetsBrowser.tsx:357-368` (`filters`) vs `apps/web/src/pages/library/v2/useLibraryQuery.ts` (`useLibraryQuery`) | v1 使用 `q/kind/bot/date/sort/col/tag/ext/dom/lock`，v2 叠加 `queue/smart/pocket/hue/rating`，两套过滤逻辑在 `AssetsBrowser.tsx:457-472` 串联执行，既缺乏单一 URL 真相源，又难以跨页面共享过滤视图。 |
| **预览区重复标签编辑器** | `AssetsBrowser.tsx:1233-1271`；`apps/web/src/pages/library/v2/AssetInspector.tsx:11` | `previewContent` 先渲染 v1 `<form data-testid="assets-tag-input">`（调用单条 `patchArtifact`），紧接着又在 `:1271` 渲染 `{assetV2 ? <AssetInspector ... /> : null}` 内部的第二个 `<TagEditor>`（走 `batchOps.run('tag', ...)`）。 |
| **内存态临时收藏 `localFavorites`** | `AssetsBrowser.tsx:194, 870-882` | `localFavorites` 为组件本地 `useState<Set<string>>`，刷新即丢失；在 `assetV2 && !deviceLocked` 时 `toggleFavorite` 才将其映射为 `rating: 5 \| 1`（`:879-880`），将「收藏」与「星级评分」语义强行混用。 |
| **旧版 1000 条全量加载器仍未退场** | `apps/web/src/pages/library/useAssetData.ts:1-51`；`AssetSideView.tsx:7, 13`；`GenomeWorkshop.tsx` | 每次分页循环最多拉取 1000 条 `ArtifactItem` 到客户端全量过滤，仍在侧边预览和 Genome 工坊中使用。 |
| **四标签页割裂与空间索引空卡片** | `apps/web/src/pages/library/LibraryPage.tsx:9-30`；`AssetHubPanel.tsx:1-1600`；`apps/web/src/pages/library/spatial/useSpatialAssets.ts:84` | `LibraryPage` 将 `artifacts`（产物）、`hub`（基础设施/算力/模型配额/订阅/清理提案，对应 `server/src/assets-hub/routes.ts:1-416`）、`transcripts`（会话档案）和 `memory`（记忆库）并列，定位混杂；`useSpatialAssets.ts:84` 将 `file_workspace` 记录转为 `content_path: ''` 的只读空壳卡片塞入空间画布，既不能预览也不能下载。 |
| **通用 Agent 资产五端割裂** | `MemoryVaultPanel.tsx:24-38` vs `MemorySkillStudio.tsx:206-219`；`SkillAssets.tsx:14` vs `ToolingPanels.tsx:117`；`PromptAppItem` (`packages/contracts/src/office-evolution.ts:177-196`)；`server/src/prompts/templates.ts:8-86`；`packages/contracts/src/bot-builder.ts:11-28` | **Memory** 分裂为 `/v1/office/memories`（`MemoryVaultPanel`）和原生 `fetch('/v1/memory/entries')`（`MemorySkillStudio`）；**Skills** 分裂为 `SkillAssets`（`/v1/skills/assets`）、`SkillsPanel` 与 `MemorySkillStudio`（`/v1/memory/skills` 草稿审批）；**PromptApps / Prompt Templates / Bot PromptConfig** 完全游离于资产库之外，仅在抽屉或 Bot 配置中零散读取。 |
| **缺失生命周期、版本快照与 Team/Bot ACL** | `packages/contracts/src/asset-library.ts:95-107`；`server/src/artifacts.ts:127-162` | `assetFieldSetSchema` 仅允许修改 `collection/tags/rating/trashed/note/seen/pile_*`；`Artifact` 仅含 `owner_ref`、`sensitivity: 'public' \| 'private'`、乐观锁整数 `revision` 与 `trashed_at`。缺少 `draft \| active \| deprecated \| archived` 生命周期、不可变版本快照/Diff/回滚血缘，以及面向 Team/Bot 的细粒度 ACL 授权。 |

### 1.2 通用 Agent Team / Bots 缺失能力与竞品参照

结合 R1 市场调研（`explorer_market/handoff.md`），生产级通用 Agent Team 与 Bots 平台对资产中心的核心诉求可总结为四点：

1. **Claude Desktop（Projects + Artifacts + Installed Apps）**：知识与交付物应与特定项目/编队绑定并支持多版本预览与受控权限复用，而非仅按媒体相册时间轴陈列。
2. **Hermes Agent（`SKILL.md` + `MEMORY.md` + `/memory approval`）**：Bot 产出的过程性技能（`skill_draft`）与长期记忆必须经过**显式审批写闸门（`/memory approval`）**才能晋升为团队或个人 `active` 资产，防止间接提示注入污染持久记忆。
3. **Raycast Teams（Shared AI Commands / Presets / Quicklinks）**：团队共享的 Prompt 模板、预设工具集与工作流蓝图应具备清晰的作用域（个人 / 团队 / 全局）、版本发布态与一键引用能力。
4. **Linear（Triage & AIG 透明度）**：Agent 产出的交付物应附带结构化元数据与可回溯的 Run/Goal 血缘，同时允许在输入区通过不透明 URI（`lares://asset/<ref>`）无痛跨场景引用。

由此可见，当前 `apps/web/src/pages/library/photos/`（Apple Photos 式时间墙、智能回忆条、灯箱）与过度工程化的 `spatial/`（无限画布 + 径向流 + 分簇图谱 + median-cut 取色 worker）偏离了通用 Agent Team / Bots 的核心生产力场景，且加剧了 v1/v2 状态撕裂。

### 1.3 目标数据模型：统一 Agent 资产注册表（`lares.asset_registry.v1`）

在不破坏现有 `art_*` / `ast_*` 不透明引用与 `lares://asset/<ref>` 安全边界（`packages/contracts/src/asset-uri.ts:92-95`）的前提下，在 `@pa/contracts` 新增统一治理头模型 `AssetRegistryEntry`（`schema: 'lares.asset_registry.v1'`），使交付产物、工作区引用、技能、记忆、PromptApp、编队蓝图与 Bot 预设共享同一套身份、生命周期、版本血缘与 Team/Bot ACL 契约。

#### 1.3.1 核心契约模型（Zod / TypeScript 规范）

```typescript
// 目标位置：packages/contracts/src/asset-registry.ts（增量新增，兼容 asset-library.ts 与 asset-uri.ts）

export const ASSET_REGISTRY_SCHEMA = 'lares.asset_registry.v1' as const

export const UNIFIED_ASSET_KINDS = [
  'artifact',        // Run / 对话交付产物（文档、代码、表格、音视频、图谱、交互 HTML）
  'workspace_file',  // 已授权工作区文件索引（ast_* 不透明引用，无明文宿主机路径）
  'skill',           // 过程性技能包（SKILL.md / 工具注入包）
  'memory',          // 持久化记忆条目（user_core / bot_core / team_shared / episodic）
  'prompt_app',      // 表单化可复用 PromptApp（assistant.prompt_app.v1）
  'blueprint',       // Prompt 模板与通用 Agent Team 编排蓝图
  'bot_preset',      // Bot 角色预设与加载配置包（botPromptConfigSchema）
  'context_pack',    // 跨阶段/跨会话上下文打包包（cpk_*）
] as const
export type UnifiedAssetKind = (typeof UNIFIED_ASSET_KINDS)[number]

export const ASSET_LIFECYCLE_STATES = ['draft', 'active', 'deprecated', 'archived'] as const
export type AssetLifecycleState = (typeof ASSET_LIFECYCLE_STATES)[number]

export const ASSET_VISIBILITY_SCOPES = ['private', 'team', 'workspace', 'public'] as const
export type AssetVisibilityScope = (typeof ASSET_VISIBILITY_SCOPES)[number]

export const ASSET_ACL_PERMISSIONS = ['read', 'use', 'edit', 'publish', 'admin'] as const
export type AssetAclPermission = (typeof ASSET_ACL_PERMISSIONS)[number]

export interface AssetAclGrant {
  grant_id: string
  principal_kind: 'user' | 'bot' | 'team' | 'role'
  principal_ref: string
  permissions: AssetAclPermission[]
  granted_by: string
  granted_at: string
  expires_at?: string
}

export interface AssetVersionSnapshot {
  version_id: string           // e.g. ver_<opaque>
  version_number: number       // 单调递增不可变版本号
  parent_version_id?: string   // 回滚或分支派生时的父版本
  content_digest: string       // sha256:<hex>
  created_by: string           // user_ref / bot_ref / run_ref
  created_at: string           // ISO-8601
  change_summary: string       // 变更摘要（脱敏）
  payload_ref: string          // 指向不可变 blob 或结构化快照引用
  approval_receipt_ref?: string // 若经过 /memory approval 或晋升审批，记录回执 ref
}

export interface AssetRegistryEntry {
  schema: typeof ASSET_REGISTRY_SCHEMA
  asset_ref: string            // art_* / ast_* / skl_* / mem_* / app_* / tpl_* / preset_* / cpk_*
  agent_uri: string            // 统一规范化：lares://asset/<asset_ref>[@<version_id>][#anchor]
  asset_kind: UnifiedAssetKind
  title: string
  summary?: string
  lifecycle: AssetLifecycleState
  visibility: AssetVisibilityScope
  owner_ref: string
  team_ref?: string
  bot_ref?: string
  run_ref?: string
  collection?: string          // 规范化路径（<=3 层，复用 normalizeCollectionPath）
  tags: string[]
  starred: boolean             // 替代内存态 localFavorites，持久化字段
  rating?: 1 | 2 | 3 | 4 | 5   // 与 starred 独立，不再用 5/1 覆盖收藏语义
  current_version_id: string
  revision: number             // 乐观并发控制整数
  acl_grants: AssetAclGrant[]
  write_gate_required: boolean // true 时（如 memory/skill 自动沉淀）必须经审批才可进入 active
  created_at: string
  updated_at: string
  trashed_at?: string
}
```

#### 1.3.2 生命周期状态机与 `/memory approval` 写闸门

```text
  [Agent 产出 / 用户草拟]
          │
          ▼
     ┌─────────┐   write_gate_required = true     ┌──────────────────────┐
     │  draft  │ ───────────────────────────────▶ │ 等待 /memory approval │
     └─────────┘   (Bot 写记忆/自动提取 Skill)     │ 或人工 Review 回执    │
          │                                       └──────────────────────┘
          │ 直接发布（个人/人工确认）                         │ 审批通过 (approval_receipt_ref)
          ▼                                                 ▼
     ┌───────────────────────────────────────────────────────────┐
     │                           active                          │ ◀─── 可被 Composer @引用 /
     └───────────────────────────────────────────────────────────┘      Bot 注入 / Team 复用
          │                                       ▲
          │ 替代新版本上线或手动弃用                │ 重新启用（生成新版本）
          ▼                                       │
     ┌──────────────┐                             │
     │  deprecated  │ ────────────────────────────┘
     └──────────────┘   (旧引用仍只读解析，禁止新绑定)
          │
          │ 归档 / 软删保留审计血缘
          ▼
     ┌──────────────┐
     │   archived   │   (不可被 @ 自动补全检索，仅档案/Diff/回滚可见)
     └──────────────┘
```

- **不可变版本快照与 Diff/回滚**：任何对 `active` 资产内容（Skill Markdown、Memory 正文、PromptApp 模板、Blueprint 结构、Artifact 替换版本）的更新，服务端必须生成新的 `AssetVersionSnapshot`（`version_number + 1`，记录 `parent_version_id`），禁止原地覆盖历史版本内容。前端资产检查器提供只读文本/结构化 Diff 审阅（遵守 `AGENTS.md` 禁止重型编辑器规则）及一键「回滚为新版本」（生成指向目标历史内容的新快照）。
- **Team / Bot ACL 与 Fail-Closed 校验**：
  - `visibility === 'private'` 仅 `owner_ref` 可见；`visibility === 'team'` 仅同 `team_ref` 成员及显式 `acl_grants` 中的 `bot_ref` 可 `read/use`；`visibility === 'workspace'` 对工作区全员只读可用。
  - 当 Bot 在运行期解析 `lares://asset/<ref>` 时，`POST /v1/assets/resolve`（`packages/contracts/src/asset-uri.ts:54`）必须校验当前调用 Bot 是否拥有对应 `asset_ref` 的 `read` 或 `use` 权限，且该资产未处于 `archived`（或被设备锁屏遮蔽）；越权或锁屏一律返回 `status: 'locked'` 或 `error_code: 'permission_denied'`，绝不透传正文或宿主机绝对路径。
- **`lares://asset/<ref>` 扩展与跨场景复用**：将 `packages/contracts/src/asset-uri.ts:92` 的 `ASSET_REF_RE` 从 `/^((?:art|ast)_[A-Za-z0-9_-]{3,80})$/` 增量扩展为 `/^((?:art|ast|skl|mem|app|tpl|preset|cpk)_[A-Za-z0-9_-]{3,80})$/`（其中 `cpk_` 为 `context_pack` 的规范前缀），并兼容可选 `@<version_id>` 锚点 `lares://asset/<asset_ref>[@<version_id>][#anchor]`，使以下四类核心场景采用同一套 URI 引用语法：
  1. **Composer（`PromptComposer` / `ThreadComposer` / `CenteredAgentBar`）**：`@` 选择器按 `asset_kind` 分组展示已授权 `active` 资产，插入为 `lares://asset/<ref>` token 或附件芯片。
  2. **Bot Builder（`bot-builder.ts`）**：`knowledge_pocket_ids` 与 `injected_skill_ids` 逐步兼容 `lares://asset/skl_*` 与集合口袋引用，统一显示资产当前版本号与权限状态。
  3. **Team Playbooks**：编排蓝图声明所需输入资产与输出产物规范，引用 `active` 版本的 `blueprint` / `skill` / `bot_preset`。
  4. **PromptApps（`PromptAppItem`）**：允许将验证通过的 `PromptApp` 发布到资产库供团队共享，在 Composer 中通过 `/app` 或 `@` 快捷调用并读取预设表单字段。

### 1.4 目标信息架构与 `LibraryPage` UX 收敛

遵循 R3 确立的新 `5+1` 导航收敛决议（P1 经 OpenSpec 与新增 `ADR 0009` 固化并替代 `docs/architecture/one-person-company-architecture.md:151-162` 旧版 `5+1`，保持 `/assets` 作为一级入口不新增主导航项，同时恪守 `ADR 0001` 的 Workbench L1–L3 唯一真源语义），对 `apps/web/src/pages/library/` 进行彻底的信息架构收敛：

```text
LibraryPage (/assets)
├── 域 A：通用 Agent 资产中心（默认主视图，由统一 AssetsBrowser 承载）
│   ├── 顶栏统一筛选与视图工具（单真源 URL Query + @pa/ui-kit Popover）
│   ├── 分区切换（HudTabs，统一消费 /v1/assets/registry + 兼容子接口）：
│   │   ├── tab=all         全部可用资产（交付产物 / 工作区授权文件 / 技能 / 记忆 / PromptApp / 蓝图）
│   │   ├── tab=deliverables交付产物（原 artifacts，含文档/表格/代码/媒体）
│   │   ├── tab=knowledge   知识与能力（整合原 MemoryVault + SkillAssets + MemorySkillStudio 审批队列 + PromptApps/Templates）
│   │   └── tab=transcripts 会话档案（原 TranscriptsPanel，只读归档）
│   └── 三栏收敛布局：
│       ├── 左栏（统一目录/智能集合树）：整合原 AssetTree 与 LibrarySidebar，唯一受 treeCollapsed 控制
│       ├── 中栏（主工作区）：Grid 网格 / List 列表（+ 轻量 Board 自由画板，可按需开启）
│       └── 右栏 / 底栏（统一检查器）：预览 + 版本历史/Diff/回滚 + Team/Bot ACL + 单一 TagEditor + 关联任务/会话
│
└── 域 B：基础设施与账本独立视图（从通用知识资产剥离）
    └── tab=infra（原 AssetHubPanel）：仅保留算力节点（compute_node）、模型配额（model_quota）、
        订阅账本（subscription_custom）与管家清理提案，不再与知识/技能资产混用视图状态。
```

#### 关键 UX 与工程收敛要求

1. **单一 URL 真相源（Unified Library Query Store）**：
   - 将 `AssetsBrowser.tsx:357-368` 的 v1 `filters` 与 `v2/useLibraryQuery.ts` 合并为唯一的 `useUnifiedLibraryQuery()`（URL 参数规范：`tab`, `q`, `kind`, `lifecycle`, `visibility`, `bot`, `team`, `col`, `tag`, `sort`, `view`, `queue`）。
   - `ViewPopover.tsx` 改用 `@pa/ui-kit` 的 `Popover.Root / Popover.Portal / Popover.Content` 浮层（彻底删除 `ViewPopover.tsx:19` 的内联 `<div hidden={!open}>`），其 `sort` 变更直接写入 URL `?sort=...`，保证列表排序、弹窗勾选与浏览器后退/分享链接完全一致。
   - **合规红线**：弹窗与筛选栏中所有选择器严格使用 `@pa/ui-kit` `SegmentedControl` / `RichSelect` / `Select`，禁止原生 `<select>`，禁止任何硬编码十六进制颜色或裸 CSS 类名。
2. **消除碰撞与冗余组件**：
   - 合并 `LibraryTopBar` 与 `panelToggles` 为单一顶栏组件，全页仅保留一组 `data-testid="assets-toggle-tree"` 与 `data-testid="assets-toggle-preview"`，同时将 `LibrarySidebar` 接入 `treeCollapsed` 状态。
   - 删除 `AssetsBrowser.tsx:1233-1267` 的 v1 `<form data-testid="assets-tag-input">`，统一由检查器内唯一的 `<TagEditor>` 执行（支持回车添加、批量打标、乐观锁 `revision` 校验与撤销）。
   - 废除组件内存态 `localFavorites`（`AssetsBrowser.tsx:194`），改用契约字段 `starred: boolean` 通过批量接口持久化，并与 `rating: 1..5` 解耦。
   - 替换 `useAssetData.ts:1-51`（1000 条全量拉取）：`AssetSideView.tsx` 改为按 `refId` 调用单条/解析接口 `POST /v1/assets/resolve`（或 `GET /v1/artifacts/:ref`），`GenomeWorkshop.tsx` 改为服务端搜索分页。
3. **精简与退场过度耦合的媒体相册模块**：
   - **下线/退场 `apps/web/src/pages/library/photos/`**（`PhotosWallView`、`PhotosLightbox`、`PhotosTimelineBar`、`SmartMemoriesStrip`）：Apple Photos 式的「智能回忆/胶片密度墙」与通用 Agent Team 资产复用目标无关，且依赖已废弃的 `localFavorites`。
   - **瘦身 `apps/web/src/pages/library/spatial/`**：下线高复杂度的 `WaterfallAssetView`、`JustifiedAssetView`、`InfiniteAssetCanvas`（径向流/色相分簇/median-cut 色彩 worker）与 `HeroZoomPortal`，仅保留结构化的 **Grid / List** 视图及可选的轻量协作看板（`AssetBoards`，用于团队把资产整理到任务上下文），避免在通用工作台中维护重型图形排版引擎。
   - **修复 `file_workspace` 空卡片问题**：`useSpatialAssets.ts:84` 不再把 `content_path: ''` 的工作区索引直接伪装为 `ArtifactItem` 混入产物列表；工作区文件作为独立的 `asset_kind: 'workspace_file'` 展示明确的可读状态、授权主机来源与「引用到对话」动作，无法通过控制面安全读取时明确显示「需节点在线 / 仅元数据可用」。

### 1.5 迁移顺序与冲突消解清单

| 阶段 | 迁移对象 | 动作 | 验收指标 |
|---|---|---|---|
| **Step 1（止血修复）** | `AssetsBrowser.tsx`, `LibraryTopBar.tsx`, `ViewPopover.tsx` | 去重 `data-testid`；`ViewPopover` 改用 `Popover.Portal` 且 `onSort` 写入 URL `filters.sort`；顶栏目录按钮控制唯一侧栏；删除 v1 重复标签 `<form>`；`starred` 持久化替换 `localFavorites`。 | E2E 中 `data-testid` 唯一；切换排序列表实时重排且刷新保持；`check-ui-selectors.mjs` 通过。 |
| **Step 2（收敛淘汰）** | `useAssetData.ts`, `AssetSideView.tsx`, `photos/*`, `spatial/*` | `AssetSideView` 与 `GenomeWorkshop` 改用按需解析/分页接口；移除 `photos/` 相册墙与重型 `spatial/` 布局 worker；收敛 `useSpatialAssets.ts` 的空 `content_path` 注入。 | 零 1000 条全量启动请求；`workspace_file` 卡片状态诚实不误导可下载。 |
| **Step 3（统一注册表）** | `@pa/contracts`, `server/src/`, `MemoryVaultPanel`, `MemorySkillStudio`, `SkillAssets`, `PromptApp` | 落地 `lares.asset_registry.v1`（`lifecycle`、`visibility`、`acl_grants`、`AssetVersionSnapshot`、`/memory approval` 写闸门）；在 `LibraryPage` 整合 Deliverables / Knowledge(Skills+Memory+PromptApps) / Transcripts / Infra 五大清晰分区。 | Memory/Skill/PromptApp/Blueprint 均可通过 `lares://asset/<ref>` 在 Composer 与 Bot Builder 中统一检索、鉴权解析与跨场景引用。 |

---

## 2. Agent 输入框与悬浮 Agent 解耦：三层共享架构

### 2.1 四套输入实现冲突与死代码诊断

当前代码库中存在 **四套彼此割裂的输入组件**，导致修复与特性无法复用，且悬浮输入条出现严重的命令泄露与功能缺失：

1. **`PromptComposer`（`packages/ui-kit/src/composer/PromptComposer.tsx:108`）**：设计良好的 `@pa/ui-kit` 纯展示原语，内置 `PickerLayer`（`document.body` Portal、`placePicker` 视口避让、`scopes` 范围标签、`PageUp/PageDown`、`PickerPreview` 预览窗格）、`tokenizeComposer` / `tokenBackspace` 镜像高亮层、`pending` 命令芯片与 `commandOptions`、`onTrayPick`、`onAltSubmit` / `onBackgroundSubmit`、`idleAction`、`footer`、`insert` 与 `triggerRequest`。但目前仅在 `apps/web/src/pages/bots/ConnectorThread.tsx:55` 中作为只读禁用壳直接引用，且自身内部持有 `useState('')` 的 `text` 状态（`:140`），缺乏受控重置通道。
2. **`ThreadComposer`（`apps/web/src/components/ThreadComposer.tsx:150`，1526 行）**：控制面有状态大包装器（用于 `BotChat.tsx:1298` 与 `FleetHerdrPanes.tsx:201`），但存在四处内部裂痕：
   - **未使用的 `dense` 模式**：`:66` 声明 `dense?: boolean`（注释明确写「悬浮助手档：两行布局，底行只留『+』与 leading…」），并在 `:192, 705, 713-719, 1018, 1049, 1087, 1091` 大量分支判断，但全仓 **0 个调用方** 传入 `dense`（`rg -n "\bdense\b" apps/web/src/` 已核实）。
   - **孤立失踪的 `ReferencePickerButton`**：`ThreadComposer.tsx:687-701` 构造 `picker = <ReferencePickerButton openRequest={pickerRequest} ... />` 并于 `:744` 传给 `<ComposerToolbar picker={picker} />`；然而 `ComposerToolbar.tsx:64, 105-442` 声明了 `picker?: React.ReactNode` 却 **从未渲染它**，而是自行渲染了一个只有基本触发项的 `<Popover.Root data-testid="composer-plus-trigger">`（`:226-321`）。结果在非 `compact` 模式下 `ReferencePickerButton` 根本未挂载，导致 `/attach` 命令触发 `setPickerRequest`（`ThreadComposer.tsx:612`）完全失效。
   - **双模型/运行时选择器并存打架**：`ComposerToolbar.tsx:376` 渲染 `<EngineModelConfigPopover locked={isLocked} />`（配置 Pi 原生模型 / ACP + Login / JEV 判定模型），紧接着在 `:386-395` 又并排渲染 `<RuntimeModelPicker />`（通过 `updateBot` 修改 `runtime_ref` 及 `patchGenome` 修改 `model_tier`）。更严重的是，`EngineModelConfigPopover.tsx:314-397` 绕过 `@pa/api-client` 直接使用原生 `fetch`，并在组件文件内硬编码了 `MOCK_PI_CONFIG` / `MOCK_ACP_ITEMS` / `MOCK_JEV_POLICY`（`:94-160`）。
   - **脆弱的 `draftPrefix` 与 DOM 原型链 Hack**：因为 `PromptComposer` 内部私有持有 `text`，`ThreadComposer` 只能通过 `onChange` 同步一份 `draftPrefix`（`:973-977`），当 `PromptComposer.reset()`（`PromptComposer.tsx:275`）执行时 `draftPrefix` 不会自动归零；而 `applyInlineSuggestion`（`ThreadComposer.tsx:205-208`）甚至通过 `Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set` 强行篡改 DOM 并派发伪造 `input` 事件。
3. **`CenteredAgentBar`（`apps/web/src/components/bots/CenteredAgentBar.tsx:134`，1135 行）**：全局挂载在 `AppShell.tsx:1075`（在 `/bots*`、`/teams*` 路由返回 `null`）。它 **完全绕开了 `PromptComposer` 与 `ThreadComposer`**，从零手写了一套原生 `<textarea>`（`:1063`）、手动 `scrollHeight` 高度计算（`:255-261`）、独立 `LOCAL_BAR_COMMANDS`（`:72-80`）及非 Portal 的 `absolute bottom-full` 弹层（`:645-727`），造成以下严重缺陷：
   - 缺失 `PickerLayer` Portal 定位、范围切换芯片、右侧预览窗格、`PageUp/PageDown`、`tokenBackspace` 镜像高亮、命令参数选项 `commandOptions`。
   - 缺失附件拖拽/粘贴上传、`AttachmentStrip`、`lares://asset/` URI 实时解析芯片、`outbox-store`、`useComposerQueue` 排队与 `useIncognito` 无痕模式。
   - **斜杠命令泄露为普通聊天文本**：`handleSend`（`:460-507`）仅在本地处理 `clear` / `help`，其余依赖 `threadCommands.find(...)`。若用户输入了 `LOCAL_BAR_COMMANDS` 中声明的 `/plan`、`/draft`、`/new`、`/status`，但控制面 `threadCommands` 未返回该命令（或 `slashOn` 未就绪），执行会直接穿透到 `:509-512` 的 `sendChat(activeTarget.thread, body)`，**把 `"/plan ..."` 当成纯聊天文本发给 Bot**！
   - **危险命令与 `unknown` 状态处理降级**：遇到 `needs_confirmation`（`:488`）不弹确认框而直接报错让用户「前往主对话执行」；遇到 `unknown`（`:491`）仅提示错误而无 `runReconcile` 对账按钮；上下文注入（`:509`）硬拼接 `[当前页上下文: ...]\n${text}`，污染用户消息体。
4. **遗留 `Composer`（`packages/ui-kit/src/bots.tsx:431`）与死组件 `GlobalBotDock.tsx`**：
   - `apps/web/src/pages/fleet/ThreadChatView.tsx:535` 仍在使用不支持 `/`、`@`、`#` 与附件的旧版 `Composer`；
   - `apps/web/src/components/bots/GlobalBotDock.tsx` 已被 `CenteredAgentBar` 取代，全仓 0 运行时挂载，仅在 `HostManagementView.tsx:179` 留有一条注释。

### 2.2 目标三层架构总览（L1 Primitive / L2 Session Engine / L3 Thin Shells）

为彻底消除四套实现重复建设与逻辑分叉，重构为职责单一的三层架构：

```text
┌───────────────────────────────────────────────────────────────────────────┐
│ L3 表现壳（Thin Presentation Shells，仅负责版式与页面上下文绑定）          │
│                                                                           │
│  ┌────────────────────────────────┐   ┌────────────────────────────────┐  │
│  │ ThreadComposer                 │   │ CenteredAgentBar               │  │
│  │ (BotChat / FleetHerdrPanes /   │   │ (AppShell 全局悬浮条：         │  │
│  │  ThreadChatView 替代遗留版)     │   │  TargetSwitcher + PageCtxChip) │  │
│  └───────────────┬────────────────┘   └───────────────┬────────────────┘  │
└──────────────────┼────────────────────────────────────┼───────────────────┘
                   │ 共享同一会话编排引擎                 │
                   ▼                                    ▼
┌───────────────────────────────────────────────────────────────────────────┐
│ L2 共享会话与命令引擎（apps/web/src/features/composer/useComposerSession） │
│                                                                           │
│  • 统一斜杠命令注册表（localCommands + serverCommands，严格 Fail-Closed）  │
│  • 危险命令 <Dialog> 二次确认 + unknown -> runReconcile 恢复卡            │
│  • outbox-store + useComposerQueue 排队 / ⌘↵ 插话引导 / 后台发送          │
│  • 附件上传 + 截屏 + lares://asset/<ref> 实时解析与权限芯片                │
│  • 结构化 PageContext 附带（不再粗暴拼接原文前缀）                          │
│  • 统一 Runtime & Engine Config（迁移自 EngineModelConfigPopover 的 API）  │
└──────────────────────────────────┬────────────────────────────────────────┘
                                   │ 注入受控 props / slots
                                   ▼
┌───────────────────────────────────────────────────────────────────────────┐
│ L1 纯 UI 原语（packages/ui-kit/src/composer/PromptComposer.tsx）          │
│                                                                           │
│  • 受控/非受控兼容文本协议 + 命令式 ComposerHandle（彻底消灭 DOM Hack）    │
│  • tokenizeComposer 镜像高亮 + tokenBackspace + botHue 染色               │
│  • document.body Portaled PickerLayer（/@# 触发、范围芯片、预览窗格）     │
│  • 交互式 MCP 参数表单插槽（Raycast v2.13 Elicitation Slot）              │
│  • 附件/芯片插槽（headerSlot）与底栏/右栏插槽（footer / leading / trailing）│
│  • 严格零禁限重型编辑器（零 Monaco/CodeMirror/TipTap/Yjs/TanStack）       │
└───────────────────────────────────────────────────────────────────────────┘
```

### 2.3 L1 `@pa/ui-kit` `PromptComposer` 核心收敛设计

`packages/ui-kit/src/composer/PromptComposer.tsx` 保持纯 UI 定位，不做任何控制面请求或业务存储假设，完成以下 4 项精准升级：

1. **受控/命令式文本协议（消灭 `HTMLTextAreaElement.prototype.value` Hack）**：
   - 增加可选受控属性 `value?: string` 与 `onValueChange?: (next: string) => void`（保留非受控默认以向后兼容测试），并暴露 `React.forwardRef<PromptComposerHandle, PromptComposerProps>`（含 `focus()`、`setValue(text, caret?)`、`insertText(text, at)`、`trigger(sym)`、`reset()`）。
   - `ThreadComposer` 采纳行内提示（`applyInlineSuggestion`）或 `VoiceInputButton` 写入转写文本时，直接调用 `composerRef.current?.setValue(...)` 或受控 `setValue`，不再通过 `HTMLTextAreaElement.prototype.value` 描述符伪造 `input` 事件；`reset()` 同步清空外部受控态与 `draftPrefix`，彻底根除状态漂移。
2. **新增 `elicitationSlot?: React.ReactNode`（交互式 MCP 参数补全表单，借鉴 Raycast v2.13）**：
   - 在 `PromptComposer` 正文输入区上方、附件芯片条下方预留受控插槽 `elicitationSlot`：当控制面或 MCP 工具返回 `needs_parameters` / `elicitation` 结构（例如缺少仓库分支、时间范围或审批理由）时，内嵌渲染 `@pa/ui-kit` 表单控件（`Input` / `RichSelect` / 开关），填妥后直接触发原命令或携带结构化参数继续提交，避免把「缺参」硬退回多轮纯文本追问。
3. **统一 `layoutVariant?: 'full' | 'compact' | 'floating'`**：
   - `'full'`：两行富工具栏布局（用于 `BotChat` 主对话）；
   - `'compact'`：单行紧凑布局（用于 `FleetHerdrPanes` 与改造后的 `ThreadChatView`）；
   - `'floating'`：双行悬浮布局（用于 `CenteredAgentBar`，上行文本 + 内置芯片条，下行紧凑目标切换胶囊 + `+` 快捷按钮 + 语音/发送钮，所有 `PickerLayer` 强制优先向上弹出 `placement="above"` 并随视口边界自动翻转）。
4. **严格组件门禁**：继续纯基于原生 `<textarea>` + 同步镜像层 + Radix/Portal 浮层实现，绝不引入 Monaco、CodeMirror、TipTap、Yjs、CopilotKit、TanStack、Redux 或 dnd-kit。

### 2.4 L2 `useComposerSession`：命令、安全确认、对账与运行时统一引擎

在 `apps/web/src/features/composer/` 抽取共享 Hook `useComposerSession(options)`，供 `ThreadComposer` 与 `CenteredAgentBar` 共同消费：

```typescript
export interface UseComposerSessionOptions {
  surface: 'thread' | 'floating'
  thread: ChatThreadRef | null
  capabilities: CapabilitiesSummary | null
  locked: boolean
  pageContext?: {
    pathname: string
    label: string
    entityRef?: string
    enabled: boolean
  }
  onOpenAssetPicker?: (scope?: ReferenceScopeId) => void
  onOpenUploadPicker?: () => void
  onOpenCanvas?: () => void
  onDispatch?: () => void
  onSent?: (kind: 'message' | 'command') => void
}
```

L2 引擎强制落实以下 5 项核心不变量：

1. **统一斜杠命令注册表与「绝不穿透为纯聊天」规则**：
   - 合并定义 `localCommands`（`upload`, `attach`, `clear`, `quote`, `mention`, `dispatch`, `canvas`, `incognito`, `hire`, `app`, `help`, `new`）与 `planOn` 下的 `/plan`、以及控制面下发的 `threadCommands`。
   - **严格 Fail-Closed 非回退规则**：只要用户输入以 `/` 开头（`parseSlashInput(text)` 命中），**无论是在主对话还是在 `CenteredAgentBar` 悬浮条中，绝对禁止回退到 `sendChat` 把 `/xxx` 当作普通聊天消息发出**。若命令属于本地声明但当前能力受限，或控制面未提供该命令 / `slashOn === false`，一律阻断发送并在 Notice 区明确提示原因（如「当前场景未启用 /plan，请打开计划能力或检查输入」）。
2. **统一危险命令 `<Dialog>` 二次确认与 `unknown -> runReconcile`**：
   - 抽出共享 `ComposerCommandGuard`（`@pa/ui-kit` `<ConfirmDialog>` + `NoticeLine`）：当 `runChatCommand` 返回 `status === 'needs_confirmation'` 时，无论来自 `BotChat` 还是 `CenteredAgentBar`，均就地弹出带命令摘要与风险说明的确认 `<Dialog>`（支持键盘确认与取消，不再在悬浮条中拒绝执行）。
   - 当状态为 `unknown`（控制面超时或连接中断，结果未知）时，清空输入框防止用户盲目连击重发，立即渲染带 `runReconcile('run' | 'command', ref)` 按钮的对账恢复条。
3. **共享附件、`lares://asset/` URI 解析与结构化页面上下文**：
   - 统一封装粘贴图片/拖拽文件上传（`useThreadUpload`）、剪贴板/文本内 `lares://asset/<ref>` URI 自动提取与 `POST /v1/assets/resolve` 芯片渲染（含 `locked` / `sensitive_blocked` / `permission_denied` 明确状态徽标）。
   - `CenteredAgentBar` 的页面上下文（`pageContext`）不再硬拼进消息正文的 `[当前页上下文: ...]` 字符串前缀，改为：UI 显示可一键剔除的 `PageContextChip`，发送时优先通过 `sendChat` 的结构化 `context_refs` / `metadata.page_context` 字段传递（若后端尚未升级该字段，再由传输层 adapter 显式格式化为受控头部，UI 与草稿层保持纯净）。
4. **统一运行时/模型配置与消灭内联 `MOCK_*`**：
   - 将 `EngineModelConfigPopover.tsx` 中的 `/v1/runtimes/pi/config`、`/v1/runtimes/acp/auth-status`、`/v1/kernel/jev-policy` 迁移至 `@pa/api-client` 的新模块 `packages/api-client/src/runtime-config-api.ts`，并在 `packages/api-mocks/src/runtime-config-mock.ts` 提供对应的 `MockRuntimeConfigTransport`（通过 `apps/web/src/lib/transport-mode.ts` 的 `select(...)` 门控分发）。
   - 删除 `EngineModelConfigPopover.tsx:94-160` 中的 `MOCK_PI_CONFIG`、`MOCK_ACP_ITEMS`、`MOCK_JEV_POLICY`，并消除 `EngineModelConfigPopover` 与 `RuntimeModelPicker` 的功能重叠：
     - **一级胶囊（`ComposerEngineCapsule`）**：选择当前 Bot/Team 使用的 **运行引擎/运行时（`Lares Pi` / `ACP · Claude|Codex|Gemini` / `Herdr · PTY`）**、**发送模式（对话 / 执行 / 计划）** 与 **自主护栏档位（`ApprovalLevelPicker`）**；
     - **二级抽屉/子页（`EngineAdvancedSettingsDialog`）**：收纳 Pi 模型底层参数（`reasoning_effort`、兜底链）、ACP 本机 CLI 登录探测与 JEV 判定模型策略，避免在日常输入栏弹层中同时暴露两套互相覆盖的模型开关。
5. **统一队列与无痕状态**：`useComposerQueue`、`outbox-store` 与 `useIncognito` 下沉至 L2，使 `CenteredAgentBar` 同样具备「运行中回车入队 / `⌘↵` 插话引导 / 无痕会话切换」能力。

### 2.5 L3 轻薄外壳：`ThreadComposer`、`CenteredAgentBar` 与遗留输入器迁移

| 组件 | 重构前职责与问题 | 重构后 L3 轻薄职责 |
|---|---|---|
| **`ThreadComposer.tsx`** | 1526 行巨型组件；`dense` 死分支；`picker` 传入工具栏未渲染；含 DOM 原型 Hack。 | 瘦身为完整对话壳（移除未使用的 `dense` 分支）：消费 `useComposerSession` + `PromptComposer(layoutVariant="full" \| "compact")` + `ThreadPlanDock` + `GoalProgressRow` + `ComposerToolbar`。<br>**修复 `ComposerToolbar.picker` 孤立缺陷**：将 `ReferencePickerButton` 与 `ComposerToolbar` 的 `+` 菜单整合为同一入口（`+` 菜单的「从资产库引用…」直接唤起 `ReferencePickerButton` 弹层并透传 `openRequest`），确保 `/attach` 命令 100% 可用。 |
| **`CenteredAgentBar.tsx`** | 1135 行独立实现；原生 `<textarea>`；无附件/确认框/对账；`/plan` 穿透发成聊天。 | 彻底移除原生 `<textarea>`、`buildCommandMenu`、`buildMentionMenu` 与非 Portal 弹层；改用 `PromptComposer(layoutVariant="floating")` + `useComposerSession(surface="floating")`，仅保留 **TargetSwitcher（快速切换 Bot/Team/主助理）**、**PageContextChip（当前页面上下文胶囊）** 与 **FloatingReplyBubble（轻量化即时回复/对账气泡）**。 |
| **`ThreadChatView.tsx:535`** | 仍使用遗留 `Composer`（`packages/ui-kit/src/bots.tsx:431`），无 `/` `@` `#` 与附件。 | 替换为 `ThreadComposer`（`compact` 模式）或 `PromptComposer` + `useComposerSession`，随后将 `packages/ui-kit/src/bots.tsx:431` 的旧 `Composer` 标记为 `@deprecated` 并在全仓无引用后移除。 |
| **`GlobalBotDock.tsx`** | 未挂载死组件，仅留一条注释。 | 正式下线删除 `apps/web/src/components/bots/GlobalBotDock.tsx` 及其孤立测试，并清理 `HostManagementView.tsx:179` 的过期注释。 |

---

## 3. 连接器契约收敛、Mock 预设矩阵与 Fail-Closed 强约束

### 3.1 三套割裂契约与 Fail-Closed 违规点诊断

当前 Lares 连接器体系横跨三套独立演进且互不兼容的契约与路由，同时存在严重的 Fail-Closed 破坏与 Mock 泄漏：

1. **三套割裂契约**：
   - **契约 A（`packages/contracts/src/connectors-inbox.ts:1-88`）**：定义 `ConnectorKind`（9 种：`feishu | email | telegram | slack | discord | wecom | github | gitea | webhook`）、`ConnectorStatus = 'connected' | 'degraded' | 'disconnected' | 'unconfigured'`、`ConnectorRecord` 与 `ConnectorDeliveryLog`（`ok | failed | retrying`）。由 `apps/web/src/pages/connectors/ConnectorsPage.tsx` 与 `server/src/channels/connector-routes.ts` 消费。**缺陷**：缺少 `unknown`（待对账）、`rate_limited`（限流）、`unauthorized` vs `auth_expired`、`timeout` 等状态及结构化 `error_code`。
   - **契约 B（`packages/contracts/src/runtime-todo.ts:433-490` & `tooling.ts:1-506`）**：定义 `CONNECTOR_STATES = ['connected', 'disconnected', 'not_configured', 'not_installed', 'error', 'unknown']`、`ConnectorItem`（`schema: 'assistant.connector.v1'`）与 `ConnectorFramework`。由 `apps/web/src/pages/system/ConnectorsPanel.tsx`、`ToolingPanels.tsx` 及 `packages/api-mocks/src/tooling-presets-mock.ts` 消费。**缺陷**：缺少 `degraded` 部分降级态，`error` 无细分错误码。
   - **契约 C（`packages/contracts/src/channels.ts:1-499`）**：定义 `ChannelKind`（`in_app | web_push | feishu | webhook`）、`ChannelStatusState = 'ready' | 'disabled' | 'needs_setup' | 'degraded' | 'error' | 'blocked'` 与 `ChannelDeliveryStatus = 'sent' | 'failed' | 'unknown' | 'denied' | 'skipped' | 'suppressed'`。由 `ChannelsPanel` 与 `packages/api-mocks/src/channels-mock.ts` 消费。
2. **`/v1/connectors` 路由响应混拼事故**：
   - `server/src/channels/connector-routes.ts:61`（由 `server/src/http/server.ts:1374-1388` 优先分发）返回 `{ items, total, connectors: [...control.listConnectors(owner), ...items] }`，将 **契约 B 的 `ConnectorItem` 与契约 A 的 `ConnectorRecord` 硬拼接进同一个 `connectors` 数组**，导致前端按单一类型消费时字段缺失或类型失真。
3. **`ConnectorsPage.tsx` 严重违反 Fail-Closed（`AGENTS.md` 第 6 条）**：
   - `apps/web/src/pages/connectors/ConnectorsPage.tsx:123-158` 在初始化时即填充 9 条 `defaultCatalogRecords()`（全部伪装为 `status: 'unconfigured'`），随后使用裸 `fetch('/v1/connectors')` 拉取数据，并将非 2xx 响应直接丢弃为 `null`（`:142`）、将网络异常静默吞掉（`.catch(() => undefined)` at `:158`）。当后端离线、鉴权失效（401）或返回 500 错误时，页面 **静默展示看似正常的「9 个未配置连接器」假列表**，且完全没有接入 `@pa/api-mocks`。
4. **生产包内联 Mock 泄漏与 `?mode=mock` 检测碎片化**：
   - `EngineModelConfigPopover.tsx:94-160, 314-525` 将 `MOCK_PI_CONFIG`、`MOCK_ACP_ITEMS`、`MOCK_JEV_POLICY` 直接内联在前端组件中（虽在 `!isMock` 下已实现 Fail-Closed 并仅在 `if (isMock)` 分支读取 `MOCK_*`，仍造成 Mock 常量打入主包与绕过 `@pa/api-client` 裸 `fetch` 问题）。
   - `?mode=mock` 判定分散在 6 处不同实现：`isMockModeEnabled`（`packages/api-mocks/src/index.ts:30-35`）、`isMockRequested`（`packages/api-client/src/social-workos-api.ts:529-532`）、`select`（`apps/web/src/lib/transport-mode.ts:17-22`）、`WorkbenchContext.tsx:267-268`（手动读 `params.get('mode') === 'mock'` 且默认场景为 `'normal'`，与 `packages/api-mocks/src/index.ts:56` 默认 `'acp_team_showcase'` 冲突；规范统一默认场景 ID 定为 `'agent_team_ops'`）、`plan-store.ts:232`、`SystemPage.tsx:169`（正则检测）与 `proactive/store.ts:67`。
   - `WorkbenchContext.tsx:1515-1536` 的 `listConnectors` 与 `probeConnector` 捕获异常后 `handleError(err)` 并 `return null`，使连接器面板无法区分支线/限流/对账态，难以做就地局部恢复。
5. **Mock 预设矩阵严重缺失**：
   - `packages/api-mocks/src/tooling-presets-mock.ts:244-258` 仅包含 6 条静态连接器种子，缺少 **`429 rate_limited`**、**`timeout_unreachable`**、**`degraded_partial`**、**`reconcile_required (unknown)`**、**`auth_expired` vs `unauthenticated`** 以及 **空数据集 `empty_catalog`** 场景。

### 3.2 统一规范连接器契约与状态机（`lares.connector.v2`）

在不立即破坏旧版 `/v1/tooling/connectors` 与 `/v1/channels/*` 存量测试的前提下，定义统一收敛契约 `lares.connector.v2`（落盘于 `packages/contracts/src/connectors-v2.ts`），作为 `ConnectorsPage`、`ConnectorsPanel` 与 `ChannelsPanel` 共享的唯一健康与诊断模型：

```typescript
// 目标位置：packages/contracts/src/connectors-v2.ts

export const CONNECTOR_V2_SCHEMA = 'lares.connector.v2' as const

export const CONNECTOR_HEALTH_STATES = [
  'ready',               // 在线可用，入站/出站健康
  'unauthenticated',     // 401/凭据无效/未登录或被平台吊销
  'auth_expired',        // OAuth / Token 已过期，需刷新授权
  'config_missing',      // 缺少必填配置、未安装驱动或未共享目标空间
  'rate_limited',        // 触发上游 429 限流，携带 retry_after_ms
  'degraded_partial',    // 部分能力可用（如入站正常、出站/同步受限）
  'timeout_unreachable', // 上游网络超时或控制面探活不可达
  'reconcile_required',  // 存在状态未知投递/同步（unknown），禁止盲重试，必须先对账
  'disabled',            // 用户显式停用或被 Kill-Switch 阻断
  'empty',               // 连接器已就绪但上游尚无任何可同步对象/消息（仅用于目录或空态展示）
] as const
export type ConnectorHealthState = (typeof CONNECTOR_HEALTH_STATES)[number]

export const CONNECTOR_ERROR_CODES = [
  'none',
  'unauthorized',
  'token_expired',
  'scope_insufficient',
  'config_missing',
  'driver_not_installed',
  'rate_limited',
  'partial_capability_degraded',
  'upstream_timeout',
  'network_unreachable',
  'reconcile_required',
  'kill_switch_blocked',
  'control_plane_error',
] as const
export type ConnectorErrorCode = (typeof CONNECTOR_ERROR_CODES)[number]

export const CONNECTOR_REMEDIATION_ACTIONS = [
  'none',
  'reauth',
  'refresh_token',
  'configure',
  'install_driver',
  'wait_retry',
  'reconcile',
  'enable',
  'inspect_logs',
] as const
export type ConnectorRemediationAction = (typeof CONNECTOR_REMEDIATION_ACTIONS)[number]

export interface ConnectorDiagnostic {
  error_code: ConnectorErrorCode
  http_status?: number
  retry_after_ms?: number        // rate_limited 时必填（>= 1000）
  rate_limit_remaining?: number
  diagnostic_hint: string        // 脱敏可读诊断说明（严禁包含密钥或宿主绝对路径）
  remediation_action: ConnectorRemediationAction
  remediation_target?: string    // 指向配置锚点，如 "credentials:linear.api_key"
  unknown_delivery_refs?: string[] // reconcile_required 时列出待对账投递 ID
  last_probe_at: string
}

export interface UnifiedConnectorRecord {
  schema: typeof CONNECTOR_V2_SCHEMA
  id: string                     // conn_* 或 cn_*
  kind: ConnectorKind | string   // 覆盖 9 类主流连接器 + 扩展预设（notion/linear/gdrive 等）
  display_name: string
  enabled: boolean
  health_state: ConnectorHealthState
  /** 仅允许脱敏摘要（如 app_id_hint: "cli_••••9a2f"），严禁明文凭据 */
  config_summary: Record<string, string | number | boolean>
  capability_scopes: {
    inbound: boolean
    outbound: boolean
    sync: boolean
    interactive_form: boolean
    webhook: boolean
  }
  diagnostic: ConnectorDiagnostic
  routes: ConnectorRouteRule[]
  stats_24h: {
    received: number
    sent: number
    failed: number
    unknown: number
  }
  revision: number
  updated_at: string
}
```

#### 3.2.1 旧契约映射与路由边界治理

- **兼容映射规则（Fail-Closed 保守原则）**：
  - 契约 A `ConnectorStatus`: `connected -> ready`、`degraded -> degraded_partial`、`disconnected -> timeout_unreachable`（若含 401/403 错码则映射为 `unauthenticated`）、`unconfigured -> config_missing`、**未知值一律映射为 `reconcile_required`**（绝不乐观回退 `ready`）。
  - 契约 B `ConnectorState`: `connected -> ready`、`not_configured / not_installed -> config_missing`、`disconnected -> timeout_unreachable`、`error -> unauthenticated | rate_limited | timeout_unreachable`（依据结构化 `error_code`）、`unknown -> reconcile_required`。
  - 契约 C `ChannelStatusState`: `ready -> ready`、`disabled -> disabled`、`needs_setup -> config_missing`、`degraded -> degraded_partial`、`error -> timeout_unreachable | unauthenticated`、`blocked -> disabled (kill_switch_blocked)`。
- **修复 `/v1/connectors` 路由混拼（`server/src/channels/connector-routes.ts:61`）**：
  - `GET /v1/connectors` 仅返回规范化后的 `{ schema: 'lares.connector.v2', items: UnifiedConnectorRecord[], total: number }`，彻底删除 `connectors: [...control.listConnectors(owner), ...items]` 混拼逻辑；
  - 遗留框架探针保留于 `GET /v1/tooling/connectors` 直至 `ConnectorsPanel` 完成迁移，避免两套数组在同一响应体互相污染。

### 3.3 `packages/api-mocks/` 连接器 Mock 预设矩阵（9 大核心场景）

在 `packages/api-mocks/src/connectors-mock.ts` 中新增 `MockConnectorsTransport`（覆盖 `ConnectorsPage` 与统一连接器中心），并在 `MOCK_SCENARIO_OPTIONS`（`packages/api-mocks/src/personal-assistant-mock.ts:144-166`）中注册连接器专题预设矩阵场景 `connector_matrix` 以及独立单态测试场景（均支持 `?mode=mock&scenario=<id>` 与单连接器动作模拟）。

#### 3.3.1 连接器预设场景全量矩阵

| # | 预设场景 ID（`?scenario=`） | `health_state` | Mock 载荷核心字段契约 | HTTP / 传输层模拟规则 | 前端状态判定规则 | UI 展示与允许的修复动作（严格遵循 `check-ui-selectors.mjs`） |
|---|---|---|---|---|---|---|
| **1** | `agent_team_ops`（默认）/ `connector_ready`（兼容 `'normal'`） | `ready` | `enabled: true`, `diagnostic: { error_code: 'none', remediation_action: 'none', diagnostic_hint: '长连接与 Webhook 签名校验正常' }`, `stats_24h: { received: 42, sent: 18, failed: 0, unknown: 0 }` | `200 OK`；`test`/`sync` 返回 `{ ok: true, latency_ms: 85 }`；延迟 `120ms`。 | `health_state === 'ready'` 且 `unknown === 0` -> 允许全量测试/同步/路由编辑。 | 语义绿色 `Badge tone="success"`（「在线」）；允许执行「测试连通」「立即同步」「编辑路由」「查看投递日志」。 |
| **2** | `connector_unauthorized_401` | `unauthenticated` | `kind: 'linear'`, `diagnostic: { error_code: 'unauthorized', http_status: 401, remediation_action: 'reauth', diagnostic_hint: 'API Key 被上游拒绝（401 Unauthorized），请检查或重新绑定凭据', remediation_target: 'credentials:linear.api_key' }` | `GET /v1/connectors` 返回 `200`（注册表状态可见）；调用 `POST .../test` 或 `sync` 返回 `401` `{ code: 'unauthorized' }`。 | `error_code === 'unauthorized'` 或 `http_status === 401` -> 判定为鉴权失败，禁用自动同步轮询。 | 语义红色 `Badge tone="destructive"`（「未授权」）；展示脱敏凭据配置路径提示；主 CTA 为 **「重新授权 / 更换凭据」**（禁用「立即同步」防继续触发封禁）。 |
| **3** | `connector_expired_token` | `auth_expired` | `kind: 'feishu'`, `diagnostic: { error_code: 'token_expired', http_status: 401, remediation_action: 'refresh_token', diagnostic_hint: 'OAuth 访问令牌已于 2 小时前过期，需重新完成飞书授权' }` | `POST .../test` 返回 `401` `{ code: 'token_expired' }`；`POST .../reauth` 在 mock 中可模拟刷新恢复为 `ready`。 | 明确区分 `auth_expired` 与 `unauthenticated`（保留原有 `config_summary` 不清空路由规则）。 | 语义橙黄 `Badge tone="warning"`（「授权过期」）；保留既有路由配置可见；主 CTA 为 **「刷新授权」**，点击后走安全授权流程。 |
| **4** | `connector_rate_limited_429` | `rate_limited` | `kind: 'github'`, `diagnostic: { error_code: 'rate_limited', http_status: 429, retry_after_ms: 45000, rate_limit_remaining: 0, remediation_action: 'wait_retry', diagnostic_hint: '已触达 GitHub API 速率上限，冷却 45 秒后恢复' }` | `POST .../sync` / `test` 返回 `429 Too Many Requests` + 响应头 `Retry-After: 45`。 | 存在 `retry_after_ms > 0` 或 `http_status === 429` -> 启动本地冷却倒计时锁。 | 语义橙黄 `Badge tone="warning"`（「限流中 · 45s」）；倒计时期间 **禁用「立即同步」「测试」按钮** 防止重试风暴，倒计时归零后自动解锁按钮。 |
| **5** | `connector_config_missing` | `config_missing` | `kind: 'slack'`, `enabled: false`, `config_summary: { mode: 'not_configured', required_fields: 'bot_token,signing_secret' }`, `diagnostic: { error_code: 'config_missing', remediation_action: 'configure', diagnostic_hint: '尚未配置 Bot Token 与 Signing Secret' }`（或 `driver_not_installed`） | `GET /v1/connectors` 返回 `200`；`POST .../test` 返回 `400` `{ code: 'config_missing' }`。 | `health_state === 'config_missing'` -> 显式标注缺项，不伪装成已断开或后端故障。 | 语义中性 `Badge tone="neutral"`（「待配置」/「未安装驱动」）；主 CTA 为 **「完成配置」**（打开配置弹窗）或展示安装命令行提示。 |
| **6** | `connector_degraded_partial` | `degraded_partial` | `kind: 'email'`, `capability_scopes: { inbound: true, outbound: false, sync: true, interactive_form: false, webhook: false }`, `diagnostic: { error_code: 'partial_capability_degraded', remediation_action: 'inspect_logs', diagnostic_hint: 'IMAP 收信正常，但 SMTP 发信端口连接被拒，出站投递已暂停' }` | `GET /v1/connectors` 返回 `200`；出站测试返回 `502`，入站同步返回 `200` `{ ok: true, scanned: 3 }`。 | `health_state === 'degraded_partial'` -> 依据 `capability_scopes` 细粒度启用/禁用能力按钮。 | 语义橙黄 `Badge tone="warning"`（「部分降级」）；卡片明确区分「入站 ✓ / 出站 ✗」能力胶囊；主 CTA 为 **「查看投递日志」** 与 **「修复出站配置」**，不阻断入站同步。 |
| **7** | `connector_timeout_unreachable` | `timeout_unreachable` | `kind: 'webhook'`, `diagnostic: { error_code: 'upstream_timeout', http_status: 504, remediation_action: 'inspect_logs', diagnostic_hint: '探测目标端点超时（> 8000ms），请检查网络连通性或服务存活' }` | `POST .../test` 模拟 1500ms 延迟后 reject `504 Gateway Timeout`（或网络 `TypeError: Failed to fetch`）。 | 控制面探活超时 -> 标记 `timeout_unreachable`；若整个 `/v1/connectors` 请求失败，页面级进入 Fail-Closed 错误态。 | 语义红色 `Badge tone="destructive"`（「不可达 / 超时」）；显示最后成功时间与超时原因；允许用户显式点击 **「重新探活」**（绝不自动高频死循环重试）。 |
| **8** | `connector_reconcile_unknown` | `reconcile_required` | `kind: 'wecom'`, `stats_24h: { received: 10, sent: 4, failed: 0, unknown: 2 }`, `diagnostic: { error_code: 'reconcile_required', remediation_action: 'reconcile', unknown_delivery_refs: ['dlv_unk_01', 'dlv_unk_02'], diagnostic_hint: '有 2 条出站投递状态未知（网络中断于回执前），禁止盲目重发，请先对账确认' }` | `GET .../deliveries` 返回包含 `status: 'unknown'` 的投递流水；`POST .../reconcile` 在 mock 中完成对账并转归 `ok` 或 `failed`。 | 只要 `health_state === 'reconcile_required'` 或 `stats_24h.unknown > 0` -> **严格锁定「重发 / 盲重试」动作**。 | 语义橙黄 `Badge tone="warning"`（「待对账 · 2 条未知」）；主 CTA 唯一高亮 **「立即对账」**（调用 `reconcile` 端点），禁用盲目重发按钮，贯彻 `AGENTS.md`「未知不归零」原则。 |
| **9** | `connector_empty_catalog` | `empty` | `GET /v1/connectors` 返回 `{ schema: 'lares.connector.v2', items: [], total: 0 }`（非错误、非 `defaultCatalogRecords()` 伪造卡片）。 | `200 OK` 空数组 `[]`，延迟 `80ms`。 | 仅当 HTTP `200` 且返回有效契约空数组 `items.length === 0` 时，才允许判定为合法空态。 | 使用 `@pa/ui-kit` `<EmptyState title="尚未接入任何连接器" hint="点击右上角接入飞书、Slack、Email 或 Webhook" />` + **「接入首个连接器」** CTA；**绝不用假未配置卡片填充列表**。 |

#### 3.3.2 矩阵组合场景 `connector_matrix`

除上述单态场景外，`?mode=mock&scenario=connector_matrix` 一次性返回包含上述 8 种状态（`ready`、`unauthenticated`、`auth_expired`、`rate_limited`、`config_missing`、`degraded_partial`、`timeout_unreachable`、`reconcile_required`）的异构连接器列表，供视觉回归、QA 巡检与状态筛选栏（`全部 / 在线 / 异常与限流 / 待配置 / 待对账`）一站式验证。

### 3.4 非 `?mode=mock` Fail-Closed 强制执行规范

为彻底堵住生产环境或真实控制面异常时回退假数据的漏洞，制定以下 5 条不可妥协的工程红线：

1. **单一 `?mode=mock` 判定入口（Single Source of Truth）**：
   - 全仓 Web 前端与包内统一使用 `isMockRequested(search?)`（`packages/api-client/src/social-workos-api.ts:529-532`）与 `isMockModeEnabled(search?)`（`packages/api-mocks/src/index.ts:30-35`），并在 `apps/web/src/main.tsx:19-25` 保留生产环境硬闸门（非 `DEV` 且非 `MODE === 'demo'` 时即使携带 `?mode=mock` 也直接阻断启动）。
   - **清理碎片判定**：改造 `WorkbenchContext.tsx:267-268`、`plan-store.ts:232`、`SystemPage.tsx:169` 与 `proactive/store.ts:67` 改调 `isMockRequested()`；同时统一规范默认 `?mode=mock` 场景 ID 常量为 **`'agent_team_ops'`**（替换 `packages/api-mocks/src/index.ts:56` 默认 `'acp_team_showcase'` 并统一 `WorkbenchContext.tsx:268` 默认 `'normal'`，消除分叉）。
2. **禁止在 UI 组件中内联 `MOCK_*` 数据与绕过传输层**：
   - 严禁在 `apps/web/src/`（非 `*.test.*`）中声明 `MOCK_*` 数据常量或 `defaultCatalogRecords()` 类伪造列表函数；所有 Mock 夹具只能存在于 `packages/api-mocks/` 并通过动态 `import('@pa/api-mocks')` 懒加载。
   - **分两步改造 `ConnectorsPage.tsx:123-158`**：
     - **P0 止血**：将初始状态设为 `{ status: 'loading', items: [] }`，**立即删除 `defaultCatalogRecords()` 预填充与 `.catch(() => undefined)` 吞错**，基于现有 `fetch('/v1/connectors')` 在任何 HTTP 401/403/500、契约校验失败或网络异常时进入显式 Fail-Closed `<ErrorState>`（展示真实错误码与「重试连接」按钮，并同步更新受影响单测）；
     - **P1 传输层收口**：连同 `packages/contracts/src/connectors-v2.ts`、`@pa/api-client`（`ConnectorsTransport`）与 `packages/api-mocks/src/connectors-mock.ts`（`MockConnectorsTransport`）一并将裸 `fetch` 迁移至 `@pa/api-client` + `apps/web/src/lib/transport-mode.ts` `select(...)` 分发。
   - **将 `EngineModelConfigPopover.tsx` 统一纳入 P1 迁移（不在 P0 提前删除内联 `MOCK_*`）**：经实证核验，`EngineModelConfigPopover.tsx:314-525` 在 `!isMock` 模式下已严格 Fail-Closed（`:360-362`、`:386-388`、`:412-414`）且将 `MOCK_PI_CONFIG`/`:346`、`MOCK_ACP_ITEMS`/`:372`、`MOCK_JEV_POLICY`/`:398` 及对应保存/登录演示分支（`:435`、`:466`、`:520`）全部门控在 `if (isMock)` 内；若在 P0（尚无 `MockRuntimeConfigTransport` 时）删除这些常量，反而会破坏 `w11-bot-hero-pi-acp-login-jev.test.tsx` 与 `w12-macos-e2e-gate.spec.ts` 的 `?mode=mock` 路径。因此 P0 保持 `EngineModelConfigPopover.tsx` 不变，于 **P1** 将 `:94-160` 的内联 `MOCK_*` 与 `/v1/runtimes/*`、`/v1/kernel/jev-policy` 裸 `fetch` 一次性迁移至 `packages/api-client/src/runtime-config-api.ts` + `packages/api-mocks/src/runtime-config-mock.ts`（`MockRuntimeConfigTransport`），并同步更新 `w11`/`w12` 测试。
3. **禁止静默 `return null` 掩盖传输层错误**：
   - 改造 `WorkbenchContext.tsx:1515-1536` 中 `listConnectors`、`probeConnector` 等只读/探活方法，不再捕获异常后 `return null`：统一返回判别联合类型 `TransportResult<T>`：
     ```typescript
     export type TransportResult<T> =
       | { ok: true; data: T }
       | { ok: false; code: string; message: string; tone: 'error' | 'unknown'; retry_after_ms?: number }
     ```
   - 调用方（`ConnectorsPanel`、`ConnectorsPage`、`ChannelsPanel`）根据 `result.ok === false` 与 `result.tone === 'unknown'` 渲染精确的错误横幅、限流倒计时或对账卡片，杜绝「列表返回 `null` 看起来像空数据」的隐性假象。
4. **写操作幂等与 `unknown` 对账守则**：
   - 所有变更动作（创建连接器、刷新授权、同步拉取、路由更新、对账）必须携带 `idempotency_key`；当控制面返回超时或 `unknown` 时，禁止自动重试写接口，UI 锁定原操作按钮并引导走 `POST /v1/connectors/:id/reconcile`。
5. **自动化静态门禁校验（CI / `lint` 门禁扩展规划）**：
   - 在后续实施阶段，于 `scripts/` 增设静态检查规则：扫描 `apps/web/src/`（排除 `*.test.*`），若发现直接定义 `const MOCK_`、手动拼接 `mode=mock` 正则、或存在吞错模式（`.catch(() => undefined)` 用于核心接口拉取）直接阻断 CI。

---

## 4. `AGENTS.md` 硬性不变量与门禁合规核查

| `AGENTS.md` 硬性不变量 | 本文档 R2 设计方案核查结论 |
|---|---|
| **1. 禁止运行 `-race` 检测** | **合规**：全篇未推荐或包含任何 `go test -race` 或竞态检测命令。 |
| **2. 禁止重型编辑器/IDE 壳** | **合规**：`PromptComposer` / `ThreadComposer` / `CenteredAgentBar` 及资产版本 Diff 审阅均基于原生 `<textarea>` + 只读文本/结构视图 + `@pa/ui-kit` 原语，零引入 Monaco、CodeMirror、xterm（保持 `fleet/` 既有例外不变）、TipTap、Yjs、CopilotKit、TanStack、Redux、dnd-kit。 |
| **3. `lares-node` 零监听端口** | **合规**：资产 `workspace_file` 解析与连接器探活全部经控制面与现有 `lares.node.v1` stdio 通道中转，不开放任何节点监听端口，严禁在契约/URI 中泄露宿主机绝对路径。 |
| **4. 预览 Origin 隔离与敏感情境阻断** | **合规**：`lares://asset/<ref>` 解析强制经过 `asset-uri.ts` 敏感路径黑名单与 `ui_sandbox` 预览隔离；连接器摘要字段严禁透传明文密钥。 |
| **5. UI 样式门禁（`check-ui-selectors.mjs`）** | **合规**：`ViewPopover`、连接器状态矩阵徽标、`PromptComposer` 弹层及表单控件全部使用 `@pa/ui-kit` 与 `@pa/tokens` 语义令牌，零新增 `.css` 文件、零裸 CSS 选择器、零硬编码 hex 颜色、零原生 `<select>`。 |
| **6. Fail-Closed 与未知不归零** | **合规**：P0 立即拆除 `ConnectorsPage.tsx` 的 `defaultCatalogRecords()` 静默兜底与 `.catch(() => undefined)`；P1 将 `EngineModelConfigPopover.tsx`（`:314-525` 在 `!isMock` 下已维持 Fail-Closed）的内联 `MOCK_*` 与裸 `fetch` 迁移至 `@pa/api-client` + `@pa/api-mocks` 懒加载边界；统一 `isMockRequested()` 门控；所有 `unknown` 状态强制走 `reconcile` 对账，斜杠命令未就绪绝不降级发成普通聊天。 |
| **7. 集成证据与不改动业务源码** | **合规**：本次仅交付本设计规划文档，仓库业务源码零修改；后续实施阶段各模块改造须在 `temp/integration-test-runs/<run-id>/summary.json` 输出脱敏验收证据（`status: passed`）。 |
