import { growthActions } from './commerce/growth-action-defs.js';
import { researchActions } from './research/action-defs.js';
import { decisionActions } from './decisions/actions.js';
import { actionEnabled } from './commerce/vertical-modules.js';
import { resolveExtensionFlagsFromEnv } from './extensions/capability-gate.js';
import { createHash } from 'node:crypto';
import type { WorktreeMode } from './runtime/worktree.js';

export type PlaybookRole = 'lead' | 'researcher' | 'implementer' | 'reviewer' | 'verifier';

export type TeamPlaybookStage = {
  stage_id: string;
  order: number;
  title: string;
  /** A playbook seat is independent of the runtime's Herdr execution roles. */
  role: string;
  herdr_template?: string;
  worktree_mode?: WorktreeMode;
  requires_checkpoint: boolean;
  approval_tier: 1 | 2 | 3;
  description: string;
  handoff_outputs: string[];
  /** The stage is dispatched as an `assistant.brief.v1` (submit → Tier 1 dispatch → Receipt), not a free-form spawn. */
  produces_brief?: boolean;
};

export type TeamPlaybook = {
  schema_version: 'assistant.team_playbook.v1';
  playbook_id: string;
  name: string;
  summary: string;
  recommended_max_depth: 1 | 2;
  stages: TeamPlaybookStage[];
};

export type TeamHandoffPacket = {
  schema_version: 'assistant.team_handoff.v1';
  handoff_ref: string;
  owner_ref: string;
  team_ref?: string;
  root_run_ref: string;
  from_run_ref: string;
  to_run_ref?: string;
  from_role: PlaybookRole | 'member';
  to_role: PlaybookRole;
  stage_id?: string;
  summary: string;
  findings: string[];
  next_actions: string[];
  worktree_ref?: string;
  checkpoint_ref?: string;
  artifact_refs: string[];
  brief_ref?: string;
  created_at: string;
};

export type TeamRunTreeNode = {
  run_ref: string;
  parent_run_ref?: string;
  depth: number;
  role: string;
  bot_ref?: string;
  status: string;
  turn_seq: number;
  turn_status: string;
  herdr_terminal_id?: string;
  herdr_state?: string;
  worktree_ref?: string;
  worktree_mode?: WorktreeMode;
  branch?: string;
  checkpoint_refs: string[];
  pending_approval_refs: string[];
  needs_you: boolean;
  summary: string;
  children: TeamRunTreeNode[];
};

export type TeamRunTree = {
  schema_version: 'assistant.team_run_tree.v1';
  root_run_ref: string;
  team_ref?: string;
  goal_ref: string;
  playbook_id?: string;
  synthesis_state: 'ready_for_synthesis' | 'running_children' | 'blocked_by_approvals' | 'unknown_requires_reconcile';
  stats: {
    total_nodes: number;
    running_nodes: number;
    completed_nodes: number;
    waiting_approval_nodes: number;
    unknown_nodes: number;
    checkpoint_count: number;
    handoff_count: number;
  };
  root: TeamRunTreeNode;
  handoffs: TeamHandoffPacket[];
};

const ALL_PLAYBOOKS: readonly TeamPlaybook[] = [
  {
    schema_version: 'assistant.team_playbook.v1',
    playbook_id: 'research-implement-review',
    name: 'Research -> Implement -> Review & Verify',
    summary:
      'Canonical software delivery pipeline: read-only scouting, isolated-worktree implementation with hidden-ref checkpoints, and independent read-only review/verification.',
    recommended_max_depth: 2,
    stages: [
      {
        stage_id: 'lead-plan',
        order: 1,
        title: 'Lead Scope & Lease Allocation',
        role: 'lead',
        herdr_template: 'pa-lead',
        worktree_mode: 'inherit_readonly',
        requires_checkpoint: false,
        approval_tier: 1,
        description: 'Decompose brief, verify team budget/capacity, and allocate non-overlapping worktree leases.',
        handoff_outputs: ['scope_summary', 'target_files', 'assigned_branch'],
      },
      {
        stage_id: 'scout-research',
        order: 2,
        title: 'Read-Only Evidence Scouting',
        role: 'researcher',
        herdr_template: 'pa-researcher',
        worktree_mode: 'inherit_readonly',
        requires_checkpoint: false,
        approval_tier: 1,
        description: 'Inspect repository symbols, contracts, and existing tests without mutating tracked files.',
        handoff_outputs: ['file_line_evidence', 'invariants', 'risks'],
      },
      {
        stage_id: 'isolated-implement',
        order: 3,
        title: 'Isolated Worktree Implementation',
        role: 'implementer',
        herdr_template: 'pa-implementer',
        worktree_mode: 'isolated_worktree',
        produces_brief: true,
        requires_checkpoint: true,
        approval_tier: 2,
        description:
          'Implement scoped changes inside an exclusive ~/.herdr/worktrees/<repo>/<branch> lease and capture a pollution-free hidden-ref checkpoint.',
        handoff_outputs: ['worktree_ref', 'checkpoint_ref', 'diff_summary'],
      },
      {
        stage_id: 'independent-review',
        order: 4,
        title: 'Adversarial Review & Focused Verification',
        role: 'reviewer',
        herdr_template: 'pa-reviewer',
        worktree_mode: 'inherit_readonly',
        requires_checkpoint: false,
        approval_tier: 1,
        description:
          'Inspect implementer checkpoint diff for regressions, contract drift, and missing validation without self-review.',
        handoff_outputs: ['review_verdict', 'findings', 'verification_commands'],
      },
    ],
  },
  {
    schema_version: 'assistant.team_playbook.v1',
    playbook_id: 'parallel-scout-synthesize',
    name: 'Parallel Multi-Agent Scout & Synthesis',
    summary:
      'Fan out multiple read-only researcher subagents across subsystems or sources, then synthesize structured findings under the team lead.',
    recommended_max_depth: 1,
    stages: [
      {
        stage_id: 'fanout-scouts',
        order: 1,
        title: 'Parallel Read-Only Scouts',
        role: 'researcher',
        herdr_template: 'pa-researcher',
        worktree_mode: 'inherit_readonly',
        requires_checkpoint: false,
        approval_tier: 1,
        description: 'Spawn concurrent researcher subagents with disjoint subsystem scopes.',
        handoff_outputs: ['subsystem_map', 'citations'],
      },
      {
        stage_id: 'lead-synthesis',
        order: 2,
        title: 'Lead Synthesis & Recommendation',
        role: 'lead',
        herdr_template: 'pa-lead',
        worktree_mode: 'inherit_readonly',
        requires_checkpoint: false,
        approval_tier: 1,
        description: 'Wait for all scout subagents (`children_all`) and synthesize an evidence-backed report.',
        handoff_outputs: ['synthesis_artifact_ref', 'recommended_next_steps'],
      },
    ],
  },
  {
    schema_version: 'assistant.team_playbook.v1',
    playbook_id: 'bug-hunt-verify',
    name: 'Root-Cause Triage -> Minimal Fix -> Verification',
    summary:
      'Reproduce and isolate a defect, apply a minimal repair in an isolated worktree checkpoint, and run deterministic verification.',
    recommended_max_depth: 2,
    stages: [
      {
        stage_id: 'diagnose',
        order: 1,
        title: 'Root-Cause Diagnosis',
        role: 'researcher',
        herdr_template: 'pa-researcher',
        worktree_mode: 'inherit_readonly',
        requires_checkpoint: false,
        approval_tier: 1,
        description: 'Rank hypotheses from symptoms and pinpoint the minimal repair location.',
        handoff_outputs: ['root_cause', 'reproduction_command'],
      },
      {
        stage_id: 'minimal-fix',
        order: 2,
        title: 'Minimal Isolated Repair',
        role: 'implementer',
        herdr_template: 'pa-implementer',
        worktree_mode: 'isolated_worktree',
        produces_brief: true,
        requires_checkpoint: true,
        approval_tier: 2,
        description: 'Apply minimal fix in dedicated worktree and capture hidden Git ref checkpoint.',
        handoff_outputs: ['worktree_ref', 'checkpoint_ref'],
      },
      {
        stage_id: 'verify-fix',
        order: 3,
        title: 'Deterministic Verification',
        role: 'verifier',
        herdr_template: 'pa-verifier',
        worktree_mode: 'inherit_readonly',
        requires_checkpoint: false,
        approval_tier: 1,
        description: 'Run focused unit/integration checks (never race detection) and record sanitized evidence.',
        handoff_outputs: ['evidence_bundle_path', 'verification_status'],
      },
    ],
  },
  {
    schema_version: 'assistant.team_playbook.v1',
    playbook_id: 'daily-triage-digest',
    name: 'Daily Inbox Attention Triage & Digest',
    summary:
      'Scan `needs_you` triage items, pending approvals, and active commitments to prepare a concise operator briefing.',
    recommended_max_depth: 1,
    stages: [
      {
        stage_id: 'triage-scan',
        order: 1,
        title: 'Attention & Commitment Scan',
        role: 'researcher',
        herdr_template: 'pa-researcher',
        worktree_mode: 'none',
        requires_checkpoint: false,
        approval_tier: 1,
        description: 'Collect unsettled runs, blocked Herdr panes, and due commitments.',
        handoff_outputs: ['needs_you_refs', 'digest_points'],
      },
    ],
  },
  {
    schema_version: 'assistant.team_playbook.v1',
    playbook_id: 'manga-drama-crew',
    name: 'AI Manga-Drama Crew (Script -> Character Anchor Freeze -> Storyboard -> Video)',
    summary:
      'Two-stage gated manga-drama production crew: hotlist & script breakdown, mandatory character/scene anchor freeze, static storyboard strip, per-shot I2V + Sonora voiceover, and continuity verification.',
    recommended_max_depth: 2,
    stages: [
      {
        stage_id: 'showrunner-script',
        order: 1,
        title: 'Showrunner Topic & Auctra Episode Breakdown',
        role: 'lead',
        herdr_template: 'pa-lead',
        worktree_mode: 'none',
        requires_checkpoint: false,
        approval_tier: 1,
        description: 'Align episode hook from manju-hotlist signals and decompose Auctra screenplay beats.',
        handoff_outputs: ['episode_brief', 'shot_list', 'lead_character_ids'],
      },
      {
        stage_id: 'anchor-sheet-freeze',
        order: 2,
        title: 'Eikona Character & Location Anchor Sheet Freeze',
        role: 'implementer',
        herdr_template: 'pa-implementer',
        worktree_mode: 'none',
        requires_checkpoint: false,
        approval_tier: 2,
        description: 'Generate turnaround character sheets via Eikona and require human freeze before any video clip render.',
        handoff_outputs: ['frozen_character_anchor_refs', 'style_pack_ref'],
      },
      {
        stage_id: 'shot-video-audio-render',
        order: 3,
        title: 'Per-Shot Storyboard, I2V & Sonora Voice Synthesis',
        role: 'implementer',
        herdr_template: 'pa-implementer',
        worktree_mode: 'none',
        requires_checkpoint: false,
        approval_tier: 2,
        description: 'Render static storyboard frames, shot-bound I2V clips via Scaena/Aigora, and Sonora voice lines with slot-level reroll.',
        handoff_outputs: ['shot_video_refs', 'sonora_audio_refs', 'solocut_bundle_ref'],
      },
      {
        stage_id: 'continuity-verify',
        order: 4,
        title: 'Clip-4 Continuity & Loudness/Subtitle Verification',
        role: 'verifier',
        herdr_template: 'pa-verifier',
        worktree_mode: 'none',
        requires_checkpoint: false,
        approval_tier: 1,
        description: 'Verify face/costume anchor consistency across shots and stamp episode readiness.',
        handoff_outputs: ['continuity_verdict', 'flagged_shot_ids'],
      },
    ],
  },
  {
    schema_version: 'assistant.team_playbook.v1',
    playbook_id: 'script-writers-room',
    name: 'Screenplay & Long-Form Writers Room',
    summary:
      'Structured writers room: beat sheet architecture, Auctra candidate drafting, adversarial pacing/payoff critique, and hunk-level human adoption into TasteRule.',
    recommended_max_depth: 2,
    stages: [
      {
        stage_id: 'beat-outline',
        order: 1,
        title: 'Narrative Arc & Beat Sheet Planning',
        role: 'lead',
        herdr_template: 'pa-lead',
        worktree_mode: 'none',
        requires_checkpoint: false,
        approval_tier: 1,
        description: 'Structure scene beats, conflict turns, and character voice constraints.',
        handoff_outputs: ['beat_sheet', 'character_voice_rules'],
      },
      {
        stage_id: 'auctra-draft',
        order: 2,
        title: 'Auctra Candidate Scene Drafting',
        role: 'implementer',
        herdr_template: 'pa-implementer',
        worktree_mode: 'none',
        requires_checkpoint: false,
        approval_tier: 1,
        description: 'Produce reviewable screenplay candidate hunks without overwriting canonical text.',
        handoff_outputs: ['candidate_doc_ref', 'hunk_ids'],
      },
      {
        stage_id: 'pacing-review',
        order: 3,
        title: 'Adversarial Hook & Pacing Critique',
        role: 'reviewer',
        herdr_template: 'pa-reviewer',
        worktree_mode: 'none',
        requires_checkpoint: false,
        approval_tier: 1,
        description: 'Score dialogue naturalness, hook density, and canon consistency.',
        handoff_outputs: ['scorecard', 'revision_notes'],
      },
    ],
  },
  {
    schema_version: 'assistant.team_playbook.v1',
    playbook_id: 'executive-office-loop',
    name: 'Proactive Office Briefing & Guarded Outbound Loop',
    summary:
      'Grok-Bot-style proactive office teammate loop: deadline/inbox signal detection, grounded document/sheet synthesis, and sensitive financial/privacy egress preflight.',
    recommended_max_depth: 1,
    stages: [
      {
        stage_id: 'signal-scout',
        order: 1,
        title: 'Proactive Calendar, Inbox & Commitment Scout',
        role: 'researcher',
        herdr_template: 'pa-researcher',
        worktree_mode: 'none',
        requires_checkpoint: false,
        approval_tier: 1,
        description: 'Spot upcoming renewals, deadlines, or unanswered threads within daily budget guard.',
        handoff_outputs: ['signal_refs', 'proposed_draft_ref'],
      },
      {
        stage_id: 'guarded-egress',
        order: 2,
        title: 'Sensitive Egress Preflight & Tier-2 Approval',
        role: 'verifier',
        herdr_template: 'pa-verifier',
        worktree_mode: 'none',
        requires_checkpoint: false,
        approval_tier: 2,
        description: 'Scan outbound materials for financial/personal data and prepare sanitized or Tier-2 gated delivery.',
        handoff_outputs: ['egress_verdict', 'sanitized_artifact_ref'],
      },
    ],
  },
  {
    schema_version: 'assistant.team_playbook.v1',
    playbook_id: 'support-brief',
    name: 'Research and Write a Support Brief',
    summary: 'Gather evidence for a support question, draft a response, and check it against the request.',
    recommended_max_depth: 1,
    stages: [
      {
        stage_id: 'scope', order: 1, title: 'Scope the question', role: 'lead',
        requires_checkpoint: false, approval_tier: 1,
        description: 'Identify the question and the evidence needed to answer it.', handoff_outputs: ['question'],
      },
      {
        stage_id: 'gather', order: 2, title: 'Gather evidence', role: 'research',
        requires_checkpoint: false, approval_tier: 1,
        description: 'Collect relevant sources and outstanding questions.', handoff_outputs: ['sources'],
      },
      {
        stage_id: 'draft', order: 3, title: 'Draft response', role: 'writing',
        requires_checkpoint: false, approval_tier: 1,
        description: 'Write a response grounded in the collected evidence.', handoff_outputs: ['draft'],
      },
      {
        stage_id: 'check', order: 4, title: 'Check support brief', role: 'support',
        requires_checkpoint: false, approval_tier: 1,
        description: 'Check the response against the original question.', handoff_outputs: ['support_brief'],
      },
    ],
  },
] as const;

