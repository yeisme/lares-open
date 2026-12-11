import type { ArtifactService } from '../artifacts.js';
import { now } from '../shared/primitives.js';
import type { WorktreeManager } from '../runtime/worktree.js';
import type { InboxTriageItem } from '../triage.js';
import type { TodoService } from '../todos.js';
import { projectProposal } from '../agents-audit.js';
import type { BotProfile, AgentTeam, ProjectedBot } from '../subagents/types.js';
import type { HerdrAgentProjection } from '../runs/types.js';
import type { Store } from './store.js';
import type { RunProjection } from '../runs/projection.js';

export interface ControlSnapshotPorts {
  readonly artifacts: ArtifactService;
  readonly listInboxTriage: (owner: string) => InboxTriageItem[];
  readonly listTeams: (owner: string) => AgentTeam[];
  readonly projectPane: (pane: HerdrAgentProjection) => HerdrAgentProjection & { terminal_id?: string; run_ref?: string };
  readonly projectRun: RunProjection['projectRun'];
  readonly store: Store;
  readonly sweepExpiredProposals: (owner: string) => void;
  readonly sweepExpiredSnoozes: (owner: string) => void;
  readonly todos: TodoService;
  readonly worktrees: WorktreeManager;
}

interface ControlSnapshotHooks {
  readonly projectBot: (bot: BotProfile) => ProjectedBot;
  readonly socialBots: (owner: string) => BotProfile[];
  readonly socialTeams: (owner: string) => Array<Record<string, unknown>>;
}

export const SNAPSHOT_SECTION_KEYS = [
  'goals',
  'observations',
  'action_intents',
  'commitment_loops',
  'runs',
  'artifacts_recent',
  'todos',
  'bots',
  'herdr_panes',
  'agent_teams',
  'worktrees',
  'checkpoints_recent',
  'inbox_triage',
  'approvals',
  'proposals',
  'notifications',
  'transcripts',
  'devices',
  'wake_records',
] as const;

export type SnapshotSectionKey = (typeof SNAPSHOT_SECTION_KEYS)[number];

const SECTION_ALIASES: Record<string, SnapshotSectionKey> = {
  teams: 'agent_teams',
  panes: 'herdr_panes',
  artifacts: 'artifacts_recent',
  checkpoints: 'checkpoints_recent',
  intents: 'action_intents',
  commitments: 'commitment_loops',
};

const VALID_SECTION_SET = new Set<string>(SNAPSHOT_SECTION_KEYS);

export function normalizeSnapshotSections(raw: readonly string[]): SnapshotSectionKey[] {
  const out: SnapshotSectionKey[] = [];
  const seen = new Set<SnapshotSectionKey>();
  for (const token of raw) {
    const cleaned = token.trim().toLowerCase();
    if (!cleaned) continue;
    const mapped = SECTION_ALIASES[cleaned] ?? cleaned;
    if (VALID_SECTION_SET.has(mapped)) {
      const key = mapped as SnapshotSectionKey;
      if (!seen.has(key)) {
        seen.add(key);
        out.push(key);
      }
    }
  }
  return out;
}

export class ControlSnapshot {
  constructor(private readonly ports: ControlSnapshotPorts, private readonly hooks: ControlSnapshotHooks) {}

  private baseEnvelope(owner: string) {
    const locked = this.ports.store.deviceLocked.get(owner) ?? false;
    const grounding = this.ports.store.groundingOverview.get(owner) ?? {
      state: 'grounded' as const,
      active_source_count: 4,
      filtered_invalid_count: 1,
      note: 'ContextPack 已绑定有效 Pinax 笔记来源。',
    };
    return {
      schema: 'assistant.ui_snapshot.v1' as const,
      cursor: String(this.ports.store.events.length),
      generated_at: now(),
      device_locked: locked,
      grounding_overview: grounding,
    };
  }

