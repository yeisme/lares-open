# Agent Team Bots（编队）与控制面 subagent

## 目标

为客户端「Agent 监控室」提供权威的编队、父子 Run 关系与 agent 状态事件，使多 agent 可被观察和管理，而不是由客户端猜测。

## 边界

- 本项目拥有：`AgentTeam` 真源、编队策略（并发 / 审批 Tier 上限 / 预算）、team dispatch、subagent 派生、相关事件与快照投影。
- 不改变：Goal 完成只认 completion evidence；Hermes runtime 仍不拥有 delegation（`max recursion 0`），subagent 是控制面编排的独立 Run。
- 客户端只消费投影，不推导完成。

## 兼容性

纯增量：可选 Run 字段、新快照数组、新路由、新事件、新能力开关。旧客户端忽略未知可选字段。

## Rollback

移除 `features.agent_teams` / `features.subagents` 声明即可让客户端 fail-closed 关闭编队写入口；已有 Run 上的可选字段可安全保留。
