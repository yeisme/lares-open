# 设计：Herdr Core 全量编排、T3 模式与双层 Worktree 架构

## 1. 架构与数据流

```mermaid
flowchart TB
    subgraph Clients [Experience Surfaces]
      Web[PA Web Workbench / Mobile / Desktop]
      HerdrApp[Herdr App / Herdr-T3 Layout]
    end

    subgraph ControlPlane [agent/personal-assistant Control Plane]
      API[HTTP /v1 & /api/v1 + SSE Stream]
      Orch[Command Orchestrator & Policy Gate]
      Sink[EventSink + CommandReceipt + Outbox]
      Worker[Drainable EffectWorker & Reconciler]
      WT[Worktree & Checkpoint Manager]
      Triage[Attention & Triage Service]
    end

    subgraph Runtimes [Runtime Drivers & Ecosystem]
      HC[HerdrCoreRuntime<br/>hc OpenRPC socket + templates]
      Hermes[HermesRunsHttpAdapter]
      Codex[CodexRuntime<br/>codex app-server]
    end

    subgraph Storage [Persistence & Git]
      PG[(PostgreSQL / Drizzle ORM)]
      GitWT[(Git Repo & ~/.herdr/worktrees/<repo>/<branch><br/>+ refs/pa/checkpoints/*)]
    end

    Web --> API
    HerdrApp <-->|OpenRPC / hc labels| HC
    API --> Orch
    Orch --> Triage
    Orch --> Sink
    Sink --> PG
    Sink --> Worker
    Worker --> WT
    Worker --> HC
    Worker --> Hermes
    Worker --> Codex
    WT --> GitWT
    HC -->|OSC 7501 + events.subscribe| Worker
    HC --> GitWT
```

## 2. Worktree 租约与 Checkpoint 状态机

```mermaid
stateDiagram-v2
    [*] --> provisioning: acquireWorktree(workspace_ref, branch, run_ref)
    provisioning --> active: git worktree add ~/.herdr/worktrees/<repo>/<branch>
    active --> active: createCheckpoint -> refs/pa/checkpoints/<run_ref>/<seq>
    active --> released: releaseWorktree (run settled / stopped)
    released --> active: re-acquire by new writer run
    released --> pruned: cleanupWorktree (ahead == 0 && dirty == 0)
    pruned --> [*]
```

## 3. 核心组件设计

### 3.1 `rt_herdr_core` 与 `HerdrCoreClient` (`src/runtime/herdr-core.ts`)

- **角色模板目录**：内置受控模板 `pa-lead`、`pa-researcher`、`pa-implementer`、`pa-reviewer`、`pa-verifier`，对应 `scripts/herdr-templates/*.md` 及 `~/.config/herdr-core/templates/`。
- **父子终端树与委托**：
  - Team Dispatch 或顶层 Run 在绑定 `rt_herdr_core` 时通过 `hc run --bg --keep` 创建 Lead 终端（如 `t1`），打标签 `pa_owner`、`pa_run`、`pa_team`。
  - Subagent 派生时传入 `--parent <parent_terminal_id>`，使 `herdr-core` 维护原生父子关系。
  - 支持 `POST /v1/runs/{ref}/steer`（调用 `hc send` 动态引导）与 `POST /v1/runs/{ref}/wait`（支持 `self | children_any | children_all`）。
- **OSC 7501 与事件流容错**：
  - 接收 `working | blocked | done | idle | error` 状态事件、`turn` 计数事件、`labels` 变更事件以及 `missed` 快照重置通知。
  - **故障隔离**：Unix Socket 断开时仅标记 `observability_disconnected` 并发出 `herdr.observability_disconnected` 事件，绝不改变 `ProductRun` 真源状态或重派任务；进程在 `settled` 前非正常丢失（`lost` / `signaled`）时，遵循 `hc --keep` 不重跑原命令原则，将 `Run` 标记为 `unknown`，仅允许对账（`reconcile`）。

### 3.2 T3 v2 式 Outbox Effect Worker 与 Command Receipt (`src/runtime/outbox.ts`)