  private computeSection(owner: string, locked: boolean, key: SnapshotSectionKey): unknown {
    switch (key) {
      case 'goals':
        return [...this.ports.store.goals.values()].filter((g) => g.owner_ref === owner);
      case 'observations':
        return [...this.ports.store.observations.values()].filter((o) => o.owner_ref === owner);
      case 'action_intents':
        return [...this.ports.store.actionIntents.values()].filter((a) => a.owner_ref === owner);
      case 'commitment_loops':
        return [...this.ports.store.commitments.values()].filter((c) => c.owner_ref === owner);
      case 'runs':
        return [...this.ports.store.runs.values()].filter((r) => r.owner_ref === owner).map((r) => this.ports.projectRun(r));
      case 'artifacts_recent':
        return this.ports.artifacts.recent(owner, locked);
      case 'todos':
        return this.ports.todos.forSnapshot(owner).map((t) => (locked && t.body ? { ...t, body: undefined, body_redacted: true } : t));
      case 'bots':
        return [...[...this.ports.store.bots.values()].filter((b) => b.owner_ref === owner), ...this.hooks.socialBots(owner)].map((b) =>
          this.hooks.projectBot(b),
        );
      case 'herdr_panes':
        return [...this.ports.store.herdrPanes.values()].filter((p) => p.owner_ref === owner).map((p) => this.ports.projectPane(p));
      case 'agent_teams':
        return [...this.ports.listTeams(owner), ...(this.hooks.socialTeams(owner) as unknown as AgentTeam[])];
      case 'worktrees':
        return this.ports.worktrees.listLeases(owner);
      case 'checkpoints_recent':
        return this.ports.worktrees.recentCheckpoints(owner, 20);
      case 'inbox_triage':
        this.ports.sweepExpiredSnoozes(owner);
        return this.ports.listInboxTriage(owner);
      case 'approvals':
        return [...this.ports.store.approvals.values()]
          .filter((a) => a.owner_ref === owner && a.status === 'pending')
          .map((a) => ({ ...a, approval_ref: a.ref }));
      case 'proposals': {
        this.ports.sweepExpiredProposals(owner);
        const allProposals = [...this.ports.store.proposals.values()]
          .filter((p) => p.owner_ref === owner)
          .sort((a, b) => b.updated_at.localeCompare(a.updated_at));
        const openProposals = allProposals.filter((p) => p.status === 'pending' || p.status === 'reconcile_required');
        const closedProposals = allProposals.filter((p) => p.status !== 'pending' && p.status !== 'reconcile_required').slice(0, 20);
        return [...openProposals, ...closedProposals].map(projectProposal);
      }
      case 'notifications':
        return [...this.ports.store.notifications.values()].filter((n) => n.owner_ref === owner);
      case 'transcripts':
        return [...this.ports.store.transcripts.values()].filter((t) => t.owner_ref === owner);
      case 'devices':
        return [...this.ports.store.devices.values()].filter((d) => d.owner_ref === owner);
      case 'wake_records':
        return [...this.ports.store.wakeRecords.values()].filter((w) => w.owner_ref === owner);
    }
  }

  /** Sliced projection computing ONLY requested sections; unloaded sections stay omitted (undefined). */
  snapshotSlice(owner: string, rawSections: readonly string[]): Record<string, unknown> {
    const sections = normalizeSnapshotSections(rawSections);
    const base = this.baseEnvelope(owner);
    const out: Record<string, unknown> = {
      ...base,
      loaded_sections: sections,
    };
    for (const key of sections) {
      out[key] = this.computeSection(owner, base.device_locked, key);
    }
    return out;
  }

  snapshot(owner: string) {
    this.ports.sweepExpiredSnoozes(owner);
    this.ports.sweepExpiredProposals(owner);
    const base = this.baseEnvelope(owner);
    const locked = base.device_locked;
    const allProposals = [...this.ports.store.proposals.values()]
      .filter((p) => p.owner_ref === owner)
      .sort((a, b) => b.updated_at.localeCompare(a.updated_at));
    const openProposals = allProposals.filter((p) => p.status === 'pending' || p.status === 'reconcile_required');
    const closedProposals = allProposals.filter((p) => p.status !== 'pending' && p.status !== 'reconcile_required').slice(0, 20);
    return {
      ...base,
      goals: [...this.ports.store.goals.values()].filter((g) => g.owner_ref === owner),
      observations: [...this.ports.store.observations.values()].filter((o) => o.owner_ref === owner),
      action_intents: [...this.ports.store.actionIntents.values()].filter((a) => a.owner_ref === owner),
      commitment_loops: [...this.ports.store.commitments.values()].filter((c) => c.owner_ref === owner),
      runs: [...this.ports.store.runs.values()].filter((r) => r.owner_ref === owner).map((r) => this.ports.projectRun(r)),
      artifacts_recent: this.ports.artifacts.recent(owner, locked),
      todos: this.ports.todos.forSnapshot(owner).map((t) => (locked && t.body ? { ...t, body: undefined, body_redacted: true } : t)),
      bots: [...[...this.ports.store.bots.values()].filter((b) => b.owner_ref === owner), ...this.hooks.socialBots(owner)].map((b) => this.hooks.projectBot(b)),
      herdr_panes: [...this.ports.store.herdrPanes.values()].filter((p) => p.owner_ref === owner).map((p) => this.ports.projectPane(p)),
      agent_teams: [...this.ports.listTeams(owner), ...(this.hooks.socialTeams(owner) as unknown as AgentTeam[])],
      worktrees: this.ports.worktrees.listLeases(owner),
      checkpoints_recent: this.ports.worktrees.recentCheckpoints(owner, 20),
      inbox_triage: this.ports.listInboxTriage(owner),
      approvals: [...this.ports.store.approvals.values()]
        .filter((a) => a.owner_ref === owner && a.status === 'pending')
        .map((a) => ({ ...a, approval_ref: a.ref })),
      proposals: [...openProposals, ...closedProposals].map(projectProposal),
      notifications: [...this.ports.store.notifications.values()].filter((n) => n.owner_ref === owner),
      transcripts: [...this.ports.store.transcripts.values()].filter((t) => t.owner_ref === owner),
      devices: [...this.ports.store.devices.values()].filter((d) => d.owner_ref === owner),
      wake_records: [...this.ports.store.wakeRecords.values()].filter((w) => w.owner_ref === owner),
    };
  }
}
