status: draft
owner: agent/lares
updated: 2026-11-22
openspec: —

# 工坊（ATELIER 工作台）收口设计方案

> 2026-11-20。触发：主人「目前工坊什么都需要继续推进完成了，需要设计方案实施这部分任务」。
> 状态：设计定稿，按四波执行。

## 0. 一句话结论

工坊不是「功能还没做」，是**六个任务互相重叠 + 有一个已做完 80% 却没提交**。
所以第一波不是新建，是**收口**；然后按依赖顺序补折叠、树、性能、令牌。

## 1. 账单：六个任务，一个已做完 80%

| 任务 | 真实状态 | 判定 |
| --- | --- | --- |
| 遥测 `T-lares-fe-apparatus-telemetry` | `TraceLayer.tsx` 264 行已写并接进 `Stage.tsx:246`、`workbench-model.ts` +165 行、`workbench-telemetry.spec.ts` 8 条用例已写 | **只差提交与跑通** |
| `T-lares-w10-trace` | 与遥测重叠 2/3；多要求：事件卡六字段、右栏花名册「列表/树」切换 | 合并进遥测，只补「agent 树」 |
| `T-lares-w9-fold` | 未做：空闲 >3 路折一行 + 状态灯 | 独立做 |
| `T-lares-w7-perf` | 完全没做（代码里 rAF/fps 相关 0 处） | 独立做，且依赖前者 |
| `T-lares-w6-tokens` | 未做：v4 蓝图画板色进 tokens | 独立做，风险低 |
| `T-atelier-embed-lares` | 疑似已被现有 `/workbench` 覆盖 | 先核对再决定作废 |

**关键缺口**：W10 的树视图要父子关系，但 `HerdrAgentProjection` 只有 `parent_terminal_id`，
**没有 `parent_agent_ref`**（`packages/contracts` 与 `server/src/core.ts` 均查无此字段）。
所以树视图有后端契约前置——这是「不许伪造」纪律下的硬依赖。

## 2. 四波执行

### 波 1 · 收口遥测（claude，最高优先）
已做完 80%，先变成可验收的东西，不再堆新功能。

1. 提交现有 `TraceLayer.tsx` + `workbench-model.ts` 的 `QuantityId`/溯源映射 + `Stage.tsx` 接入
2. 跑通 `workbench-telemetry.spec.ts` 8 条用例（e2e 必须在 `apps/web` 目录跑）
3. 按 W10 补齐事件卡六字段：`kind` / `tool` / `agent_ref` / `t` / `dur_ms` / `files` / `first_line`；
   拿不到写「未知」，空数组写「无」不写 0
4. 全量 verify 绿 + 提交

### 波 2 · 后端补父子契约（pi，与波 1 写域互不重叠）
1. 投影 additive 补 `parent_agent_ref`，定死缺失语义：`undefined` = 层级未接入，`null` = 明确无父
2. `server/tests/herdr-hierarchy.test.ts`：投影形状、环检测、缺失不伪造
3. `docs/architecture/overview.md` 投影字段表加一行

### 波 3 · 交互补全（claude，等波 2 字段）
1. **W9 空闲折叠**：状态 ∈ {idle, done} 且 >3 路时折成「N 路空闲」一行，点开恢复；
   **保留选中 / blocked / working / 近 5 分钟活跃的**不折——折叠不能把正在动的藏起来
2. **W9 状态灯**：状态灯 = 色 + 文字徽章（不只靠颜色，色盲可读）
3. **W10 agent 树**：右栏花名册「列表 / 树」切换，按 `parent_agent_ref` 建树 ≤3 层；
   无 parent 显示「层级未接入 · 不推测」；成环显示「层级异常」
4. 树与折叠键盘可达：Tab 到行、Enter 展开/收起

### 波 4 · 性能与令牌
1. **W7 性能**：8 路 × 2000 事件 ≥50fps。舞台事件渲染虚拟化（只渲视口内 + 离屏缓存），
   用 `requestAnimationFrame` 合帧，不在 render 里做 O(n) 计算
2. **性能断言必须可复跑**：`workbench-perf.spec.ts` 用 `page.evaluate` 采样 rAF 间隔，
   断言 p95 帧时 < 20ms，并把实测值写进文档
3. **W6 令牌化**：`wb-*` 系列颜色收进 `packages/tokens` / `tailwind.css`，跑 `tokens.test.ts` 抓漂移
4. **`T-atelier-embed-lares` 核对**：若 `stage/` 已覆盖其目标则作废并写明理由

## 3. 顺序的三个硬理由

1. **先收口再新建**：遥测 80% 不提交就是负资产——脏改动会被后续任务撞坏（今天已发生：遥测中断后
   三个 workbench 文件一直是脏的，差点被别的提交带进去）
2. **后端字段必须先于树视图**：没有 `parent_agent_ref` 只能造假树，违反本仓「不伪造」纪律
3. **性能必须最后**：虚拟化会重写渲染路径，先做完折叠/树再虚拟化，否则折叠与树要被改两遍

## 4. 验收

| 波 | 断言 |
| --- | --- |
| 1 | `workbench-telemetry.spec.ts` 8 条 + 六字段用例全绿；`bun run verify` EXIT=0 |
| 2 | `server/tests/herdr-hierarchy.test.ts` 3 条；server typecheck；openspec validate |
| 3 | 折叠：>3 空闲折叠、活跃不折、点开恢复；树：≤3 层、无 parent 显「未接入」、成环显异常；键盘可达 |
| 4 | `workbench-perf.spec.ts` p95 < 20ms 且实测值入档；`tokens.test.ts` 无漂移；`T-atelier-embed-lares` 结案 |

## 5. 不做什么

| 不做 | 原因 |
| --- | --- |
| 不伪造 agent 树层级 | 没 `parent_agent_ref` 就写「层级未接入」，不靠 pane 名猜 |
| 不用纯颜色表达状态 | 状态灯必须配文字徽章（可访问性） |
| 不为达标虚报 fps | 性能断言要记录实测 p95，不能只写「已优化」 |
| 不重复做 W10 已覆盖的 2 项 | 遥测 8 条用例已覆盖 hover 卡与反向高亮 |
| 不在波 1 里顺手改性能 | 会把「收口」与「重写」混在一起，出问题难定位 |
