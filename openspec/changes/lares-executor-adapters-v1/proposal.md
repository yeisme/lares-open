# Lares Executor Adapters v1

## Why

`lares-execution-spine-v1` 已指出 `RuntimeDriver`、Codex、Claude、ACP 与 `pa-native` 的事件、审批、取消和安装来源各说各话；`lares-run-kernel-v1` 又要求事件只能通过控制面生命周期推进，`lares-model-governance-v1` 要求模型访问必须经过 scoped loopback token。本 change 把执行器接入边界冻结为一个最小、可测试的 adapter 合同，避免某个 CLI 的实现细节成为控制面事实或绕过审批/预算。

## What Changes

1. 扩展 `RuntimeDriver` capabilities：事件来源、gateway wire、cancel、resume、trust tier 和行大小等能力都必须由真实 probe 得出。
2. 为 Codex、Claude、ACP、`pa-native` 固定原生事件到 `assistant.run_event.v1` 的 mapping fixture、冲突优先级和 usage 归属。
3. 定义 approval bridge：请求落成控制面 `Approval`，决定/feedback 回传；禁止 skip-permissions 类启动参数。
4. 定义 cancel semantics：协议取消 → TERM → KILL，返回 `cancelled|unknown`；不确定取消不得重派。
5. 定义 env allowlist 与 gateway token 注入，父进程 secrets 不继承。
6. 定义供应链 digest/trust tier 门禁，缺 digest、digest 不匹配、网络自举 runtime 均硬失败。
7. 固定后续实现的测试矩阵、验收命令和迁移策略；本阶段只冻结规格。

## Dependencies

- `lares-control-plane-application-v1`：入口 action、Canonical Result、approval/recovery。
- `lares-execution-spine-v1`：`RuntimeDriver`、`assistant.run_event.v1`、brief/receipt 和现有 adapter 资产。
- `lares-run-kernel-v1`：Run transition、unknown/reconcile、fencing 和 EventSpine。
- `lares-model-governance-v1`：loopback `lgw_` token、gateway wire、budget/usage 和 revoke。
- `approval-hardening`、`fleet-hub`、`herdr-t3-worktree`：审批冒泡、机器/运行时 placement、worktree lease。

## Scope

- RuntimeDriver capability probe、session start/events/approval/cancel contract。
- Codex、Claude、ACP、pa-native 四类 adapter 的映射、env 和事件 fixture。
- 安装 artifact manifest、sha256/signature、trust tier 和原子安装边界。

## Non-goals

- 不实现任何具体 CLI/provider SDK，不改变 runtime 的业务实现，不修改 `src/tests/package/config`。
- 不提供 `--dangerously-skip-permissions`、`approval_policy=never` 或类似绕过开关。
- 不让 adapter 自己修改 Run/Goal、直接写数据库、直连 provider 或自行重试 unknown。
- 不自举下载 Node/Python/执行器，不接受无 digest artifact，不将正文/diff/工具参数写进 event metadata。
- 不增加新的委派深度、远程 telemetry、客户端 owner 或公网执行器通道。

## Owner and boundary

控制面拥有 adapter registry、capabilities snapshot、approval bridge、cancel evidence、env scrub 和 artifact trust decision。执行器进程只拥有 Run 临时 cwd/HOME、allowlisted env 和短期 gateway token；原生事件是受控输入，必须经过 EventSpine 去重/脱敏。

## Compatibility and rollback

现有 `RuntimeDriver` optional methods 保持兼容：未声明能力视为 false/unavailable；新增 adapter 先以 probe/影子事件运行，不改变旧 Run。按 runtime kind 启用 flag；失败时停用该 adapter、保留事件和 unknown Run，不回退直连 provider，也不删除已验证 artifact。安装清单采用 additive manifest，旧版本仍可读但不得绕过 digest gate。

## Gateway token 收口判定

2.4 当前不勾选。`server/tests/runtime-gateway-boundary.test.ts` 已证明本地 ACP 子进程不继承父进程 API/cloud credentials，并且 loopback fake upstream 会拒绝错误 wire/model、非 gateway token 与已撤销 token；这是真实的 T4 本地边界证据，但不是生产 adapter 完成证据。尚缺每个 Run 的 scoped token 签发与注入、adapter 启动链路绑定、settle/cancel 后 revoke 生命周期，以及生产 adapter 的进程级网络隔离测试。缺口关闭前不得把本地 fake upstream 证据表述为生产 provider 或 live gateway 证明。

## Stage boundary

本阶段只冻结协议、mapping fixtures、失败恢复和验收命令。后续实现先接 fake process/recorded event streams，再接真实 driver；本次只运行三个 `openspec validate`。
