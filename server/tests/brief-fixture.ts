import { createSeededControlPlane, type ControlPlane } from '../src/core.js';
import { createDisposableGitRepo } from '../src/runtime/worktree.js';

export const GOAL = 'goal_weekly_ops_01';
export const OWNER = 'yeisme';

export function briefMarkdown(over: { title?: string; commands?: string[]; front?: string; drop?: string[]; extra?: string } = {}) {
  const commands = over.commands ?? ['bun -e "process.exit(0)"'];
  const sections: Record<string, string> = {
    '目标': '给 Sonora 合同加 retry，失败时最多重试 3 次。',
    '文件清单': '- `src/sonora/**`\n- `tests/sonora*.test.ts`',
    '参照模式': '- src/http/retry.ts:12 `withRetry`',
    '验收命令': commands.map((c) => `- \`${c}\``).join('\n'),
    '禁止清单': '- 不改 public API\n- 不加依赖\n- 不 push',
    '交付格式': '分支 + Checkpoint + 一段 ≤ 10 行的总结',
  };
  const body = Object.entries(sections).filter(([k]) => !over.drop?.includes(k)).map(([k, v]) => `## ${k}\n${v}`).join('\n\n');
  return `---\nschema: assistant.brief.v1\ntitle: ${over.title ?? '给 Sonora 合同加 retry'}\nbot_ref: bot_research_lead\nrepo: testrepo\nbase: develop\nlease_mode: isolated_worktree\nbudget_minor: 300\napproval_tier: 1\n${over.front ?? ''}---\n${body}\n${over.extra ?? ''}`;
}

/** Seeded control plane + a real disposable git repo registered as `ws_testrepo`. */
export function briefControlPlane() {
  const cp: ControlPlane = createSeededControlPlane(undefined, OWNER);
  const repo = createDisposableGitRepo();
  cp.worktrees.registerWorkspaceRoot('ws_testrepo', repo.repoRoot);
  return { cp, repo, dispose: () => { cp.dispose(); repo.cleanup(); } };
}

export function finishRun(cp: ControlPlane, runRef: string, status: 'completed' | 'failed' | 'cancelled' | 'unknown') {
  const run = cp.store.runs.get(runRef)!;
  run.status = status;
  run.revision += 1;
  cp.store.emit('run.updated', run.ref, { run_ref: run.ref, owner_ref: run.owner_ref }, { status }, run.revision);
}

export async function approveDispatch(cp: ControlPlane, briefRef: string) {
  const b = cp.briefs.get(OWNER, briefRef);
  cp.decideApproval(OWNER, b.dispatch!.approval_ref, 'approved', undefined, { expected_digest: b.dispatch!.payload_digest });
  await cp.briefs.settle();
  return cp.briefs.get(OWNER, briefRef);
}

/** Submit + approve → running brief with its lease worktree on disk. */
export async function runningBrief(cp: ControlPlane, md = briefMarkdown()) {
  const submitted = cp.submitBrief(OWNER, { markdown: md, goal_ref: GOAL });
  const b = await approveDispatch(cp, submitted.brief_ref);
  const lease = cp.store.worktrees.get(b.worktree_ref!)!;
  return { brief: b, lease, dir: lease.local_dir! };
}
