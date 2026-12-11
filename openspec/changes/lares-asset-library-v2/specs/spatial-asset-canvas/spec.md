# 空间资产画布增量规格

## MODIFIED Requirements

### Requirement: 单滑块与手势 SHALL 驱动 gap 与圆角的连续几何联动

系统 MUST 以 `computeAssetGapGeometry(gapPx, zoom, options?)`统一计算卡片圆角、选中环、堆叠边、发丝边框透明度和 Hero Zoom 起始圆角。顶栏滑块、⇧+捏合和⌘+滚轮在 0–48px 连续调节，默认 8px。拖动时逐帧更新几何，松手后才持久化。有效间隙小于 4px 时，选中环 MUST 切换为内嵌模式。v2 默认 micro，有效间隙从 0 到 8px 时圆角从 4px 平滑过渡到 8px。无限画布传入 screenScale = zoom，维持缩小时的屏幕圆角保底。系统 MUST 支持用户级 gap_coupled 偏好、全局 ASSET_CORNER_POLICY_DEFAULT 回调为 gap_coupled 和熔断级 LARES_ASSET_LIBRARY_V2=0。

#### Scenario: 间隙收敛至 0px 时卡片圆角与选中环平滑归零
- **WHEN** 用户选择 gap_coupled 后把间隙从 16px 拖至 0px，或在无限画布中缩小到有效间隙为 0
- **THEN** 卡片圆角、选中环偏置、堆叠边和 Hero Zoom 起始圆角同步平滑归零

#### Scenario: 双击间隙控件复位至默认 8px
- **WHEN** 用户双击顶栏间隙滑块图标或轨道
- **THEN** assetsGap 复位为 8px，并按当前有效间隙计算圆角和选中环

#### Scenario: v2 缺省微圆角
- **WHEN** v2 能力位开启、用户没有设置圆角策略且间隙为 0
- **THEN** 卡片、内嵌选中环和 Hero Zoom 使用 4px 屏幕圆角保底

#### Scenario: 全局默认回滚
- **WHEN** 全局默认切换为 gap_coupled 且用户没有显式选择策略
- **THEN** 读取侧解析出 v1 圆角策略

#### Scenario: 能力位熔断回滚
- **WHEN** LARES_ASSET_LIBRARY_V2=0 使资产库 v2 能力位关闭
- **THEN** 页面使用 v1 的 gap_coupled 语义，纯函数两参调用及返回键集合保持兼容
