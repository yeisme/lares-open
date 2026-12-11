# Personal Assistant 控制面实现

## Why

根级合同已冻结 Bot Chat、Product Run、Goal、Observation、Approval、Receipt 和 Ovis-style projection 的边界。本项目负责把其中的产品控制面落成可运行的 Bun/TypeScript 本地纵切，确保 Goal 状态不依赖 Hermes 的最终一句回复，未知结果不会被重试伪装成失败。

## What Changes

- 实现 Goal、Observation、Proactivity decision、ProductRun、Approval、ExecutionReceipt 和 CommitmentLoop 的最小状态机。
- 提供 product HTTP API、SSE cursor、ui snapshot 和 event projection。
- 提供 Hermes adapter interface；默认 fake adapter 用于 deterministic tests，真实 /v1/runs、Gateway WebSocket 和 Bot Mode 由后续 adapter gate 接入。
- 实现 idempotency digest、unknown/reconcile_required、permission_denied 和 cursor recovery。
- 保持所有外部 provider/session/path/credential 为 opaque refs 或脱敏摘要。

## Non-goals

- 不实现 Web UI、TUI、Android、Windows 或 iOS。
- 不读取 Hermes SQLite、Herdr 私有文件或 Provider credential。
- 不直接执行外部 Provider 写入。
- 不把内存 repository 或 fake adapter 宣称为 PostgreSQL、Herdr live 或 SaaS 隔离证明。

## 已砍范围

- 原计划 2.2：接入真实 Hermes `/v1/runs` 并完成 API Session authority matrix。该项因主人于 2026-11-19 决定不对接 Hermes 而永久移除；不再保留为未完成任务，也不建立 Hermes HTTP 客户端或 live 依赖。
- 原计划 2.3：接入 Gateway WebSocket attach 与 Canonical Bot Chat handoff。该项原本与 Hermes 执行链绑定，随同决定一并移除；不再以 Hermes/Gateway attach 作为本 change 的交付门禁。
- 替代方案：执行器统一走 Herdr + ACP。该路径已在 `lares-executor-adapters-v1` 落地，继续由该 change 维护 adapter、事件、审批、取消、环境清理与 gateway boundary；控制面只消费其公开 projection/receipt 合同。
- 历史任务、决定日期和替代路径保留在本节供审计追溯，但不计入 `tasks.md` 未完成清单。
