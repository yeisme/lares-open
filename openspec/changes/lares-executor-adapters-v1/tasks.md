# 任务：Lares Executor Adapters v1

> 本 change 当前只冻结规格；后续实现不得修改 `src/tests/package/config`，不得运行 race、安装依赖、直连真实 provider 或跳过审批。

## W0 Driver contract

- [x] 0.1 扩展 `RuntimeDriver` optional methods 与 capabilities schema，固定 probe evidence 和 unavailable 语义。验收：`bun test tests/runtime-adapter-contract.test.ts`；`bun run cli -- runtime probe rt_pa_native --json`。（✅ 2026-11-19 证据：impl server/src/runtime/registry.ts:153 driver 可选方法,:40 capabilities;probe.ts:16,43；test runtime-adapter-contract.test.ts:34,41,52,69；全量 908 pass/0 fail）
- [x] 0.2 固定 adapter registry、runtime manifest、trust tier 和 error registry。验收：`bun test tests/runtime-registry.test.ts`。（✅ 2026-11-19 证据：impl server/src/runtime/registry.ts:191 registry;supply-chain.ts:13,16,27,47 trust tier/error registry；test runtime-registry.test.ts(3)；全量 908 pass/0 fail）
- [x] 0.3 定义事件 mapping fixture 的版本、source_call_id、dedupe 和 metadata redaction。验收：`bun test tests/runtime-event-map.test.ts`；生产 callback 接线由 commit `1cf9f07` 完成。（✅ 2026-11-19 复核：`server/src/runtime/event-map.ts:12` + `server/tests/runtime-event-map.test.ts:22`（既有勾选，2026-11-19 复核补证））

## W1 四类事件 adapter

- [x] 1.1 接入 Codex 原生事件 mapping，覆盖 turn/item/diff/approval。验收：`bun test tests/runtime-event-map.test.ts --grep Codex`；生产 app-server callback 接线由 commit `1cf9f07` 完成。（✅ 2026-11-19 复核：`server/src/runtime/event-map.ts:54 mapCodexMessage` + `server/tests/runtime-event-map.test.ts:23`（既有勾选，2026-11-19 复核补证））
- [x] 1.2 接入 Claude `stream-json` mapping，覆盖 tool/result/usage。验收：`bun test tests/runtime-event-map.test.ts --grep Claude`。（✅ 2026-11-19 证据：impl server/src/runtime/event-map.ts:123 mapClaudeStreamJson,:147 tool/result/usage；test bun test tests/runtime-event-map.test.ts -t Claude（原命令用无效的 --grep，已换成 bun 的 -t）；全量 908 pass/0 fail）
- [x] 1.3 接入 ACP session update/permission mapping。验收：`bun test tests/runtime-event-map.test.ts --grep ACP`；生产 callback → Event Spine 断言由 commit `1cf9f07` 完成。（✅ 2026-11-19 复核：`server/src/runtime/event-map.ts:173,206` + `server/tests/runtime-event-map.test.ts:67`（既有勾选，2026-11-19 复核补证））
- [x] 1.4 接入 pa-native 一对一 mapping，并与 EventSpine/usage 去重。验收：`bun test tests/runtime-event-map.test.ts --grep pa-native tests/run-event-spine.test.ts`；生产 callback 接线由 commit `1cf9f07` 完成。（✅ 2026-11-19 复核：`server/src/runtime/event-map.ts:242 mapPaNativeStep` + `server/tests/runtime-event-map.test.ts:84`（既有勾选，2026-11-19 复核补证））

## W2 Approval、cancel、env

- [x] 2.1 实现 approval bridge、冒泡、deny-with-feedback steer 和 bypass 边界。验收：`bun test tests/runtime-approval-bridge.test.ts tests/approval-hardening.test.ts`。（✅ 2026-11-19 证据：impl server/src/runtime/approval-bridge.ts:13,37,57;launch-guard.ts:7,39；test runtime-approval-bridge.test.ts:136,154 + approval-hardening.test.ts；全量 908 pass/0 fail）
- [x] 2.2 实现协议 cancel → TERM → KILL、`cancelled|unknown` 和 token revoke。验收：`bun test tests/runtime-cancel.test.ts`。（✅ 2026-11-19 证据：impl server/src/runtime/cancel.ts:21 escalateCancel；test runtime-cancel.test.ts:67,74,80,87,93,111；全量 908 pass/0 fail）
- [x] 2.3 实现 env allowlist、临时 HOME/config 权限和绝对路径脱敏。验收：`bun test tests/runtime-env-scrub.test.ts`。（✅ 2026-11-19 证据：impl server/src/runtime/env.ts:11,27,29,39 scrubEnv/gateway 注入；test runtime-env-scrub.test.ts:28,38,48,56；全量 908 pass/0 fail）
- [x] 2.4 生产 adapter 仅通过 scoped gateway token 访问模型。（✅ 2026-11-28 Wave A/B/C 实测证据：impl `server/src/runtime/{acp,codex,cli-pty,registry,stdio-rpc}.ts` 与 `server/src/core.ts` 完成按 Run 签发唯一 scoped token、启动透传 `pickAllowedEnv(..., { gateway })` 剥离父环境凭据，以及 settle/cancel/stop 幂等 `revokeRun` 失效；test `bun test server/tests/runtime-adapter-run-token.test.ts server/tests/runtime-gateway-boundary.test.ts server/tests/model-gateway-lifecycle.test.ts` 全部通过。）

