import { ControlPlaneApiError } from '../errors.js';
import type { WorktreeLease } from '../runtime/worktree.js';
import type { BriefService } from './service.js';
import { MAX_BYPASS_TTL_S, type Brief } from './types.js';

/**
 * Merge (design §3.5): busy → dirty gates before asking, a Tier 2 Approval guarded by payload_digest +
 * intent_revision, `git merge --no-ff` into base, then the lease cleanup whose `worktree_unmerged` gate
 * proves the branch landed. Bypass is a separate Tier 2 grant for one brief that only waives Tier ≤ 1
 * tool approvals while it is unexpired; merge and external writes are never bypassed.
 */
function git(cwd: string, args: string[]) {
  const res = Bun.spawnSync(['git', ...args], { cwd, stdout: 'pipe', stderr: 'pipe', env: { PATH: process.env.PATH ?? '', HOME: process.env.HOME ?? '', GIT_TERMINAL_PROMPT: '0' } });
  return { ok: res.exitCode === 0, stdout: new TextDecoder().decode(res.stdout).trim(), stderr: new TextDecoder().decode(res.stderr).trim() };
}

const ACTIVE_RUN = new Set(['accepted', 'running', 'waiting_approval']);

function gates(svc: BriefService, owner: string, brief: Brief): WorktreeLease {
  if (brief.front.lease_mode !== 'isolated_worktree' || !brief.worktree_ref) {
    throw new ControlPlaneApiError(409, 'brief_not_mergeable', 'Only an isolated_worktree brief can be merged.');
  }
  const lease = svc.host.worktrees.getLease(owner, brief.worktree_ref);
  const writer = lease.active_writer_run_ref ? svc.host.getRun(lease.active_writer_run_ref) : undefined;
  if (writer && ACTIVE_RUN.has(writer.status)) {
    throw new ControlPlaneApiError(409, 'worktree_busy', `Worktree still has an active writer run (${writer.ref}).`, true, 'wait_or_stop_run');
  }
  svc.host.worktrees.refreshGitStatus(lease);
  if (lease.dirty_file_count > 0) {
    throw new ControlPlaneApiError(409, 'worktree_dirty', `Worktree has ${lease.dirty_file_count} uncommitted file(s); commit them on ${lease.branch} first.`, false, 'commit_or_discard_dirty');
  }
  if (!lease.local_dir) throw new ControlPlaneApiError(409, 'worktree_unavailable', 'Lease worktree is not available on this host.');
  return lease;
}

function heads(svc: BriefService, brief: Brief, lease: WorktreeLease) {
  const root = svc.host.repoRoot(brief.workspace_ref);
  if (!root) throw new ControlPlaneApiError(409, 'worktree_unavailable', 'Repository root is not registered for this workspace.');
  const head = git(root, ['rev-parse', `refs/heads/${lease.branch}`]);
  const base = git(root, ['rev-parse', `refs/heads/${lease.base_branch}`]);
  if (!head.ok || !base.ok) throw new ControlPlaneApiError(409, 'worktree_unavailable', 'Branch or base could not be resolved.');
  const ahead = git(root, ['rev-list', '--count', `${base.stdout}..${head.stdout}`]);
  if (!ahead.ok || Number(ahead.stdout) === 0) throw new ControlPlaneApiError(409, 'brief_nothing_to_merge', `${lease.branch} has no commits ahead of ${lease.base_branch}.`);
  return { root, head: head.stdout, base: base.stdout };
}

export function requestMerge(svc: BriefService, owner: string, ref: string) {
  const brief = svc.get(owner, ref);
  if (brief.merge?.state === 'pending') return brief;
  if (brief.state !== 'accepted') throw new ControlPlaneApiError(409, 'brief_not_accepted', `Brief is ${brief.state}; merge needs accepted (all acceptance checks green).`);
  const lease = gates(svc, owner, brief);
  const h = heads(svc, brief, lease);
  const receipt = brief.receipts.at(-1);
  const digest = svc.digestOf([brief.digest_sha256, lease.branch, h.head, lease.base_branch, h.base, receipt?.receipt_ref]);
  const revision = brief.revision + 1;
  const approvalRef = svc.host.openApproval(owner, {
    subject_ref: brief.brief_ref, kind: 'brief_merge', risk_tier: 2, digest, revision, ...(brief.run_ref ? { run_ref: brief.run_ref } : {}),
    onDecided: (decision) => onMergeDecided(svc, owner, ref, decision),
  });
  brief.merge = { approval_ref: approvalRef, payload_digest: digest, intent_revision: revision, state: 'pending' };
  brief.revision = revision;
  brief.updated_at = svc.host.now();
  svc.host.emit(owner, 'brief.merge_requested', brief, { approval_ref: approvalRef, payload_digest: digest, intent_revision: revision, branch: lease.branch });
  return brief;
}

