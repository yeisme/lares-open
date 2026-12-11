import {
  type CheckpointItemView,
  type InboxTriageItem,
  type ProductRunItem,
  type TriageState,
  type TriageTargetKind,
  type UiSnapshot,
  type WorktreeLeaseItem,
  normalizeCheckpoint,
  normalizeWorktree,
} from '@pa/contracts'

/**
 * Mock 的 worktree / checkpoint / triage 账本（assistant.worktree_lease.v1 / checkpoint.v1 / triage_item.v1）。
 * 只在 decorate 里把这些事实挂到快照上；Run 是否「已完成」仍以 Run 自己的状态为准，这里不推导 Goal。
 */

const T = (m: string) => `2026-11-08T${m}:00Z`

const RUN_LINKS: Record<string, { worktree_ref?: string; herdr_terminal_id: string; turn_seq: number }> = {
  run_team_lead_04: { worktree_ref: 'wt_seed_research_01', herdr_terminal_id: 'term_pa_lead_01', turn_seq: 2 },
  run_sub_research_05: { worktree_ref: 'wt_seed_research_01', herdr_terminal_id: 'term_pa_research_02', turn_seq: 3 },
  run_sub_research_06: { herdr_terminal_id: 'term_pa_research_03', turn_seq: 2 },
  run_steward_07: { worktree_ref: 'wt_ops_steward_02', herdr_terminal_id: 'term_pa_steward_04', turn_seq: 4 },
}

const DONE_RUN: ProductRunItem = {
  ref: 'run_steward_done_08',
  owner_ref: 'yeisme',
  goal_ref: 'goal_weekly_ops_01',
  role: 'researcher',
  status: 'completed',
  trigger: 'subagent',
  session_authority: 'personal_assistant_api_session',
  idempotency_key: 'yeisme:team_daily_steward:done_08',
  summary: '上周纪要整理完毕，已存成果（本次结束 ≠ 目标完成）。',
  revision: 3,
  team_ref: 'team_daily_steward',
  depth: 0,
  spawned_by: 'team_dispatch',
  turn_seq: 3,
  created_at: T('01:30'),
  updated_at: T('02:02'),
}

function seedWorktrees(opsHeavy: boolean): WorktreeLeaseItem[] {
  const list = [
    normalizeWorktree({
      worktree_ref: 'wt_seed_research_01',
      workspace_ref: 'ws_personal_assistant',
      repo_name: 'personal-assistant',
      branch: 'feature/pinax-review-sync',
      base_branch: 'develop',
      worktree_path_label: '~/.herdr/worktrees/personal-assistant/feature/pinax-review-sync',
      lease_status: 'active',
      active_writer_run_ref: 'run_team_lead_04',
      readonly_run_refs: ['run_sub_research_05'],
      team_ref: 'team_research_cell',
      ahead_count: 2,
      behind_count: 0,
      dirty_file_count: 1,
      latest_checkpoint_ref: 'chk_seed_02',
      revision: 3,
      updated_at: T('02:08'),
    }),
  ]
  if (opsHeavy) {
    list.push(
      normalizeWorktree({
        worktree_ref: 'wt_ops_steward_02',
        workspace_ref: 'ws_personal_assistant',
        repo_name: 'personal-assistant',
        branch: 'chore/weekly-notes',
        base_branch: 'develop',
        worktree_path_label: '~/.herdr/worktrees/personal-assistant/chore/weekly-notes',
        lease_status: 'dirty_held',
        active_writer_run_ref: 'run_steward_07',
        readonly_run_refs: [],
        team_ref: 'team_daily_steward',
        ahead_count: 1,
        behind_count: 3,
        dirty_file_count: 3,
        latest_checkpoint_ref: 'chk_ops_02',
        revision: 4,
        updated_at: T('02:07'),
      }),
    )
  }
  return list
}

