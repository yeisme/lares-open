/**
 * assistant.worktree_lease.v1 & assistant.checkpoint.v1：
 * 产品级 Git Worktree 租约与 T3 Code 式无污染 Hidden Git Ref Checkpoint 服务。
 *
 * 核心不变量：
 * 1. One Writer Per Worktree：同一 (workspace_ref, branch) 在同一时刻只能绑定一个活跃写 Run（active_writer_run_ref）；
 *    第二个写 Run 请求同一 Worktree 时立即返回 409 worktree_lease_conflict；
 * 2. Herdr 生态路径对齐：规范路径标签为 `~/.herdr/worktrees/<repo>/<branch>`，使 Herdr App 的 spaces / worktree mod
 *    可以直接将其识别为 Repo Space 下的嵌套 Worktree Space；
 * 3. Hidden Git Ref Checkpoints：使用独立临时索引文件执行 `git add -A` → `git write-tree` → `git commit-tree` →
 *    `git update-ref refs/pa/checkpoints/<run_ref>/<seq>`，零分支历史污染，并产出归因 Diff 摘要；
 * 4. 三步安全清理判定（Staleness & Cleanup Gate）：
 *    - 存在活跃写 Run → 409 worktree_busy；
 *    - 存在未提交脏文件且未显式 force_discard_dirty → 409 worktree_dirty；
 *    - ahead_count > 0 → 409 worktree_unmerged（绝不销毁未合并的分支提交）。
 */
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { ControlPlaneApiError } from '../errors.js';
import { assertExtensionEnabled, resolveExtensionFlagsFromEnv } from '../extensions/capability-gate.js';
import { getLatestOutboxService, type OutboxEffect, type OutboxEffectKind, type OutboxService } from './outbox.js';

export type WorktreeMode = 'none' | 'inherit_readonly' | 'isolated_worktree';
export type WorktreeLeaseStatus = 'provisioning' | 'active' | 'released' | 'dirty_held' | 'pruned' | 'error';

export type WorktreeLease = {
  schema: 'assistant.worktree_lease.v1';
  lease_kind?: 'host_worktree';
  worktree_ref: string;
  owner_ref: string;
  workspace_ref: string;
  repo_name: string;
  branch: string;
  base_branch: string;
  worktree_path_label: string;
  /** 仅当绑定了真实本地 Git 测试/工作目录时在内部使用，不对外暴露敏感宿主路径 */
  local_dir?: string;
  lease_status: WorktreeLeaseStatus;
  active_writer_run_ref?: string;
  readonly_run_refs: string[];
  team_ref?: string;
  ahead_count: number;
  behind_count: number;
  dirty_file_count: number;
  latest_checkpoint_ref?: string;
  revision: number;
  created_at: string;
  updated_at: string;
};

export type TurnDiffSummary = {
  changed_files: string[];
  insertions: number;
  deletions: number;
  summary_text: string;
};

export type WorktreeEffectSink = OutboxService;

export type CheckpointItem = {
  schema: 'assistant.checkpoint.v1';
  checkpoint_ref: string;
  owner_ref: string;
  worktree_ref: string;
  run_ref: string;
  seq: number;
  git_ref: string;
  tree_sha: string;
  commit_sha: string;
  base_commit_sha: string;
  label: string;
  diff_summary: TurnDiffSummary;
  artifact_ref?: string;
  created_at: string;
};

const now = () => new Date().toISOString();
const id = (p: string) => p + '_' + crypto.randomUUID().replaceAll('-', '');

function computeSha(input: string): string {
  const hasher = new Bun.CryptoHasher('sha256');
  hasher.update(input);
  return hasher.digest('hex').slice(0, 40);
}