// Read-only scouts can run without a repository. Only an isolated writer needs dev-host.
const CORE_PLAYBOOKS = ALL_PLAYBOOKS.filter((book) => !book.stages.some((stage) => stage.worktree_mode === 'isolated_worktree'));

function configuredPlaybooks(): readonly TeamPlaybook[] {
  return resolveExtensionFlagsFromEnv().dev_host_worktree ? ALL_PLAYBOOKS : CORE_PLAYBOOKS;
}

export const TEAM_PLAYBOOKS: readonly TeamPlaybook[] = new Proxy([] as TeamPlaybook[], {
  get(_target, prop, _receiver) {
    const list = configuredPlaybooks();
    const value = Reflect.get(list, prop, list);
    return typeof value === 'function' ? value.bind(list) : value;
  },
  has(_target, prop) {
    return Reflect.has(configuredPlaybooks(), prop);
  },
  ownKeys() {
    return Reflect.ownKeys(configuredPlaybooks());
  },
  getOwnPropertyDescriptor(_target, prop) {
    return Reflect.getOwnPropertyDescriptor(configuredPlaybooks(), prop);
  },
});

export function reloadTeamPlaybooksFromEnv(): void {
  // TEAM_PLAYBOOKS dynamically delegates to configuredPlaybooks().
}

export type ActionDomain =
  | 'commercial' | 'pack' | 'share' | 'audit'
  | 'research'
  | 'watch'
  | 'venture'
  | 'system'
  | 'team'
  | 'swarm'
  | 'run'
  | 'subagent'
  | 'worktree'
  | 'checkpoint'
  | 'triage'
  | 'approval'
  | 'playbook'
  | 'template'
  | 'social'
  | 'media'
  | 'commerce'
  | 'pane'
  | 'inbox'
  | 'bot'
  | 'plugin'
  | 'skill'
  | 'connector'
  | 'brief'
  | 'stats'
  | 'runtime'
  | 'gateway'
  | 'asset';

export type ActionApproval = {
  tier: 'none' | 'owner' | 'admin';
  confirm_digest: boolean;
};

export type ActionRecovery = {
  timeout: 'none' | 'poll' | 'reconcile';
  transport_interruption: 'none' | 'reconcile';
  process_loss: 'none' | 'reconcile';
  action?: string;
};

export type ActionDescriptor = {
  action: string;
  action_version: string;
  /** Catalog spelling retained alongside action_version for discovery clients. */
  version: string;
  domain: ActionDomain;
  title: string;
  summary: string;
  mutating: boolean;
  /** Canonical spelling for read/write behavior; mutating remains for compatibility. */
  read_only: boolean;
  idempotency_required: boolean;
  confirm_required: boolean;
  params_schema: Record<string, unknown>;
  owner_scope: 'owner' | 'public' | 'system';
  approval: ActionApproval;
  recovery: ActionRecovery;
  compat_aliases: readonly string[];
  required_params: string[];
  optional_params: string[];
  input_schema: Record<string, unknown>;
  exec_example: {
    action: string;
    params: Record<string, unknown>;
    idempotency_key?: string;
  };
  cli_equivalent: string;
  mcp_equivalent: string;
  recovery_hint: string;
  digest_sha256_16: string;
};

type ActionInput = Omit<ActionDescriptor, 'digest_sha256_16' | 'action_version' | 'version' | 'read_only' | 'params_schema' | 'owner_scope' | 'approval' | 'recovery' | 'compat_aliases' | 'mcp_equivalent'> & Partial<Pick<ActionDescriptor, 'action_version' | 'version' | 'read_only' | 'params_schema' | 'owner_scope' | 'approval' | 'recovery' | 'compat_aliases' | 'mcp_equivalent'>>;

/**
 * Legacy entry aliases derived from the CLI surface.
 *
 * The catalog action name and the CLI entry name drifted apart for several
 * commands (`social.verify` -> `social.verifier.review`, `run.spawn` ->
 * `subagent.spawn`, ...). Rather than hand-maintain a second list, the alias is
 * the CLI entry path itself: `pa <a> <b> ...` becomes `<a>.<b>` when that name
 * differs from the canonical action. Callers must still pass the full segment
 * path for groups where two segments would be ambiguous (skill.asset.*,
 * connector.link.*, social.memory.*), so an alias never resolves to two actions.
 */
function makeAction(spec: ActionInput): ActionDescriptor {
  const digest_sha256_16 = createHash('sha256')
    .update(
      JSON.stringify({
        action: spec.action,
        required: spec.required_params,
        optional: spec.optional_params,
        mutating: spec.mutating,
        idempotency_required: spec.idempotency_required,
        confirm_required: spec.confirm_required,
      }),
    )
    .digest('hex')
    .slice(0, 16);
  return {
    ...spec,
    action_version: spec.action_version ?? spec.version ?? 'v1',
    version: spec.version ?? spec.action_version ?? 'v1',
    read_only: spec.read_only ?? !spec.mutating,
    params_schema: spec.params_schema ?? spec.input_schema,
    owner_scope: spec.owner_scope ?? 'owner',
    approval: spec.approval ?? { tier: spec.confirm_required ? 'owner' : 'none', confirm_digest: spec.confirm_required },
    recovery: spec.recovery ?? { timeout: spec.mutating ? 'reconcile' : 'none', transport_interruption: spec.mutating ? 'reconcile' : 'none', process_loss: spec.mutating ? 'reconcile' : 'none' },
    compat_aliases: spec.compat_aliases ?? [],
    mcp_equivalent: spec.mcp_equivalent ?? `pa.execute --action ${spec.action}`,
    digest_sha256_16,
  };
}


const extAction = (
  action: string,
  domain: ActionDomain,
  title: string,
  mutating: boolean,
  required: string[],
  optional: string[],
  example: Record<string, unknown>,
  cli: string,
): ActionDescriptor =>
  makeAction({
    action,
    domain,
    title,
    summary: title,
    mutating,
    idempotency_required: mutating,
    confirm_required: false,
    required_params: required,
    optional_params: optional,
    input_schema: { type: 'object', required, properties: Object.fromEntries([...required, ...optional].map((k) => [k, {}])), additionalProperties: false },
    exec_example: { action, params: example, ...(mutating ? { idempotency_key: `idem_${action.replace(/\W+/g, '_')}_01` } : {}) },
    cli_equivalent: mutating && !action.startsWith('plugin.') ? cli.replace(/( --json)?$/, ' --idempotency-key <key>$1') : cli,
    recovery_hint: 'See docs/handoffs/frontend-plugins-skills-connectors-contract.md for shapes and error codes.',
  });

const EXTENSION_ACTION_DESCRIPTORS: ActionDescriptor[] = [
  extAction('plugin.list', 'plugin', 'List Plugins', false, [], ['state', 'tier'], {}, 'pa plugin list --json'),
  extAction('plugin.get', 'plugin', 'Get Plugin', false, ['id'], [], { id: 'demo' }, 'pa plugin get <id> --json'),
  extAction('plugin.install', 'plugin', 'Install Plugin', true, ['id', 'tier'], ['name', 'version', 'content', 'digest_sha256', 'permissions', 'network_allowlist', 'ui_slots', 'entry', 'expected_revision'], { id: 'demo', tier: 'declarative' }, 'pa plugin install --json'),
  extAction('plugin.enable', 'plugin', 'Enable Plugin', true, ['id'], ['expected_revision'], { id: 'demo' }, 'pa plugin enable <id> --json'),
  extAction('plugin.disable', 'plugin', 'Disable Plugin', true, ['id'], ['expected_revision'], { id: 'demo' }, 'pa plugin disable <id> --json'),
  extAction('plugin.kill', 'plugin', 'Kill-switch Plugin', true, ['id'], ['expected_revision'], { id: 'demo' }, 'pa plugin kill <id> --json'),
  extAction('skill.asset.list', 'skill', 'List Skill Assets', false, [], ['tag', 'source', 'q'], {}, 'pa skill asset list --json'),
  extAction('skill.asset.get', 'skill', 'Get Skill Asset', false, ['skill_ref'], [], { skill_ref: 'imported-demo' }, 'pa skill asset get <ref> --json'),
  extAction('skill.asset.tag', 'skill', 'Set Skill Tags', true, ['skill_ref', 'tags'], [], { skill_ref: 'imported-demo', tags: ['video'] }, 'pa skill asset tag <ref> --json'),
  extAction('skill.asset.import', 'skill', 'Import Skill Metadata', true, ['source', 'location', 'name'], ['version', 'description', 'tags', 'files', 'digest_sha256', 'note'], { source: 'url', location: 'https://example.com/skill', name: 'demo' }, 'pa skill asset import --json'),
  extAction('skill.asset.bind', 'skill', 'Bind Skill To Bot Or Team', true, ['skill_ref'], ['bot_ref', 'team_ref'], { skill_ref: 'imported-demo', bot_ref: 'bot_1' }, 'pa skill asset bind <ref> --json'),
  extAction('skill.asset.unbind', 'skill', 'Unbind Skill From Bot Or Team', true, ['skill_ref'], ['bot_ref', 'team_ref'], { skill_ref: 'imported-demo', bot_ref: 'bot_1' }, 'pa skill asset unbind <ref> --json'),
  extAction('connector.link.list', 'connector', 'List Connector Links', false, [], ['connector_ref', 'target_ref'], {}, 'pa connector link list --json'),
  extAction('connector.link.set', 'connector', 'Link Connector To Bot Or Team', true, ['connector_ref'], ['bot_ref', 'team_ref', 'direction', 'enabled'], { connector_ref: 'conn_1', bot_ref: 'bot_1' }, 'pa connector link set --json'),
  extAction('connector.link.remove', 'connector', 'Remove Connector Link', true, ['link_id'], [], { link_id: 'cl:...' }, 'pa connector link remove --json'),
];

