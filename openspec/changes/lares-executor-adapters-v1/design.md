# 设计：Lares Executor Adapters v1

> 规格阶段设计；adapter 不是第二个控制面，所有领域状态仍由 Run Kernel 和 EventSpine 管理。

## 1. 适配器边界

```mermaid
flowchart LR
  REG[Runtime registry] --> PROBE[RuntimeDriver.probe]
  PROBE --> CAPS[Capabilities snapshot]
  CAPS --> START[startRun: cwd + allowlisted env]
  START --> PROC[Codex / Claude / ACP / pa-native]
  PROC --> NATIVE[Native event stream]
  NATIVE --> MAP[Adapter mapping fixture]
  MAP --> SPINE[EventSpine: dedupe + redact]
  PROC --> APPR[approval.requested]
  APPR --> BRIDGE[Approval bridge]
  BRIDGE --> PROC
  CANCEL[Control-plane cancel] --> STOP[protocol cancel -> TERM -> KILL]
  STOP -->|cancelled| RUN[RunLifecycle]
  STOP -->|unknown| RECON[Reconcile]
  INSTALL[Artifact manifest] --> TRUST[sha256/signature + trust tier]
  TRUST --> PROC
```

adapter 只负责进程/session 交互、事件转换和能力声明。它不直接调用 `RunRepository`；成功、失败、unknown、receipt 和 Goal evidence 通过控制面 command/event port 处理。

## 2. RuntimeDriver 接口与 capabilities

```ts
interface RuntimeDriver {
  probe(): Promise<RuntimeItem>; // 版本和 capabilities 必须来自真实探测
  startRun?(spec: {
    runRef: string; briefRef?: string; cwd: '$WT';
    env: Record<string, string>; resume?: string;
  }): Promise<{ sessionRef: string }>;
  events?(sessionRef: string): AsyncIterable<RuntimeEvent>;
  onApprovalDecided?(ref: string, decision: 'approve'|'deny', feedback?: string): Promise<void>;
  cancel?(sessionRef: string, reason: 'user'|'budget'|'kill_switch'|'lease_lost'):
    Promise<'cancelled'|'unknown'>;
}

type RuntimeCapabilities = {
  native_events: boolean; hook_events: boolean; transcript: boolean;
  gateway_wire: Array<'openai-responses'|'anthropic-messages'|'openai-chat'>;
  cancel: 'graceful'|'kill_only'|'none'; resume: boolean;
  max_line_bytes: number; trust_tier: 'T0'|'T1'|'T2';
};
```

`probe()` 不能硬编码 true；`gateway_wire=[]` 时 runtime 不得用于真实模型 Run。未声明 optional method 的能力为 false，capabilities snapshot 带版本和 probe evidence ref。

## 3. 四类事件 mapping

每类 adapter 维护版本化 fixture；mapping 后统一为 `assistant.run_event.v1`，source 为 native。低可信 hook/transcript 只能补缺字段。

| runtime | 原生事件 | canonical mapping |
| --- | --- | --- |
| Codex | `thread/start`, `turn/start` | `session.started`, `turn.started` |
| Codex | `item/started/completed` commandExecution | `command.exec`, `tool.finished` |
| Codex | `turn/diff/updated`, `*/requestApproval` | `file.changed`, `approval.requested` |
| Claude | `stream-json` `tool_use`, `tool_result`, `result.usage` | `tool.started`, `tool.finished`, `usage.reported` |
| ACP | `session/update` tool_call/update, `session/request_permission` | `tool.started/finished`, `approval.requested` |
| pa-native | SDK session/turn/tool/usage events | 同名一对一 mapping，保留 source_call_id |

usage 只能由 gateway native 或明确的 runtime/native usage 进入；同一 turn 通过 `run_id|usage|turn_id` 去重。正文、diff、tool input/output 进入 local blob，metadata 只存工具名、脱敏 target、状态和 evidence ref。

## 4. Approval bridge

