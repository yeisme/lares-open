## ADDED Requirements

### Requirement: 资产工作台 SHALL 提供五视图体系并保持默认 grid 视图零回归

`AssetsBrowser` MUST 支持五种视图模式：`waterfall`（`⌥1`）、`grid`（`⌥2`，默认视图）、`justified`（`⌥3`）、`list`（`⌥4`）与 `infinite`（`⌥5`）。`SafeUiPreferences.assetsView` 缺省值 MUST 保持 `'grid'`，不得破坏既有用户偏好或单测基线；快捷键 `⌥1`–`⌥5` 仅在工作台非输入态下生效。

#### Scenario: 视图偏好保持默认 grid 且快捷键切换五视图
- **WHEN** 新用户或无历史 `assetsView` 配置的用户打开资产工作台，并在非输入焦点下依次按 `⌥1`–`⌥5`
- **THEN** 工作台 SHALL 默认以 `grid` 视图渲染，且可在五种视图间无损切换

### Requirement: Infinite 无限空间画布 SHALL 支持中心径向生长、万级虚拟化与 Overview LOD

在 `infinite` 模式下，画布默认呈现 `tab=artifacts` 中的 `ArtifactItem`（经 `GET /v1/artifacts/spatial-index` 流式索引，P3 支持显式只读开关纳入已授权本机媒体）。卡片 MUST 以 `(0,0)` 向四周均匀径向生长并保持同宽保比例，支持 25%–250% 缩放、边界阻尼回弹、`⇧` 框选与原生 HTML5 拖拽归类（禁 `@tanstack/react-virtual` 与 `dnd-kit`）；按列二分裁剪 MUST 支撑 10,000–100,000 资产，缩放 `<55%`（滞回 `>=57%`）时自动切至分块 Canvas Overview LOD（零硬编码颜色），并将子目录与筛选收进页头铺满视口。

#### Scenario: 缩放低于 55% 自动切换至 Overview LOD 保持高帧率
- **WHEN** 用户在装载 10,000 条以上资产的 `infinite` 画布中将缩放比例降至 40%
- **THEN** 视图 SHALL 切换至分块 Canvas Overview LOD，DOM 卡片节点数降为 0，仅绘制语义色块与已解码低清缩略图且隐藏文字角标

#### Scenario: 框选多卡并原生拖拽归类到集合
- **WHEN** 用户在 `infinite` 模式按住 `⇧` 框选多张卡片并拖放至页头目录或侧栏集合节点
- **THEN** 系统 SHALL 通过原生 HTML5 Drag & Drop 批量更新目标卡片的 `collection`（携带 `expectedRevision` 乐观更新并在失败时回滚提示）

### Requirement: 单滑块与手势 SHALL 驱动 gap 与圆角的连续几何联动

系统 MUST 提供唯一纯几何映射函数 `computeAssetGapGeometry(gapPx, zoom)`，通过顶栏滑块、`⇧+捏合` 与 `⌘+滚轮` 在 `0–48px` 连续调节间隙（默认 `8px`，双击复位 `8px`）。有效间隙 `<8px` 时卡片圆角、选中环偏置、堆叠边、发丝边框透明度与 Hero Zoom 起始圆角 MUST 同步平滑收敛至 `0px`；有效间隙 `<4px` 时选中环 MUST 切换为内嵌模式。

#### Scenario: 间隙收敛至 0px 时卡片圆角与选中环平滑归零
- **WHEN** 用户将间隙滑块从 `16px` 拖至 `0px`（或在 `infinite` 模式缩小画布使有效视觉间隙低于 `8px`）
- **THEN** `cardRadiusPx`、`ringOffsetPx`、`stackEdgePx` 与 Hero Zoom 起始圆角 SHALL 同步收敛至 `0px`，且有效间隙 `<4px` 时选中环切换为 `inset` 模式

#### Scenario: 双击间隙控件复位至默认 8px
- **WHEN** 用户双击顶栏间隙滑块图标或轨道
- **THEN** `assetsGap` SHALL 复位为 `8px` 且卡片恢复标准圆角与外扩选中环

### Requirement: ⌘0 双语义相机复位与半遮挡卡片 Hero Zoom SHALL 保持空间连续性

在 `infinite` 画布中按 `⌘0`（`Ctrl+0`）或点击回中按钮时，有选中项 MUST 飞向选中项联合包围盒，无选中项 MUST 返回 `(0,0)@100%`，且任意指针/滚轮输入立即中断动画。双击/`Enter`/`Space` 触发 Hero Zoom 时，即使卡片被页头或侧栏半遮挡，MUST 经 `document.body` 顶层无裁切 Portal 整张飞出，关闭时逆向归位并回收焦点；`prefers-reduced-motion` 下零位移降级，锁屏隐私资产 Fail-Closed 禁飞出。

#### Scenario: 有选中与无选中时的 ⌘0 双语义复位
- **WHEN** 用户选中三张远离原点的卡片并按 `⌘0`，随后清空选中再次按 `⌘0`
- **THEN** 第一次 `⌘0` SHALL 聚焦三张卡片的联合包围盒，第二次 `⌘0` SHALL 复位至原点 `(0,0)@100%`

#### Scenario: 半遮挡卡片整张无裁切飞出并精准归位
- **WHEN** 用户双击一张被顶部 `PageBar` 遮挡上半部分的卡片触发 Hero Zoom，随后按 `Esc` 关闭
- **THEN** 卡片 SHALL 通过顶层 Portal 完整无裁切飞入全屏查看器，关闭时逆向归位并将键盘焦点准确还回原卡片

#### Scenario: 锁屏隐私资产禁止触发 Hero Zoom 内容飞出
- **WHEN** 设备处于锁屏状态且用户双击 `sensitivity: "private"` 资产卡片
- **THEN** 系统 SHALL Fail-Closed 拦截内容加载与飞出过渡，仅显示锁屏受保护提示