export const ACTION_CATALOG: readonly ActionDescriptor[] = [
  ...[...researchActions, ...growthActions].map(d => makeAction({
    action: d.action, domain: d.action.split('.')[0] as ActionDomain, title: d.title, summary: d.title,
    mutating: d.mutating, idempotency_required: d.mutating, confirm_required: d.action === 'venture.launch',
    approval: { tier: d.action === 'venture.launch' ? 'owner' : 'none', confirm_digest: false },
    required_params: d.required, optional_params: Object.keys(d.schema.properties ?? {}).filter(k => !d.required.includes(k)),
    input_schema: d.schema, exec_example: { action: d.action, params: d.example, ...(d.mutating && {idempotency_key: 'example-key'}) },
    cli_equivalent: d.cli, recovery_hint: 'Inspect the original receipt before retrying.',
  })),
  ...decisionActions.map(d => {
    const mutating = d.required.length > 0;
    return makeAction({ action: d.action, domain: d.action.startsWith('video.') ? 'media' : 'runtime', title: d.title, summary: d.title,
      mutating, idempotency_required: mutating, confirm_required: d.action === 'video.decision.execute',
      approval: { tier: d.action === 'video.decision.execute' ? 'owner' : 'none', confirm_digest: false },
      required_params: d.required, optional_params: Object.keys(d.schema.properties ?? {}).filter(k => !d.required.includes(k)), input_schema: d.schema,
      exec_example: { action: d.action, params: d.example, ...(mutating && { idempotency_key: 'decision-example' }) },
      cli_equivalent: d.cli + (mutating ? ' --idempotency-key <key>' : ''), recovery_hint: 'Inspect the original result before retrying.' });
  }),
  ...EXTENSION_ACTION_DESCRIPTORS,
  makeAction({
    action: 'system.capabilities',
    domain: 'system',
    title: 'Inspect Control-Plane Capabilities & Limits',
    summary: 'Return runtime states, feature flags, and agent team / subagent / worktree limits.',
    mutating: false,
    idempotency_required: false,
    confirm_required: false,
    required_params: [],
    optional_params: [],
    input_schema: { type: 'object', properties: {}, additionalProperties: false },
    exec_example: { action: 'system.capabilities', params: {} },
    cli_equivalent: 'pa capabilities --json',
    recovery_hint: 'Always call first in a new session to verify active features and limits.',
  }),
  makeAction({
    action: 'social.memory.admit',
    domain: 'social',
    title: 'Admit a temporal fact',
    summary: 'Store a space-scoped fact and supersede or contest prior facts on the same topic.',
    mutating: true,
    idempotency_required: true,
    confirm_required: false,
    required_params: ['space_ref', 'topic', 'text'],
    optional_params: ['mode'],
    input_schema: {
      type: 'object',
      properties: {
        space_ref: { type: 'string' },
        topic: { type: 'string' },
        text: { type: 'string' },
        mode: { type: 'string', enum: ['supersede', 'contest'] },
      },
      required: ['space_ref', 'topic', 'text'],
      additionalProperties: false,
    },
    exec_example: {
      action: 'social.memory.admit',
      params: { space_ref: 'space_x', topic: 'budget', text: 'Q4 budget is 20000', mode: 'supersede' },
      idempotency_key: 'idem_mem_01',
    },
    cli_equivalent: 'pa social memory <space_ref> --admit --topic budget --text "Q4 budget is 20000" --json',
    recovery_hint: 'Create a space first. Superseded and contested facts are excluded from prompt context.',
  }),
  makeAction({
    action: 'social.memory.resolve',
    domain: 'social',
    title: 'Resolve a contested temporal fact',
    summary: 'Human ruling (`keep` or `discard`) for a contested fact on a space topic chain.',
    mutating: true,
    idempotency_required: true,
    confirm_required: false,
    required_params: ['space_ref', 'fact_ref', 'decision'],
    optional_params: [],
    input_schema: {
      type: 'object',
      properties: {
        space_ref: { type: 'string' },
        fact_ref: { type: 'string' },
        decision: { type: 'string', enum: ['keep', 'discard'] },
      },
      required: ['space_ref', 'fact_ref', 'decision'],
      additionalProperties: false,
    },
    exec_example: {
      action: 'social.memory.resolve',
      params: { space_ref: 'space_x', fact_ref: 'fact_1', decision: 'keep' },
      idempotency_key: 'idem_res_01',
    },
    cli_equivalent: 'pa social memory <space_ref> --resolve <fact_ref> --decision keep --json',
    recovery_hint: 'List facts first to obtain contested fact_ref.',
  }),
  makeAction({
    action: 'social.memory.context_pack',
    domain: 'social',
    title: 'Export Space-Isolated ContextPack (<= 2048B)',
    summary: 'Build a scrubbed, byte-bounded cross-harness ContextPack with active facts, taste rules, and chemistry.',
    mutating: false,
    idempotency_required: false,
    confirm_required: false,
    required_params: ['space_ref'],
    optional_params: ['max_bytes'],
    input_schema: {
      type: 'object',
      properties: { space_ref: { type: 'string' }, max_bytes: { type: 'number' } },
      required: ['space_ref'],
      additionalProperties: false,
    },
    exec_example: { action: 'social.memory.context_pack', params: { space_ref: 'space_x', max_bytes: 2048 } },
    cli_equivalent: 'pa social memory <space_ref> --context-pack --json',
    recovery_hint: 'Unlock the device first if 423 device_locked is returned.',
  }),
  makeAction({
    action: 'social.verifier.review',
    domain: 'social',
    title: 'Review & Stamp a Deliverable or Mission',
    summary: 'Independent four-check review with durable Drizzle receipt and optional mission/group escalation.',
    mutating: false,
    idempotency_required: false,
    confirm_required: false,
    required_params: ['author_ref', 'reviewer_ref', 'checks'],
    optional_params: ['round', 'target_kind', 'target_ref', 'space_ref', 'group_ref', 'notes'],
    input_schema: {
      type: 'object',
      properties: {
        author_ref: { type: 'string' },
        reviewer_ref: { type: 'string' },
        round: { type: 'number' },
        checks: { type: 'object' },
        target_kind: { type: 'string', enum: ['mission', 'deliverable', 'group'] },
        target_ref: { type: 'string' },
        space_ref: { type: 'string' },
        group_ref: { type: 'string' },
        notes: { type: 'string' },
      },
      required: ['author_ref', 'reviewer_ref', 'checks'],
      additionalProperties: false,
    },
    exec_example: {
      action: 'social.verifier.review',
      params: {
        author_ref: 'bot_a',
        reviewer_ref: 'bot_v',
        round: 1,
        checks: { citation: true, budget: true, consistency: true, taste: true },
      },
    },
    cli_equivalent: 'pa social verify --author bot_a --reviewer bot_v --checks citation,budget,consistency,taste --json',
    recovery_hint: 'Use a different reviewer than the author. Round 2 failure escalates to needs_human.',
  }),
  makeAction({
    action: 'social.watcher.ingest',
    domain: 'social',
    title: 'Ingest Guarded External Event Wake',
    summary: 'Accept an idempotent, cooldown-guarded external wake (ceiling <= 1) and record a Tier-1 inbox draft.',
    mutating: true,
    idempotency_required: true,
    confirm_required: false,
    required_params: ['space_ref', 'source', 'summary'],
    optional_params: ['watcher_ref', 'autonomy_ceiling', 'cooldown_seconds'],
    input_schema: {
      type: 'object',
      properties: {
        space_ref: { type: 'string' },
        source: { type: 'string', enum: ['mail', 'calendar', 'hotlist', 'drivebridge', 'webhook'] },
        summary: { type: 'string' },
        watcher_ref: { type: 'string' },
        autonomy_ceiling: { type: 'number', enum: [0, 1] },
        cooldown_seconds: { type: 'number' },
      },
      required: ['space_ref', 'source', 'summary'],
      additionalProperties: false,
    },
    exec_example: {
      action: 'social.watcher.ingest',
      params: { space_ref: 'space_x', source: 'hotlist', summary: 'Top 3 rank shift detected', autonomy_ceiling: 1 },
      idempotency_key: 'idem_wake_01',
    },
    cli_equivalent: 'pa social watchers <space_ref> --ingest --source hotlist --summary "Rank shift" --idempotency-key idem_wake_01 --json',
    recovery_hint: 'External wakes never exceed autonomy_ceiling=1 and enforce a >=60s cooldown per watcher.',
  }),
  makeAction({
    action: 'social.copilot.takeover',
    domain: 'social',
    title: 'Request Browser Human-in-the-Loop Takeover',
    summary: 'Pause automated Chrome actions on CAPTCHA, login wall, or MFA and notify the space group.',
    mutating: true,
    idempotency_required: true,
    confirm_required: false,
    required_params: ['space_ref', 'reason'],
    optional_params: ['group_ref', 'url', 'note'],
    input_schema: {
      type: 'object',
      properties: {
        space_ref: { type: 'string' },
        reason: { type: 'string', enum: ['captcha', 'login_wall', 'mfa', 'ambiguous_element', 'user_requested'] },
        group_ref: { type: 'string' },
        url: { type: 'string' },
        note: { type: 'string' },
      },
      required: ['space_ref', 'reason'],
      additionalProperties: false,
    },
    exec_example: {
      action: 'social.copilot.takeover',
      params: { space_ref: 'space_x', reason: 'captcha', url: 'https://portal.example.com/report' },
      idempotency_key: 'idem_tko_01',
    },
    cli_equivalent: 'pa social copilot <space_ref> --takeover --reason captcha --url https://portal.example.com --json',
    recovery_hint: 'Resume control after manual verification without submitting credentials to the control plane.',
  }),
  makeAction({
    action: 'social.copilot.synthesize',
    domain: 'social',
    title: 'Synthesize Declarative Browser Playbook from Trace',
    summary: 'Compile demonstration steps into a digest-locked declarative playbook with parameterized inputs and zero executable code.',
    mutating: true,
    idempotency_required: true,
    confirm_required: false,
    required_params: ['space_ref', 'trace'],
    optional_params: ['title'],
    input_schema: {
      type: 'object',
      properties: {
        space_ref: { type: 'string' },
        title: { type: 'string' },
        trace: { type: 'array', items: { type: 'object' } },
      },
      required: ['space_ref', 'trace'],
      additionalProperties: false,
    },
    exec_example: {
      action: 'social.copilot.synthesize',
      params: {
        space_ref: 'space_x',
        title: 'Export Weekly Report',
        trace: [{ action: 'navigate', url: 'https://portal.example.com' }, { action: 'click', selector: '#export-btn' }],
      },
      idempotency_key: 'idem_bpb_01',
    },
    cli_equivalent: 'pa social copilot <space_ref> --json',
    recovery_hint: 'Executable scripts, local file:// schemes, and credential vaults are rejected fail-closed.',
  }),
  makeAction({
    action: 'social.federation.guest_pass',
    domain: 'social',
    title: 'Issue Scoped A2A Guest Agent Pass',
    summary: 'Issue a short-lived, turn-capped, hash-verified guest pass (`autonomy_ceiling <= 1`) for one group thread.',
    mutating: true,
    idempotency_required: true,
    confirm_required: false,
    required_params: ['space_ref', 'group_ref', 'guest_label'],
    optional_params: ['ttl_seconds', 'max_turns', 'autonomy_ceiling'],
    input_schema: {
      type: 'object',
      properties: {
        space_ref: { type: 'string' },
        group_ref: { type: 'string' },
        guest_label: { type: 'string' },
        ttl_seconds: { type: 'number' },
        max_turns: { type: 'number' },
        autonomy_ceiling: { type: 'number', enum: [0, 1] },
      },
      required: ['space_ref', 'group_ref', 'guest_label'],
      additionalProperties: false,
    },
    exec_example: {
      action: 'social.federation.guest_pass',
      params: { space_ref: 'space_x', group_ref: 'grp_x', guest_label: 'partner-research-bot', max_turns: 3 },
      idempotency_key: 'idem_gp_01',
    },
    cli_equivalent: 'pa social federation <space_ref> --issue-guest --group <grp_ref> --label partner-bot --json',
    recovery_hint: 'Save the returned pass_token immediately; only its SHA-256 digest is persisted.',
  }),
  makeAction({
    action: 'social.federation.mirror_digest',
    domain: 'social',
    title: 'Export Privacy-Scrubbed Group Mirror Digest',
    summary: 'Export group turn summary and ruling digest for an external topic mirror without personal memory.',
    mutating: false,
    idempotency_required: false,
    confirm_required: false,
    required_params: ['mirror_ref'],
    optional_params: [],
    input_schema: {
      type: 'object',
      properties: { mirror_ref: { type: 'string' } },
      required: ['mirror_ref'],
      additionalProperties: false,
    },
    exec_example: { action: 'social.federation.mirror_digest', params: { mirror_ref: 'mir_x' } },
    cli_equivalent: 'pa social federation <space_ref> --json',
    recovery_hint: 'Unlock the device first if 423 device_locked is returned.',
  }),
  makeAction({
    action: 'swarm.brief', domain: 'swarm', title: 'Swarm situational brief',
    summary: 'Read live objectives, team activity and human gates, redacted when locked.',
    mutating: false, idempotency_required: false, confirm_required: false,
    required_params: [], optional_params: ['team_ref', 'compact'],
    input_schema: { type: 'object', properties: { team_ref: { type: 'string', minLength: 1 }, compact: { type: 'boolean' } }, additionalProperties: false },
    exec_example: { action: 'swarm.brief', params: { compact: true } },
    cli_equivalent: 'pa swarm brief --compact --json',
    recovery_hint: 'Read pa://swarm/brief for the owner-wide brief.',
  }),
  makeAction({
    action: 'swarm.view', domain: 'swarm', title: 'View swarm team',
    summary: 'Inspect the team roster, goals, board messages and artifact timeline.',
    mutating: false, idempotency_required: false, confirm_required: false,
    required_params: ['team_ref'], optional_params: [],
    input_schema: { type: 'object', required: ['team_ref'], properties: { team_ref: { type: 'string', minLength: 1 } }, additionalProperties: false },
    exec_example: { action: 'swarm.view', params: { team_ref: 'team_daily_steward' } },
    cli_equivalent: 'pa swarm view <team_ref> --json',
    recovery_hint: 'Discover owned teams with swarm.brief. Unlock to read the board.',
  }),
  makeAction({
    action: 'swarm.post', domain: 'swarm', title: 'Post to a swarm board',
    summary: 'Post a message and optionally wake mentioned bots. Waking requires a stable top-level idempotency_key.',
    mutating: true, idempotency_required: false, confirm_required: false,
    required_params: ['team_ref', 'body'], optional_params: ['kind', 'wake_mentions'],
    input_schema: {
      type: 'object', required: ['team_ref', 'body'], additionalProperties: false,
      properties: {
        team_ref: { type: 'string', minLength: 1 }, body: { type: 'string', minLength: 1 },
        kind: { type: 'string', enum: ['user', 'bot', 'system'], description: 'Board author kind (default user).' },
        wake_mentions: { type: 'boolean' },
      },
    },
    exec_example: { action: 'swarm.post', params: { team_ref: 'team_daily_steward', body: '@all ready?', wake_mentions: true }, idempotency_key: 'swarm-standup-01' },
    cli_equivalent: 'pa swarm post <team_ref> --body <text> --idempotency-key <key>',
    recovery_hint: 'Inspect swarm.view before retrying. Reuse the original key and payload.',
  }),
  makeAction({
    action: 'team.list',
    domain: 'team',
    title: 'List Agent Teams',
    summary: 'List all Agent Teams owned by the current user with live active run usage and Herdr pane counts.',
    mutating: false,
    idempotency_required: false,
    confirm_required: false,
    required_params: [],
    optional_params: [],
    input_schema: { type: 'object', properties: {}, additionalProperties: false },
    exec_example: { action: 'team.list', params: {} },
    cli_equivalent: 'pa team list --json',
    recovery_hint: 'Use returned team_ref in team.get or team.dispatch.',
  }),
  makeAction({
    action: 'team.get',
    domain: 'team',
    title: 'Get Agent Team Detail',
    summary: 'Inspect a single Agent Team including members, policy limits, and active run usage.',
    mutating: false,
    idempotency_required: false,
    confirm_required: false,
    required_params: ['team_ref'],
    optional_params: [],
    input_schema: {
      type: 'object',
      required: ['team_ref'],
      properties: { team_ref: { type: 'string' } },
      additionalProperties: false,
    },
    exec_example: { action: 'team.get', params: { team_ref: 'team_daily_steward' } },
    cli_equivalent: 'pa team get team_daily_steward --json',
    recovery_hint: 'If team_not_found, call team.list to discover valid team_ref IDs.',
  }),
  makeAction({
    action: 'team.create',
    domain: 'team',
    title: 'Create Agent Team',
    summary: 'Create a new Agent Team with a lead bot, member roster, and concurrency/subagent/budget policy.',
    mutating: true,
    idempotency_required: true,
    confirm_required: false,
    required_params: ['name', 'lead_bot_ref'],
    optional_params: ['description', 'workspace_ref', 'member_bot_refs', 'policy'],
    input_schema: {
      type: 'object',
      required: ['name', 'lead_bot_ref'],
      properties: {
        name: { type: 'string' },
        description: { type: 'string' },
        workspace_ref: { type: 'string' },
        lead_bot_ref: { type: 'string' },
        member_bot_refs: { type: 'array', items: { type: 'string' } },
        policy: { type: 'object' },
      },
      additionalProperties: false,
    },
    exec_example: {
      action: 'team.create',
      params: { name: 'Release Squad', lead_bot_ref: 'bot_steward' },
      idempotency_key: 'idem_team_create_01',
    },
    cli_equivalent: 'pa team create --name "Release Squad" --lead bot_steward --idempotency-key idem_team_create_01 --json',
    recovery_hint: 'On idempotency_conflict, reuse the original parameters or generate a fresh key for a new intent.',
  }),
  makeAction({
    action: 'team.dispatch',
    domain: 'team',
    title: 'Dispatch Lead Run to Agent Team',
    summary:
      'Start a lead Run on an Agent Team with optional Herdr template, playbook_id, and isolated Git worktree lease.',
    mutating: true,
    idempotency_required: true,
    confirm_required: false,
    required_params: ['team_ref', 'brief'],
    optional_params: [
      'goal_ref',
      'approval_tier',
      'runtime_ref',
      'template_name',
      'playbook_id',
      'worktree_mode',
      'branch',
      'workspace_ref',
    ],
    input_schema: {
      type: 'object',
      required: ['team_ref', 'brief'],
      properties: {
        team_ref: { type: 'string' },
        brief: { type: 'string' },
        goal_ref: { type: 'string' },
        approval_tier: { type: 'number', enum: [1, 2, 3] },
        runtime_ref: { type: 'string', enum: ['rt_fake_local', 'rt_codex_cli', 'rt_herdr_core'] },
        template_name: { type: 'string' },
        playbook_id: { type: 'string' },
        worktree_mode: { type: 'string', enum: ['none', 'inherit_readonly', 'isolated_worktree'] },
        branch: { type: 'string' },
        workspace_ref: { type: 'string' },
      },
      additionalProperties: false,
    },
    exec_example: {
      action: 'team.dispatch',
      params: {
        team_ref: 'team_daily_steward',
        brief: 'Audit and refactor worktree cleanup gates',
        runtime_ref: 'rt_herdr_core',
        playbook_id: 'research-implement-review',
        worktree_mode: 'isolated_worktree',
        branch: 'feature/wt-audit',
      },
      idempotency_key: 'idem_dispatch_01',
    },
    cli_equivalent:
      'pa team dispatch team_daily_steward --brief "Audit and refactor worktree cleanup gates" --runtime rt_herdr_core --playbook research-implement-review --worktree isolated_worktree --branch feature/wt-audit --idempotency-key idem_dispatch_01 --json',
    recovery_hint:
      'If 409 worktree_lease_conflict, choose a distinct branch or release the existing active writer run first.',
  }),
  makeAction({
    action: 'team.tree',
    domain: 'team',
    title: 'Get Team Run Delegation Tree & Synthesis Status',
    summary:
      'Build the full parent-child Run hierarchy (depth 0..2), Herdr terminal states, worktree leases, checkpoints, handoff packets, and synthesis readiness.',
    mutating: false,
    idempotency_required: false,
    confirm_required: false,
    required_params: ['run_ref'],
    optional_params: [],
    input_schema: {
      type: 'object',
      required: ['run_ref'],
      properties: { run_ref: { type: 'string' } },
      additionalProperties: false,
    },
    exec_example: { action: 'team.tree', params: { run_ref: 'run_team_lead_04' } },
    cli_equivalent: 'pa team tree run_team_lead_04 --json',
    recovery_hint: 'Check synthesis_state before concluding a multi-agent workflow.',
  }),
  makeAction({
    action: 'playbook.list',
    domain: 'playbook',
    title: 'List Agent Team Collaboration Playbooks',
    summary: 'List built-in multi-stage Agent Team playbooks with role topologies and worktree policies.',
    mutating: false,
    idempotency_required: false,
    confirm_required: false,
    required_params: [],
    optional_params: [],
    input_schema: { type: 'object', properties: {}, additionalProperties: false },
    exec_example: { action: 'playbook.list', params: {} },
    cli_equivalent: 'pa team playbooks --json',
    recovery_hint: 'Pass playbook_id to team.dispatch or stage_id to subagent.handoff.',
  }),
  makeAction({
    action: 'template.list',
    domain: 'template',
    title: 'List Controlled Herdr Role Templates',
    summary: 'List controlled Herdr Core role templates (pa-lead, pa-researcher, pa-implementer, pa-reviewer, pa-verifier).',
    mutating: false,
    idempotency_required: false,
    confirm_required: false,
    required_params: [],
    optional_params: [],
    input_schema: { type: 'object', properties: {}, additionalProperties: false },
    exec_example: { action: 'template.list', params: {} },
    cli_equivalent: 'pa template list --json',
    recovery_hint: 'Use template name in team.dispatch or subagent.spawn.',
  }),
  makeAction({
    action: 'subagent.spawn',
    domain: 'subagent',
    title: 'Spawn Child Subagent Run (Depth <= 2)',
    summary:
      'Spawn a child subagent under an active parent Run with role, Herdr `--parent` linkage, and readonly or isolated worktree mode.',
    mutating: true,
    idempotency_required: true,
    confirm_required: false,
    required_params: ['parent_run_ref', 'brief'],
    optional_params: ['role', 'bot_ref', 'template_name', 'worktree_mode', 'branch'],
    input_schema: {
      type: 'object',
      required: ['parent_run_ref', 'brief'],
      properties: {
        parent_run_ref: { type: 'string' },
        brief: { type: 'string' },
        role: { type: 'string', enum: ['researcher', 'implementer', 'reviewer', 'verifier'] },
        bot_ref: { type: 'string' },
        template_name: { type: 'string' },
        worktree_mode: { type: 'string', enum: ['none', 'inherit_readonly', 'isolated_worktree'] },
        branch: { type: 'string' },
      },
      additionalProperties: false,
    },
    exec_example: {
      action: 'subagent.spawn',
      params: {
        parent_run_ref: 'run_team_lead_04',
        brief: 'Implement slice in isolated worktree',
        role: 'implementer',
        worktree_mode: 'isolated_worktree',
        branch: 'feature/slice-impl',
      },
      idempotency_key: 'idem_sub_spawn_01',
    },
    cli_equivalent:
      'pa run spawn run_team_lead_04 --role implementer --brief "Implement slice in isolated worktree" --worktree isolated_worktree --branch feature/slice-impl --idempotency-key idem_sub_spawn_01 --json',
    recovery_hint:
      'Max subagent depth is 2 (lead -> worker -> reviewer/verifier). If subagent_depth_exceeded, spawn from the parent lead or worker instead.',
  }),
  makeAction({
    action: 'subagent.handoff',
    domain: 'subagent',
    title: 'Record Structured Stage Handoff & Optionally Spawn Next Stage',
    summary:
      'Create an immutable TeamHandoffPacket (`assistant.team_handoff.v1`) from a Run with findings, worktree/checkpoint refs, and optionally spawn the next stage subagent.',
    mutating: true,
    idempotency_required: true,
    confirm_required: false,
    required_params: ['from_run_ref', 'to_role', 'summary'],
    optional_params: [
      'stage_id',
      'findings',
      'next_actions',
      'checkpoint_ref',
      'artifact_refs',
      'spawn_next',
      'next_brief',
      'next_worktree_mode',
      'next_branch',
    ],
    input_schema: {
      type: 'object',
      required: ['from_run_ref', 'to_role', 'summary'],
      properties: {
        from_run_ref: { type: 'string' },
        to_role: { type: 'string', enum: ['lead', 'researcher', 'implementer', 'reviewer', 'verifier'] },
        stage_id: { type: 'string' },
        summary: { type: 'string' },
        findings: { type: 'array', items: { type: 'string' } },
        next_actions: { type: 'array', items: { type: 'string' } },
        checkpoint_ref: { type: 'string' },
        artifact_refs: { type: 'array', items: { type: 'string' } },
        spawn_next: { type: 'boolean' },
        next_brief: { type: 'string' },
        next_worktree_mode: { type: 'string', enum: ['none', 'inherit_readonly', 'isolated_worktree'] },
        next_branch: { type: 'string' },
      },
      additionalProperties: false,
    },
    exec_example: {
      action: 'subagent.handoff',
      params: {
        from_run_ref: 'run_sub_research_05',
        to_role: 'reviewer',
        summary: 'Completed implementation and captured hidden-ref checkpoint',
        findings: ['All 113 tests pass', 'No branch commit pollution'],
        next_actions: ['Verify diff in readonly worktree'],
        spawn_next: true,
      },
      idempotency_key: 'idem_handoff_01',
    },
    cli_equivalent:
      'pa run handoff run_sub_research_05 --to-role reviewer --summary "Completed implementation" --spawn-next --idempotency-key idem_handoff_01 --json',
    recovery_hint: 'Use team.tree to inspect all recorded handoff packets for the root lead run.',
  }),
  makeAction({
    action: 'run.steer',
    domain: 'run',
    title: 'Steer Active Run Mid-Flight (`hc send`)',
    summary: 'Send a mid-run steering instruction to an active Run or Herdr terminal without restarting the session.',
    mutating: true,
    idempotency_required: true,
    confirm_required: false,
    required_params: ['run_ref', 'message'],
    optional_params: ['reason'],
    input_schema: {
      type: 'object',
      required: ['run_ref', 'message'],
      properties: {
        run_ref: { type: 'string' },
        message: { type: 'string' },
        reason: { type: 'string' },
      },
      additionalProperties: false,
    },
    exec_example: {
      action: 'run.steer',
      params: { run_ref: 'run_sub_research_05', message: 'Focus on error recovery contracts first' },
      idempotency_key: 'idem_steer_01',
    },
    cli_equivalent:
      'pa run steer run_sub_research_05 --message "Focus on error recovery contracts first" --idempotency-key idem_steer_01 --json',
    recovery_hint: 'Only active (accepted/running/waiting_approval) runs can be steered.',
  }),
  makeAction({
    action: 'run.wait',
    domain: 'run',
    title: 'Wait / Poll Run & Subagent Settlement (`hc wait`)',
    summary: 'Check whether a Run or its child subagents (`self` | `children_any` | `children_all`) have settled.',
    mutating: false,
    idempotency_required: false,
    confirm_required: false,
    required_params: ['run_ref'],
    optional_params: ['mode'],
    input_schema: {
      type: 'object',
      required: ['run_ref'],
      properties: {
        run_ref: { type: 'string' },
        mode: { type: 'string', enum: ['self', 'children_any', 'children_all'] },
      },
      additionalProperties: false,
    },
    exec_example: { action: 'run.wait', params: { run_ref: 'run_team_lead_04', mode: 'children_all' } },
    cli_equivalent: 'pa run wait run_team_lead_04 --mode children_all --json',
    recovery_hint: 'If any child is in unknown status, reconcile that child before final synthesis.',
  }),
  makeAction({
    action: 'run.reconcile',
    domain: 'run',
    title: 'Reconcile Unknown Run',
    summary: 'Reconcile a Run in `unknown` status against runtime / Herdr Core truth without re-executing mutations.',
    mutating: true,
    idempotency_required: false,
    confirm_required: false,
    required_params: ['run_ref'],
    optional_params: [],
    input_schema: {
      type: 'object',
      required: ['run_ref'],
      properties: { run_ref: { type: 'string' } },
      additionalProperties: false,
    },
    exec_example: { action: 'run.reconcile', params: { run_ref: 'run_unknown_02' } },
    cli_equivalent: 'pa run reconcile run_unknown_02 --json',
    recovery_hint: 'Never re-dispatch an unknown Run; always reconcile first.',
  }),
  makeAction({
    action: 'run.events',
    domain: 'run',
    title: 'Run Event Spine',
    summary: 'Read the `assistant.run_event.v1` view of a Run and its child Runs (metadata only; bodies stay in local evidence blobs).',
    mutating: false,
    idempotency_required: false,
    confirm_required: false,
    required_params: ['run_ref'],
    optional_params: ['kind'],
    input_schema: {
      type: 'object',
      required: ['run_ref'],
      properties: { run_ref: { type: 'string' }, kind: { type: 'string' } },
      additionalProperties: false,
    },
    exec_example: { action: 'run.events', params: { run_ref: 'run_team_lead_04' } },
    cli_equivalent: 'pa run events run_team_lead_04 --events',
    recovery_hint: 'An open observability.gap means Herdr was disconnected; the Run status is unchanged and transcript backfill may fill the gap within 15 minutes of the terminal state.',
  }),
  makeAction({
    action: 'brief.submit',
    domain: 'brief',
    title: 'Submit brief.v1',
    summary: 'Validate an `assistant.brief.v1` Markdown brief (6 required sections, allowlisted acceptance commands), compute its digest and open a Tier 1 dispatch Approval.',
    mutating: true,
    idempotency_required: true,
    confirm_required: false,
    required_params: ['markdown'],
    optional_params: ['parent_run_ref', 'goal_ref', 'team_ref'],
    input_schema: {
      type: 'object',
      required: ['markdown'],
      properties: { markdown: { type: 'string' }, parent_run_ref: { type: 'string' }, goal_ref: { type: 'string' }, team_ref: { type: 'string' } },
      additionalProperties: false,
    },
    exec_example: { action: 'brief.submit', params: { markdown: '---\nschema: assistant.brief.v1\n…' }, idempotency_key: 'idem_brief_1' },
    cli_equivalent: 'pa brief submit ./brief.md --goal goal_weekly_ops_01 --json',
    recovery_hint: 'On 400 brief_section_missing, add the sections listed in details.missing and resubmit.',
  }),
  makeAction({
    action: 'brief.show',
    domain: 'brief',
    title: 'Show brief',
    summary: 'Show a brief with its state, Run, WorktreeLease, ExecutionReceipts and merge gate.',
    mutating: false,
    idempotency_required: false,
    confirm_required: false,
    required_params: ['brief_ref'],
    optional_params: [],
    input_schema: {
      type: 'object',
      required: ['brief_ref'],
      properties: { brief_ref: { type: 'string' } },
      additionalProperties: false,
    },
    exec_example: { action: 'brief.show', params: { brief_ref: 'brf_example' } },
    cli_equivalent: 'pa brief show brf_example --explain',
    recovery_hint: 'A brief in unknown needs reconcile; needs_owner means three red rounds and a human takes over.',
  }),
  makeAction({
    action: 'runtime.probe',
    domain: 'runtime',
    title: 'Probe Runtime Capabilities',
    summary: 'Probe a runtime driver and return its real capabilities (events, gateway wires, cancel, trust tier).',
    mutating: false,
    idempotency_required: false,
    confirm_required: false,
    required_params: ['runtime_ref'],
    optional_params: [],
    input_schema: {
      type: 'object',
      required: ['runtime_ref'],
      properties: { runtime_ref: { type: 'string' } },
      additionalProperties: false,
    },
    exec_example: { action: 'runtime.probe', params: { runtime_ref: 'rt_pa_native' } },
    cli_equivalent: 'pa runtime probe rt_pa_native --json',
    recovery_hint: 'A runtime with an empty gateway_wire is unavailable for real model Runs (gateway_unsupported).',
  }),
  makeAction({
    action: 'stats.board',
    domain: 'stats',
    title: 'Local Usage Board',
    summary: 'Local per-Bot × day usage board (`assistant.usage_board.v1`); unknown cost is counted separately and never shown as 0.',
    mutating: false,
    idempotency_required: false,
    confirm_required: false,
    required_params: [],
    optional_params: ['range'],
    input_schema: {
      type: 'object',
      properties: { range: { type: 'string', enum: ['7d', '30d'] } },
      additionalProperties: false,
    },
    exec_example: { action: 'stats.board', params: { range: '7d' } },
    cli_equivalent: 'pa stats board --range 7d --json',
    recovery_hint: 'success_rate is null when a day has no finished Runs.',
  }),
  makeAction({
    action: 'gateway.tokens',
    domain: 'gateway',
    title: 'List Gateway Tokens',
    summary: 'Read-only list of model gateway tokens (token_ref, scope, expires_at); tokens themselves are never shown and cannot be issued from CLI/MCP.',
    mutating: false,
    idempotency_required: false,
    confirm_required: false,
    required_params: [],
    optional_params: [],
    input_schema: { type: 'object', properties: {}, additionalProperties: false },
    exec_example: { action: 'gateway.tokens', params: {} },
    cli_equivalent: 'pa gateway tokens --json',
    recovery_hint: 'Tokens are revoked when the Run ends and all become invalid when the control plane restarts.',
  }),
  makeAction({
    action: 'worktree.list',
    domain: 'worktree',
    title: 'List Product Worktree Leases',
    summary: 'List all managed Git worktree leases (`~/.herdr/worktrees/<repo>/<branch>`) and writer/reader locks.',
    mutating: false,
    idempotency_required: false,
    confirm_required: false,
    required_params: [],
    optional_params: [],
    input_schema: { type: 'object', properties: {}, additionalProperties: false },
    exec_example: { action: 'worktree.list', params: {} },
    cli_equivalent: 'pa worktree list --json',
    recovery_hint: 'Inspect active_writer_run_ref and dirty_file_count before cleanup.',
  }),
  makeAction({
    action: 'worktree.cleanup',
    domain: 'worktree',
    title: 'Three-Step Safe Worktree Cleanup',
    summary:
      'Prune a released worktree after verifying zero active locks, zero dirty files (unless force_discard_dirty), and zero unmerged commits (ahead_count == 0).',
    mutating: true,
    idempotency_required: false,
    confirm_required: false,
    required_params: ['worktree_ref'],
    optional_params: ['force_discard_dirty'],
    input_schema: {
      type: 'object',
      required: ['worktree_ref'],
      properties: {
        worktree_ref: { type: 'string' },
        force_discard_dirty: { type: 'boolean' },
      },
      additionalProperties: false,
    },
    exec_example: { action: 'worktree.cleanup', params: { worktree_ref: 'wt_seed_research_01' } },
    cli_equivalent: 'pa worktree cleanup wt_seed_research_01 --json',
    recovery_hint:
      '409 worktree_busy means an active run holds the lease; 409 worktree_unmerged means commits must be merged or inspected first.',
  }),
  makeAction({
    action: 'checkpoint.create',
    domain: 'checkpoint',
    title: 'Capture Hidden Git Ref Checkpoint (`refs/pa/checkpoints/<run>/<seq>`)',
    summary:
      'Capture a pollution-free Git tree checkpoint and attributed diff for a Run without adding commits to the user branch.',
    mutating: true,
    idempotency_required: true,
    confirm_required: false,
    required_params: ['run_ref'],
    optional_params: ['label'],
    input_schema: {
      type: 'object',
      required: ['run_ref'],
      properties: {
        run_ref: { type: 'string' },
        label: { type: 'string' },
      },
      additionalProperties: false,
    },
    exec_example: {
      action: 'checkpoint.create',
      params: { run_ref: 'run_team_lead_04', label: 'Pre-review snapshot' },
      idempotency_key: 'idem_chk_01',
    },
    cli_equivalent: 'pa checkpoint create run_team_lead_04 --label "Pre-review snapshot" --idempotency-key idem_chk_01 --json',
    recovery_hint: 'Run must have an associated worktree_ref.',
  }),
  makeAction({
    action: 'checkpoint.restore',
    domain: 'checkpoint',
    title: 'Restore Worktree to Hidden Ref Checkpoint',
    summary: 'Restore a worktree to a captured checkpoint tree (requires server-issued confirm_digest).',
    mutating: true,
    idempotency_required: true,
    confirm_required: true,
    required_params: ['checkpoint_ref'],
    optional_params: ['confirm_digest'],
    input_schema: {
      type: 'object',
      required: ['checkpoint_ref'],
      properties: {
        checkpoint_ref: { type: 'string' },
        confirm_digest: { type: 'string' },
      },
      additionalProperties: false,
    },
    exec_example: {
      action: 'checkpoint.restore',
      params: { checkpoint_ref: 'chk_seed_01' },
      idempotency_key: 'idem_chk_restore_01',
    },
    cli_equivalent: 'pa checkpoint restore chk_seed_01 --idempotency-key idem_chk_restore_01 --json',
    recovery_hint: 'Call once without confirm_digest to receive the server-issued confirm_digest, then confirm.',
  }),
  makeAction({
    action: 'triage.list',
    domain: 'triage',
    title: 'List Inbox Attention Triage Items (`needs_you`)',
    summary: 'List server-authoritative attention items across runs and Herdr panes with settled/snoozed states.',
    mutating: false,
    idempotency_required: false,
    confirm_required: false,
    required_params: [],
    optional_params: ['needs_you_only'],
    input_schema: {
      type: 'object',
      properties: { needs_you_only: { type: 'boolean' } },
      additionalProperties: false,
    },
    exec_example: { action: 'triage.list', params: { needs_you_only: true } },
    cli_equivalent: 'pa triage list --needs-you --json',
    recovery_hint: 'Use triage.settle or triage.snooze to clear acknowledged items from the operator inbox.',
  }),
  makeAction({
    action: 'steward.set_bot',
    domain: 'bot',
    title: 'Set Steward Bot',
    summary: 'Make any owned bot the steward (bot_ref null reverts to the default steward bot). The steward follows that bot runtime_ref.',
    mutating: true,
    idempotency_required: true,
    confirm_required: false,
    required_params: ["bot_ref"],
    optional_params: [],
    input_schema: { type: 'object', required: ["bot_ref"], properties: { bot_ref: { type: ['string', 'null'] } }, additionalProperties: false },
    exec_example: { action: 'steward.set_bot', params: { bot_ref: 'bot_1' } , idempotency_key: 'idem_steward_set_bot_01' },
    cli_equivalent: 'pa steward bot <bot_ref|null> --idempotency-key <key>',
    recovery_hint: 'See docs/handoffs/frontend-phase2-resident-inbox-contract.md for result shapes and error codes.',
  }),
  makeAction({
    action: 'inbox.list',
    domain: 'inbox',
    title: 'List Result Inbox',
    summary: 'Aggregate unseen run results, artifacts, pending approvals and review_needed todos with read/unread state.',
    mutating: false,
    idempotency_required: false,
    confirm_required: false,
    required_params: [],
    optional_params: ["state", "kind", "limit"],
    input_schema: { type: 'object', required: [], properties: { state: { type: 'string', enum: ['unread', 'all'] }, kind: { type: 'string', enum: ['run_result', 'artifact', 'approval', 'todo_review', 'stage_gate', 'check_failed', 'budget'] }, limit: { type: 'number' } }, additionalProperties: false },
    exec_example: { action: 'inbox.list', params: { state: 'unread' } },
    cli_equivalent: 'pa inbox list --json',
    recovery_hint: 'See docs/handoffs/frontend-phase2-resident-inbox-contract.md for result shapes and error codes.',
  }),
  makeAction({
    action: 'inbox.mark_read',
    domain: 'inbox',
    title: 'Mark Inbox Items Read',
    summary: 'Mark run/artifact inbox items read (or unread). Approvals and todo reviews need a decision and are skipped.',
    mutating: true,
    idempotency_required: true,
    confirm_required: false,
    required_params: [],
    optional_params: ["item_ids", "all", "read"],
    input_schema: { type: 'object', required: [], properties: { item_ids: { type: 'array', items: { type: 'string' } }, all: { type: 'boolean' }, read: { type: 'boolean' } }, additionalProperties: false },
    exec_example: { action: 'inbox.mark_read', params: { all: true } , idempotency_key: 'idem_inbox_mark_read_01' },
    cli_equivalent: 'pa inbox read --all --idempotency-key <key> --json',
    recovery_hint: 'See docs/handoffs/frontend-phase2-resident-inbox-contract.md for result shapes and error codes.',
  }),
  makeAction({
    action: 'notice.list',
    domain: 'inbox',
    title: 'List Notifications',
    summary: 'In-app notifications with severity and read/unread state.',
    mutating: false,
    idempotency_required: false,
    confirm_required: false,
    required_params: [],
    optional_params: ["unread_only", "limit"],
    input_schema: { type: 'object', required: [], properties: { unread_only: { type: 'boolean' }, limit: { type: 'number' } }, additionalProperties: false },
    exec_example: { action: 'notice.list', params: { unread_only: true } },
    cli_equivalent: 'pa notice list --json',
    recovery_hint: 'See docs/handoffs/frontend-phase2-resident-inbox-contract.md for result shapes and error codes.',
  }),
  makeAction({
    action: 'notice.mark_read',
    domain: 'inbox',
    title: 'Mark Notifications Read',
    summary: 'Mark in-app notifications read or unread.',
    mutating: true,
    idempotency_required: false,
    confirm_required: false,
    required_params: [],
    optional_params: ["ids", "all", "read"],
    input_schema: { type: 'object', required: [], properties: { ids: { type: 'array', items: { type: 'string' } }, all: { type: 'boolean' }, read: { type: 'boolean' } }, additionalProperties: false },
    exec_example: { action: 'notice.mark_read', params: { all: true } },
    cli_equivalent: 'pa notice read --all --json',
    recovery_hint: 'See docs/handoffs/frontend-phase2-resident-inbox-contract.md for result shapes and error codes.',
  }),
  makeAction({
    action: 'bot.resident.set',
    domain: 'bot',
    title: 'Configure Resident Bot',
    summary: 'Enable/disable a resident bot and set its wake-up interval and prompt; resident=null removes the config.',
    mutating: true,
    idempotency_required: false,
    confirm_required: false,
    required_params: ["bot_ref"],
    optional_params: ["enabled", "interval_minutes", "prompt", "remove", "run_now"],
    input_schema: { type: 'object', required: ["bot_ref"], properties: { bot_ref: { type: 'string' }, enabled: { type: 'boolean' }, interval_minutes: { type: 'number' }, prompt: { type: 'string' }, remove: { type: 'boolean' }, run_now: { type: 'boolean' } }, additionalProperties: false },
    exec_example: { action: 'bot.resident.set', params: { bot_ref: 'bot_1', enabled: true, interval_minutes: 60, prompt: 'Check inbox and summarise' } },
    cli_equivalent: 'pa bot resident <bot_ref> --json',
    recovery_hint: 'See docs/handoffs/frontend-phase2-resident-inbox-contract.md for result shapes and error codes.',
  }),
  makeAction({
    action: 'bot.archive',
    domain: 'bot',
    title: 'Archive Bot (soft retire)',
    summary: 'Soft-retire a bot. Refused while it has active runs or is the steward.',
    mutating: true,
    idempotency_required: true,
    confirm_required: false,
    required_params: ["bot_ref"],
    optional_params: [],
    input_schema: { type: 'object', required: ["bot_ref"], properties: { bot_ref: { type: 'string' } }, additionalProperties: false },
    exec_example: { action: 'bot.archive', params: { bot_ref: 'bot_1' } , idempotency_key: 'idem_bot_archive_01' },
    cli_equivalent: 'pa bot archive <bot_ref> --idempotency-key <key> --json',
    recovery_hint: 'See docs/handoffs/frontend-phase2-resident-inbox-contract.md for result shapes and error codes.',
  }),
  makeAction({
    action: 'bot.restore',
    domain: 'bot',
    title: 'Restore Archived Bot',
    summary: 'Restore a soft-retired bot.',
    mutating: true,
    idempotency_required: true,
    confirm_required: false,
    required_params: ["bot_ref"],
    optional_params: [],
    input_schema: { type: 'object', required: ["bot_ref"], properties: { bot_ref: { type: 'string' } }, additionalProperties: false },
    exec_example: { action: 'bot.restore', params: { bot_ref: 'bot_1' } , idempotency_key: 'idem_bot_restore_01' },
    cli_equivalent: 'pa bot restore <bot_ref> --idempotency-key <key> --json',
    recovery_hint: 'See docs/handoffs/frontend-phase2-resident-inbox-contract.md for result shapes and error codes.',
  }),
  makeAction({
    action: 'bot.continuity.get',
    domain: 'bot',
    title: 'Bot Continuity Digest',
    summary: 'Cross-session view of one bot: fork lineage sessions, handoffs in/out, memory grants in/out and the team seats it holds. Redacted while the device is locked.',
    mutating: false,
    idempotency_required: false,
    confirm_required: false,
    required_params: ["bot_ref"],
    optional_params: [],
    input_schema: { type: 'object', required: ["bot_ref"], properties: { bot_ref: { type: 'string' } }, additionalProperties: false },
    exec_example: { action: 'bot.continuity.get', params: { bot_ref: 'bot_1' } },
    cli_equivalent: 'pa bot continuity <bot_ref> --json',
    recovery_hint: 'See openspec/changes/lares-bots-teams-split-v1 for result shapes and error codes.',
  }),
  makeAction({
    action: 'bot.handoff',
    domain: 'bot',
    title: 'Hand Off Bot Session',
    summary: 'Carry a bot session elsewhere: continue (same fork lineage, auto-accepted), handoff (another bot, pending until it accepts) or escalate (a team, auto-accepted). Summary defaults to the recent turns; no model call.',
    mutating: true,
    idempotency_required: true,
    confirm_required: false,
    required_params: ["bot_ref", "mode", "to_ref"],
    optional_params: ["to_kind", "summary", "from_message_ref"],
    input_schema: { type: 'object', required: ["bot_ref", "mode", "to_ref"], properties: { bot_ref: { type: 'string' }, mode: { type: 'string', enum: ['continue', 'handoff', 'escalate'] }, to_ref: { type: 'string' }, to_kind: { type: 'string', enum: ['bot', 'team'] }, summary: { type: 'string' }, from_message_ref: { type: 'string' } }, additionalProperties: false },
    exec_example: { action: 'bot.handoff', params: { bot_ref: 'bot_1', mode: 'handoff', to_ref: 'bot_2' }, idempotency_key: 'idem_bot_handoff_01' },
    cli_equivalent: 'pa bot handoff <bot_ref> <mode> <to_ref> --idempotency-key <key> --json',
    recovery_hint: 'See openspec/changes/lares-bots-teams-split-v1 for result shapes and error codes.',
  }),
  makeAction({
    action: 'bot.handoff.decide',
    domain: 'bot',
    title: 'Accept or Decline Bot Handoff',
    summary: 'The target bot accepts or declines a pending cross-bot handoff. Accepted summaries are carried into its next replies.',
    mutating: true,
    idempotency_required: false,
    confirm_required: false,
    required_params: ["bot_ref", "handoff_ref", "decision"],
    optional_params: [],
    input_schema: { type: 'object', required: ["bot_ref", "handoff_ref", "decision"], properties: { bot_ref: { type: 'string' }, handoff_ref: { type: 'string' }, decision: { type: 'string', enum: ['accept', 'decline'] } }, additionalProperties: false },
    exec_example: { action: 'bot.handoff.decide', params: { bot_ref: 'bot_2', handoff_ref: 'bho_1', decision: 'accept' } },
    cli_equivalent: 'pa bot handoff decide <bot_ref> <handoff_ref> <decision> --json',
    recovery_hint: 'See openspec/changes/lares-bots-teams-split-v1 for result shapes and error codes.',
  }),
  makeAction({
    action: 'bot.memory.grant',
    domain: 'bot',
    title: 'Grant Bot Memory',
    summary: 'Share one memory with another bot: read (visible, not copied) or copy (an independent copy removed again on revoke).',
    mutating: true,
    idempotency_required: false,
    confirm_required: false,
    required_params: ["bot_ref", "memory_ref", "to_bot_ref"],
    optional_params: ["scope"],
    input_schema: { type: 'object', required: ["bot_ref", "memory_ref", "to_bot_ref"], properties: { bot_ref: { type: 'string' }, memory_ref: { type: 'string' }, to_bot_ref: { type: 'string' }, scope: { type: 'string', enum: ['read', 'copy'] } }, additionalProperties: false },
    exec_example: { action: 'bot.memory.grant', params: { bot_ref: 'bot_1', memory_ref: 'mem_1', to_bot_ref: 'bot_2', scope: 'read' } },
    cli_equivalent: 'pa bot memory grant <bot_ref> <memory_ref> <to_bot_ref> --json',
    recovery_hint: 'See openspec/changes/lares-bots-teams-split-v1 for result shapes and error codes.',
  }),
  makeAction({
    action: 'bot.memory.revoke',
    domain: 'bot',
    title: 'Revoke Bot Memory Grant',
    summary: 'Revoke a memory grant from either side; a copy grant also deletes the copied memory.',
    mutating: true,
    idempotency_required: false,
    confirm_required: false,
    required_params: ["bot_ref", "grant_ref"],
    optional_params: [],
    input_schema: { type: 'object', required: ["bot_ref", "grant_ref"], properties: { bot_ref: { type: 'string' }, grant_ref: { type: 'string' } }, additionalProperties: false },
    exec_example: { action: 'bot.memory.revoke', params: { bot_ref: 'bot_1', grant_ref: 'mgr_1' } },
    cli_equivalent: 'pa bot memory revoke <bot_ref> <grant_ref> --json',
    recovery_hint: 'See openspec/changes/lares-bots-teams-split-v1 for result shapes and error codes.',
  }),
  makeAction({
    action: 'queue.lanes',
    domain: 'bot',
    title: 'Queue Lanes',
    summary: 'List per-bot run lanes (running, queued, limits) plus the owner-wide concurrency cap.',
    mutating: false,
    idempotency_required: false,
    confirm_required: false,
    required_params: [],
    optional_params: [],
    input_schema: { type: 'object', required: [], properties: {  }, additionalProperties: false },
    exec_example: { action: 'queue.lanes', params: {} },
    cli_equivalent: 'pa queue lanes --json',
    recovery_hint: 'See docs/handoffs/frontend-queue-concurrency-contract.md for result shapes and error codes.',
  }),
  makeAction({
    action: 'queue.set_concurrency',
    domain: 'bot',
    title: 'Set Bot Concurrency',
    summary: 'Set a bot max parallel runs (1..8) and/or queue limit (1..64).',
    mutating: true,
    idempotency_required: true,
    confirm_required: false,
    required_params: ["bot_ref"],
    optional_params: ["max_concurrent_runs","queue_limit"],
    input_schema: { type: 'object', required: ["bot_ref"], properties: { bot_ref: { type: 'string' }, max_concurrent_runs: { type: 'number' }, queue_limit: { type: 'number' } }, additionalProperties: false },
    exec_example: { action: 'queue.set_concurrency', params: { bot_ref: 'bot_1', max_concurrent_runs: 2 } , idempotency_key: 'idem_queue_set_concurrency_01' },
    cli_equivalent: 'pa queue set-concurrency --idempotency-key <key> --json',
    recovery_hint: 'See docs/handoffs/frontend-queue-concurrency-contract.md for result shapes and error codes.',
  }),
  makeAction({
    action: 'queue.pause',
    domain: 'bot',
    title: 'Pause Bot Queue',
    summary: 'Stop a bot from starting queued runs until resumed.',
    mutating: true,
    idempotency_required: true,
    confirm_required: false,
    required_params: ["bot_ref"],
    optional_params: [],
    input_schema: { type: 'object', required: ["bot_ref"], properties: { bot_ref: { type: 'string' } }, additionalProperties: false },
    exec_example: { action: 'queue.pause', params: { bot_ref: 'bot_1' } , idempotency_key: 'idem_queue_pause_01' },
    cli_equivalent: 'pa queue pause --idempotency-key <key> --json',
    recovery_hint: 'See docs/handoffs/frontend-queue-concurrency-contract.md for result shapes and error codes.',
  }),
  makeAction({
    action: 'queue.resume',
    domain: 'bot',
    title: 'Resume Bot Queue',
    summary: 'Resume a paused bot queue and drain waiting runs.',
    mutating: true,
    idempotency_required: true,
    confirm_required: false,
    required_params: ["bot_ref"],
    optional_params: [],
    input_schema: { type: 'object', required: ["bot_ref"], properties: { bot_ref: { type: 'string' } }, additionalProperties: false },
    exec_example: { action: 'queue.resume', params: { bot_ref: 'bot_1' } , idempotency_key: 'idem_queue_resume_01' },
    cli_equivalent: 'pa queue resume --idempotency-key <key> --json',
    recovery_hint: 'See docs/handoffs/frontend-queue-concurrency-contract.md for result shapes and error codes.',
  }),
  makeAction({
    action: 'queue.reorder',
    domain: 'bot',
    title: 'Reorder Queued Run',
    summary: 'Change priority (100|80|70|40|20) or move a queued run to front/back.',
    mutating: true,
    idempotency_required: true,
    confirm_required: false,
    required_params: ["run_ref"],
    optional_params: ["priority","position"],
    input_schema: { type: 'object', required: ["run_ref"], properties: { run_ref: { type: 'string' }, priority: { type: 'number' }, position: { type: 'string', enum: ['front','back'] } }, additionalProperties: false },
    exec_example: { action: 'queue.reorder', params: { run_ref: 'run_1', position: 'front' } , idempotency_key: 'idem_queue_reorder_01' },
    cli_equivalent: 'pa queue reorder --idempotency-key <key> --json',
    recovery_hint: 'See docs/handoffs/frontend-queue-concurrency-contract.md for result shapes and error codes.',
  }),
  makeAction({
    action: 'queue.cancel',
    domain: 'bot',
    title: 'Cancel Queued Run',
    summary: 'Cancel a run that is still waiting in a queue.',
    mutating: true,
    idempotency_required: true,
    confirm_required: false,
    required_params: ["run_ref"],
    optional_params: [],
    input_schema: { type: 'object', required: ["run_ref"], properties: { run_ref: { type: 'string' } }, additionalProperties: false },
    exec_example: { action: 'queue.cancel', params: { run_ref: 'run_1' } , idempotency_key: 'idem_queue_cancel_01' },
    cli_equivalent: 'pa queue cancel --idempotency-key <key> --json',
    recovery_hint: 'See docs/handoffs/frontend-queue-concurrency-contract.md for result shapes and error codes.',
  }),
  makeAction({
    action: 'todo.reassign',
    domain: 'run',
    title: 'Reassign Todo',
    summary: 'Move a task to another bot/team and dispatch it; cancels the previous queued run by default.',
    mutating: true,
    idempotency_required: true,
    confirm_required: false,
    required_params: ["todo_ref","assignee"],
    optional_params: ["cancel_previous","cancel_running"],
    input_schema: { type: 'object', required: ["todo_ref","assignee"], properties: { todo_ref: { type: 'string' }, assignee: { type: 'object', properties: { kind: { type: 'string', enum: ['bot','team'] }, ref: { type: 'string' } }, required: ['kind','ref'] }, cancel_previous: { type: 'boolean' }, cancel_running: { type: 'boolean' } }, additionalProperties: false },
    exec_example: { action: 'todo.reassign', params: { todo_ref: 'todo_1', assignee: { kind: 'bot', ref: 'bot_2' } } },
    cli_equivalent: 'pa todo reassign --idempotency-key <key> --json',
    recovery_hint: 'See docs/handoffs/frontend-queue-concurrency-contract.md for result shapes and error codes.',
  }),
  makeAction({
    action: 'todo.bulk_dispatch',
    domain: 'run',
    title: 'Bulk Dispatch Todos',
    summary: 'Dispatch up to 20 todos to one assignee; full queues and invalid items are skipped with reasons.',
    mutating: true,
    idempotency_required: true,
    confirm_required: false,
    required_params: ["todo_refs","assignee"],
    optional_params: [],
    input_schema: { type: 'object', required: ["todo_refs","assignee"], properties: { todo_refs: { type: 'array', items: { type: 'string' }, maxItems: 20 }, assignee: { type: 'object', properties: { kind: { type: 'string', enum: ['bot','team'] }, ref: { type: 'string' } }, required: ['kind','ref'] } }, additionalProperties: false },
    exec_example: { action: 'todo.bulk_dispatch', params: { todo_refs: ['todo_1'], assignee: { kind: 'bot', ref: 'bot_1' } } },
    cli_equivalent: 'pa todo bulk-dispatch --idempotency-key <key> --json',
    recovery_hint: 'See docs/handoffs/frontend-queue-concurrency-contract.md for result shapes and error codes.',
  }),
  makeAction({
    action: 'todo.suggest_assignees',
    domain: 'run',
    title: 'Suggest Assignees',
    summary: 'Rank bots for a todo by load, free slots, success rate and tag affinity.',
    mutating: false,
    idempotency_required: false,
    confirm_required: false,
    required_params: ["todo_ref"],
    optional_params: ["limit"],
    input_schema: { type: 'object', required: ["todo_ref"], properties: { todo_ref: { type: 'string' }, limit: { type: 'number' } }, additionalProperties: false },
    exec_example: { action: 'todo.suggest_assignees', params: { todo_ref: 'todo_1' } },
    cli_equivalent: 'pa todo suggest-assignees --json',
    recovery_hint: 'See docs/handoffs/frontend-queue-concurrency-contract.md for result shapes and error codes.',
  }),
  makeAction({
    action: 'team.overview',
    domain: 'team',
    title: 'Team Overview',
    summary: 'Teams with member vitals (lifecycle, success rate) filterable and sortable.',
    mutating: false,
    idempotency_required: false,
    confirm_required: false,
    required_params: [],
    optional_params: ["state", "lifecycle", "role", "min_success_rate", "sort"],
    input_schema: { type: 'object', required: [], properties: { state: { type: 'string' }, lifecycle: { type: 'string' }, role: { type: 'string' }, min_success_rate: { type: 'number' }, sort: { type: 'string' } }, additionalProperties: false },
    exec_example: { action: 'team.overview', params: { lifecycle: 'active' } },
    cli_equivalent: 'pa team overview --json',
    recovery_hint: 'See docs/handoffs/frontend-phase2-resident-inbox-contract.md for result shapes and error codes.',
  }),
  makeAction({
    action: 'team.recommend',
    domain: 'team',
    title: 'Recommend Team Members',
    summary: 'Rank active bots for a team/role from history; suggestion only, never mutates.',
    mutating: false,
    idempotency_required: false,
    confirm_required: false,
    required_params: [],
    optional_params: ["team_ref", "role", "query", "limit"],
    input_schema: { type: 'object', required: [], properties: { team_ref: { type: 'string' }, role: { type: 'string' }, query: { type: 'string' }, limit: { type: 'number' } }, additionalProperties: false },
    exec_example: { action: 'team.recommend', params: { role: 'researcher' } },
    cli_equivalent: 'pa team recommend --json',
    recovery_hint: 'See docs/handoffs/frontend-phase2-resident-inbox-contract.md for result shapes and error codes.',
  }),
  makeAction({
    action: 'triage.settle',
    domain: 'triage',
    title: 'Settle or Unsettle Triage Target (`hc label settled=<ms>:<turn>`)',
    summary: 'Mark a Run or Herdr pane as settled for the current turn, syncing `settled=<ms>:<turn>` to Herdr Core.',
    mutating: true,
    idempotency_required: false,
    confirm_required: false,
    required_params: ['target_kind', 'target_ref'],
    optional_params: ['settled'],
    input_schema: {
      type: 'object',
      required: ['target_kind', 'target_ref'],
      properties: {
        target_kind: { type: 'string', enum: ['run', 'pane'] },
        target_ref: { type: 'string' },
        settled: { type: 'boolean' },
      },
      additionalProperties: false,
    },
    exec_example: { action: 'triage.settle', params: { target_kind: 'pane', target_ref: 'pane_pa_research_03', settled: true } },
    cli_equivalent: 'pa triage settle pane pane_pa_research_03 --json',
    recovery_hint: 'Settled items automatically wake (`needs_you = true`) if a new turn or blocker occurs.',
  }),
  makeAction({
    action: 'triage.snooze',
    domain: 'triage',
    title: 'Snooze Triage Target (`hc label snoozed=<ms>`)',
    summary: 'Temporarily suppress `needs_you` for a Run or Herdr pane and sync `snoozed=<ms>` to Herdr Core.',
    mutating: true,
    idempotency_required: false,
    confirm_required: false,
    required_params: ['target_kind', 'target_ref'],
    optional_params: ['minutes', 'until'],
    input_schema: {
      type: 'object',
      required: ['target_kind', 'target_ref'],
      properties: {
        target_kind: { type: 'string', enum: ['run', 'pane'] },
        target_ref: { type: 'string' },
        minutes: { type: 'number' },
        until: { type: 'string' },
      },
      additionalProperties: false,
    },
    exec_example: { action: 'triage.snooze', params: { target_kind: 'pane', target_ref: 'pane_pa_research_03', minutes: 30 } },
    cli_equivalent: 'pa triage snooze pane pane_pa_research_03 --minutes 30 --json',
    recovery_hint: 'Pass minutes: 0 to clear an active snooze immediately.',
  }),
  makeAction({
    action: 'approval.decide',
    domain: 'approval',
    title: 'Approve or Decline Bubbled Request with Steering Feedback',
    summary:
      'Resolve a pending approval (`approved` | `denied`). Tier 2 approvals require caller-supplied `payload_digest` + `intent_revision` (read them via `approval.preview`, show them to the human); otherwise 412 `guard_required`. Providing `feedback` on `denied` steers the subagent and keeps it running.',
    mutating: true,
    idempotency_required: false,
    confirm_required: true,
    required_params: ['approval_ref', 'decision'],
    optional_params: ['feedback', 'payload_digest', 'intent_revision'],
    input_schema: {
      type: 'object',
      required: ['approval_ref', 'decision'],
      properties: {
        approval_ref: { type: 'string' },
        decision: { type: 'string', enum: ['approved', 'denied'] },
        feedback: { type: 'string' },
        payload_digest: { type: 'string' },
        intent_revision: { type: 'integer' },
      },
      additionalProperties: false,
    },
    exec_example: {
      action: 'approval.decide',
      params: {
        approval_ref: 'apr_outbound_01',
        decision: 'denied',
        feedback: 'Keep changes scoped to runtime adapter only; do not alter public routes.',
      },
    },
    cli_equivalent:
      'pa approval decide apr_outbound_01 --decision denied --feedback "Keep changes scoped to runtime adapter only" --json',
    recovery_hint: 'Declining with feedback automatically steers the subagent instead of terminating the run.',
  }),
  makeAction({
    action: 'approval.preview',
    domain: 'approval',
    title: 'Preview a Pending Approval Guard',
    summary: 'Read-only: returns payload_digest, intent_revision, risk tier, target and a short digest code for a pending Tier 2 approval, for the human to review before `approval.decide`.',
    mutating: false,
    idempotency_required: false,
    confirm_required: false,
    required_params: ['approval_ref'],
    optional_params: [],
    input_schema: { type: 'object', required: ['approval_ref'], properties: { approval_ref: { type: 'string' } }, additionalProperties: false },
    exec_example: { action: 'approval.preview', params: { approval_ref: 'apr_outbound_01' } },
    cli_equivalent: 'pa approval preview apr_outbound_01 --json',
    recovery_hint: 'Only pending approvals linked to a Tier 2 intent have a guard preview.',
  }),
  makeAction({
    action: 'proposal.create',
    domain: 'approval',
    title: 'Create Decision Proposal',
    summary: 'Create a structured decision proposal (`assistant.proposal.v1`) with 1-6 options and relative file/external-write impact.',
    mutating: true,
    idempotency_required: true,
    confirm_required: false,
    required_params: ['title', 'summary', 'proposer', 'options'],
    optional_params: ['proposal_ref', 'run_ref', 'bot_ref', 'team_ref', 'expires_at'],
    input_schema: {
      type: 'object',
      required: ['title', 'summary', 'proposer', 'options'],
      properties: {
        proposal_ref: { type: 'string' },
        title: { type: 'string' },
        summary: { type: 'string' },
        proposer: { type: 'object', properties: { kind: { type: 'string', enum: ['bot', 'agent', 'system'] }, ref: { type: 'string' } } },
        run_ref: { type: 'string' },
        bot_ref: { type: 'string' },
        team_ref: { type: 'string' },
        options: { type: 'array', items: { type: 'object' } },
        expires_at: { type: 'string' },
      },
      additionalProperties: false,
    },
    exec_example: {
      action: 'proposal.create',
      params: {
        title: '评审纪要同步方式',
        summary: '选择增量或全量同步',
        proposer: { kind: 'bot', ref: 'bot_research_lead' },
        options: [{ option_id: 'incremental', label: '增量同步', risk_tier: 'medium', recommended: true }],
      },
      idempotency_key: 'idem_prop_01',
    },
    cli_equivalent: 'pa proposal create --title "..." --summary "..." --json',
    recovery_hint: 'Check existing proposals with proposal.list.',
  }),
  makeAction({
    action: 'proposal.list',
    domain: 'approval',
    title: 'List Decision Proposals',
    summary: 'List decision proposals for the current owner, optionally filtered by status.',
    mutating: false,
    idempotency_required: false,
    confirm_required: false,
    required_params: [],
    optional_params: ['status'],
    input_schema: { type: 'object', properties: { status: { type: 'string' } }, additionalProperties: false },
    exec_example: { action: 'proposal.list', params: { status: 'pending' } },
    cli_equivalent: 'pa proposal list --status pending --json',
    recovery_hint: 'Use proposal.decide to resolve pending proposals.',
  }),
  makeAction({
    action: 'proposal.decide',
    domain: 'approval',
    title: 'Decide Proposal',
    summary: 'Accept, reject, or request revision on a pending proposal with Idempotency-Key and expected revision.',
    mutating: true,
    idempotency_required: true,
    confirm_required: true,
    required_params: ['proposal_ref', 'kind', 'expected_revision'],
    optional_params: ['option_id', 'reason'],
    input_schema: {
      type: 'object',
      required: ['proposal_ref', 'kind', 'expected_revision'],
      properties: {
        proposal_ref: { type: 'string' },
        kind: { type: 'string', enum: ['accept', 'reject', 'request_revision'] },
        option_id: { type: 'string' },
        reason: { type: 'string' },
        expected_revision: { type: 'integer' },
      },
      additionalProperties: false,
    },
    exec_example: {
      action: 'proposal.decide',
      params: { proposal_ref: 'prop_sync_strategy_01', kind: 'accept', option_id: 'incremental', expected_revision: 1 },
      idempotency_key: 'idem_prop_dec_01',
    },
    cli_equivalent: 'pa proposal decide prop_sync_strategy_01 --kind accept --option incremental --if-match 1 --idempotency-key idem_1 --json',
    recovery_hint: 'On 409 revision_conflict, refresh proposal.list and retry with latest revision.',
  }),
  makeAction({
    action: 'media.generate',
    domain: 'media',
    title: 'Submit Multimodal Image or Video Generation Job',
    summary:
      'Start an image (`eikona` `openai/gpt-image-2.5-sunburst`, single or `compare_3`) or dual-track video (`aigora_gateway` / `scaena_shot`) job with credit preflight.',
    mutating: true,
    idempotency_required: true,
    confirm_required: false,
    required_params: ['kind', 'prompt'],
    optional_params: ['route', 'mode', 'aspect_ratio', 'size', 'quality', 'duration_s', 'resolution', 'lane', 'reference_uris', 'scaena_binding', 'confirmed', 'bot_ref', 'team_ref'],
    input_schema: {
      type: 'object',
      required: ['kind', 'prompt'],
      properties: {
        kind: { type: 'string', enum: ['image', 'video_t2v', 'video_i2v'] },
        prompt: { type: 'string' },
        route: { type: 'string', enum: ['eikona', 'aigora_gateway', 'scaena_shot'] },
        mode: { type: 'string', enum: ['single', 'compare_3'] },
        aspect_ratio: { type: 'string', enum: ['1:1', '16:9', '9:16'] },
        size: { type: 'string' },
        quality: { type: 'string', enum: ['low', 'medium', 'high', 'auto'] },
        duration_s: { type: 'integer', enum: [5, 10, 15] },
        resolution: { type: 'string', enum: ['720p', '1080p'] },
        lane: { type: 'string', enum: ['fast', 'off_peak'] },
        reference_uris: { type: 'array', items: { type: 'string' } },
        scaena_binding: { type: 'object' },
        confirmed: { type: 'boolean' },
        bot_ref: { type: 'string' },
        team_ref: { type: 'string' },
      },
      additionalProperties: false,
    },
    exec_example: {
      action: 'media.generate',
      params: { kind: 'image', mode: 'compare_3', aspect_ratio: '9:16', prompt: '赛博古风漫剧女主设定三视图' },
      idempotency_key: 'idem_media_01',
    },
    cli_equivalent: 'pa media submit --kind image --mode compare_3 --aspect 9:16 --prompt "赛博古风漫剧女主设定三视图" --idempotency-key idem_media_01 --json',
    recovery_hint: 'Never pass size 2k or local client file paths; if status is unknown, call media.reconcile.',
  }),
  makeAction({
    action: 'media.reconcile',
    domain: 'media',
    title: 'Single-Step Reconcile Unknown Media Job',
    summary: 'Probe upstream Eikona/Aigora/Scaena status for an `unknown` media job without blind duplicate execution.',
    mutating: true,
    idempotency_required: false,
    confirm_required: false,
    required_params: ['job_ref'],
    optional_params: [],
    input_schema: { type: 'object', required: ['job_ref'], properties: { job_ref: { type: 'string' } }, additionalProperties: false },
    exec_example: { action: 'media.reconcile', params: { job_ref: 'mjob_01' } },
    cli_equivalent: 'pa media reconcile mjob_01 --json',
    recovery_hint: 'Only resubmit after reconcile returns confirmed_not_applied.',
  }),
  makeAction({
    action: 'media.adopt',
    domain: 'media',
    title: 'Adopt Winning Candidate from Compare-3 Image Job',
    summary: 'Mark one candidate (`cand_1`..`cand_3`) as adopted for downstream character anchor or storyboard binding.',
    mutating: true,
    idempotency_required: false,
    confirm_required: false,
    required_params: ['job_ref', 'candidate_id'],
    optional_params: [],
    input_schema: {
      type: 'object',
      required: ['job_ref', 'candidate_id'],
      properties: { job_ref: { type: 'string' }, candidate_id: { type: 'string' } },
      additionalProperties: false,
    },
    exec_example: { action: 'media.adopt', params: { job_ref: 'mjob_01', candidate_id: 'cand_2' } },
    cli_equivalent: 'pa media adopt mjob_01 --candidate cand_2 --json',
    recovery_hint: 'Inspect candidate IDs on the media job first.',
  }),
  makeAction({
    action: 'crew.session.create',
    domain: 'playbook',
    title: 'Create Scenario Crew Session (Manga-Drama / Screenplay / Office)',
    summary: 'Initialize a structured crew session with character anchors, storyboard shots, and beat sheet.',
    mutating: true,
    idempotency_required: false,
    confirm_required: false,
    required_params: ['title'],
    optional_params: ['scenario_id', 'thread_kind', 'thread_ref', 'space_ref'],
    input_schema: {
      type: 'object',
      required: ['title'],
      properties: {
        scenario_id: { type: 'string', enum: ['lares-scenario-manga-drama', 'lares-scenario-screenplay', 'lares-scenario-office-autopilot'] },
        title: { type: 'string' },
        thread_kind: { type: 'string', enum: ['bot', 'team'] },
        thread_ref: { type: 'string' },
        space_ref: { type: 'string' },
      },
      additionalProperties: false,
    },
    exec_example: { action: 'crew.session.create', params: { scenario_id: 'lares-scenario-manga-drama', title: 'EP01 雨夜对峙' } },
    cli_equivalent: 'pa crew create --scenario lares-scenario-manga-drama --title "EP01 雨夜对峙" --json',
    recovery_hint: 'Freeze lead character anchors with crew.anchor.freeze before batch video rendering.',
  }),
  makeAction({
    action: 'crew.anchor.freeze',
    domain: 'playbook',
    title: 'Freeze Lead Character Anchor Sheet',
    summary: 'Bind an Eikona/Lares artifact URI to a character anchor and mark it frozen to unlock consistent episode video rendering.',
    mutating: true,
    idempotency_required: false,
    confirm_required: false,
    required_params: ['session_ref', 'anchor_id', 'reference_uri'],
    optional_params: [],
    input_schema: {
      type: 'object',
      required: ['session_ref', 'anchor_id', 'reference_uri'],
      properties: {
        session_ref: { type: 'string' },
        anchor_id: { type: 'string' },
        reference_uri: { type: 'string' },
      },
      additionalProperties: false,
    },
    exec_example: {
      action: 'crew.anchor.freeze',
      params: { session_ref: 'crew_01', anchor_id: 'anchor_lead_1', reference_uri: 'eikona://artifact/lead_sheet_01' },
    },
    cli_equivalent: 'pa crew freeze crew_01 --anchor anchor_lead_1 --uri eikona://artifact/lead_sheet_01 --json',
    recovery_hint: 'URI must be eikona://artifact/<id> or art_<id>.',
  }),
  makeAction({
    action: 'crew.episode.render',
    domain: 'playbook',
    title: 'Batch Render Manga-Drama Episode Shots',
    summary: 'Render storyboard stills, Sonora voiceovers, and shot-bound videos once all lead character anchors are frozen.',
    mutating: true,
    idempotency_required: false,
    confirm_required: false,
    required_params: ['session_ref'],
    optional_params: ['lane', 'confirmed'],
    input_schema: {
      type: 'object',
      required: ['session_ref'],
      properties: {
        session_ref: { type: 'string' },
        lane: { type: 'string', enum: ['fast', 'off_peak'] },
        confirmed: { type: 'boolean' },
      },
      additionalProperties: false,
    },
    exec_example: { action: 'crew.episode.render', params: { session_ref: 'crew_01', lane: 'off_peak', confirmed: true } },
    cli_equivalent: 'pa crew render crew_01 --lane off_peak --confirm --json',
    recovery_hint: 'If 409 character_anchor_unfrozen is returned, call crew.anchor.freeze first.',
  }),
  makeAction({
    action: 'crew.shot.reroll',
    domain: 'playbook',
    title: 'Partial Slot Reroll on Single Storyboard Shot',
    summary: 'Regenerate only `still_frame`, `video_clip`, `voiceover`, or `dialogue` on one shot without disturbing other shots.',
    mutating: true,
    idempotency_required: false,
    confirm_required: false,
    required_params: ['session_ref', 'shot_id', 'slot'],
    optional_params: ['prompt_override', 'dialogue_override', 'confirmed'],
    input_schema: {
      type: 'object',
      required: ['session_ref', 'shot_id', 'slot'],
      properties: {
        session_ref: { type: 'string' },
        shot_id: { type: 'string' },
        slot: { type: 'string', enum: ['still_frame', 'video_clip', 'voiceover', 'dialogue'] },
        prompt_override: { type: 'string' },
        dialogue_override: { type: 'string' },
        confirmed: { type: 'boolean' },
      },
      additionalProperties: false,
    },
    exec_example: {
      action: 'crew.shot.reroll',
      params: { session_ref: 'crew_01', shot_id: 'shot_2', slot: 'video_clip', prompt_override: '推近特写', confirmed: true },
    },
    cli_equivalent: 'pa crew reroll crew_01 --shot shot_2 --slot video_clip --prompt "推近特写" --confirm --json',
    recovery_hint: 'Other shots and untouched slots remain unchanged.',
  }),
  makeAction({
    action: 'playbook.skillify',
    domain: 'playbook',
    title: 'Skillify Settled Run or Crew Session into Declarative SOP',
    summary: 'Extract a digest-locked declarative Skill markdown, optional PromptApp, and TasteRule candidate with zero executable code.',
    mutating: true,
    idempotency_required: true,
    confirm_required: false,
    required_params: ['source_kind', 'source_ref'],
    optional_params: ['name', 'lesson_rule', 'create_prompt_app'],
    input_schema: {
      type: 'object',
      required: ['source_kind', 'source_ref'],
      properties: {
        source_kind: { type: 'string', enum: ['run', 'crew_session', 'lesson'] },
        source_ref: { type: 'string' },
        name: { type: 'string' },
        lesson_rule: { type: 'string' },
        create_prompt_app: { type: 'boolean' },
      },
      additionalProperties: false,
    },
    exec_example: {
      action: 'playbook.skillify',
      params: { source_kind: 'crew_session', source_ref: 'crew_01', create_prompt_app: true },
      idempotency_key: 'idem_skillify_01',
    },
    cli_equivalent: 'pa crew skillify --source-kind crew_session --source-ref crew_01 --prompt-app --idempotency-key idem_skillify_01 --json',
    recovery_hint: 'Resulting manifest has executable_code=false and SHA-256 digest.',
  }),
  makeAction({
    action: 'pane.deck.get',
    domain: 'pane',
    title: 'Get Adaptive Context Pane Deck & 4D Ambient HUD',
    summary: 'Return recommended right-hand pane (`storyboard_cast`, `script_outline_diff`, `live_webapp_sandbox`, `bot_profile_compact`) and 4D HUD.',
    mutating: false,
    idempotency_required: false,
    confirm_required: false,
    required_params: ['thread_kind', 'thread_ref'],
    optional_params: ['space_ref'],
    input_schema: {
      type: 'object',
      required: ['thread_kind', 'thread_ref'],
      properties: {
        thread_kind: { type: 'string', enum: ['bot', 'team'] },
        thread_ref: { type: 'string' },
        space_ref: { type: 'string' },
      },
      additionalProperties: false,
    },
    exec_example: { action: 'pane.deck.get', params: { thread_kind: 'bot', thread_ref: 'bot_chief_of_staff' } },
    cli_equivalent: 'pa pane deck bot bot_chief_of_staff --json',
    recovery_hint: 'Unknown spend/credits in ambient_hud are null, never 0.',
  }),
  makeAction({
    action: 'pane.webapp.publish',
    domain: 'pane',
    title: 'Publish Sandboxed Dynamic WebApp (`allow-scripts` Only)',
    summary: 'Sanitize and host an interactive HTML dashboard/calculator with strict CSP, secret redaction, and read-only `lares:data-feed` bridge.',
    mutating: true,
    idempotency_required: true,
    confirm_required: false,
    required_params: ['title', 'html'],
    optional_params: ['thread_kind', 'thread_ref', 'data_feed'],
    input_schema: {
      type: 'object',
      required: ['title', 'html'],
      properties: {
        title: { type: 'string' },
        html: { type: 'string' },
        thread_kind: { type: 'string', enum: ['bot', 'team'] },
        thread_ref: { type: 'string' },
        data_feed: { type: 'object' },
      },
      additionalProperties: false,
    },
    exec_example: {
      action: 'pane.webapp.publish',
      params: { title: 'ROI 看板', html: '<div>Ready</div>', thread_kind: 'bot', thread_ref: 'bot_chief_of_staff' },
      idempotency_key: 'idem_webapp_01',
    },
    cli_equivalent: 'pa pane webapp-publish --title "ROI 看板" --html "<div>Ready</div>" --idempotency-key idem_webapp_01 --json',
    recovery_hint: 'External scripts and allow-same-origin are stripped/rejected fail-closed.',
  }),
  makeAction({
    action: 'pane.set',
    domain: 'pane',
    title: 'Set Agent Workspace Pane',
    summary: 'Create or update an agent-chosen pane (agent_markdown, agent_table, agent_chart, agent_file_tree, agent_webapp) in a bot/team workspace. Raw HTML is stripped; dynamic HTML only via agent_webapp sandbox.',
    mutating: true,
    idempotency_required: true,
    confirm_required: false,
    required_params: ["thread_ref", "kind"],
    optional_params: ["thread_kind", "pane_id", "title", "content", "pinned"],
    input_schema: { type: 'object', required: ["thread_ref", "kind"], properties: { thread_kind: { type: 'string', enum: ['bot', 'team'] }, thread_ref: { type: 'string' }, pane_id: { type: 'string' }, kind: { type: 'string', enum: ['agent_markdown', 'agent_table', 'agent_chart', 'agent_file_tree', 'agent_webapp'] }, title: { type: 'string' }, content: {}, pinned: { type: 'boolean' } }, additionalProperties: false },
    exec_example: { action: 'pane.set', params: { thread_kind: 'bot', thread_ref: 'bot_1', kind: 'agent_markdown', title: '进度', content: '# 今日进度' } , idempotency_key: 'idem_pane_set_01' },
    cli_equivalent: 'pa pane set --idempotency-key <key> --json',
    recovery_hint: 'See docs/handoffs/frontend-phase3-panes-stats-contract.md for result shapes and error codes.',
  }),
  makeAction({
    action: 'pane.layout',
    domain: 'pane',
    title: 'Arrange Agent Workspace Panes',
    summary: 'Reorder, pin, unpin or archive agent panes of one thread.',
    mutating: true,
    idempotency_required: true,
    confirm_required: false,
    required_params: ["thread_ref"],
    optional_params: ["thread_kind", "order", "pinned", "unpinned", "archive"],
    input_schema: { type: 'object', required: ["thread_ref"], properties: { thread_kind: { type: 'string', enum: ['bot', 'team'] }, thread_ref: { type: 'string' }, order: { type: 'array', items: { type: 'string' } }, pinned: { type: 'array', items: { type: 'string' } }, unpinned: { type: 'array', items: { type: 'string' } }, archive: { type: 'array', items: { type: 'string' } } }, additionalProperties: false },
    exec_example: { action: 'pane.layout', params: { thread_kind: 'bot', thread_ref: 'bot_1', order: ['apane_1'] } , idempotency_key: 'idem_pane_layout_01' },
    cli_equivalent: 'pa pane layout --idempotency-key <key> --json',
    recovery_hint: 'See docs/handoffs/frontend-phase3-panes-stats-contract.md for result shapes and error codes.',
  }),
  makeAction({
    action: 'pane.list',
    domain: 'pane',
    title: 'List Agent Workspace Panes',
    summary: 'List agent-set panes for a thread (pinned first).',
    mutating: false,
    idempotency_required: false,
    confirm_required: false,
    required_params: ["thread_ref"],
    optional_params: ["thread_kind", "include_archived"],
    input_schema: { type: 'object', required: ["thread_ref"], properties: { thread_kind: { type: 'string', enum: ['bot', 'team'] }, thread_ref: { type: 'string' }, include_archived: { type: 'boolean' } }, additionalProperties: false },
    exec_example: { action: 'pane.list', params: { thread_kind: 'bot', thread_ref: 'bot_1' } },
    cli_equivalent: 'pa pane list --json',
    recovery_hint: 'See docs/handoffs/frontend-phase3-panes-stats-contract.md for result shapes and error codes.',
  }),
  makeAction({
    action: 'workspace.list',
    domain: 'pane',
    title: 'List Bot Workspace Directory',
    summary: 'Read-only virtual directory of a bot artifacts: root lists collections, a collection path lists files. Bounded to 100 entries.',
    mutating: false,
    idempotency_required: false,
    confirm_required: false,
    required_params: ["bot_ref"],
    optional_params: ["path"],
    input_schema: { type: 'object', required: ["bot_ref"], properties: { bot_ref: { type: 'string' }, path: { type: 'string' } }, additionalProperties: false },
    exec_example: { action: 'workspace.list', params: { bot_ref: 'bot_1' } },
    cli_equivalent: 'pa workspace list --json',
    recovery_hint: 'See docs/handoffs/frontend-phase3-panes-stats-contract.md for result shapes and error codes.',
  }),
  makeAction({
    action: 'workspace.read',
    domain: 'pane',
    title: 'Read Bot Workspace File',
    summary: 'Read a text artifact (markdown/code/document/table) up to 64 KiB, HTML stripped and secrets redacted.',
    mutating: false,
    idempotency_required: false,
    confirm_required: false,
    required_params: ["bot_ref", "path"],
    optional_params: [],
    input_schema: { type: 'object', required: ["bot_ref", "path"], properties: { bot_ref: { type: 'string' }, path: { type: 'string' } }, additionalProperties: false },
    exec_example: { action: 'workspace.read', params: { bot_ref: 'bot_1', path: 'notes/art_1' } },
    cli_equivalent: 'pa workspace read --json',
    recovery_hint: 'See docs/handoffs/frontend-phase3-panes-stats-contract.md for result shapes and error codes.',
  }),
  makeAction({
    action: 'stats.rollup',
    domain: 'system',
    title: 'Usage Rollup',
    summary: 'Per-bot, per-runtime and daily tokens, cost, runs, success rate, active time and queue latency for 7d or 30d.',
    mutating: false,
    idempotency_required: false,
    confirm_required: false,
    required_params: [],
    optional_params: ["range"],
    input_schema: { type: 'object', required: [], properties: { range: { type: 'string', enum: ['7d', '30d'] } }, additionalProperties: false },
    exec_example: { action: 'stats.rollup', params: { range: '7d' } },
    cli_equivalent: 'pa stats rollup --json',
    recovery_hint: 'See docs/handoffs/frontend-phase3-panes-stats-contract.md for result shapes and error codes.',
  }),
  makeAction({
    action: 'stats.board',
    domain: 'system',
    title: 'Usage Board',
    summary: 'Bot × day rows: runs, success rate, average duration, tokens, cost (unknown cost counted separately) and gateway denials by code, for 7d or 30d.',
    mutating: false,
    idempotency_required: false,
    confirm_required: false,
    required_params: [],
    optional_params: ["range"],
    input_schema: { type: 'object', required: [], properties: { range: { type: 'string', enum: ['7d', '30d'] } }, additionalProperties: false },
    exec_example: { action: 'stats.board', params: { range: '7d' } },
    cli_equivalent: 'pa stats board --range 7d --json',
    recovery_hint: 'HTTP GET /v1/stats/usage-board?range=7d&format=csv exports the same rows as CSV.',
  }),
  makeAction({
    action: 'stats.swimlane',
    domain: 'system',
    title: 'Run Swimlane',
    summary: 'Per-bot run intervals (start, end, status, run_ref, todo_ref) in a window of at most 14 days.',
    mutating: false,
    idempotency_required: false,
    confirm_required: false,
    required_params: [],
    optional_params: ["from", "to", "bot_ref", "include_steps"],
    input_schema: { type: 'object', required: [], properties: { from: { type: 'string' }, to: { type: 'string' }, bot_ref: { type: 'string' }, include_steps: { type: 'boolean' } }, additionalProperties: false },
    exec_example: { action: 'stats.swimlane', params: {} },
    cli_equivalent: 'pa stats swimlane --json',
    recovery_hint: 'See docs/handoffs/frontend-phase3-panes-stats-contract.md for result shapes and error codes.',
  }),
  makeAction({
    action: 'commerce.entitlement.get',
    domain: 'commerce',
    title: 'Inspect Billing Mode, Cloud Quotas & Credit Balances',
    summary: 'Read `self_hosted_byok` vs `managed_cloud` quotas, daily refresh / monthly fast / top-up credits, and verified Pro packs.',
    mutating: false,
    idempotency_required: false,
    confirm_required: false,
    required_params: [],
    optional_params: [],
    input_schema: { type: 'object', properties: {}, additionalProperties: false },
    exec_example: { action: 'commerce.entitlement.get', params: {} },
    cli_equivalent: 'pa commerce entitlement --json',
    recovery_hint: 'If ledger_state is unknown, balances are null until reconciled.',
  }),
  makeAction({
    action: 'commerce.quote',
    domain: 'commerce',
    title: 'Compute Preflight Multimodal Credit Quote',
    summary: 'Preview `fast` vs `off_peak` (50% discount) credit cost, tier eligibility, and deduction plan before running media or crew jobs.',
    mutating: false,
    idempotency_required: false,
    confirm_required: false,
    required_params: ['operation'],
    optional_params: ['lane', 'resolution', 'duration_s', 'shot_count', 'quality'],
    input_schema: {
      type: 'object',
      required: ['operation'],
      properties: {
        operation: {
          type: 'string',
          enum: ['image_single', 'image_compare_3', 'video_t2v', 'video_i2v', 'drama_crew_batch', 'hosted_webapp'],
        },
        lane: { type: 'string', enum: ['fast', 'off_peak'] },
        resolution: { type: 'string', enum: ['720p', '1080p'] },
        duration_s: { type: 'integer', enum: [5, 10, 15] },
        shot_count: { type: 'integer' },
        quality: { type: 'string', enum: ['low', 'medium', 'high', 'auto'] },
      },
      additionalProperties: false,
    },
    exec_example: {
      action: 'commerce.quote',
      params: { operation: 'video_i2v', duration_s: 10, resolution: '1080p', lane: 'off_peak' },
    },
    cli_equivalent: 'pa commerce quote --operation video_i2v --duration 10 --resolution 1080p --lane off_peak --json',
    recovery_hint: 'Pass confirmed=true when budget_guard_action is require_confirm.',
  }),
  makeAction({
    action: 'asset.resolve',
    domain: 'asset',
    title: 'Resolve Opaque Lares Asset URIs',
    summary: 'Resolve up to 32 opaque lares://asset/<ref> URIs (art_* or ast_*) with owner isolation, lock gating, sensitive path denylist, and zero host paths.',
    mutating: false,
    idempotency_required: false,
    confirm_required: false,
    required_params: ['uris'],
    optional_params: ['include_excerpt'],
    input_schema: {
      type: 'object',
      required: ['uris'],
      properties: {
        uris: { type: 'array', items: { type: 'string' } },
        include_excerpt: { type: 'boolean' },
      },
      additionalProperties: false,
    },
    exec_example: {
      action: 'asset.resolve',
      params: { uris: ['lares://asset/art_seed_weekly_brief'] },
    },
    cli_equivalent: 'pa asset resolve <uris>',
    recovery_hint: 'Pass opaque lares://asset/(art|ast)_<ref> URIs; raw host paths and traversal segments are rejected fail-closed.',
  }),
  makeAction({
    action: 'asset.read',
    domain: 'asset',
    title: 'Read Bounded Content of an Opaque Lares Asset',
    summary: 'Read bounded, secret-redacted content of an owned lares://asset/<ref> (default 64 KiB, max 256 KiB). Enforces 423 lock and 403 sensitive path blocking.',
    mutating: false,
    idempotency_required: false,
    confirm_required: false,
    required_params: ['uri'],
    optional_params: ['max_bytes', 'offset', 'encoding'],
    input_schema: {
      type: 'object',
      required: ['uri'],
      properties: {
        uri: { type: 'string' },
        max_bytes: { type: 'integer' },
        offset: { type: 'integer' },
        encoding: { type: 'string', enum: ['utf-8', 'base64'] },
      },
      additionalProperties: false,
    },
    exec_example: {
      action: 'asset.read',
      params: { uri: 'lares://asset/art_seed_weekly_brief', max_bytes: 65536 },
    },
    cli_equivalent: 'pa asset read <uri>',
    recovery_hint: 'Unlock the device if 423 device_locked is returned; call asset.resolve first to inspect metadata and size_bytes.',
  }),
  makeAction({
    action: 'asset.search',
    domain: 'asset',
    title: 'Search Owned Artifacts and Asset Hub Records',
    summary: 'Search owned artifacts and Asset Hub records by keyword, kind, tag, collection, or domain. Every item carries an opaque lares://asset/<ref> URI with zero host paths.',
    mutating: false,
    idempotency_required: false,
    confirm_required: false,
    required_params: [],
    optional_params: ['query', 'kind', 'tag', 'collection', 'domain', 'limit'],
    input_schema: {
      type: 'object',
      properties: {
        query: { type: 'string' },
        kind: { type: 'string' },
        tag: { type: 'string' },
        collection: { type: 'string' },
        domain: { type: 'string', enum: ['file_workspace', 'artifact_knowledge', 'compute_node', 'model_quota', 'subscription_custom'] },
        limit: { type: 'integer' },
      },
      additionalProperties: false,
    },
    exec_example: {
      action: 'asset.search',
      params: { query: 'brief', limit: 20 },
    },
    cli_equivalent: 'pa asset search',
    recovery_hint: 'Filter by --query, --kind, --tag, --collection, or --domain to narrow results.',
  }),
  makeAction({
    action: 'asset.link',
    domain: 'asset',
    title: 'Mint Opaque Agent Asset Links',
    summary: 'Verify ownership and mint canonical opaque lares://asset/<ref> URIs (and optional Markdown links) for artifact or Asset Hub references.',
    mutating: false,
    idempotency_required: false,
    confirm_required: false,
    required_params: ['refs'],
    optional_params: ['format'],
    input_schema: {
      type: 'object',
      required: ['refs'],
      properties: {
        refs: { type: 'array', items: { type: 'string' } },
        format: { type: 'string', enum: ['uri', 'markdown'] },
      },
      additionalProperties: false,
    },
    exec_example: {
      action: 'asset.link',
      params: { refs: ['art_seed_weekly_brief'], format: 'uri' },
    },
    cli_equivalent: 'pa asset link <refs>',
    recovery_hint: 'Only refs owned by the caller can be minted into links; unknown or cross-owner refs return 404 not_found.',
  }),
  makeAction({
    action: 'asset.organize',
    domain: 'asset',
    title: 'Organize Artifact Tags, Collection & Note',
    summary: 'Update tags, collection, or note metadata on an owned artifact with optimistic revision locking. Requires unlocked device and idempotency_key; never modifies host files.',
    mutating: true,
    idempotency_required: true,
    confirm_required: false,
    required_params: ['artifact_ref'],
    optional_params: ['tags', 'collection', 'note', 'expected_revision'],
    input_schema: {
      type: 'object',
      required: ['artifact_ref'],
      properties: {
        artifact_ref: { type: 'string' },
        tags: { type: 'array', items: { type: 'string' } },
        collection: { type: ['string', 'null'] },
        note: { type: ['string', 'null'] },
        expected_revision: { type: 'integer' },
      },
      additionalProperties: false,
    },
    exec_example: {
      action: 'asset.organize',
      params: { artifact_ref: 'art_seed_weekly_brief', tags: ['reference'], collection: 'briefings' },
      idempotency_key: 'idem_asset_organize_01',
    },
    cli_equivalent: 'pa asset organize <artifact_ref> --idempotency-key <key>',
    recovery_hint: 'Unlock the device before organizing artifacts; pass expected_revision for optimistic concurrency control.',
  }),
] as const;