function runGit(cwd: string, args: string[], env?: Record<string, string>): { ok: boolean; stdout: string; stderr: string } {
  const res = Bun.spawnSync(['git', ...args], {
    cwd,
    env: { ...process.env, ...(env ?? {}) },
    stdout: 'pipe',
    stderr: 'pipe',
  });
  return {
    ok: res.exitCode === 0,
    stdout: new TextDecoder().decode(res.stdout).trim(),
    stderr: new TextDecoder().decode(res.stderr).trim(),
  };
}

export class WorktreeManager {
  /** 注册的可选真实本地 Git 仓库路径映射：workspace_ref -> repoRootPath */
  private workspaceRoots = new Map<string, string>();
  private readonly effectSink?: WorktreeEffectSink;

  constructor(
    public readonly leases: Map<string, WorktreeLease>,
    public readonly checkpoints: Map<string, CheckpointItem>,
    private readonly emitEvent: (
      eventType: string,
      aggregateRef: string,
      correlation: Record<string, string>,
      data: Record<string, unknown>,
      revision?: number,
    ) => void,
    private readonly isRunActive: (runRef: string) => boolean,
    effectSink?: WorktreeEffectSink,
  ) {
    // The fourth-argument constructor remains source-compatible for direct
    // WorktreeManager users; the control plane's outbox is discovered from its
    // own effect map, avoiding cross-control-plane effect leakage.
    this.effectSink = effectSink ?? getLatestOutboxService();
  }

  /**
   * Record a durable worktree intent without routing the lease itself through the
   * outbox. Leases are long-lived state, whereas this effect is only the audit
   * breadcrumb used by restart/reconciliation tooling.
   */
  private recordEffect(owner: string, kind: OutboxEffectKind, payload: Record<string, unknown>, runRef?: string): OutboxEffect | undefined {
    return this.effectSink?.enqueueEffect(owner, kind, payload, runRef, {
      retry_policy: kind === 'checkpoint_capture' ? 'uncertain_no_replay' : 'reconcile_only',
    });
  }

  registerWorkspaceRoot(workspaceRef: string, repoRootPath: string) {
    this.workspaceRoots.set(workspaceRef, repoRootPath);
  }

  repoRootFor(workspaceRef: string): string | undefined {
    if (!resolveExtensionFlagsFromEnv().dev_host_worktree) return undefined;
    return this.workspaceRoots.get(workspaceRef);
  }

  projectLease(lease: WorktreeLease): Omit<WorktreeLease, 'local_dir'> {
    this.refreshGitStatus(lease);
    const { local_dir: _hidden, ...publicLease } = lease;
    return {
      ...publicLease,
      readonly_run_refs: [...lease.readonly_run_refs],
    };
  }

  listLeases(owner: string): Omit<WorktreeLease, 'local_dir'>[] {
    if (!resolveExtensionFlagsFromEnv().dev_host_worktree) return [];
    return [...this.leases.values()]
      .filter((l) => l.owner_ref === owner)
      .map((l) => this.projectLease(l));
  }

  getLease(owner: string, worktreeRef: string): WorktreeLease {
    assertExtensionEnabled('dev_host_worktree');
    const lease = this.leases.get(worktreeRef);
    if (!lease || lease.owner_ref !== owner) {
      throw new ControlPlaneApiError(404, 'not_found', 'Worktree lease not found.');
    }
    return lease;
  }