function onMergeDecided(svc: BriefService, owner: string, ref: string, decision: 'approved' | 'denied') {
  const brief = svc.briefs.get(ref);
  if (!brief?.merge || brief.merge.state !== 'pending') return;
  brief.merge.state = decision;
  if (decision === 'denied') {
    svc.host.emit(owner, 'brief.merge_denied', brief, {});
    return;
  }
  try {
    const lease = gates(svc, owner, brief);
    const h = heads(svc, brief, lease);
    const receipt = brief.receipts.at(-1);
    if (svc.digestOf([brief.digest_sha256, lease.branch, h.head, lease.base_branch, h.base, receipt?.receipt_ref]) !== brief.merge.payload_digest) {
      throw new ControlPlaneApiError(409, 'approval_digest_mismatch', 'Branch or base moved after the merge was approved; request the merge again.');
    }
    const current = git(h.root, ['symbolic-ref', '--short', 'HEAD']);
    if (!current.ok || current.stdout !== lease.base_branch || git(h.root, ['status', '--porcelain']).stdout) {
      throw new ControlPlaneApiError(409, 'base_checkout_unavailable', `Repository root must have a clean ${lease.base_branch} checked out to merge.`);
    }
    const merged = git(h.root, ['merge', '--no-ff', '--no-edit', '-m', `Merge ${lease.branch}: ${brief.title}`, lease.branch]);
    if (!merged.ok) {
      git(h.root, ['merge', '--abort']);
      throw new ControlPlaneApiError(409, 'merge_conflict', `Merging ${lease.branch} into ${lease.base_branch} failed; resolve on the branch and request again.`);
    }
    brief.merge.merge_commit = git(h.root, ['rev-parse', 'HEAD']).stdout;
    svc.host.worktrees.refreshGitStatus(lease);
    // Lease cleanup re-runs busy → dirty → unmerged; unmerged passes only because the merge landed.
    svc.host.worktrees.cleanupWorktree(owner, lease.worktree_ref);
    delete brief.last_error;
    svc.finish(owner, brief, 'merged', 'merge_no_ff');
  } catch (err) {
    const e = err as ControlPlaneApiError;
    brief.last_error = { code: e.code ?? 'merge_failed', message: e.message ?? String(err) };
    svc.host.emit(owner, 'brief.merge_failed', brief, { code: brief.last_error.code });
  }
}

export function requestBypass(svc: BriefService, owner: string, ref: string, ttlS: unknown) {
  const brief = svc.get(owner, ref);
  const ttl = Number(ttlS);
  if (!Number.isInteger(ttl) || ttl < 60 || ttl > MAX_BYPASS_TTL_S) {
    throw new ControlPlaneApiError(400, 'bypass_ttl_invalid', `Bypass ttl_s must be 60–${MAX_BYPASS_TTL_S}.`);
  }
  if (['merged', 'rejected', 'failed', 'cancelled'].includes(brief.state)) throw new ControlPlaneApiError(409, 'brief_terminal', 'Brief is finished.');
  if (brief.bypass?.state === 'pending') return brief;
  const digest = svc.digestOf([brief.brief_ref, brief.digest_sha256, 'bypass', ttl]);
  const approvalRef = svc.host.openApproval(owner, {
    subject_ref: brief.brief_ref, kind: 'brief_bypass', risk_tier: 2, digest, revision: brief.revision, ...(brief.run_ref ? { run_ref: brief.run_ref } : {}),
    onDecided: (decision) => {
      const b = svc.briefs.get(ref);
      if (!b?.bypass || b.bypass.state !== 'pending') return;
      b.bypass.state = decision;
      if (decision === 'approved') b.bypass.expires_at = new Date(Date.parse(svc.host.now()) + ttl * 1000).toISOString();
      svc.host.emit(owner, decision === 'approved' ? 'brief.bypass_enabled' : 'brief.bypass_denied', b, { ttl_s: ttl, ...(b.bypass.expires_at ? { expires_at: b.bypass.expires_at } : {}) });
    },
  });
  brief.bypass = { approval_ref: approvalRef, payload_digest: digest, intent_revision: brief.revision, state: 'pending', ttl_s: ttl };
  return brief;
}

/**
 * Executor approval bridge asks: may this tool call skip the owner? Only Tier ≤ 1, only for the brief's own
 * Runs, only before expiry. Every waiver is audited as `approval.bypassed`.
 */
export function bypassFor(svc: BriefService, owner: string, runRef: string, tier: number, tool: string): boolean {
  const brief = [...svc.briefs.values()].find((b) => b.owner_ref === owner && b.run_refs.includes(runRef));
  const bp = brief?.bypass;
  if (!brief || !bp || bp.state !== 'approved' || !bp.expires_at) return false;
  if (Date.parse(svc.host.now()) >= Date.parse(bp.expires_at) || tier > 1) return false;
  svc.host.emit(owner, 'approval.bypassed', brief, { run_ref: runRef, tool: tool.slice(0, 120), risk_tier: tier, bypass_approval_ref: bp.approval_ref, expires_at: bp.expires_at });
  return true;
}