/**
 * Legacy entry aliases that drifted from the canonical action names.
 *
 * Explicit on purpose: the catalog's `cli_equivalent` strings embed example
 * argument values (`pa media submit image compare_3 9:16 "..."`), so they cannot
 * be parsed into an entry key. Each alias below was read off the real CLI/HTTP
 * surface and maps to exactly one canonical action; `resolveActionAlias`
 * resolves them and `assertActionCatalogIntegrity` rejects duplicates.
 */
export const ACTION_COMPAT_ALIAS_MAP: ReadonlyMap<string, string> = new Map<string, string>([
  ['social.verify', 'social.verifier.review'],
  ['social.watchers', 'social.watcher.ingest'],
  ['social.copilot', 'social.copilot.synthesize'],
  ['team.playbooks', 'playbook.list'],
  ['run.spawn', 'subagent.spawn'],
  ['run.handoff', 'subagent.handoff'],
  ['steward.bot', 'steward.set_bot'],
  ['inbox.read', 'inbox.mark_read'],
  ['notice.read', 'notice.mark_read'],
  ['bot.resident', 'bot.resident.set'],
  ['bot.continuity', 'bot.continuity.get'],
  ['queue.set-concurrency', 'queue.set_concurrency'],
  ['todo.bulk-dispatch', 'todo.bulk_dispatch'],
  ['todo.suggest-assignees', 'todo.suggest_assignees'],
  ['commerce.entitlement', 'commerce.entitlement.get'],
  ['commerce.quote', 'commerce.quote'],
  ['pane.deck', 'pane.deck.get'],
  ['pane.webapp-publish', 'pane.webapp.publish'],
  ['media.submit', 'media.generate'],
  ['crew.skillify', 'playbook.skillify'],
  ['crew.create', 'crew.session.create'],
  ['crew.freeze', 'crew.anchor.freeze'],
  ['crew.render', 'crew.episode.render'],
  ['crew.reroll', 'crew.shot.reroll'],
  ['proposal.decide', 'proposal.decide'],
  ['approval.decide', 'approval.decide'],
  ['triage.settle', 'triage.settle'],
  ['triage.snooze', 'triage.snooze'],
]);

