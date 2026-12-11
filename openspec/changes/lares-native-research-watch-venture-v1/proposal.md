# 从多链调研到一键孵化数字业务

## Why

一篇列出八个开源项目的帖子可以成为副业选题。聊天里的一篇分析文章很难回答后续问题：推荐依据来自哪条原文、改变启动预算后该先做什么、下一次发布由谁跟进？Lares 需要把引用、取舍和后续执行保存在同一工作区，让 owner 决定是否投入。

## What Changes

- 在 Bot 或编队粘贴多条链接，一次批量读取 GitHub、网页、数据集与 RSS。保留每项来源、失败原因和证据 Artifact，可选 D1 深挖。[原生摄取规格](../../specs/native-research-ingestion/spec.md)
- 由 Gemini Decision 1 对证据批量评分，普通会话可结合个人画像。读者在聊天卡片调整权重、比较前三项并核对执行计划。[机会矩阵与孵化规格](../../specs/opportunity-matrix-and-venture-launch/spec.md)
- 在自动化面板用确定性规则巡检。无变化时消耗零 LLM Token，有变化时可过滤噪声、通知成员或通过签名 Webhook 触发 n8n。[零 LLM 哨兵规格](../../specs/zero-llm-watchdogs/spec.md)
- Tier-2 确认后，将选中的机会原子转为 Goal、DAG 任务、执行成员、巡检或例行任务及蓝图 Artifact。新增副业、选品、招聘和公开数据四套官方商业 Pack，合计七套。

## Impact

`agent/lares` 拥有这次变更。控制面保存 owner 的证据、规则和孵化回执，Web、CLI、MCP 共用冻结契约。四项能力复用现有模型接入、工作区资产、事件调度和审批。ADR 0010 的 5+1 导航继续承载全部入口。Wave N0 已冻结，后端、Web 与集成验收按任务清单跟踪。[共享契约](../../../packages/contracts/src/research-watch-venture.ts) · [任务清单](tasks.md)