```mermaid
sequenceDiagram
  participant X as Executor
  participant A as Adapter
  participant C as Control plane
  participant U as Owner
  X->>A: approval request
  A->>C: Approval + approval.requested
  C->>U: tier/intent/digest prompt
  U-->>C: approve or deny(feedback)
  C->>A: onApprovalDecided
  A->>X: protocol response
  C->>C: deny+feedback => run.steered
```

审批必须带 `brief/run/intent/payload digest` 和 capability context；跨 tier、越界文件或对外写入冒泡到 owner。`deny + feedback` 保持 Run `running` 并写 steer；不可达或决定丢失时按 unknown/reconcile，不自行默认 approve。禁止使用 skip-permissions、`approval_policy=never` 或等价启动参数；Bypass 只由控制面按已有 brief 范围和时效自动应答。

## 5. Cancel semantics

取消调用按固定顺序：协议级 `turn/interrupt`、`session/cancel` 或 driver equivalent；等待 5 秒；SIGTERM；再等待 5 秒；SIGKILL。driver 返回 `cancelled` 只有在 session/process 已确认停止且没有未结算 effect 时；否则返回 `unknown`。两者都 revoke gateway token。`unknown` 进入 Run Kernel reconcile，不产生新的 executor attempt。

## 6. Env allowlist 与 workspace

子进程只继承 `PATH`、Run 临时 `HOME`、`LANG`、`TERM`、gateway 的 base URL/token 两个变量及 driver manifest 明确列出的非敏感变量。父进程的 `*_API_KEY`、`AWS_*`、`GITHUB_TOKEN`、cookie、SSH agent secret 等一律剥离。cwd 只能是控制面租约映射的 `$WT`，绝对主机路径不可进入 event metadata。临时配置目录 0700、文件 0600，Run 结束清理。

## 7. 供应链 digest/trust tier

| tier | 来源 | 门禁 | 默认能力 |
| --- | --- | --- | --- |
| T0 | 随仓库锁定的第一方 | lockfile + notices | 可按 Bot policy 使用 |
| T1 | 官方 Codex/Claude artifact | 固定版本 + sha256，能验签则必须验签 | 需 Bot 显式启用 |
| T2 | 第三方 ACP registry | binary + sha256；npx 需 lockfile/integrity | 默认只读/readonly worktree |

缺 digest → `artifact_digest_missing`；不匹配 → `artifact_digest_mismatch`；缺运行时 → `runtime_missing`。三者均硬失败，无 unverified fallback、无网络自举 Node/Python、无 postinstall 未审脚本。manifest 原子替换，旧已验证版本可保留供显式回滚。

## 8. 失败恢复、迁移与测试

| 失败 | adapter 行为 | 控制面结果 |
| --- | --- | --- |
| probe 不支持 gateway | 标记 unavailable | 不启动真实模型 Run |
| event stream 断开 | 写 gap/保留已知事件 | Run 不因 gap 自动 failed |
| approval channel 断开 | 不默认 approve | paused/unknown + reconcile |
| graceful cancel 无确认 | TERM/KILL 后返回 unknown | revoke token + reconcile |
| env scrub 发现 secret | 拒绝启动 | `runtime_env_invalid` |
| digest 缺失/不符 | 拒绝安装 | 稳定 artifact error |

测试矩阵覆盖：四类 mapping replay/dedupe、capabilities probe、approval approve/deny/feedback、cancel timing、env secret leak、gateway-only start、digest/trust tier、进程重启/事件 gap/unknown。后续实现验收命令：`bun test tests/runtime-adapter-contract.test.ts tests/runtime-event-map.test.ts tests/runtime-approval-bridge.test.ts tests/runtime-cancel.test.ts tests/runtime-env-scrub.test.ts tests/runtime-supply-chain.test.ts`、`bun run typecheck`、`bun run lint`、`bun run notices`、`openspec validate lares-executor-adapters-v1 --strict --no-interactive`。本阶段只运行三个 OpenSpec validate。
