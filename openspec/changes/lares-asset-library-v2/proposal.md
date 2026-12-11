# Lares 资产库 v2 M1

## Why

Lares 资产页已经能够展示成果，但口袋、批量整理、评分、回收站、撤销和真实调色板缺少稳定的跨端契约。M1 先冻结合同与纯逻辑，让服务端、UI-KIT 和 Web 后续阶段可以独立实现。

## What Changes

- 新增 `asset_library_v2` 能力位、批量上限和 `batch_conflict` 错误码。
- 新增资产字段、集合路径、卡片视图、批量 CAS、撤销恢复与派生调色板契约。
- 增量扩展 `ArtifactItem`、`SpatialAssetCard`、空间索引查询和安全偏好类型。
- 新增 client-core 资产索引、撤销 reducer、零 DOM 颜色统计和视图度量。
- 新增 bff-client 批量更新、派生调色板、标签建议和两个 v2 Mock 场景。

| 受影响面 | 演进分类 |
| --- | --- |
| HTTP A3 空间索引响应字段与 refs 查询 | additive |
| HTTP A4 批量、A5 派生、A6 标签建议 | additive |
| 成果契约与字段 CAS 类型 | additive |
| batch_conflict 错误码 | additive |
| SafeUiPreferences 可选新键 | additive |
| client-core 新导出与可选几何参数 | additive |
| asset_library_v2 能力位与 limits.max_asset_batch_ops | additive |

显式行为耦合如下。`intent: 'seen'` 写入 `seen_at` 时不提升 revision，且该位与驻留收件箱的已读状态相同。无法规范化的旧集合名和超长旧标签只读兼容，不能安全生成 inverse 时返回 `undoable: false`。

## Compatibility & Rollback

`breaking_surfaces: []`。默认 v1 调用、既有 Mock 场景和既有测试保持原语义。

圆角默认行为是唯一显式行为调整。

- Migration 无数据迁移。两参数几何函数延续 v1 语义。
- Deprecation 无弃用窗口。
- Rollback 支持用户在 View 弹层持久化 gap_coupled、全局将 ASSET_CORNER_POLICY_DEFAULT 设回 gap_coupled 并同步默认断言，以及 LARES_ASSET_LIBRARY_V2=0 整体熔断。
- Consumer updates 由后续前端任务接入。AssetsBrowser 传显式策略，InfiniteAssetCanvas 追加 screenScale，能力关闭时传 gap_coupled。

## Dependencies

先保证 `lares-spatial-asset-canvas-v1` 与 `lares-asset-hub-v1` 的规格归档，再归档本 change。`x-depends_on` 只记录流程依赖。

## Non-goals

- 本 change 不修改 `server/`、`apps/`、`packages/ui-kit/`、`node/` 或 `desktop/`。
- 本 change 不增加数据库表，不改变既有 PATCH 签名，不引入重型编辑器或拖拽依赖。
- 本 change 不进行真实跨端联调、部署、提交或推送。

## Owner and boundary

Owner 是 `agent/lares` 的 CONTRACT 阶段。Owned Paths 仅为 `openspec/changes/lares-asset-library-v2/`、`packages/contracts/` 的列明文件、`packages/client-core/` 的列明文件和 `packages/api-client/` 的列明文件。服务端与 Web 在后续阶段消费冻结合同。