function seedCheckpoints(opsHeavy: boolean): CheckpointItemView[] {
  const mk = (ref: string, run: string, wt: string, seq: number, label: string, files: string[], ins: number, del: number, at: string) =>
    normalizeCheckpoint({
      checkpoint_ref: ref,
      run_ref: run,
      worktree_ref: wt,
      seq,
      git_ref: `refs/pa/checkpoints/${run}/${seq}`,
      label,
      diff_summary: { changed_files: files, insertions: ins, deletions: del, summary_text: `${files.length} file(s) changed (+${ins} -${del})` },
      created_at: at,
    })
  const list = [
    mk('chk_seed_01', 'run_team_lead_04', 'wt_seed_research_01', 1, 'Turn #1 checkpoint: 评审纪要结构初稿', ['docs/review-brief.md', 'src/core.ts'], 38, 4, T('02:06')),
    mk('chk_seed_02', 'run_team_lead_04', 'wt_seed_research_01', 2, 'Turn #2 checkpoint: 补全引用列表', ['docs/review-brief.md', 'docs/references.md', 'src/notes.ts'], 61, 12, T('02:08')),
  ]
  if (opsHeavy) {
    list.push(
      mk('chk_ops_01', 'run_steward_07', 'wt_ops_steward_02', 1, 'Turn #1 checkpoint: 本周纪要骨架', ['notes/week-45.md'], 24, 0, T('02:05')),
      mk('chk_ops_02', 'run_steward_07', 'wt_ops_steward_02', 2, 'Turn #2 checkpoint: 待办到期时间核对', ['notes/week-45.md', 'notes/todo-due.md', 'notes/index.md', 'scripts/due.ts'], 47, 19, T('02:07')),
    )
  }
  return list
}

export class MockSessionsLedger {
  private triage = new Map<string, TriageState>()
  private worktrees: WorktreeLeaseItem[]
  private checkpoints: CheckpointItemView[]
  private addDoneRun: boolean

  constructor(
    readonly enabled: boolean,
    opsHeavy: boolean,
  ) {
    this.worktrees = enabled ? seedWorktrees(opsHeavy) : []
    this.checkpoints = enabled ? seedCheckpoints(opsHeavy) : []
    this.addDoneRun = enabled && opsHeavy
  }

  has(snapshot: UiSnapshot, kind: TriageTargetKind, ref: string): boolean {
    switch (kind) {
      case 'run':
        return snapshot.runs.some((r) => r.ref === ref)
      case 'bot':
        return snapshot.bots.some((b) => b.bot_ref === ref)
      case 'pane':
        return snapshot.herdr_panes.some((p) => p.pane_ref === ref)
      case 'team':
        return snapshot.agent_teams.some((t) => t.team_ref === ref)
    }
  }

  private turnOf(snapshot: UiSnapshot, kind: TriageTargetKind, ref: string): number {
    if (kind === 'run') return snapshot.runs.find((r) => r.ref === ref)?.turn_seq ?? 1
    if (kind === 'pane') return snapshot.herdr_panes.find((p) => p.pane_ref === ref)?.state_seq ?? 1
    return 1
  }

  settle(snapshot: UiSnapshot, kind: TriageTargetKind, ref: string, settled: boolean): TriageState {
    const key = `${kind}:${ref}`
    const turn = this.turnOf(snapshot, kind, ref)
    const next: TriageState = { ...(this.triage.get(key) ?? { needs_you: false, turn_seq: turn }), turn_seq: turn }
    if (settled) {
      next.settled_at = new Date().toISOString()
      next.needs_you = false
    } else delete next.settled_at
    this.triage.set(key, next)
    return { ...next }
  }

  snooze(snapshot: UiSnapshot, kind: TriageTargetKind, ref: string, until?: string): TriageState {
    const key = `${kind}:${ref}`
    const next: TriageState = { ...(this.triage.get(key) ?? { needs_you: false, turn_seq: this.turnOf(snapshot, kind, ref) }) }
    if (until) next.snoozed_until = until
    else delete next.snoozed_until
    this.triage.set(key, next)
    return { ...next }
  }

  listWorktrees(): WorktreeLeaseItem[] {
    return this.worktrees.map((w) => ({ ...w }))
  }

  addWorktree(w: WorktreeLeaseItem) {
    this.worktrees = [...this.worktrees.filter((x) => x.worktree_ref !== w.worktree_ref), w]
  }

  checkpointsFor(runRef: string): CheckpointItemView[] {
    return this.checkpoints.filter((c) => c.run_ref === runRef).sort((a, b) => a.seq - b.seq)
  }

  findCheckpoint(ref: string): CheckpointItemView | undefined {
    return this.checkpoints.find((c) => c.checkpoint_ref === ref)
  }

  addCheckpoint(c: CheckpointItemView) {
    this.checkpoints = [...this.checkpoints, c]
    this.worktrees = this.worktrees.map((w) => (w.worktree_ref === c.worktree_ref ? { ...w, latest_checkpoint_ref: c.checkpoint_ref, revision: w.revision + 1 } : w))
  }