- **意图与副作用分离**：写命令先在内存与数据库记录 `CommandReceipt`（幂等键 + payload digest）和 `OutboxEffect`（`herdr_spawn`、`herdr_send`、`herdr_interrupt`、`worktree_acquire`、`checkpoint_capture`、`worktree_release`），随后由 `DrainableEffectWorker` 异步或受控排空执行。
- **崩溃安全**：重启时若发现处于 `executing` 状态的 `spawn` 类副作用且无回执，自动将其关联的 `Run` 置为 `unknown / reconcile_required`，防止重复执行外部写操作。

### 3.3 T3 / Herdr-T3 Attention Triage (`src/triage.ts`)

- 每个 `Run`、`BotProfile`、`HerdrAgentProjection`、`AgentTeam` 维护 `AttentionState`：
  - `needs_you`: 当处于 `waiting_approval`、`blocked`、`unknown/reconcile_required`、`review_needed` 或未读 `done`（且未被 `settled` 或 `snoozed` 压制）时为 `true`。
  - `POST /v1/triage/{kind}/{ref}/settle`：记录 `settled_at` 与 `settled_turn`，并通过 `hc label <terminal> settled=<ms>:<turn>` 同步至 Herdr；当发生新 `turn` 或新阻塞时自动清除 Settle。
  - `POST /v1/triage/{kind}/{ref}/snooze`：设置 `snoozed_until` 并同步 `hc label <terminal> snoozed=<ms>`；Scheduler 到期自动唤醒并发出 `attention.woke`。
  - 当 Herdr 端（如 `herdr-t3` 快捷键）更新 `settled` / `snoozed` 标签时，控制面反向同步更新 `AttentionState`。

### 3.4 Subagent 审批冒泡与带反馈拒绝（Decline-with-Feedback）

- 子 Run 请求审批或上报 `blocked` 时，审批项携带 `parent_run_ref` 与 `team_ref`，并在父会话与编队会话内联生成 `approval_requested` 消息。
- `POST /v1/approvals/{ref}` 支持 `{ decision: 'approved' | 'denied', feedback?: string }`：
  - 当 `decision === 'denied'` 且提供非空 `feedback` 时，控制面将反馈通过 `steer`（`hc send --force`）发送给原 Run/Subagent，保持原 Run 状态为 `running` 继续修正，而非直接置为 `failed`。

### 3.5 双层 Worktree 与无污染 Checkpoint (`src/runtime/worktree.ts`)

- **产品级单写入者租约**：
  - `WorktreeLease` 绑定 `(workspace_ref, branch)`，规范路径标签为 `~/.herdr/worktrees/<repo>/<branch>`。
  - 同一 Worktree 同一时刻只能有一个活跃写 `Run`（`active_writer_run_ref`）；冲突时返回 `409 worktree_lease_conflict`。只读 Subagent 可使用 `worktree_mode: 'inherit_readonly'`。
- **Hidden Git Ref Checkpoints**：
  - 使用独立临时索引文件（`GIT_INDEX_FILE`）执行 `git add -A` → `git write-tree` → `git commit-tree` → `git update-ref refs/pa/checkpoints/<run_ref>/<seq> <sha>`。
  - 统计 Turn 归因 Diff（文件列表、新增/删除行），生成 `assistant.checkpoint.v1` 与关联 `Artifact`，不污染用户分支 `git log`。
  - 支持在无活跃写租约且带确认摘要时通过 `POST /v1/checkpoints/{ref}/restore` 恢复工作树。
- **三步安全清理**：
  - `POST /v1/worktrees/{ref}/cleanup` 校验无活跃写 Run、无未保存脏文件、且 `ahead_count === 0` 后才清理目录与分支；若 `ahead_count > 0` 则返回 `409 worktree_unmerged` 保护未合并提交。
- **工程级 Worktree 规范**：
  - 提供 `Taskfile.yml` 封装前后端隔离开发、端口/日志/数据库隔离与 `worktree-doctor` 检查。
