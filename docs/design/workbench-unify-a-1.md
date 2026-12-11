status: draft
owner: agent/lares
updated: 2026-11-24
openspec: —

# Workbench unify A-1

## 本批改动

- 左队列移除 token 列，空闲对象不再显示伪造的 0s/1s 年龄，表头收敛为名称、状态、年龄。
- 遥测条只渲染有真实 stream、call rate 或 heat 数据的格子，无数据时整条不占高。
- 删除重复工作台面包屑，结果与触发器按钮改为中文短标签。
- 保留泳道删除后的园区默认镜头，不改现有三栏断点与状态投影。
- focused unit 合同同步为“无真实遥测则收起”，不把旧四空格断言继续当作产品合同。

## 验收

Focused unit：4 个 test files、30 passed。

TypeScript 项目检查仍有仓库既有错误：agents/RunDrawer.tsx、agents/TeamBoard.tsx、dispatch/InboxRow.tsx。本批工作台文件不再产生新增 TS 错误。

UI selector gate：0 naked selectors, 0 hardcoded hex colors。

Workbench focused E2E 使用独立端口和 workbench-shell.spec.ts。旧 helper 对已删除 stage-lane 的等待已改为现存 workbench-stage。截图目录为 ~/herdr-survey/lares-design/workbench-unify-a-1/。

## 下一批建议

- 继续把顶栏待办数字、铃铛红点和右栏干预卡收敛到同一 projection selector，并补有/无待办的真实浏览器断言。
- 将队列宽度和状态图标双编码纳入 1440/390 截图验收。
- 把有真实 call rate 的遥测柱状图提升为主舞台紧凑卡，继续保持无数据不占位。
