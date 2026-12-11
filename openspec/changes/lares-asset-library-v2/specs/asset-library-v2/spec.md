# 资产库 v2 M1 规格

## ADDED Requirements

### Requirement: 资产字段批量更新 SHALL 具备可验证的 CAS 与幂等语义
批量请求 MUST 使用稳定 schema 和显式幂等键。前向操作每项 MUST 提供字段级期望值或 revision，撤销和重做 MUST 使用字段级期望值，已读写入可省略期望值。

#### Scenario: 字段期望匹配
- **WHEN** 当前卡片视图与 expect 相同
- **THEN** 操作进入 applied 或 noop

#### Scenario: 字段冲突
- **WHEN** expect 与当前卡片视图不匹配
- **THEN** 该项返回 conflict，整体错误码可为 `batch_conflict`

#### Scenario: 幂等重放
- **WHEN** 相同 owner、scope 和幂等键重复提交相同请求
- **THEN** 返回同一回执且不重复应用

### Requirement: 集合路径 SHALL 规范化并支持层级查询
集合路径 MUST 拒绝空段、遍历段、控制字符、宿主机路径并限制深度与长度。

#### Scenario: 规范集合
- **WHEN** 输入含首尾空白和多余分隔符
- **THEN** 规范函数返回安全的层级路径或 undefined

#### Scenario: 子树筛选
- **WHEN** includeChildren 为 true 且条目在目标路径下
- **THEN** 条目属于该口袋范围

### Requirement: 旧资产值 SHALL 以卡片视图兼容
expect MUST 对卡片视图比较，恢复值 MUST 保留可安全表达的 v1 存量域。

#### Scenario: 超长旧标签
- **WHEN** 存量标签超过新写入长度但卡片视图仍可显示
- **THEN** expect 可匹配且 tags_remove 可按卡片值删除

#### Scenario: 无法恢复的旧值
- **WHEN** 旧值含宿主路径或超出恢复域
- **THEN** 结果项标记为不可撤销，并从 inverse 中省略

### Requirement: 资产索引 SHALL 保持所见数据同源
客户端索引 MUST 从当前已加载条目增量构建，并支持队列、智能集合、色系和最近引用。

#### Scenario: 流式追加
- **WHEN** 新页面追加到索引
- **THEN** 仅新增列被更新且旧下标保持稳定

#### Scenario: 分片重建
- **WHEN** 对十万项执行 rebuild
- **THEN** 工作被分片并允许让出主线程

### Requirement: 撤销与重做 SHALL 有界且可预测
撤销栈 MUST 最多保留 50 个操作，并在新操作后清空 redo。

#### Scenario: 栈上限
- **WHEN** 连续提交超过 50 个可撤销操作
- **THEN** 只保留最近 50 个

#### Scenario: 重做清空
- **WHEN** 用户撤销后提交新操作
- **THEN** redo 栈被清空

### Requirement: 派生调色板 SHALL 诚实表达采样结果
颜色函数 MUST 不依赖 DOM，不为 tainted 或缺失像素制造占位颜色。

#### Scenario: RGBA 直方图
- **WHEN** 输入合法 RGBA 像素且 alpha 至少为 128
- **THEN** 将该像素计入 RGB 和亮度直方图

#### Scenario: 空像素
- **WHEN** 输入为空或全部透明
- **THEN** 输出空结果

### Requirement: 锁屏与私密数据 SHALL fail closed
能力位关闭、设备锁定或私密不可读时 MUST 不返回敏感派生字段。

#### Scenario: 锁屏空间卡片
- **WHEN** 设备锁定且条目为 private
- **THEN** palette、excerpt 和缩略图字段缺省

#### Scenario: v1 场景
- **WHEN** Mock 场景不是 `asset_v2` 或 `asset_v2_10k`
- **THEN** `asset_library_v2` 能力位为 false 且旧方法语义不变

### Requirement: 资产索引 refs 查询 SHALL 增量且有界
`refs` MUST 只接受有限数量的不透明资产引用。

#### Scenario: refs 查询
- **WHEN** 请求携带合法 refs
- **THEN** 只返回指定卡片并保留既有字段

#### Scenario: 非法 refs
- **WHEN** refs 含路径或超过上限
- **THEN** 请求失败并且不静默返回全量数据

