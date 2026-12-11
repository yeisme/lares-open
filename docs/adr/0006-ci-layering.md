status: draft
owner: agent/lares
updated: 2026-11-27
openspec: none

# ADR 0006：CI 分 fast / test / e2e / build 四层

## 背景

Lares 是 Bun + TypeScript 控制面、Go 节点、React Web 与移动端的单仓。仓库转 public 后 Actions 额度不再是约束，但多 agent 并行提交会让 CI 成为共享瓶颈：一次慢而不分层的流水线，会让所有人等同一个结果，且很难判断失败是代码问题还是环境问题。

## 决策

按「反馈速度由快到慢、代价由低到高」分四层，前一层失败就不跑后一层：

| 层 | 内容 | 超时（设计目标） |
| --- | --- | --- |
| fast | `bun run typecheck`、`bun run lint`、`node scripts/check-docs.mjs`（含 UI 选择器与 token 门禁） | 10 分钟 |
| test | `bun run test`：server、client 单测与 Go 测试 | 25 分钟 |
| e2e | Playwright 全量（单用例 30s，expect 20s） | 40 分钟 |
| build | `bun run build`（web 与 node） | 20 分钟 |

超时是设计目标，实际值以 `.github/workflows/ci.yml` 为准，落地后对齐（待确认）。

## 理由

- fast 最便宜，且能拦住大多数问题（类型、规范、文档索引）。它放第一位，是为了让 agent 在几分钟内得到「改对了没有」的结论。
- test 放在 e2e 之前：单测失败定位更直接，没必要先起浏览器。
- e2e 最慢、最容易受环境影响，放在 test 之后，只在前面全绿时才花这份代价。
- build 放最后：它验证的是产物能生成，不替代前面的正确性检查；build 在高负载下可能很慢（见开发工作流「已知坑」），单独成层便于单独设超时与重试。

## 后果

- 每层有独立超时，卡死不会拖垮整条流水线。
- 失败信息按层归类，配合 [ADR 0008](./0008-failure-classification.md) 可区分真回归与负载假失败。
- 代价：层间串行会拉长一次完整流水线的总时间；用 fast 层尽早失败来抵消。