  /**
   * 分配或获取受管 Worktree，并强制检查单写入者互斥锁（One Writer Per Worktree）。
   */
  acquireWorktree(
    owner: string,
    input: {
      workspace_ref?: string;
      branch?: string;
      base_branch?: string;
      writer_run_ref?: string;
      readonly_run_ref?: string;
      team_ref?: string;
    },
  ): WorktreeLease {
    assertExtensionEnabled('dev_host_worktree');
    const workspace_ref = (input.workspace_ref ?? 'ws_personal_assistant').trim();
    const branch = (input.branch ?? '').trim();
    if (!branch || !/^[a-zA-Z0-9._/-]{1,120}$/.test(branch) || branch.includes('..')) {
      throw new ControlPlaneApiError(400, 'invalid_argument', 'Valid branch name is required for worktree allocation.');
    }
    const base_branch = (input.base_branch ?? 'develop').trim();
    const repo_name = workspace_ref.replace(/^ws_/, '').replace(/[^a-zA-Z0-9-]/g, '-') || 'personal-assistant';
    const safeBranch = branch.replaceAll('/', '-');
    const worktree_path_label = `~/.herdr/worktrees/${repo_name}/${branch}`;

    let existing = [...this.leases.values()].find(
      (l) => l.owner_ref === owner && l.workspace_ref === workspace_ref && l.branch === branch && l.lease_status !== 'pruned',
    );

    // 若原写 Run 已经进入终态，自动释放其残留写锁
    if (existing?.active_writer_run_ref && !this.isRunActive(existing.active_writer_run_ref)) {
      existing.active_writer_run_ref = undefined;
      if (existing.lease_status === 'active') existing.lease_status = 'released';
    }

    if (input.writer_run_ref) {
      if (existing?.active_writer_run_ref && existing.active_writer_run_ref !== input.writer_run_ref) {
        this.emitEvent(
          'worktree.conflict_blocked',
          existing.worktree_ref,
          {
            worktree_ref: existing.worktree_ref,
            owner_ref: owner,
            run_ref: input.writer_run_ref,
            holder_run_ref: existing.active_writer_run_ref,
          },
          { branch, workspace_ref, holder_run_ref: existing.active_writer_run_ref },
          existing.revision,
        );
        throw new ControlPlaneApiError(
          409,
          'worktree_lease_conflict',
          `Worktree ${worktree_path_label} is already leased to active writer run ${existing.active_writer_run_ref}. One writer per worktree is enforced.`,
          true,
          'allocate_new_worktree_or_wait',
          undefined,
          { worktree_ref: existing.worktree_ref, active_writer_run_ref: existing.active_writer_run_ref },
        );
      }
    }

    const ts = now();
    if (!existing) {
      let local_dir: string | undefined;
      const repoRoot = this.workspaceRoots.get(workspace_ref);
      if (repoRoot && existsSync(repoRoot)) {
        const configuredBase = process.env.PA_WORKTREES_DIR;
        const ownerSegment = owner.replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 80) || 'owner';
        const wtBase = configuredBase
          ? join(configuredBase, ownerSegment)
          : join(tmpdir(), 'pa-herdr-worktrees', ownerSegment, basename(repoRoot));
        mkdirSync(wtBase, { recursive: true });
        const targetDir = join(wtBase, safeBranch);
        if (!existsSync(targetDir)) {
          const checkBranch = runGit(repoRoot, ['rev-parse', '--verify', branch]);
          const addArgs = checkBranch.ok
            ? ['worktree', 'add', targetDir, branch]
            : ['worktree', 'add', '-b', branch, targetDir, base_branch];
          const added = runGit(repoRoot, addArgs);
          if (added.ok) local_dir = targetDir;
        } else {
          local_dir = targetDir;
        }
      }

      existing = {
        schema: 'assistant.worktree_lease.v1',
        lease_kind: 'host_worktree',
        worktree_ref: id('wt'),
        owner_ref: owner,
        workspace_ref,
        repo_name,
        branch,
        base_branch,
        worktree_path_label,
        ...(local_dir ? { local_dir } : {}),
        lease_status: input.writer_run_ref ? 'active' : 'released',
        ...(input.writer_run_ref ? { active_writer_run_ref: input.writer_run_ref } : {}),
        readonly_run_refs: input.readonly_run_ref ? [input.readonly_run_ref] : [],
        ...(input.team_ref ? { team_ref: input.team_ref } : {}),
        ahead_count: 0,
        behind_count: 0,
        dirty_file_count: 0,
        revision: 1,
        created_at: ts,
        updated_at: ts,
      };
      if (existing.local_dir) this.refreshGitStatus(existing);
      this.leases.set(existing.worktree_ref, existing);
      this.emitEvent(
        'worktree.created',
        existing.worktree_ref,
        {
          worktree_ref: existing.worktree_ref,
          owner_ref: owner,
          ...(input.writer_run_ref ? { run_ref: input.writer_run_ref } : {}),
          ...(input.team_ref ? { team_ref: input.team_ref } : {}),
        },
        {
          branch,
          workspace_ref,
          worktree_path_label,
          lease_status: existing.lease_status,
          ...(input.writer_run_ref ? { active_writer_run_ref: input.writer_run_ref } : {}),
        },
        existing.revision,
      );
      this.recordEffect(owner, 'worktree_acquire', {
        worktree_ref: existing.worktree_ref,
        workspace_ref,
        branch,
        lease_status: existing.lease_status,
        intent: input.writer_run_ref ? 'writer' : input.readonly_run_ref ? 'readonly' : 'lease',
      }, input.writer_run_ref ?? input.readonly_run_ref);
      return existing;
    }