### Requirement: seen SHALL 与收件箱已读位保持明确耦合
浏览产生的 seen 写入 MUST 不提升 revision、不占用回执名额，并与收件箱已读位一致。

#### Scenario: seen 合并
- **WHEN** 客户端合并多个 seen 操作
- **THEN** 服务端只更新 seen_at，revision 保持不变

### Requirement: 口袋 SHALL 区分可投放与 legacy
无法规范化的旧集合名 MUST 作为只读 legacy 口袋保留，可浏览和打包但不能作为投放目标。

#### Scenario: legacy 口袋
- **WHEN** 集合名超过层级限制
- **THEN** 口袋节点标记 legacy 和 readOnly

### Requirement: 宿主机路径 SHALL 永不进入资产契约
所有新增文本、标签、集合、建议和响应 MUST 拒绝或剥离宿主机绝对路径。

#### Scenario: 路径输入
- **WHEN** 新字段含主机绝对路径
- **THEN** schema 拒绝该字段且不写入

### Requirement: 新能力 SHALL 由独立能力位门控
`asset_library_v2` MUST 独立于冻结的空间画布能力位，缺省 false 时 fail closed。

#### Scenario: 能力关闭
- **WHEN** 能力位为 false
- **THEN** 客户端不调用 v2 方法并继续使用 v1 数据流

### Requirement: View 弹层 SHALL 统一管理布局与显示偏好
View MUST 统一组织视图、尺寸、间隙、圆角与卡片信息。现有偏好存储只持久化用户显式设置的新键。

#### Scenario: 尺寸初始值
- **WHEN** 用户打开 View 且未设置尺寸
- **THEN** 五种视图沿用 v1 度量，尺寸变化独立于间隙

### Requirement: 无限画布 SHALL 在浮层打开时保持铺满
无限画布 MUST 通过浮层显示整理侧栏和检查器，并保持画布容器宽度和相机位置。口袋在页头用紧凑入口呈现。

#### Scenario: 打开整理侧栏
- **WHEN** 用户在无限画布打开整理侧栏
- **THEN** 侧栏以浮层出现，画布容器宽度和相机位置保持不变

### Requirement: 口袋 SHALL 支持受控整理和 Agent 打包
可写口袋 MUST 通过一次批量请求处理拖入成果。口袋打包 MUST 使用不透明引用并如实显示附件和链接上限。

#### Scenario: 批量投入口袋
- **WHEN** 用户把多选的可写成果拖入可写口袋
- **THEN** 客户端提交一次批量归类请求并按回执登记可撤销项

#### Scenario: 本机目录口袋
- **WHEN** 口袋仅含 ast_* 引用
- **THEN** 口袋支持浏览和打包，并拒绝写入拖放

### Requirement: 检查器 SHALL 仅展示可验证的资产数据
检查器 MUST 展示有数据的评分、备注、标签与媒体统计。颜色和直方图只来自实际采样。

#### Scenario: 像素不可读
- **WHEN** 图像受保护或没有可采样的像素
- **THEN** 检查器呈现原因，且不发起私密采样请求或显示占位直方图

### Requirement: 资产叠放 SHALL 保持原子不变量并支持两种策略

叠放操作 MUST 通过 `atomic: true` 的 `pile` 或 `unpile` 批量意图提交。每个叠放恰好有一个封面，服务端违反该不变量时 MUST 返回 `pile_invariant`。客户端 SHALL 支持手动叠放和按 Run 自动叠放，手动叠放优先。

#### Scenario: 手动成叠与拆叠
- **WHEN** 用户以 `⌘G` 对多项资产执行成叠或拆叠
- **THEN** 客户端发送原子请求，服务端只接受 `pile_ref`、`pile_cover`、`pile_order` 字段，并在封面数量不为一时拒绝

#### Scenario: 按 Run 自动成叠
- **WHEN** 叠放策略为 `by_run` 且至少两项共享 `run_ref`
- **THEN** 客户端在内存中形成 `run:<run_ref>` 叠放，有手动 `pile_ref` 的项不参与自动叠放

#### Scenario: 原地展开与设封面
- **WHEN** 用户展开叠放或选择新的封面
- **THEN** 成员在原位置展开，封面变更仍通过原子叠放契约提交