## W3 供应链与恢复

- [x] 3.1 实现 artifact manifest、sha256/signature/trust tier 和原子安装。验收：`bun test tests/runtime-supply-chain.test.ts`；`bun run notices`。（✅ 2026-11-19 证据：impl server/src/runtime/supply-chain.ts:97,134,13,16；test runtime-supply-chain.test.ts:70,95,110；全量 908 pass/0 fail）
- [x] 3.2 注入 probe failure、event gap、approval channel loss、process loss、digest mismatch。T4 证据：`bun test server/tests/runtime-failure-injection.test.ts` 验证探测抛错时阻止派发、事件缺口去重并保留 Run 与既有事件、ACP 审批通道异常时取消权限且未确认回合保持 unknown、outbox 中断不重放及旧 worker 不覆盖新租约、摘要或二进制路径不符时阻止版本命令并保留已安装文件。
- [x] 3.3 按 runtime kind shadow enable，失败时 flag rollback，保留 unknown/evidence。T4 证据：`bun test server/tests/runtime-adapter-rollback.test.ts` 验证 shadow 阻止 ACP/Codex 对话和命令启动，Codex 回滚保留原 Run、脱敏事件与被阻塞的 lane，其他 kind 的 flag 维持原状态。

## 后续待办

- [x] FairQueue 接入 Bot/Team interaction lane，作为该入口唯一的准入与领用队列。T4 证据：`bun test server/tests/fair-queue.test.ts server/tests/interaction-lane-wiring.test.ts` 覆盖拒绝无旁路、原有等待容量与 FIFO、`queue_full`/`duplicate_turn`/`not_idle`、队列满时无部分消息、unknown 阻塞至显式处理。可用聊天运行时的 registry 投影报告 `fair_queue: true`。该项范围为 Bot/Team 交互 lane，独立 side chat、Goal/Team Run 与持久化 outbox 使用各自的既有路径。

## W4 门禁

- [x] 4.1 focused suite：`bun test tests/runtime-adapter-contract.test.ts tests/runtime-event-map.test.ts tests/runtime-approval-bridge.test.ts tests/runtime-cancel.test.ts tests/runtime-env-scrub.test.ts tests/runtime-supply-chain.test.ts`。（✅ 2026-11-19 证据：impl —；test focused 10 文件 49 pass/0 fail（独立复跑）；全量 908 pass/0 fail）
- [x] 4.2 类型、lint、notice：`bun run typecheck`、`bun run lint`、`bun run notices`。（✅ 2026-11-19 证据：impl —；test typecheck 0；root bun run lint 0；bun run --cwd server notices 0(125 包全 permissive)；全量 908 pass/0 fail）
- [x] 4.3 文档复检：`openspec validate lares-executor-adapters-v1 --strict --no-interactive`。（✅ 2026-11-19 证据：impl —；test openspec validate lares-executor-adapters-v1 --strict exit 0；全量 908 pass/0 fail）

## 本规格阶段验收

- [x] D.1 创建 proposal、design、tasks、`specs/executor-adapters/spec.md`，不修改 source/tests/package/config。（✅ 2026-11-19 复核：规格文件已创建且 `openspec validate --strict` exit 0（既有勾选））
- [x] D.2 运行三个后续 change 的 strict validate，并记录结果。（✅ 2026-11-19 证据：impl —；test 三个 sibling change strict validate 均 valid；全量 908 pass/0 fail）

## 2026-11-19 执行器调整

- [x] Hermes 已砍：主人 2026-11-19 决定不对接 Hermes。生产入口不创建 Hermes HTTP 客户端，运行时列表、选择目录与就绪探针移除该集成。历史 Run、导入格式和模拟 fixture 保留兼容读取。旧运行时投影降级为 unsupported，并清空命令。回退时使用本次调整之前的 Lares 版本，无数据库迁移。
- [x] Herdr workspace socket 使用已安装的 herdr 0.9.5 pane/agent API。运行时就绪来自 agent.list，回放覆盖启动、投递、状态映射、取消确认和断线 unknown。HERDR_PROTOCOL=hc 可选择旧 hc 接口。
- [x] ACP stdio 完成协议版本握手后才发布执行能力。回放覆盖跨会话事件隔离、权限应答及 session/cancel，无 Provider 请求。
