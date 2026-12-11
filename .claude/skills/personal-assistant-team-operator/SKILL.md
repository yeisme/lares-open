---
name: personal-assistant-team-operator
description: Use when orchestrating Personal Assistant Agent Teams, multi-stage collaboration playbooks, parent-child subagents (depth <= 2), Herdr Core (rt_herdr_core) terminals/templates, product Git worktree leases, hidden-ref checkpoints, approval bubbling/decline-with-feedback, or T3-style Inbox Attention Triage (Settle/Snooze) via the pa CLI or Personal Assistant MCP (pa.search / pa.execute).
---

# Personal Assistant Agent Team & Worktree Operator

`agent/personal-assistant` 是 Personal Assistant 控制面的唯一 canonical owner。本技能指导 Agent 或操作者通过紧凑 **MCP 工具面（`pa.search` + `pa.execute`）** 或 **AI-Native CLI（`pa`）** 编排多角色 Agent Team、Herdr Core (`hc`) 终端树、隔离 Git Worktree 租约、无污染 Hidden Git Ref Checkpoints 以及 T3 式收件箱分诊（Settle / Snooze）。

## 1. 无本机 CLI 客户端与已安装 CLI 的入口选择

遵循 `docs/workflows/mcp-client-without-cli.md`：
- **已连接 MCP（未安装 `pa` CLI）**：直接读取可读资源 `pa://capabilities`、`pa://action-catalog`、`pa://agent-teams/playbooks`、`pa://herdr/templates`、`pa://guide/mcp-client-without-cli`，并调用 `pa.search` 获取动作卡片（含 `digest_sha256_16` 与 `exec_example`）及 `live_resources`，再调用 `pa.execute`。不以本机 CLI 为前置条件。
- **已安装本机 CLI（在 `agent/personal-assistant` 下运行 `bun run cli -- ...` 或 `pa ...`）**：支持五种同源输出模式（默认 `summary`、`--agent`、`--json`、`--events`、`--explain`）。

## 2. 七步标准编排闭环（7-Step Loop）

1. **Discover（发现能力与动作卡）**：
   - MCP：调用 `pa.search`（例如 `{"domain":"team"}`）或读取 `pa://capabilities`。
   - CLI：`pa capabilities --agent` 或 `pa mcp search --domain team --json`。
2. **Playbook & Template Selection（选择协作剧本与受控模板）**：
   - 内置四大协作剧本（`pa team playbooks --json` / `pa://agent-teams/playbooks`）：
     - `research-implement-review`：Lead 统筹 -> Researcher 只读调研（`inherit_readonly`） -> Implementer 独立 Worktree 实现（`isolated_worktree` + Checkpoint） -> Reviewer 只读对抗审查。
     - `parallel-scout-synthesize`：多路 Researcher 并行只读调研 -> Lead `children_all` 汇总。
     - `bug-hunt-verify`：Researcher 根因定位 -> Implementer 最小修复 + Checkpoint -> Verifier 确定性验证。
     - `daily-triage-digest`：扫描 `needs_you` 收件箱分诊项与待决审批并输出简报。
   - 受控 Herdr 模板（`pa template list --json`）：`pa-lead`、`pa-researcher`、`pa-implementer`、`pa-reviewer`、`pa-verifier`。
3. **Dispatch Lead Run（派发编队主任务）**：
   - 必须提供稳定 `idempotency_key`。
   - CLI：
     ```bash
     pa team dispatch team_daily_steward --brief "Implement feature slice" --runtime rt_herdr_core --playbook research-implement-review --worktree isolated_worktree --branch feature/pa-slice --idempotency-key idem_disp_01 --json
     ```
4. **Spawn Subagents & Manage Worktree Leases（派生子任务与单写入者租约）**：
   - 最大子任务深度 `max_subagent_depth = 2`（`Lead (0) -> Worker (1) -> Reviewer/Verifier (2)`），超出返回 `409 subagent_depth_exceeded`。
   - **One Writer Per Worktree 铁律**：同一分支/Worktree 在同一时刻只允许一个 `isolated_worktree` 写 Run；第二个写请求立即返回 `409 worktree_lease_conflict`。只读角色（`researcher` / `reviewer` / `verifier`）使用 `worktree_mode: "inherit_readonly"` 共享读取而不阻塞写锁。
5. **Capture Hidden Ref Checkpoints & Structured Handoff（无污染检查点与阶段交接）**：
   - 写操作完成后捕获隐藏 Git 引用 `refs/pa/checkpoints/<run_ref>/<seq>`，零分支提交污染：
     ```bash
     pa checkpoint create <run_ref> --label "Slice ready for review" --idempotency-key idem_chk_01 --json
     ```
   - 使用 `subagent.handoff` 生成不可变交接包 `assistant.team_handoff.v1`，可选 `--spawn-next` 自动派生下一阶段角色：
     ```bash
     pa run handoff <from_run_ref> --to-role reviewer --summary "Implementation complete, 0 errors" --spawn-next --idempotency-key idem_ho_01 --json
     ```
6. **Steer, Approval Bubble & Wait（动态引导、冒泡审批与收敛等待）**：
   - 运行中纠偏：`pa run steer <run_ref> --message "Narrow scope to src/mcp.ts" --idempotency-key idem_steer_01 --json`。
   - 子任务请求审批会自动冒泡到父会话与 Team 群聊。若调用 `approval.decide` 选择 `denied` 并附带 `feedback`，控制面会将反馈注入原 Subagent 并保持 `running` 状态继续修正，而非直接失败：
     ```bash
     pa approval decide <approval_ref> --decision denied --feedback "Do not modify DB schema; keep changes in adapter" --json
     ```
   - 检查委托树与合成就绪度：`pa team tree <root_run_ref> --json` 或 `pa run wait <root_run_ref> --mode children_all --json`。
7. **Triage Settle/Snooze & Safe Worktree Cleanup（收件箱分诊与三步安全清理）**：
   - 已审阅完的完成项或阻塞项可执行 `pa triage settle <run|pane> <ref> --json` 或 `pa triage snooze <run|pane> <ref> --minutes 30 --json`（自动双向同步 Herdr `settled=<ms>:<turn>` / `snoozed=<ms>` 标签；新 turn 自动唤醒）。
   - Worktree 清理执行三步安全门禁（活跃写锁 `409 worktree_busy` -> 未提交脏文件 `409 worktree_dirty` -> 未合并提交 `ahead_count > 0` `409 worktree_unmerged`）：
     ```bash
     pa worktree cleanup <worktree_ref> --json
     ```

## 3. 硬边界与故障恢复

- **Run 完成不等于 Goal 完成**：无论 Lead Run、Subagent 或 Herdr 终端报告 `done`，绝不自动把 `Goal` 标为 `completed`；Goal 完成必须走显式 `CompletionEvidence`。
- **Herdr 故障隔离**：Herdr Socket 不可达仅标记 `observability_disconnected`，不得将活跃 `ProductRun` 标为 `failed` 或重派新 writer；进程在 `settled` 前丢失置为 `unknown`，只能执行 `pa run reconcile <run_ref>`。
- **禁止猜动作名**：遇到 `UNKNOWN_ACTION` (`-32602`) 只重新调用一次 `pa.search`，不猜测未声明的同义动作名。
- **禁止运行 race 检测**：验证时只运行 `bun run typecheck`、`bun test` 与 `bun run verify`。
