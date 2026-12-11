# 资产库 v2 M1 技术设计

## 1. 边界与数据流

```mermaid
flowchart LR
  S[服务端资产真源] --> C[contracts schema]
  C --> K[client-core 纯索引与撤销]
  C --> B[bff-client HTTP 与 Mock]
  K --> W[后续 Web]
  B --> W
```

客户端只持有当前已加载成果的派生列、选择、撤销栈和安全偏好。服务端负责权威字段、revision、锁屏和幂等。Mock 复用 contracts 的纯函数，不创造额外状态码或字段。

## 2. 批量状态机

```mermaid
stateDiagram-v2
  [*] --> proposed
  proposed --> validated: schema + capability
  validated --> applied: revision/expect match
  validated --> conflict: mismatch
  validated --> noop: value unchanged
  applied --> receipt_saved: idempotency key
  conflict --> repreview
  receipt_saved --> [*]
  noop --> [*]
```

写请求依次校验鉴权、能力位、写入熔断、锁屏、幂等键与请求结构。收到幂等重放时返回原回执。新请求通过字段级 CAS 判定是否落盘。`seen` 更新已读位，保留原 revision，且跳过回执。`expect` 基于卡片视图比较，inverse 基于 v1 存量域恢复。

~~~mermaid
sequenceDiagram
  participant W as 资产工作台
  participant A as 批量端点
  participant S as 资产账本
  W->>A: collect + 字段 expect + 幂等键
  A->>S: 校验并应用通过的操作
  S-->>A: 结果与更新后的卡片
  A-->>W: 回执与写前值 inverse
  W->>W: 定向更新索引并记录逆操作
  W->>A: undo + 写后 expect + 撤销幂等键
  A->>S: 比较当前卡片值并恢复写前值
  A-->>W: 回执与可用的 redo 操作
~~~

## 3. 字段与安全边界

前向字段使用规范集合路径、最多八个标签、评分、回收站、备注和已读位。expect 允许卡片视图的旧值，恢复值允许 v1 存量集合字符串。集合与标签校验拒绝控制字符和宿主机绝对路径。私密锁屏项只提供允许公开的元数据，调色板、重复组、缩略图和摘要字段缺省。

冻结的线上版本为 `lares.asset_batch.v1`、`lares.asset_derived.v1`、`lares.asset_tag_suggestions.v1`。空间索引保持 `lares.spatial_index.v1`，并新增可选字段与 `refs` 查询。

## 4. 方法签名清单

### 4.1 contracts

- `normalizeCollectionPath(raw)`、`collectionAncestors(path)`、`isInCollectionScope(itemPath, target, includeChildren)`。
- `assetCardTextView(raw, maxLen)`、`assetCardTags(raw)`。
- `readAssetFieldValues(item)`、`assetFieldsMatchExpect(item, expect)`、`applyAssetFieldSet(item, set, mode, now, deps)`、`buildAssetInverseOp(ref, before, after, touched)`。

### 4.2 client-core

- `computeAssetGapGeometry(gapPx, zoom?, options?)`、`computeAssetViewMetrics(size)`。
- `createLibraryIndex`、`appendLibraryIndex`、`rebuildLibraryIndex`、`patchLibraryIndex`、`setRecentRefs`、`filterLibrary`。
- `createAssetUndoState`、`assetUndoReducer`。
- `computeHistogram(rgba, stride?)`、`computePalette(rgba, k?)`、`rgbToHsl(r, g, b)`。

### 4.3 bff-client

- `batchUpdateArtifacts(req: AssetBatchRequestInput, options: AssetLibraryWriteOptions): Promise<AssetBatchResponse>`。
- `submitDerivedPalettes(items: AssetDerivedRequest['items'], options: AssetLibraryWriteOptions): Promise<AssetDerivedResponse>`。
- `getTagSuggestions(ref: string, limit?: number): Promise<AssetTagSuggestions>`。缺省上限 6。
- `listSpatialIndex(query?: SpatialIndexQuery): Promise<SpatialAssetIndexResponse>`。查询新增可选 `refs?: string[]`，最多 200 个 `art_*` 引用。

`AssetLibraryWriteOptions` 要求调用方提供 `idempotencyKey: string`。仅 `asset_v2` 与 `asset_v2_10k` 两个 Mock 场景声明新能力。

## 5. 回滚与验收

`asset_library_v2` 缺省为 false 的客户端分支保持 v1。能力位关闭时不调用新方法，`computeAssetGapGeometry` 两参数返回对象键集合保持原样。C0–C3 按任务卡顺序验收，完整命令记录在 `tasks.md`。

## M2 CONTRACT 增量签名

### `@pa/contracts`

- `ASSET_LIBRARY_M2_CAPABILITY_FLAGS = ['asset_library_v2_piles', 'asset_library_v2_dedupe'] as const`，冻结的 `ASSET_LIBRARY_V2_CAPABILITY_FLAGS` 保持原样。
- `assetFieldSetSchema`、`assetFieldExpectSchema`、`assetFieldRestoreSchema`、`AssetMutableFields`、`applyAssetFieldSet`、`buildAssetInverseOp` 增加可选 `pile_ref`、`pile_cover`、`pile_order`。`pile` 与 `unpile` 仅接受叠放字段并强制 `atomic: true`。
- `assetDuplicateProposalRequestSchema` 与 `parseAssetDuplicateProposalRequest` 接受严格的 `dup_group`、`keep_ref`、`member_refs` 结构，并深层拒绝宿主路径。
- `pinyinKeys(text) -> { full, initials }` 与 `matchPinyin(query, keys)` 使用包内确定性码表，根导出和 `@pa/contracts/pinyin` 子路径同时可用。

### `@pa/client-core`

- `buildPileIndex(items, policy, expanded)` 返回 `order`、`pileOf`、`members`、`cover`、`expandedSet`，按单遍分组，手动叠放优先于 `by_run`。
- `resolveAssetLibraryPrefs` 增加 `pilePolicy`，`SafeUiPreferences.assetsPilePolicy` 仅在显式设置时由 `cleanPrefs` 输出，`DEFAULT_PREFS` 不增加该键。

### `@pa/api-client`

- `proposeDuplicateCleanup(groups, { idempotencyKey })` 调用 `POST /v1/artifacts/duplicate-groups/proposals`。Mock 对叠放封面不变量返回 `pile_invariant`，对重复组快照冲突返回 `group_changed`，清理提案使用 `archive_artifact` 且 `estimated_reclaim_bytes: 0`。
- 仅 `asset_v2` 与 `asset_v2_10k` 开启 `asset_library_v2_piles` 和 `asset_library_v2_dedupe`，其他 Mock 场景保持关闭。

## M3 CONTRACT increment

M3 adds the independent asset_library_v2_boards capability and revisioned board resources. Board summaries and details use lares.asset_board.v1, list responses use lares.asset_board_list.v1, and writes require Idempotency-Key plus If-Match. The contract reserves additive assistant_asset_boards and assistant_asset_board_items tables without foreign keys or host paths, and rollback never drops them. Client-core provides deterministic cluster packing, 256px spatial hashing and 3x3 snap lookup, region containment and bounded star lineage edges.
