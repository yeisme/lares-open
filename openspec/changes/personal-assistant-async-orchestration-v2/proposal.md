# 异步编排迁移与恢复合同

## 目标

本变更收口 Personal Assistant 的 Bot、Agent Team、Subagent 异步编排边界：

- 将现有内存队列、Outbox、InteractionLane 与 PostgreSQL runtime repository foundation 对齐；
- 明确 ProductRun、Herdr、Gateway、Chat、Approval、Event Projection 的权威归属；
- 固化 lease、fencing、unknown/reconcile、事件恢复和迁移回滚合同；
- 为后续 HTTP 202、CommandReceipt、poll/event contract 提供唯一规格入口。

当前实现状态必须如实保留：InteractionLane 已接入 Bot/Team 消息路径；PostgreSQL runtime repository foundation 已建立，但 `ControlPlane` 尚未把 async Run admission/claim/settle 全部切换到该 repository；HTTP 202、`receipt_ref`、统一 poll/event envelope 仍是后续切片，不在本变更中伪装为已完成。

## 非目标

- 不新增客户端 owner、Provider、Gateway 产品或 SaaS 多租户；
- 不复制 Hermes 私有状态、凭据、raw provider payload、raw prompt 或完整推理；
- 不在本变更中承诺多实例 HA、Redis、Kafka、BullMQ；
- 不运行 race 检测；
- 不删除现有 memory/fake 测试路径。

## 兼容原则

保持 Goal 显式 CompletionEvidence 门禁、Run unknown/reconcile、不盲目重派、Worktree 单写入者、Checkpoint hidden ref、CLI/MCP 同源 contract。旧 JSONB snapshot 在迁移期间只作为兼容 projection/恢复保险，不得与 normalized runtime repository 并列成为两个可写真源。

## 已砍范围

- 原计划中的 Hermes timeout/409/reconcile/stop 验收原本用于证明 Hermes 外部执行链的失败恢复。主人于 2026-11-19 决定不对接 Hermes，因此不再建立 Hermes client、保留 Hermes live 依赖或把这组证据作为未完成门禁。
- 该决定不删除真正需要的恢复能力：PostgreSQL restart recovery、worker crash、Herdr socket disconnect/reconcile 与 proxy identity 仍属于本 change；它们继续分别验证数据库 canonical runtime、外部观测断连和可信反代身份。
- 替代执行链是 Herdr + ACP，已在 `lares-executor-adapters-v1` 落地；本 change 只消费其控制面 receipt、事件和恢复合同，不把旧 Hermes 名称当作实现依赖。
- 历史 Hermes 任务、决定日期和替代路径保留在本节及 `design.md` §9，便于追溯，但不占 `tasks.md` 未完成清单。