### Requirement: 连续审阅 SHALL 提供胶片条、评分、对比与视频逐帧控制

全屏查看器 MUST 能够在当前结果序列中连续翻页，支持胶片条、全屏打星、双图并排对比，并为视频提供 `,` 与 `.` 逐帧步进。

#### Scenario: 连续翻页与评分
- **WHEN** 查看器打开且用户使用左右键或 `1` 到 `5`
- **THEN** 查看器切换当前资产或记录对应评分，不离开全屏上下文

#### Scenario: 视频逐帧
- **WHEN** 当前资产为视频且用户按下 `,` 或 `.`
- **THEN** 播放头按单帧向前或向后移动，并在无法读取帧率时显示真实不可用状态

#### Scenario: 双图并排对比
- **WHEN** 用户选择第二项对比
- **THEN** 查看器并排展示两项资产及其可验证元数据，不生成缺失媒体数据

### Requirement: 拼音匹配 SHALL 零依赖且确定性

拼音码表 MUST 内置于契约包，不依赖运行时 ICU 或第三方包。`pinyinKeys` MUST 返回全拼和首字母，`matchPinyin` MUST 对同一输入在不同运行时给出相同结果。

#### Scenario: 全拼与首字母
- **WHEN** 用户输入汉字标题的全拼或首字母
- **THEN** 匹配器按 `full` 或 `initials` 返回命中，英文和数字按原字符小写匹配

### Requirement: 精确重复组 SHALL 通过 Steward 提案安全清理

重复组提案 MUST 校验成员快照，成员变化时返回 `group_changed`。提案动作 MUST 为 `archive_artifact`，只移入回收站，`estimated_reclaim_bytes` MUST 如实为零且不得删除 blob。

#### Scenario: 一键转交清理
- **WHEN** 用户提交重复组、保留引用和成员引用
- **THEN** 服务端生成待审批清理提案，动作仅归档非保留成员并披露不释放磁盘空间

#### Scenario: 重复组发生变化
- **WHEN** 请求成员引用与当前重复组摘要不一致
- **THEN** 服务端返回 `group_changed`，不生成或执行清理动作

#### Scenario: 锁屏保护
- **WHEN** 设备处于锁屏状态时提交叠放或清理提案
- **THEN** 服务端返回 `423 device_locked` 且不写入回执或成果

### Requirement: Asset boards SHALL use additive revisioned contracts

The board capability MUST be independently gated by asset_library_v2_boards. List and detail reads MUST use GET /v1/asset-boards and GET /v1/asset-boards/:ref. Creates and patches MUST use POST/PATCH with Idempotency-Key. Board and item writes MUST require If-Match, return 428 precondition_required when absent, 409 revision_conflict for stale revisions, 409 name_taken for duplicate names, and 423 device_locked while locked.

#### Scenario: Board CRUD routes

- WHEN a client lists, reads, creates or patches a board
- THEN it uses the declared GET/POST/PATCH routes and carries the declared concurrency headers.

### Requirement: Board data SHALL be safe and bounded

Board names, regions, data and items MUST be strict, bounded, and reject host absolute paths. Upserts and removals MUST each be capped at 500. Board persistence uses additive assistant_asset_boards and assistant_asset_board_items tables without foreign keys or host paths, and rollback MUST preserve tables.

#### Scenario: Bounded board items

- WHEN an item patch contains more than 500 upserts or removes
- THEN the request is rejected before persistence.

### Requirement: Board spatial views SHALL remain deterministic

Cluster layout MUST group by collection or sampled hue, pack groups without overlap, and expose bounds. Free-board snapping MUST use a 256px spatial hash, inspect only neighboring cells, honor zoom-scaled thresholds and report guides. Region membership MUST use the item center. Lineage MUST derive star edges for run, thread and todo references with a hard cap of 2,000 edges.

#### Scenario: Star lineage cap

- WHEN a board contains more than 2,000 candidate lineage edges
- THEN the client returns at most 2,000 edges and marks the result truncated.

#### Scenario: Missing board precondition

- WHEN a board write omits If-Match
- THEN the client reports 428 precondition_required and does not issue a PUT request.

#### Scenario: Locked board write

- WHEN the device is locked during a board write
- THEN the operation returns 423 device_locked without a receipt.