export type ActionAliasInventoryEntry = {
  alias: string;
  canonical_action: string;
  action_version: string;
  surfaces: readonly ('catalog' | 'http' | 'cli' | 'mcp')[];
};

/** Explicit, deterministic alias inventory for all catalog actions and discoverable surfaces. */
/** The MCP-only todo dispatcher is kept in mcp.ts for behavior compatibility and recorded here as a discoverable surface. */
export const ACTION_ALIAS_INVENTORY: readonly ActionAliasInventoryEntry[] = Object.freeze(
  [...new Map([...ACTION_CATALOG.flatMap((item) => [
    { alias: item.action, canonical_action: item.action, action_version: item.action_version, surfaces: ['catalog', 'http', 'cli', 'mcp'] as const },
    ...item.compat_aliases.map((alias) => ({ alias, canonical_action: item.action, action_version: item.action_version, surfaces: ['http', 'cli', 'mcp'] as const })),
    ...[...ACTION_COMPAT_ALIAS_MAP].filter(([alias, canonical]) => canonical === item.action && alias !== canonical).map(([alias]) => ({ alias, canonical_action: item.action, action_version: item.action_version, surfaces: ['cli', 'mcp'] as const })),
  ]), { alias: 'todo.dispatch', canonical_action: 'todo.dispatch', action_version: 'v1', surfaces: ['cli', 'mcp'] as const }].map((entry) => [entry.alias, entry])).values()],
);