    if (input.writer_run_ref) {
      existing.active_writer_run_ref = input.writer_run_ref;
      existing.lease_status = 'active';
    }
    if (input.readonly_run_ref && !existing.readonly_run_refs.includes(input.readonly_run_ref)) {
      existing.readonly_run_refs.push(input.readonly_run_ref);
    }
    if (input.team_ref) existing.team_ref = input.team_ref;
    existing.revision += 1;
    existing.updated_at = ts;
    if (existing.local_dir) this.refreshGitStatus(existing);
    this.emitEvent(
      'worktree.leased',
      existing.worktree_ref,
      {
        worktree_ref: existing.worktree_ref,
        owner_ref: owner,
        ...(input.writer_run_ref ? { run_ref: input.writer_run_ref } : {}),
      },
      {
        branch: existing.branch,
        lease_status: existing.lease_status,
        active_writer_run_ref: existing.active_writer_run_ref ?? null,
      },
      existing.revision,
    );
    this.recordEffect(owner, 'worktree_acquire', {
      worktree_ref: existing.worktree_ref,
      workspace_ref,
      branch: existing.branch,
      lease_status: existing.lease_status,
      intent: input.writer_run_ref ? 'writer' : input.readonly_run_ref ? 'readonly' : 'lease',
    }, input.writer_run_ref ?? input.readonly_run_ref);
    return existing;
  }

  /**
   * 释放 Worktree 写租约。若 force=false 且绑定 Run 仍活跃，返回 409 worktree_busy。
   */
  releaseWorktree(owner: string, worktreeRef: string, options: { force?: boolean; run_ref?: string } = {}): WorktreeLease {
    const lease = this.getLease(owner, worktreeRef);
    if (
      !options.force &&
      lease.active_writer_run_ref &&
      (!options.run_ref || lease.active_writer_run_ref === options.run_ref) &&
      this.isRunActive(lease.active_writer_run_ref)
    ) {
      throw new ControlPlaneApiError(
        409,
        'worktree_busy',
        `Worktree ${lease.worktree_path_label} still has an active writer run (${lease.active_writer_run_ref}). Stop or settle the run first.`,
        true,
        'wait_or_stop_run',
      );
    }
    const releasedRun = lease.active_writer_run_ref;
    lease.active_writer_run_ref = undefined;
    if (options.run_ref) {
      lease.readonly_run_refs = lease.readonly_run_refs.filter((r) => r !== options.run_ref);
    }
    if (lease.local_dir) this.refreshGitStatus(lease);
    lease.lease_status = lease.dirty_file_count > 0 ? 'dirty_held' : 'released';
    lease.revision += 1;
    lease.updated_at = now();
    this.emitEvent(
      'worktree.released',
      lease.worktree_ref,
      {
        worktree_ref: lease.worktree_ref,
        owner_ref: owner,
        ...(releasedRun ? { run_ref: releasedRun } : {}),
      },
      { lease_status: lease.lease_status, dirty_file_count: lease.dirty_file_count },
      lease.revision,
    );
    return lease;
  }

  /**
   * 创建 T3 Code 式无污染 Hidden Git Ref Checkpoint（`refs/pa/checkpoints/<run_ref>/<seq>`）。
   * - 若绑定了真实本地 Git worktree，则使用临时 GIT_INDEX_FILE 写入 git 对象库，绝不向当前分支增加 commit；
   * - 若为纯内存/模拟工作区，则确定性计算 SHA 与归因 Diff。
   */
  createCheckpoint(
    owner: string,
    runRef: string,
    worktreeRef: string,
    input: {
      label?: string;
      changed_files?: string[];
      insertions?: number;
      deletions?: number;
      artifact_ref?: string;
    } = {},
  ): CheckpointItem {
    const lease = this.getLease(owner, worktreeRef);
    if (lease.lease_status !== 'active' || lease.active_writer_run_ref !== runRef) {
      throw new ControlPlaneApiError(409, 'worktree_lease_required', 'Git capture requires the active writer lease for this run.');
    }
    const existingForRun = [...this.checkpoints.values()].filter((c) => c.run_ref === runRef);
    const seq = existingForRun.length + 1;
    const git_ref = `refs/pa/checkpoints/${runRef}/${seq}`;
    const label = (input.label ?? `Turn #${seq} checkpoint`).trim().slice(0, 140);

    let tree_sha = computeSha(`tree:${worktreeRef}:${runRef}:${seq}:${label}`);
    let commit_sha = computeSha(`commit:${worktreeRef}:${runRef}:${seq}:${label}`);
    let base_commit_sha = computeSha(`base:${worktreeRef}:${lease.base_branch}`);
    let diff_summary: TurnDiffSummary = {
      changed_files: input.changed_files ?? ['src/core.ts'],
      insertions: input.insertions ?? 12,
      deletions: input.deletions ?? 2,
      summary_text: `${(input.changed_files ?? ['src/core.ts']).length} file(s) changed (+${input.insertions ?? 12} -${input.deletions ?? 2})`,
    };

    if (lease.local_dir && existsSync(lease.local_dir)) {
      const headRes = runGit(lease.local_dir, ['rev-parse', 'HEAD']);
      if (headRes.ok && headRes.stdout) base_commit_sha = headRes.stdout;

      const tmpIndex = join(tmpdir(), `pa-idx-${crypto.randomUUID()}`);
      try {
        runGit(lease.local_dir, ['read-tree', 'HEAD'], { GIT_INDEX_FILE: tmpIndex });
        runGit(lease.local_dir, ['add', '-A'], { GIT_INDEX_FILE: tmpIndex });
        const treeRes = runGit(lease.local_dir, ['write-tree'], { GIT_INDEX_FILE: tmpIndex });
        if (treeRes.ok && treeRes.stdout) {
          tree_sha = treeRes.stdout;
          const commitRes = runGit(lease.local_dir, ['commit-tree', tree_sha, '-p', base_commit_sha, '-m', `pa-checkpoint:${runRef}:${seq}`]);
          if (commitRes.ok && commitRes.stdout) {
            commit_sha = commitRes.stdout;
            // The hidden ref is committed through the checkpoint_capture
            // outbox effect below. Generating the immutable Git object is safe;
            // publishing its ref is the mediated side effect.
          }
          const nameOnly = runGit(lease.local_dir, ['diff', '--name-only', base_commit_sha, tree_sha]);
          const changed_files = nameOnly.ok && nameOnly.stdout ? nameOnly.stdout.split(/\r?\n/).filter(Boolean) : [];
          const numstat = runGit(lease.local_dir, ['diff', '--numstat', base_commit_sha, tree_sha]);
          let insertions = 0;
          let deletions = 0;
          if (numstat.ok && numstat.stdout) {
            for (const line of numstat.stdout.split(/\r?\n/)) {
              const [ins, del] = line.split(/\s+/);
              if (Number.isFinite(Number(ins))) insertions += Number(ins);
              if (Number.isFinite(Number(del))) deletions += Number(del);
            }
          }
          diff_summary = {
            changed_files,
            insertions,
            deletions,
            summary_text: `${changed_files.length} file(s) changed (+${insertions} -${deletions})`,
          };
        }
      } finally {
        rmSync(tmpIndex, { force: true });
      }
      this.refreshGitStatus(lease);
    }

    const checkpoint: CheckpointItem = {
      schema: 'assistant.checkpoint.v1',
      checkpoint_ref: id('chk'),
      owner_ref: owner,
      worktree_ref: lease.worktree_ref,
      run_ref: runRef,
      seq,
      git_ref,
      tree_sha,
      commit_sha,
      base_commit_sha,
      label,
      diff_summary,
      ...(input.artifact_ref ? { artifact_ref: input.artifact_ref } : {}),
      created_at: now(),
    };
    this.checkpoints.set(checkpoint.checkpoint_ref, checkpoint);
    lease.latest_checkpoint_ref = checkpoint.checkpoint_ref;
    lease.revision += 1;
    lease.updated_at = checkpoint.created_at;

    const capture = this.recordEffect(owner, 'checkpoint_capture', {
      checkpoint_ref: checkpoint.checkpoint_ref,
      worktree_ref: checkpoint.worktree_ref,
      run_ref: checkpoint.run_ref,
      git_ref: checkpoint.git_ref,
      commit_sha: checkpoint.commit_sha,
    }, runRef);
    if (capture && this.effectSink) {
      this.effectSink.executeEffectSync(capture, () => {
        this.publishCheckpointRef(checkpoint);
        return { status: 'completed' as const, value: checkpoint, summary: `Captured ${checkpoint.git_ref}.` };
      });
    } else {
      // Preserve the standalone WorktreeManager API for callers that do not
      // provide an outbox; the control plane always takes the mediated branch.
      this.publishCheckpointRef(checkpoint);
    }

    this.emitEvent(
      'checkpoint.created',
      checkpoint.checkpoint_ref,
      {
        checkpoint_ref: checkpoint.checkpoint_ref,
        worktree_ref: lease.worktree_ref,
        run_ref: runRef,
        owner_ref: owner,
      },
      {
        seq,
        git_ref,
        commit_sha,
        changed_files: diff_summary.changed_files,
        summary_text: diff_summary.summary_text,
      },
      lease.revision,
    );
    return checkpoint;
  }

  /**
   * Reconcile one retired checkpoint_capture effect. This is explicit (never
   * invoked by startup or the worker) and publishing the same hidden ref is
   * idempotent by its `(run_ref, seq)` Git ref key.
   */
  reconcileCheckpointCapture(effectId: string): CheckpointItem {
    assertExtensionEnabled('dev_host_worktree');
    const effect = this.effectSink?.effects.get(effectId);
    if (!effect || effect.effect_kind !== 'checkpoint_capture') {
      throw new ControlPlaneApiError(404, 'not_found', 'Checkpoint capture effect not found.');
    }
    const checkpointRef = String(effect.payload.checkpoint_ref ?? '');
    const checkpoint = this.checkpoints.get(checkpointRef);
    if (!checkpoint) throw new ControlPlaneApiError(404, 'not_found', 'Checkpoint not found for capture effect.');
    const sink = this.effectSink;
    if (!sink) throw new ControlPlaneApiError(503, 'outbox_unavailable', 'Outbox is unavailable for checkpoint reconciliation.');
    sink.reconcileEffectSync(effect, () => {
      this.publishCheckpointRef(checkpoint);
      return { status: 'completed' as const, value: checkpoint, summary: `Reconciled ${checkpoint.git_ref}.` };
    });
    return checkpoint;
  }

  private publishCheckpointRef(checkpoint: CheckpointItem): void {
    const lease = this.leases.get(checkpoint.worktree_ref);
    if (!lease?.local_dir || !existsSync(lease.local_dir)) return;
    const current = runGit(lease.local_dir, ['rev-parse', '-q', '--verify', checkpoint.git_ref]);
    if (current.ok && current.stdout === checkpoint.commit_sha) return;
    const refRes = runGit(lease.local_dir, ['update-ref', checkpoint.git_ref, checkpoint.commit_sha]);
    if (!refRes.ok) {
      throw new Error(`Failed to write checkpoint ref ${checkpoint.git_ref}: ${refRes.stderr || 'git update-ref exited non-zero.'}`);
    }
  }

  listCheckpointsForRun(owner: string, runRef: string): CheckpointItem[] {
    if (!resolveExtensionFlagsFromEnv().dev_host_worktree) return [];
    return [...this.checkpoints.values()]
      .filter((c) => c.owner_ref === owner && c.run_ref === runRef)
      .sort((a, b) => a.seq - b.seq);
  }

  recentCheckpoints(owner: string, limit = 20): CheckpointItem[] {
    if (!resolveExtensionFlagsFromEnv().dev_host_worktree) return [];
    return [...this.checkpoints.values()]
      .filter((c) => c.owner_ref === owner)
      .sort((a, b) => b.created_at.localeCompare(a.created_at))
      .slice(0, limit);
  }

  /**
   * 恢复 Worktree 到指定 Checkpoint（要求当前无活跃写 Run）。
   */
  restoreCheckpoint(owner: string, checkpointRef: string): { checkpoint: CheckpointItem; worktree: Omit<WorktreeLease, 'local_dir'> } {
    assertExtensionEnabled('dev_host_worktree');
    const chk = this.checkpoints.get(checkpointRef);
    if (!chk || chk.owner_ref !== owner) {
      throw new ControlPlaneApiError(404, 'not_found', 'Checkpoint not found.');
    }
    const lease = this.getLease(owner, chk.worktree_ref);
    if (lease.active_writer_run_ref && this.isRunActive(lease.active_writer_run_ref)) {
      throw new ControlPlaneApiError(
        409,
        'worktree_busy',
        `Cannot restore checkpoint while writer run ${lease.active_writer_run_ref} is active.`,
        true,
        'wait_or_stop_run',
      );
    }
    if (lease.local_dir && existsSync(lease.local_dir)) {
      runGit(lease.local_dir, ['read-tree', '--reset', '-u', chk.tree_sha]);
      runGit(lease.local_dir, ['clean', '-fd']);
      this.refreshGitStatus(lease);
    }
    lease.latest_checkpoint_ref = chk.checkpoint_ref;
    lease.revision += 1;
    lease.updated_at = now();
    this.emitEvent(
      'checkpoint.restored',
      chk.checkpoint_ref,
      {
        checkpoint_ref: chk.checkpoint_ref,
        worktree_ref: lease.worktree_ref,
        run_ref: chk.run_ref,
        owner_ref: owner,
      },
      { git_ref: chk.git_ref, tree_sha: chk.tree_sha },
      lease.revision,
    );
    return { checkpoint: chk, worktree: this.projectLease(lease) };
  }

  /**
   * 三步安全清理判定（Staleness & Cleanup Gate）：
   * 1. 检查无活跃写 Run；
   * 2. 检查无未提交脏文件（除非 force_discard_dirty=true）；
   * 3. 检查 ahead_count === 0（未合并分支绝不删除）。
   */
  cleanupWorktree(
    owner: string,
    worktreeRef: string,
    options: { force_discard_dirty?: boolean } = {},
  ): Omit<WorktreeLease, 'local_dir'> {
    const lease = this.getLease(owner, worktreeRef);
    if (lease.active_writer_run_ref && this.isRunActive(lease.active_writer_run_ref)) {
      throw new ControlPlaneApiError(
        409,
        'worktree_busy',
        `Worktree ${lease.worktree_path_label} has an active writer run (${lease.active_writer_run_ref}).`,
        true,
        'wait_or_stop_run',
      );
    }
    if (lease.local_dir && existsSync(lease.local_dir)) {
      this.refreshGitStatus(lease);
    }
    if (lease.dirty_file_count > 0 && !options.force_discard_dirty) {
      throw new ControlPlaneApiError(
        409,
        'worktree_dirty',
        `Worktree ${lease.worktree_path_label} has ${lease.dirty_file_count} uncommitted file(s); commit or pass force_discard_dirty to discard.`,
        false,
        'commit_or_discard_dirty',
      );
    }
    if (lease.ahead_count > 0) {
      throw new ControlPlaneApiError(
        409,
        'worktree_unmerged',
        `Branch ${lease.branch} is ahead of ${lease.base_branch} by ${lease.ahead_count} commit(s); refusing to delete unmerged work.`,
        false,
        'merge_branch_before_cleanup',
      );
    }
    const repoRoot = this.workspaceRoots.get(lease.workspace_ref);
    if (repoRoot && lease.local_dir && existsSync(lease.local_dir)) {
      runGit(repoRoot, ['worktree', 'remove', '--force', lease.local_dir]);
      runGit(repoRoot, ['branch', '-d', lease.branch]);
    }
    lease.lease_status = 'pruned';
    lease.dirty_file_count = 0;
    lease.revision += 1;
    lease.updated_at = now();
    this.emitEvent(
      'worktree.pruned',
      lease.worktree_ref,
      { worktree_ref: lease.worktree_ref, owner_ref: owner },
      { branch: lease.branch, workspace_ref: lease.workspace_ref },
      lease.revision,
    );
    return this.projectLease(lease);
  }

  refreshGitStatus(lease: WorktreeLease) {
    if (!lease.local_dir || !resolveExtensionFlagsFromEnv().dev_host_worktree || !existsSync(lease.local_dir)) return;
    const statusRes = runGit(lease.local_dir, ['status', '--porcelain']);
    if (statusRes.ok) {
      lease.dirty_file_count = statusRes.stdout ? statusRes.stdout.split(/\r?\n/).filter(Boolean).length : 0;
    }
    const revList = runGit(lease.local_dir, ['rev-list', '--left-right', '--count', `${lease.base_branch}...HEAD`]);
    if (revList.ok && revList.stdout) {
      const [behind, ahead] = revList.stdout.split(/\s+/).map((n) => Number(n));
      if (Number.isFinite(ahead)) lease.ahead_count = ahead;
      if (Number.isFinite(behind)) lease.behind_count = behind;
    }
  }
}

/** 测试辅助：创建一个带 `develop` 基线分支的临时真实 Git 仓库 */
export function createDisposableGitRepo(): { repoRoot: string; cleanup: () => void } {
  const repoRoot = join(tmpdir(), `pa-git-test-${crypto.randomUUID()}`);
  mkdirSync(repoRoot, { recursive: true });
  runGit(repoRoot, ['init', '-b', 'develop']);
  runGit(repoRoot, ['config', 'user.email', 'test@yeisme.local']);
  runGit(repoRoot, ['config', 'user.name', 'PA Test']);
  writeFileSync(join(repoRoot, 'README.md'), '# Test Repo\n');
  runGit(repoRoot, ['add', 'README.md']);
  runGit(repoRoot, ['commit', '-m', 'Initial commit on develop']);
  return {
    repoRoot,
    cleanup: () => {
      rmSync(repoRoot, { recursive: true, force: true });
    },
  };
}