  /** 恢复到某个检查点：工作树回到干净状态，最新检查点指向它 */
  restore(ref: string): WorktreeLeaseItem | undefined {
    const c = this.findCheckpoint(ref)
    if (!c) return undefined
    this.worktrees = this.worktrees.map((w) =>
      w.worktree_ref === c.worktree_ref ? { ...w, dirty_file_count: 0, latest_checkpoint_ref: ref, lease_status: w.lease_status === 'dirty_held' ? 'active' : w.lease_status, revision: w.revision + 1 } : w,
    )
    return this.worktrees.find((w) => w.worktree_ref === c.worktree_ref)
  }

  decorate(snapshot: UiSnapshot): UiSnapshot {
    if (!this.enabled) return snapshot
    let runs = snapshot.runs.map((r) => {
      const link = RUN_LINKS[r.ref]
      return link ? { ...r, ...link, turn_seq: r.turn_seq ?? link.turn_seq } : r
    })
    if (this.addDoneRun && !runs.some((r) => r.ref === DONE_RUN.ref)) runs = [...runs, DONE_RUN]
    const runRefs = new Set(runs.map((r) => r.ref))
    const worktrees = this.worktrees.filter((w) => !w.active_writer_run_ref || runRefs.has(w.active_writer_run_ref))
    const wtRefs = new Set(worktrees.map((w) => w.worktree_ref))
    const checkpoints = this.checkpoints.filter((c) => runRefs.has(c.run_ref) && wtRefs.has(c.worktree_ref))
    const withRuns = { ...snapshot, runs }
    return { ...withRuns, worktrees, checkpoints_recent: [...checkpoints].reverse().slice(0, 20), inbox_triage: this.buildTriage(withRuns) }
  }

  private buildTriage(snap: UiSnapshot): InboxTriageItem[] {
    const now = Date.now()
    const out: InboxTriageItem[] = []
    const push = (
      kind: TriageTargetKind,
      ref: string,
      title: string,
      subtitle: string,
      reason: InboxTriageItem['reason'] | undefined,
      turn: number,
      updated: string,
      extra: Partial<InboxTriageItem> = {},
    ) => {
      const st = this.triage.get(`${kind}:${ref}`)
      const settled = st?.settled_at && (st.turn_seq ?? 0) >= turn ? st.settled_at : undefined
      const snoozed = st?.snoozed_until && Date.parse(st.snoozed_until) > now ? st.snoozed_until : undefined
      if (!reason && !settled && !snoozed) return
      out.push({ target_kind: kind, target_ref: ref, title, subtitle, needs_you: Boolean(reason) && !settled && !snoozed, reason, turn_seq: turn, settled_at: settled, snoozed_until: snoozed, updated_at: updated, ...extra })
    }
    for (const r of snap.runs) {
      const reason =
        r.status === 'waiting_approval' ? 'approval_pending' : r.status === 'reconcile_required' || r.status === 'unknown' ? 'reconcile_required' : r.status === 'completed' ? 'unseen_done' : undefined
      push('run', r.ref, `${r.role} · ${r.ref}`, r.summary ?? r.status, reason, r.turn_seq ?? 1, r.updated_at, {
        herdr_terminal_id: r.herdr_terminal_id,
        worktree_ref: r.worktree_ref,
      })
    }
    for (const p of snap.herdr_panes) {
      push('pane', p.pane_ref, `Herdr · ${p.agent_ref}`, `${p.workspace_ref} (${p.state})`, p.state === 'blocked' ? 'herdr_blocked' : undefined, p.state_seq, p.last_seen_at)
    }
    for (const t of snap.agent_teams) {
      const blocked = snap.runs.some((r) => r.team_ref === t.team_ref && (r.status === 'failed' || r.status === 'unknown' || r.status === 'reconcile_required'))
      push('team', t.team_ref, t.display_name, t.purpose, blocked ? 'team_attention' : undefined, 1, t.updated_at)
    }
    for (const b of snap.bots) {
      push('bot', b.bot_ref, b.display_name, b.role_summary, b.delivery_state === 'unknown' ? 'review_needed' : undefined, 1, b.updated_at)
    }
    return out.sort((a, b) => Number(b.needs_you) - Number(a.needs_you) || b.updated_at.localeCompare(a.updated_at))
  }
}