const ACTION_ALIASES = new Map(ACTION_ALIAS_INVENTORY.map((entry) => [entry.alias, entry]));
export const ACTION_NOT_FOUND_CODE = 'action_not_found' as const;

export function assertActionCatalogIntegrity(): void {
  const seen = new Set<string>();
  for (const entry of ACTION_ALIAS_INVENTORY) {
    if (!entry.alias || seen.has(entry.alias)) throw new Error(`Duplicate action alias: ${entry.alias}`);
    seen.add(entry.alias);
    if (entry.canonical_action !== 'todo.dispatch' && !ACTION_CATALOG.some((item) => item.action === entry.canonical_action)) throw new Error(`Unknown canonical action: ${entry.canonical_action}`);
  }
  for (const action of ACTION_CATALOG) {
    if (action.read_only === action.mutating) throw new Error(`read_only disagrees with mutating: ${action.action}`);
    if (action.params_schema !== action.input_schema) throw new Error(`params_schema disagrees with input_schema: ${action.action}`);
  }
}

assertActionCatalogIntegrity();

export function resolveActionAlias(alias: string): ActionDescriptor | undefined {
  const entry = ACTION_ALIASES.get(alias.trim());
  return entry ? ACTION_CATALOG.find((action) => action.action === entry.canonical_action) : undefined;
}

export function resolveActionAliasOrThrow(alias: string): ActionDescriptor {
  const action = resolveActionAlias(alias);
  if (!action) {
    const error = new Error(`The requested action is not available: ${alias}`);
    Object.assign(error, { code: ACTION_NOT_FOUND_CODE });
    throw error;
  }
  return action;
}

export function searchActionCatalog(query?: string, domain?: string): ActionDescriptor[] {
  const q = (query ?? '').trim().toLowerCase();
  const d = (domain ?? '').trim().toLowerCase();
  return ACTION_CATALOG.filter((item) => {
    if (!actionEnabled(item.action) || (d && item.domain !== d)) return false;
    if (!q) return true;
    const hay = `${item.action} ${item.compat_aliases.join(' ')} ${item.domain} ${item.title} ${item.summary} ${item.cli_equivalent} ${item.mcp_equivalent}`.toLowerCase();
    return q.split(/\s+/).every((token) => hay.includes(token));
  });
}
