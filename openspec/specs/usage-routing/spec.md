# usage-routing Specification

## Purpose
Define the behavioral contract and invariants for usage routing in Lares, covering 用量与花费; 路由策略.
## Requirements
### Requirement: 用量与花费
审计页 MUST 提供「用量与花费」分区：按今天 / 7 天 / 30 天汇总，按 Bot / 运行时 / 模型 / 小组分组列出输入输出 token、花费、运行数与占比。已花（actual）与估算（estimated）MUST 分开显示、MUST NOT 相加；花费未知的条目 MUST 单独计数，MUST NOT 当作 0。控制面未声明 `features.usage_ledger` 时 MUST 显示「控制面未提供用量账本」，MUST NOT 伪造数据。

#### Scenario: 有未知花费
- **WHEN** 账本里有花费未知的条目
- **THEN** 汇总显示「未知 N 条」，已花金额不包含它们

### Requirement: 路由策略
审计页 MUST 提供「路由」分区：按优先级列出策略（匹配条件 → 目标、回退、月度上限进度、启停），可编辑、调整顺序与试算。写入 MUST 带 revision，冲突时 MUST 重新载入并提示；每次改动 MUST 记入审计日志。控制面未声明 `features.route_policies` 时 MUST 只读并说明原因。

#### Scenario: 版本冲突
- **WHEN** 用户保存时策略已被别处改过
- **THEN** 不覆盖，重新载入并提示冲突

