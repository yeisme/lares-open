status: draft
owner: agent/lares
updated: 2026-11-24
openspec: —

# 工作台镜头收窄：删除「泳道」，默认改园区

## 结论

工作台的「泳道（distill）」镜头已整体下线。顶栏镜头由 `园区 / 泳道 / 交织 / 节拍` 四选一收窄，默认镜头改为 `园区`。

## 为什么删

- 泳道是「每个 herdr pane 一行」的 SVG 管线画布。当前没有 pane 时整屏近黑，首屏约一半面积没有信息。
- 它与「交织」「节拍」同源（都按 pane 分行、只差时间轴方向），一个空数据源撑出三个空页面。
- 左栏与底部已经能看到运行、排队、阻塞、调用率事实，泳道没有提供额外可读结论。

## 删了什么

- `LensId` 里的 `distill`，以及 `LENSES`、`LENS_LABEL`、i18n 的 `workbench.lens.distill`。
- 只服务泳道的 SVG 结构：管线曲线、路号铭牌、焦点卡、纸带、装置舞台、空态提示、「N 路空闲」铭牌。
- `Stage.tsx` 由 246 行降到 132 行。

## 保留与兼容

- `园区 / 交织 / 节拍` 三镜头行为不变；园区成为默认。
- 旧链接 `?lens=distill` 不白屏：`isLensId` 校验失败后回落默认镜头；`Stage` 内部再做一次镜头收敛兜底。
- 仍被其它镜头复用的导出（`laneWidth`、`isStalled`、`WORKBENCH_*_SURFACE`）保留。

## 证据

- 提交：`b85ecb0 feat(T-lares-workbench-drop-swimlane): retire the distill lens and default to village`
- 截图目录：`~/herdr-survey/lares-design/workbench-nolane-v1/`（深色 1440、浅色 1440、深色 390、旧深链回落）
- 单测：`tests/unit/workbench-atelier.test.tsx`、`tests/unit/workbench-shell.test.tsx` 改为 2 镜契约前先收敛为「无泳道」契约，18/18 通过
- 门禁：`node apps/web/scripts/check-ui-selectors.mjs` 通过（0 裸选择器、0 硬编码色）

## 后续

- 交织与节拍在下一轮合并为单一「节拍（时间维）」镜头，见 `docs/design/workbench-lenses-merge-1.md`。
