## ADDED Requirements

### Requirement: RuntimeDriver SHALL expose truthful capabilities

Every adapter SHALL implement a real `probe()` and return versioned capabilities for native/hook/transcript events, supported gateway wires, cancel mode, resume, line size and trust tier. Missing optional methods SHALL mean false/unavailable; a driver with no gateway wire SHALL not run a real model Run.

#### Scenario: Driver cannot use the gateway

- **WHEN** `gateway_wire` is empty or probe cannot verify the capability
- **THEN** runtime SHALL be reported unavailable with `gateway_unsupported`
- **AND** the control plane SHALL not start a provider-direct session

### Requirement: Codex, Claude, ACP, and pa-native events SHALL map to one EventSpine contract

The adapters SHALL provide versioned mapping fixtures for Codex, Claude, ACP and `pa-native`, preserve source call identifiers when available, deduplicate usage per turn, and send bodies/diffs/tool payloads to local blob references rather than event metadata.

#### Scenario: Native event arrives after transcript backfill

- **WHEN** transcript has already filled a partial tool event and native event later arrives
- **THEN** EventSpine SHALL upgrade the same dedupe key according to native priority
- **AND** it SHALL not append a second usage event

### Requirement: Approval bridge SHALL preserve control-plane authority

Executor approval requests SHALL become owner-scoped `Approval` records with run/brief/intent digest and SHALL be resolved through `onApprovalDecided`; deny-with-feedback SHALL steer the Run. Adapters SHALL not add skip-permissions or equivalent bypass flags.

#### Scenario: Approval channel is unavailable

- **WHEN** an executor requests approval but the control plane cannot deliver or receive the decision
- **THEN** the adapter SHALL not auto-approve
- **AND** Run SHALL pause or become `unknown` with recovery information

### Requirement: Cancel SHALL be bounded and conservative

Adapter cancel SHALL attempt protocol cancellation, wait 5 seconds, send SIGTERM, wait 5 seconds, then SIGKILL. It SHALL return `cancelled` only when stop is confirmed; otherwise `unknown`, revoke gateway token, and require reconcile without a new attempt.

#### Scenario: SIGKILL follows an unconfirmed cancel

- **WHEN** the process is killed but external effect completion cannot be determined
- **THEN** adapter SHALL return `unknown`
- **AND** the Run SHALL not be automatically re-dispatched

### Requirement: Executor environment SHALL be an allowlist

The adapter SHALL provide only `PATH`, Run temporary `HOME`, `LANG`, `TERM`, gateway base URL/token variables, and explicitly approved non-secret driver variables. Parent API keys, cloud credentials, cookies and SSH secrets SHALL not be inherited.

#### Scenario: Parent environment contains provider credentials

- **WHEN** a driver starts with parent `*_API_KEY`, `AWS_*` or `GITHUB_TOKEN`
- **THEN** those variables SHALL be absent from the child environment
- **AND** the gateway token SHALL be the only model credential available

### Requirement: Runtime supply chain SHALL fail closed by digest and trust tier

Installable artifacts SHALL have a fixed version and sha256; T1/T2 artifacts SHALL follow their signature/lockfile/integrity rules. Missing or mismatching digest SHALL fail with `artifact_digest_missing` or `artifact_digest_mismatch`; runtime bootstrap from the network SHALL be rejected.

#### Scenario: ACP registry omits sha256

- **WHEN** an ACP registry entry has no sha256 digest
- **THEN** installation SHALL fail with `artifact_digest_missing`
- **AND** no unverified fallback or network bootstrap SHALL occur

### Requirement: Adapter capabilities SHALL reflect the resolved transport

当 `PA_DSH_ACP_BRIDGE` 将 CLI 适配器升级为 `acp_stdio` 时，对外能力面 SHALL 按 ACP 协议重算（`approvals`、`slash_commands` 置真；`herdr_compatible` 不因桥接改变）；脱敏视图 SHALL 复用同一重算结果。

#### Scenario: dsh bridge enabled

- **WHEN** `PA_DSH_ACP_BRIDGE=1` resolves dsh to `dsh --profile acp`
- **THEN** the adapter view SHALL report approvals and slash_commands support

### Requirement: Custom adapters SHALL require explicit opt-in

`PA_CUSTOM_ADAPTERS_JSON` 描述可执行命令；未设置 `PA_CUSTOM_ADAPTERS_ALLOW=1` 时控制面 SHALL 忽略该配置并记录一条告警，不装配任何自定义适配器。

#### Scenario: Custom adapter config without opt-in

- **WHEN** `PA_CUSTOM_ADAPTERS_JSON` is present without `PA_CUSTOM_ADAPTERS_ALLOW=1`
- **THEN** the control plane SHALL ignore the custom adapter definition and log a warning

### Requirement: ACP mirror input SHALL be validated and revocable

`POST /v1/acp-mirror/input` 的 `body` SHALL 为 UTF-8 字符串且 ≤64KiB，否则 400；镜像令牌 SHALL 支持吊销与回收（线程删除/dispose 时关闭 tab 并删除 0600 token 文件）。

#### Scenario: Oversized mirror input is rejected

- **WHEN** `POST /v1/acp-mirror/input` receives a body larger than 64KiB or non-UTF-8 content
- **THEN** the control plane SHALL respond with HTTP 400

### Requirement: ACP sessions SHALL be process-local unless an adapter declares resume

ACP 会话上下文 SHALL 与子进程同生命周期（`server/src/runtime/acp.ts`：`sessions` 仅为进程内存 Map，不落盘、不发 `session/load`）。`/new` SHALL 丢弃该线程当前 session 并 `session/new`。子进程退出、崩溃或控制面重启后 SHALL 以新会话继续，不保留上一进程的对话上下文。

跨进程续接 SHALL 由适配器能力位声明：`AgentAdapterSpec.session_resume` 缺省为假（不支持）。registry 与 `probeExecutor()` 对外视图 SHALL 如实透出该位；未声明或声明为假的适配器 SHALL 不得报告可续接。本要求只固化合同，不要求实现 resume。

#### Scenario: ACP child exits or the control plane restarts

- **WHEN** the ACP child process exits, crashes, or the control plane restarts
- **THEN** the in-memory session map SHALL be empty
- **AND** the next turn SHALL start a new session without prior conversation context

#### Scenario: Adapter does not declare session resume

- **WHEN** an adapter omits `session_resume` or sets it false
- **THEN** the redacted adapter view and runtime probe SHALL report session resume as unsupported
- **AND** a restart SHALL drop conversation context

### Requirement: dsh ACP app model config SHALL follow magpie routing

`dsh-acp` 应用的 `acp` 条目自带独立模型配置（基线硬编码 `deepseek-official`），与 `agent-default-model` 互不影响；经 `PA_DSH_ACP_BRIDGE=1` 拉起的 bot 通道 SHALL 在 profile patch 中显式覆盖该条目至 magpie 路由（`group/deepseek`），并由 `~/.dsh/scripts/gen-dsh-magpie.mjs` 统一生成维护。

#### Scenario: bot turn through acp bridge

- **WHEN** the DSH bot turn spawns `dsh --profile acp`
- **THEN** the acp entry SHALL resolve provider `magpie`, model `group/deepseek`
- **AND** a successful turn SHALL NOT depend on any deepseek-official account balance
