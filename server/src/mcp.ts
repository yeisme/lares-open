import { executeGrowthAction } from './commerce/growth-actions.js';
import { isGrowthAction } from './commerce/growth-action-defs.js';
import { isResearchAction, executeResearchAction } from './research/actions.js';
import { decisionStatus, evaluateForOwner } from './decisions/routes.js';
import { videoAction } from './media/video-decisions/routes.js';
import { sanitizePackValue } from '../../packages/contracts/src/pack-redaction.js';
import { ApplicationValidationError } from './application/validation.js';
import { buildSwarmSituationalBrief } from './teams/situational-brief.js';
import { buildSwarmViewProjection, postSwarmBoardMessage, type SwarmBoardPostInput } from './teams/swarm-board.js';
import { resolveExtensionFlagsFromEnv } from './extensions/capability-gate.js';
import { actionEnabled, verticalModulesEnabled } from './commerce/vertical-modules.js';
import { collaborationFor } from './teams/collaboration.js';
import { ControlPlane, ControlPlaneApiError, type RunRole } from './core.js';
import type { HerdrWaitMode } from './runtime/herdr-core.js';
import type { WorktreeMode } from './runtime/worktree.js';
import { socialHub } from './social/routes.js';
import { reviewDeliverable, VerifierError, type CheckName } from './social/verifier.js';
import { commerceHub, type QuoteOperationKind } from './commerce/index.js';
import { mediaServiceFor } from './media/index.js';
import { paneServiceFor } from './panes/index.js';
import { computeRollup, computeUsageBoard, parseRange } from './stats/rollup.js';
import { computeSwimlane } from './stats/routes.js';
import { runExtensionAction } from './extensions/routes.js';
import { scenarioServiceFor, type ShotSlotKind } from './scenarios/index.js';
import { ACTION_CATALOG, searchActionCatalog, TEAM_PLAYBOOKS, type ActionDescriptor, type PlaybookRole } from './team-playbooks.js';
import type { TriageTargetKind } from './triage.js';
import { residentFor } from './resident/service.js';
import { continuityFor } from './bots/continuity.js';
import { queueFor } from './queue/service.js';
import { bulkDispatch, reassignTodo, suggestAssignees } from './queue/assign.js';
import { stewardFor } from './steward/service.js';
import { callFleetTool, FLEET_MCP_TOOLS, isFleetTool } from './fleet/mcp-tools.js';
import { applicationPortFor, type CanonicalApplicationPort } from './application/port.js';
import { buildCanonicalResult, projectCanonicalResult } from './application/result.js';
import { applicationCatalogDocument } from './application/catalog.js';
import {
  formatLaresAssetUri,
  LARES_ASSET_URI_PREFIX,
  LARES_ASSET_URI_SCHEMA,
  parseLaresAssetUri,
} from '../../packages/contracts/src/asset-uri.js';
import type { AssetDomain } from '../../packages/contracts/src/assets-hub.js';
import { assetUriResolverFor } from './assets-hub/uri-resolver.js';

const TODO_DISPATCH_ACTION: ActionDescriptor = {
  action: 'todo.dispatch',
  action_version: 'v1',
  version: 'v1',
  domain: 'run',
  title: 'Dispatch Todo',
  summary: 'Admit an assigned todo as an asynchronous run.',
  mutating: true,
  read_only: false,
  idempotency_required: true,
  confirm_required: false,
  required_params: ['todo_ref'],
  optional_params: [],
  input_schema: { type: 'object', properties: { todo_ref: { type: 'string' } }, additionalProperties: false },
  params_schema: { type: 'object', properties: { todo_ref: { type: 'string' } }, additionalProperties: false },
  owner_scope: 'owner',
  approval: { tier: 'none', confirm_digest: false },
  recovery: { timeout: 'reconcile', transport_interruption: 'reconcile', process_loss: 'reconcile', action: 'run.reconcile' },
  compat_aliases: [],
  mcp_equivalent: 'pa.execute --action todo.dispatch',
  exec_example: { action: 'todo.dispatch', params: { todo_ref: 'todo_1' } },
  cli_equivalent: 'pa todo dispatch <todo_ref> --idempotency-key <key>',
  recovery_hint: 'Inspect the returned run_ref with run.wait or run.tree.',
  digest_sha256_16: 'todo_dispatch_v1',
};

export type JsonRpcRequest = {
  jsonrpc: '2.0';
  id?: string | number | null;
  method: string;
  params?: Record<string, unknown>;
};

export type JsonRpcResponse = {
  jsonrpc: '2.0';
  id: string | number | null;
  result?: unknown;
  error?: {
    code: number;
    message: string;
    data?: Record<string, unknown>;
  };
};

const MCP_GUIDE_MARKDOWN = `# Personal Assistant MCP Guide (No-Local-CLI Client Contract)

Connected MCP clients do NOT need the local \`pa\` CLI installed. Discover all capabilities, action schemas, team playbooks, and Herdr templates directly from MCP tools and readable resources.

## 1. Standard 7-Step Interaction Loop
1. **Discover**: Read \`pa://capabilities\` and \`pa://action-catalog\`, or call \`pa.search\` to obtain the exact \`action\` card, \`digest_sha256_16\`, and \`exec_example\`.
2. **Scope**: Confirm target \`team_ref\`, \`run_ref\`, \`worktree_ref\`, or \`checkpoint_ref\` from \`pa.search\` \`live_resources\`.
3. **Inspect**: Check team capacity, budget, and synthesis state via \`team.get\` or \`team.tree\`.
4. **Act**: Call \`pa.execute\` using the advertised \`action\` name and a stable \`idempotency_key\` for mutating actions.
5. **Observe**: Use \`run.wait\` or \`team.tree\` to observe subagent progress, Herdr OSC 7501 states, and checkpoints.
6. **Recover**: If a Run enters \`unknown\` or \`reconcile_required\`, call \`run.reconcile\` with the original \`run_ref\`. Never re-dispatch a duplicate writer while liveness is unknown.
7. **Handoff**: Record stage transitions with \`subagent.handoff\` (\`assistant.team_handoff.v1\`). Remember that Run/Subagent completion NEVER auto-completes a Goal; Goal completion requires explicit \`CompletionEvidence\`.

For Bee-Swarm global situational awareness, read \`pa://swarm/brief\`. Use \`swarm.brief\` for a compact or team-filtered brief, \`swarm.view\` for the full board, and \`swarm.post\` to post. Supply a stable top-level \`idempotency_key\` when waking mentions.

## 2. Hard Boundaries
- **One Writer Per Worktree**: Concurrent write runs on the same worktree/branch are rejected with \`409 worktree_lease_conflict\`. Use \`inherit_readonly\` for \`researcher\`, \`reviewer\`, and \`verifier\` subagents, or allocate a distinct branch for parallel \`implementer\` runs.
- **Bounded Subagent Depth**: Maximum subagent depth is \`2\` (\`lead (0) -> worker (1) -> reviewer/verifier (2)\`).
- **Approval Bubbling & Decline-with-Feedback**: Subagent approvals bubble to the parent/team thread. Calling \`approval.decide\` with \`decision: "denied"\` and \`feedback\` steers the subagent with corrective instructions and keeps it running.
- **No Synonym Guessing**: On \`UNKNOWN_ACTION\` (\`-32602\`), re-run \`pa.search\` once. Never guess unadvertised action names.

## 3. Opaque Asset Links (\`lares://asset/<ref>\`)
- **Discovery**: Call \`resources/templates/list\` to see \`lares://asset/{asset_ref}\`, or search owned assets via \`pa.execute\` with \`action: "asset.search"\`.
- **Resolve & Read**: Read \`lares://asset/art_<opaque>\` (artifacts) or \`lares://asset/ast_<opaque>\` (Asset Hub records) via \`resources/read\`, or invoke \`asset.resolve\`, \`asset.read\`, \`asset.link\`, and \`asset.organize\`.
- **Fail-Closed Boundaries**: Asset URIs never accept or expose raw host paths (\`400 invalid_argument\`). Cross-owner refs return \`404 not_found\`, locked private/workspace assets return \`423 device_locked\`, and sensitive paths (\`.ssh/\`, \`.env*\`, \`*.pem\`, \`*.key\`) are hard-blocked (\`403 sensitive_path_blocked\`).
`;

export const MCP_RESOURCE_TEMPLATES = [
  {
    uriTemplate: 'lares://asset/{asset_ref}',
    name: 'Lares Opaque Asset Reference',
    description:
      'Owner-scoped, lock-aware, redacted read-only projection of a Lares artifact (art_*) or Asset Hub record (ast_*). Never exposes raw host paths.',
    mimeType: 'application/json',
  },
] as const;

export const MCP_RESOURCES = [
  {
    uri: 'pa://swarm/brief',
    name: 'Bee-Swarm situational brief',
    description: 'Live owner-scoped goals, teams, gates and budget headroom with lock-screen redaction.',
    mimeType: 'application/json',
  },
  {
    uri: 'pa://capabilities',
    name: 'Personal Assistant Control-Plane Capabilities & Limits',
    description: 'Live runtime readiness, feature flags, and Agent Team / Subagent / Worktree / Checkpoint limits.',
    mimeType: 'application/json',
  },
  {
    uri: 'pa://action-catalog',
    name: 'Personal Assistant MCP & CLI Action Catalog',
    description: 'Complete action schema catalog (`assistant.action_catalog.v1`) with digests, required parameters, and recovery hints.',
    mimeType: 'application/json',
  },
  {
    uri: 'pa://agent-teams/playbooks',
    name: 'Agent Team Collaboration Playbooks',
    description: 'Multi-stage orchestration playbooks (`research-implement-review`, `parallel-scout-synthesize`, `bug-hunt-verify`, `daily-triage-digest`).',
    mimeType: 'application/json',
  },
  {
    uri: 'pa://herdr/templates',
    name: 'Controlled Herdr Core Role Templates',
    description: 'Controlled Herdr role templates (`pa-lead`, `pa-researcher`, `pa-implementer`, `pa-reviewer`, `pa-verifier`).',
    mimeType: 'application/json',
  },
  {
    uri: 'pa://guide/mcp-client-without-cli',
    name: 'MCP Client Guide (Without Local CLI)',
    description: 'Seven-step operational loop, worktree lease rules, and error recovery contract for connected MCP clients.',
    mimeType: 'text/markdown',
  },
  {
    uri: 'pa://docs/social-v3',
    name: 'Social WorkOS V3 Intelligence Contract (Memory Graph, Verifier, Watchers)',
    description: 'No-local-CLI contract for temporal memory supersession, independent verifier stamping, and guarded event wakes.',
    mimeType: 'text/markdown',
  },
  {
    uri: 'pa://scenarios/matrix',
    name: 'Lares Scenario Matrix (Manga-Drama, Screenplay, Office Autopilot)',
    description: 'Scenario readiness, required artifacts, anchor gates, and promotion signals.',
    mimeType: 'application/json',
  },
  {
    uri: 'pa://docs/lares-v4-multimodal-panes',
    name: 'Lares v4 Multimodal Media, Crew Playbooks, Adaptive Panes & Commerce Contract',
    description: 'No-local-CLI operational contract for Eikona/Aigora/Scaena media jobs, Clip-4 anchor freeze, sandboxed webapps, and credit quotes.',
    mimeType: 'text/markdown',
  },
] as const;

function resourceEnabled(uri: string): boolean {
  if (uri === 'pa://scenarios/matrix') return resolveExtensionFlagsFromEnv().vertical_scenarios;
  return uri !== 'pa://docs/lares-v4-multimodal-panes' || verticalModulesEnabled();
}

export function availableMcpResources() {
  return MCP_RESOURCES.filter((resource) => resourceEnabled(resource.uri));
}

function advertisedAction(name: string) {
  if (!actionEnabled(name)) return undefined;
  return name === 'todo.dispatch' ? TODO_DISPATCH_ACTION : ACTION_CATALOG.find((action) => action.action === name);
}

export const MCP_TOOLS = [
  {
    name: 'pa.search',
    description:
      'Search Personal Assistant Action Catalog, Agent Team playbooks, Herdr templates, and live owned resources (teams, active runs, worktrees, needs_you triage). Always call before first pa.execute.',
    inputSchema: {
      type: 'object',
      properties: {
        query: {
          type: 'string',
          description: 'Optional keyword query (e.g. "dispatch", "worktree", "checkpoint", "triage", "handoff").',
        },
        domain: {
          type: 'string',
          get enum() { return [...new Set(searchActionCatalog().map((action) => action.domain))]; },
          description: 'Optional domain filter.',
        },
        include_live_resources: {
          type: 'boolean',
          description: 'Include summary of owned teams, active runs, worktrees, and inbox triage count (default: true).',
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'pa.execute',
    description:
      'Execute an advertised Personal Assistant control-plane action from `pa.search` or `pa://action-catalog`. Mutating actions require `idempotency_key`; destructive checkpoint restore requires `confirm_digest`.',
    inputSchema: {
      type: 'object',
      required: ['action'],
      properties: {
        action: {
          type: 'string',
          description: 'Exact action identifier from `pa.search` (e.g. `team.dispatch`, `subagent.spawn`, `subagent.handoff`, `run.steer`, `worktree.cleanup`).',
        },
        params: {
          type: 'object',
          description: 'Action parameters matching the action card input_schema.',
        },
        idempotency_key: {
          type: 'string',
          description: 'Required for mutating actions (`idempotency_required: true`). Reuse on retry of the same intent.',
        },
        confirm_digest: {
          type: 'string',
          description: 'Server-issued confirmation digest for high-impact actions (`checkpoint.restore`).',
        },
      },
      additionalProperties: false,
    },
  },
  ...FLEET_MCP_TOOLS,
  {
    name: 'agent_plan',
    description: 'Owner-scoped agent plan protocol with explicit decision, proposal, approval and step evidence gates.',
    inputSchema: { type: 'object', properties: { action: { type: 'string', enum: ['enter', 'ask_decisions', 'propose', 'execute', 'update_step'] }, plan_ref: { type: 'string' }, thread_key: { type: 'string' }, title: { type: 'string' }, markdown: { type: 'string' }, steps: { type: 'array' }, decision: { type: 'object' }, step_id: { type: 'string' }, status: { type: 'string' }, evidence_summary: { type: 'string' }, mode: { type: 'string' }, execution_policy: { type: 'string' } }, required: ['action'], additionalProperties: false },
  },
] as const;

export function projectCapabilities(control: ControlPlane, owner: string) {
  const caps = control.capabilities(owner);
  const extensions = resolveExtensionFlagsFromEnv();
  return {
    ...caps,
    projection_version: `capabilities:v${control.store.ownerEventCount(owner)}`,
    features: {
      ...caps.features,
      ...extensions,
      multimodal_media_v1: extensions.vertical_media,
      commerce_entitlements_v1: extensions.vertical_commerce,
      scenario_crews_v1: extensions.vertical_scenarios,
      proactive_drafts_v1: extensions.vertical_scenarios,
      playbook_skillify_v1: extensions.vertical_scenarios,
      queue_fairness: false,
      interaction_lanes: true,
      projection_cache: true,
    },
    limits: {
      ...caps.limits,
      max_queue_items: Number(process.env.PA_MAX_QUEUE_ITEMS ?? 256),
      max_queue_depth: Number(process.env.PA_MAX_QUEUE_DEPTH ?? 32),
      projection_cache_ttl_ms: Number(process.env.PA_PROJECTION_CACHE_TTL_MS ?? 600000),
    },
  };
}

export class PersonalAssistantMcpServer {
  private readonly applicationPort: CanonicalApplicationPort;
  constructor(
    private readonly control: ControlPlane,
    private readonly defaultOwner = 'yeisme',
  ) { this.applicationPort = applicationPortFor(control); }

  capabilities(owner = this.defaultOwner) {
    return projectCapabilities(this.control, owner);
  }

  search(owner: string, input: { query?: string; domain?: string; include_live_resources?: boolean } = {}) {
    const actions = [
      ...searchActionCatalog(input.query, input.domain),
      ...(input.domain && input.domain !== 'run' ? [] : (!input.query || 'todo dispatch'.includes(input.query.trim().toLowerCase()) ? [TODO_DISPATCH_ACTION] : [])),
    ];
    const q = (input.query ?? '').trim().toLowerCase();
    const playbooks = TEAM_PLAYBOOKS.filter(
      (p) => !q || `${p.playbook_id} ${p.name} ${p.summary}`.toLowerCase().includes(q),
    );
    const templates = this.control
      .listHerdrTemplates()
      .filter((t) => !q || `${t.name} ${t.role} ${t.description}`.toLowerCase().includes(q));

    const includeLive = input.include_live_resources !== false;
    const live_resources = includeLive
      ? {
          teams: collaborationFor(this.control).listTeams(owner).map((t) => ({
            team_ref: t.team_ref,
            display_name: t.display_name,
            state: t.state,
            lead_bot_ref: t.lead_bot_ref,
            active_runs: t.usage.active_runs,
            budget_used: t.usage.budget_used,
            budget_units: t.policy.budget_units,
          })),
          active_runs: [...this.control.store.runs.values()]
            .filter((r) => r.owner_ref === owner && ['accepted', 'running', 'waiting_approval', 'unknown'].includes(r.status))
            .map((r) => ({
              run_ref: r.ref,
              role: r.role,
              status: r.status,
              depth: r.depth ?? 0,
              parent_run_ref: r.parent_run_ref,
              team_ref: r.team_ref,
              worktree_ref: r.worktree_ref,
              herdr_terminal_id: r.herdr_terminal_id,
            })),
          worktrees: this.control.worktrees.listLeases(owner).map((w) => ({
            worktree_ref: w.worktree_ref,
            branch: w.branch,
            lease_status: w.lease_status,
            active_writer_run_ref: w.active_writer_run_ref,
            dirty_file_count: w.dirty_file_count,
          })),
          needs_you_count: this.control.listInboxTriage(owner).filter((i) => i.needs_you).length,
        }
      : undefined;

    return {
      schema_version: 'assistant.mcp.search.v1',
      action_count: actions.length,
      actions,
      playbooks,
      templates,
      ...(live_resources ? { live_resources } : {}),
    };
  }

  private async executeLegacy(
    owner: string,
    input: {
      action: string;
      params?: Record<string, unknown>;
      idempotency_key?: string;
      confirm_digest?: string;
    },
  ) {
    const actionName = (input.action ?? '').trim();
    const descriptor = advertisedAction(actionName);
    if (!descriptor) {
      throw new ControlPlaneApiError(
        400,
        'UNKNOWN_ACTION',
        `Unknown MCP action "${actionName}". Call pa.search or read pa://action-catalog first; do not guess action names.`,
        false,
        'pa.search',
      );
    }
    const params = input.params ?? {};
    for (const reqField of descriptor.required_params) {
      if (params[reqField] === undefined || params[reqField] === null || params[reqField] === '') {
        throw new ControlPlaneApiError(
          400,
          'missing_argument',
          `Action "${actionName}" requires parameter "${reqField}".`,
          false,
          descriptor.cli_equivalent,
        );
      }
    }
    if (descriptor.idempotency_required && !input.idempotency_key) {
      throw new ControlPlaneApiError(
        400,
        'idempotency_key_required',
        `Mutating action "${actionName}" requires top-level idempotency_key.`,
        false,
        descriptor.recovery_hint,
      );
    }

    let data: unknown;
    if (isGrowthAction(actionName)) data = await executeGrowthAction(this.control, owner, actionName, params, input.idempotency_key);
    else if (isResearchAction(actionName)) data = await executeResearchAction(this.control, owner, actionName, params, input.idempotency_key);
    else switch (actionName) {
      case 'decision.status':
        data = decisionStatus(this.control, owner); break;
      case 'decision.evaluate':
        data = await evaluateForOwner(this.control, owner, params, input.idempotency_key); break;
      case 'video.decision.presets':
      case 'video.decision.analyze':
      case 'video.decision.ruling':
      case 'video.decision.execute':
        data = await videoAction(this.control, owner, actionName.slice('video.decision.'.length), params, input.idempotency_key); break;
      case 'system.capabilities':
        data = this.capabilities(owner);
        break;
      case 'social.memory.admit': {
        const hub = socialHub(this.control);
        const mode = params.mode === 'contest' ? 'contest' : 'supersede';
        data = hub.svc.admitTemporalFact(owner, String(params.space_ref), String(params.topic), String(params.text), { mode });
        await hub.svc.repo.settle();
        break;
      }
      case 'social.memory.resolve': {
        const hub = socialHub(this.control);
        data = hub.svc.resolveTemporalFact(owner, String(params.space_ref), String(params.fact_ref), params.decision);
        await hub.svc.repo.settle();
        break;
      }
      case 'social.memory.context_pack': {
        const hub = socialHub(this.control);
        const tastes = (hub.taste.list(owner, 'active').rules as Array<{ text?: string }>).map((r) => r.text ?? '').filter(Boolean);
        const maxBytes = typeof params.max_bytes === 'number' ? params.max_bytes : 2048;
        data = hub.svc.contextPack(owner, String(params.space_ref), tastes, maxBytes);
        break;
      }
      case 'social.verifier.review': {
        const hub = socialHub(this.control);
        const names: CheckName[] = ['citation', 'budget', 'consistency', 'taste'];
        const raw = (params.checks ?? {}) as Record<string, unknown>;
        const checks = Object.fromEntries(names.map((name) => [name, raw[name] === true])) as Record<CheckName, boolean>;
        if (params.target_ref || params.group_ref) {
          const receipt = hub.verifier.verify(owner, {
            author_ref: String(params.author_ref),
            reviewer_ref: String(params.reviewer_ref),
            ...(typeof params.round === 'number' ? { round: params.round } : {}),
            ...(params.target_kind ? { target_kind: params.target_kind } : {}),
            ...(params.target_ref ? { target_ref: params.target_ref } : {}),
            ...(params.space_ref ? { space_ref: params.space_ref } : {}),
            ...(params.group_ref ? { group_ref: params.group_ref } : {}),
            ...(params.notes ? { notes: params.notes } : {}),
            checks,
          });
          if (params.target_kind === 'mission' && typeof params.target_ref === 'string') {
            hub.missions.attachVerification(owner, params.target_ref, {
              receipt_ref: receipt.receipt_ref,
              verdict: receipt.verdict,
              reviewer_ref: receipt.reviewer_ref,
              round: receipt.round,
              failed: receipt.failed,
              at: receipt.at,
            });
          }
          await hub.svc.repo.settle();
          data = receipt;
          break;
        }
        try {
          data = reviewDeliverable({
            author_ref: String(params.author_ref),
            reviewer_ref: String(params.reviewer_ref),
            round: typeof params.round === 'number' ? params.round : 1,
            checks,
          });
        } catch (err) {
          if (err instanceof VerifierError) throw new ControlPlaneApiError(err.status, err.code, err.message, false, 'use a different reviewer');
          throw err;
        }
        break;
      }
      case 'social.watcher.ingest': {
        const hub = socialHub(this.control);
        data = hub.watchers.ingest(owner, {
          space_ref: String(params.space_ref),
          source: params.source,
          summary: String(params.summary),
          idempotency_key: input.idempotency_key,
          ...(params.watcher_ref ? { watcher_ref: params.watcher_ref } : {}),
          ...(typeof params.autonomy_ceiling === 'number' ? { autonomy_ceiling: params.autonomy_ceiling } : {}),
          ...(typeof params.cooldown_seconds === 'number' ? { cooldown_seconds: params.cooldown_seconds } : {}),
        });
        await hub.svc.repo.settle();
        break;
      }
      case 'social.copilot.takeover': {
        const hub = socialHub(this.control);
        data = hub.copilot.requestTakeover(owner, {
          space_ref: String(params.space_ref),
          reason: params.reason,
          ...(params.group_ref ? { group_ref: params.group_ref } : {}),
          ...(params.url ? { url: params.url } : {}),
          ...(params.note ? { note: params.note } : {}),
        });
        await hub.svc.repo.settle();
        break;
      }
      case 'social.copilot.synthesize': {
        const hub = socialHub(this.control);
        data = hub.copilot.synthesizePlaybook(owner, {
          space_ref: String(params.space_ref),
          ...(params.title ? { title: params.title } : {}),
          trace: params.trace,
        });
        await hub.svc.repo.settle();
        break;
      }
      case 'social.federation.guest_pass': {
        const hub = socialHub(this.control);
        data = hub.federation.issueGuestPass(owner, {
          space_ref: String(params.space_ref),
          group_ref: String(params.group_ref),
          guest_label: String(params.guest_label),
          ...(typeof params.ttl_seconds === 'number' ? { ttl_seconds: params.ttl_seconds } : {}),
          ...(typeof params.max_turns === 'number' ? { max_turns: params.max_turns } : {}),
          ...(typeof params.autonomy_ceiling === 'number' ? { autonomy_ceiling: params.autonomy_ceiling } : {}),
        });
        await hub.svc.repo.settle();
        break;
      }
      case 'social.federation.mirror_digest': {
        const hub = socialHub(this.control);
        data = hub.federation.exportDigest(owner, String(params.mirror_ref));
        break;
      }
      case 'swarm.brief':
        data = sanitizePackValue(buildSwarmSituationalBrief(this.control, owner, { teamRef: params.team_ref as string | undefined, compact: params.compact === true }));
        break;
      case 'swarm.view':
        if (this.control.store.deviceLocked.get(owner)) {
          throw new ControlPlaneApiError(423, 'device_locked', 'Unlock to read the swarm board.', false, 'unlock_device');
        }
        data = sanitizePackValue(buildSwarmViewProjection(this.control, owner, String(params.team_ref)));
        break;
      case 'swarm.post':
        data = sanitizePackValue(await postSwarmBoardMessage(this.control, owner, String(params.team_ref), {
          body: String(params.body), author_kind: params.kind as SwarmBoardPostInput['author_kind'], wake_mentions: params.wake_mentions === true,
        }, input.idempotency_key));
        break;
      case 'team.list':
        data = { teams: collaborationFor(this.control).listTeams(owner) };
        break;
      case 'team.get':
        data = { team: collaborationFor(this.control).getTeam(owner, String(params.team_ref)) };
        break;
      case 'team.create':
        data = {
          team: this.control.createTeam(
            owner,
            {
              display_name: String(params.name),
              purpose: params.description ? String(params.description) : undefined,
              lead_bot_ref: String(params.lead_bot_ref),
              members: Array.isArray(params.member_bot_refs)
                ? params.member_bot_refs.map((m) => ({ member_ref: String(m), kind: 'bot' as const }))
                : undefined,
              policy: params.policy as Record<string, unknown> | undefined,
            },
            input.idempotency_key,
          ),
        };
        break;
      case 'team.dispatch':
        data = await this.control.dispatchToTeam(
          owner,
          String(params.team_ref),
          {
            brief: String(params.brief),
            goal_ref: params.goal_ref ? String(params.goal_ref) : undefined,
            approval_tier: typeof params.approval_tier === 'number' ? params.approval_tier : undefined,
            runtime_ref: params.runtime_ref ? String(params.runtime_ref) : undefined,
            template_name: params.template_name ? String(params.template_name) : undefined,
            playbook_id: params.playbook_id ? String(params.playbook_id) : undefined,
            worktree_mode: params.worktree_mode as WorktreeMode | undefined,
            branch: params.branch ? String(params.branch) : undefined,
            workspace_ref: params.workspace_ref ? String(params.workspace_ref) : undefined,
          },
          input.idempotency_key,
        );
        break;
      case 'todo.dispatch':
        data = await this.control.todos.dispatch(owner, String(params.todo_ref), input.idempotency_key);
        break;
      case 'team.tree':
        data = this.control.getRunTree(owner, String(params.run_ref));
        break;
      case 'playbook.list':
        data = { playbooks: this.control.listPlaybooks() };
        break;
      case 'template.list':
        data = { templates: this.control.listHerdrTemplates() };
        break;
      case 'subagent.spawn':
        data = await this.control.spawnSubagent(
          owner,
          String(params.parent_run_ref),
          {
            brief: String(params.brief),
            role: (params.role as RunRole | undefined) ?? 'researcher',
            member_ref: params.bot_ref ? String(params.bot_ref) : undefined,
            template_name: params.template_name ? String(params.template_name) : undefined,
            worktree_mode: params.worktree_mode as WorktreeMode | undefined,
            branch: params.branch ? String(params.branch) : undefined,
          },
          input.idempotency_key,
        );
        break;
      case 'subagent.handoff':
        data = await this.control.handoffSubagent(
          owner,
          String(params.from_run_ref),
          {
            to_role: params.to_role as PlaybookRole,
            stage_id: params.stage_id ? String(params.stage_id) : undefined,
            summary: String(params.summary),
            findings: Array.isArray(params.findings) ? params.findings.map(String) : undefined,
            next_actions: Array.isArray(params.next_actions) ? params.next_actions.map(String) : undefined,
            checkpoint_ref: params.checkpoint_ref ? String(params.checkpoint_ref) : undefined,
            artifact_refs: Array.isArray(params.artifact_refs) ? params.artifact_refs.map(String) : undefined,
            spawn_next: Boolean(params.spawn_next),
            next_brief: params.next_brief ? String(params.next_brief) : undefined,
            next_worktree_mode: params.next_worktree_mode as WorktreeMode | undefined,
            next_branch: params.next_branch ? String(params.next_branch) : undefined,
          },
          input.idempotency_key,
        );
        break;
      case 'run.steer':
        data = await this.control.steerRun(
          owner,
          String(params.run_ref),
          { message: String(params.message) },
          input.idempotency_key,
        );
        break;
      case 'run.wait':
        data = await this.control.waitRun(owner, String(params.run_ref), {
          mode: params.mode as HerdrWaitMode | undefined,
        });
        break;
      case 'run.events': {
        const views = this.control.listRunEventViews(owner, String(params.run_ref));
        if (!views) throw new ControlPlaneApiError(404, 'unknown_run', 'Run not found.', false, 'pa run list');
        const kind = params.kind ? String(params.kind) : undefined;
        data = { schema: 'assistant.run_event.v1', ...views, run_events: kind ? views.run_events.filter((e) => e.kind === kind) : views.run_events };
        break;
      }
      case 'run.reconcile': {
        const reconciled = await this.control.reconcile(owner, String(params.run_ref));
        if (!reconciled) throw new ControlPlaneApiError(404, 'not_found', 'Run not found.');
        data = { run: reconciled, outcome: reconciled.reconcile_outcome ?? 'confirmed_succeeded' };
        break;
      }
      case 'brief.submit': {
        const b = this.control.submitBrief(owner, {
          markdown: params.markdown,
          ...(params.parent_run_ref ? { parent_run_ref: String(params.parent_run_ref) } : {}),
          ...(params.goal_ref ? { goal_ref: String(params.goal_ref) } : {}),
          ...(params.team_ref ? { team_ref: String(params.team_ref) } : {}),
        });
        await this.control.briefs.settle();
        data = { brief: this.control.getBrief(owner, b.brief_ref) };
        break;
      }
      case 'brief.show':
        data = { brief: this.control.getBrief(owner, String(params.brief_ref)) };
        break;
      case 'runtime.probe':
        data = { runtime: this.control.probeRuntime(String(params.runtime_ref)) };
        break;
      case 'gateway.tokens':
        data = { schema: 'lares.gateway_token.v1', port: this.control.gateway.port ?? null, tokens: this.control.gateway.listTokens(owner), routes: this.control.gateway.listRoutes() };
        break;
      case 'worktree.list':
        data = { worktrees: this.control.worktrees.listLeases(owner) };
        break;
      case 'worktree.cleanup':
        data = this.control.cleanupWorktree(owner, String(params.worktree_ref), {
          force_discard_dirty: Boolean(params.force_discard_dirty),
        });
        break;
      case 'checkpoint.create':
        data = this.control.createRunCheckpoint(
          owner,
          String(params.run_ref),
          { label: params.label ? String(params.label) : undefined },
          input.idempotency_key,
        );
        break;
      case 'checkpoint.restore':
        data = this.control.restoreCheckpoint(
          owner,
          String(params.checkpoint_ref),
          {
            confirm_digest:
              input.confirm_digest ?? (params.confirm_digest ? String(params.confirm_digest) : undefined),
          },
          input.idempotency_key,
        );
        break;
      case 'triage.list': {
        const items = this.control.listInboxTriage(owner);
        data = {
          items: params.needs_you_only ? items.filter((i) => i.needs_you) : items,
        };
        break;
      }
      case 'steward.set_bot': {
        const steward = stewardFor(this.control);
        const ref = params.bot_ref === null ? null : String(params.bot_ref);
        steward.setStewardBot(owner, ref);
        if (ref === null) steward.ensureStewardBot(owner);
        data = { steward_bot_ref: steward.stewardBotRef(owner) ?? null };
        break;
      }
      case 'inbox.list':
        data = residentFor(this.control).inbox(owner, { state: params.state as string | undefined, kind: params.kind as string | undefined, limit: typeof params.limit === 'number' ? params.limit : undefined });
        break;
      case 'inbox.mark_read':
        data = await residentFor(this.control).markInbox(owner, { item_ids: Array.isArray(params.item_ids) ? params.item_ids.map(String) : undefined, all: params.all === true, read: params.read !== false });
        break;
      case 'notice.list':
        data = residentFor(this.control).listNotices(owner, { unread_only: params.unread_only === true, limit: typeof params.limit === 'number' ? params.limit : undefined });
        break;
      case 'notice.mark_read':
        data = residentFor(this.control).markNotices(owner, { ids: Array.isArray(params.ids) ? params.ids.map(String) : undefined, all: params.all === true, read: params.read !== false });
        break;
      case 'bot.resident.set': {
        const svc = residentFor(this.control);
        const { bot_ref, remove, run_now, ...cfg } = params;
        const bot = svc.setResident(owner, String(bot_ref), remove === true ? null : cfg);
        const run_ref = run_now === true ? await svc.runNow(owner, String(bot_ref)) : undefined;
        data = { bot_ref: bot.bot_ref, resident: bot.resident ?? null, run_ref };
        break;
      }
      case 'bot.archive':
        data = residentFor(this.control).archiveBot(owner, String(params.bot_ref));
        break;
      case 'queue.lanes':
        data = queueFor(this.control).lanes(owner);
        break;
      case 'queue.set_concurrency':
        data = await queueFor(this.control).setConcurrency(owner, String(params.bot_ref), { max_concurrent_runs: params.max_concurrent_runs, queue_limit: params.queue_limit });
        break;
      case 'queue.pause':
      case 'queue.resume':
        data = await queueFor(this.control).setPaused(owner, String(params.bot_ref), actionName === 'queue.pause');
        break;
      case 'queue.reorder':
        data = queueFor(this.control).reorder(owner, String(params.run_ref), { priority: params.priority, position: params.position });
        break;
      case 'queue.cancel':
        data = await queueFor(this.control).cancelQueued(owner, String(params.run_ref));
        break;
      case 'todo.reassign':
        data = await reassignTodo(this.control, owner, String(params.todo_ref), { assignee: params.assignee, cancel_previous: params.cancel_previous, cancel_running: params.cancel_running, idempotency_key: input.idempotency_key });
        break;
      case 'todo.bulk_dispatch':
        data = await bulkDispatch(this.control, owner, { todo_refs: params.todo_refs, assignee: params.assignee, idempotency_key: input.idempotency_key });
        break;
      case 'todo.suggest_assignees':
        data = suggestAssignees(this.control, owner, String(params.todo_ref), typeof params.limit === 'number' ? params.limit : undefined);
        break;
      case 'bot.restore':
        data = residentFor(this.control).restoreBot(owner, String(params.bot_ref));
        break;
      case 'bot.continuity.get':
        data = continuityFor(this.control).digest(owner, String(params.bot_ref));
        break;
      case 'bot.handoff':
        data = continuityFor(this.control).createHandoff(
          owner,
          String(params.bot_ref),
          { mode: params.mode, to: { kind: params.to_kind ?? (params.mode === 'escalate' ? 'team' : 'bot'), ref: params.to_ref }, summary: params.summary, from_message_ref: params.from_message_ref },
          input.idempotency_key,
        );
        break;
      case 'bot.handoff.decide':
        if (params.decision !== 'accept' && params.decision !== 'decline') throw new ControlPlaneApiError(400, 'invalid_argument', 'decision must be accept or decline.');
        data = continuityFor(this.control).decideHandoff(owner, String(params.bot_ref), String(params.handoff_ref), params.decision);
        break;
      case 'bot.memory.grant':
        data = continuityFor(this.control).grantMemory(owner, String(params.bot_ref), { memory_ref: params.memory_ref, to_bot_ref: params.to_bot_ref, scope: params.scope }, input.idempotency_key);
        break;
      case 'bot.memory.revoke':
        data = continuityFor(this.control).revokeMemoryGrant(owner, String(params.bot_ref), String(params.grant_ref));
        break;
      case 'team.overview':
        data = residentFor(this.control).teamOverview(owner, { state: params.state as string | undefined, lifecycle: params.lifecycle as string | undefined, role: params.role as string | undefined, min_success_rate: typeof params.min_success_rate === 'number' ? params.min_success_rate : undefined, sort: params.sort as string | undefined });
        break;
      case 'team.recommend':
        data = residentFor(this.control).recommendMembers(owner, { team_ref: params.team_ref as string | undefined, role: params.role as string | undefined, query: params.query as string | undefined, limit: typeof params.limit === 'number' ? params.limit : undefined });
        break;
      case 'triage.settle':
        data = await this.control.settleTriageTarget(
          owner,
          String(params.target_kind) as TriageTargetKind,
          String(params.target_ref),
          { settled: params.settled !== false },
        );
        break;
      case 'triage.snooze':
        data = await this.control.snoozeTriageTarget(
          owner,
          String(params.target_kind) as TriageTargetKind,
          String(params.target_ref),
          {
            minutes: typeof params.minutes === 'number' ? params.minutes : undefined,
            until: params.until ? String(params.until) : undefined,
          },
        );
        break;
      case 'approval.preview': {
        const preview = this.control.approvalGuardPreview(owner, String(params.approval_ref));
        if (!preview) throw new ControlPlaneApiError(404, 'not_found', 'No Tier 2 guard preview for this approval.');
        data = { preview };
        break;
      }
      case 'approval.decide': {
        if (params.decision !== 'approved' && params.decision !== 'denied') {
          throw new ControlPlaneApiError(400, 'invalid_argument', 'decision must be approved or denied.');
        }
        const approvalRef = String(params.approval_ref);
        // Guards are NEVER auto-filled here: a guard read in the same call proves nothing. The caller must
        // pass values it obtained from approval.preview (and showed to a human).
        let guards: { expected_digest?: string; expected_revision?: number } | undefined;
        if (params.decision === 'approved') {
          const preview = this.control.approvalGuardPreview(owner, approvalRef);
          const digest = typeof params.payload_digest === 'string' ? params.payload_digest : undefined;
          const revision = typeof params.intent_revision === 'number' ? params.intent_revision : undefined;
          if (preview && (!digest || revision === undefined)) {
            throw new ControlPlaneApiError(412, 'guard_required', 'Tier 2 approval requires payload_digest and intent_revision from approval.preview.', false, 'approval.preview', undefined, { preview });
          }
          guards = { expected_digest: digest, expected_revision: revision };
        }
        const decided = this.control.decideApproval(owner, approvalRef, params.decision, params.feedback ? String(params.feedback) : undefined, guards);
        if (!decided) throw new ControlPlaneApiError(404, 'not_found', 'Pending approval not found.');
        data = { approval: decided };
        break;
      }
      case 'proposal.create': {
        data = this.control.createProposal(owner, params, input.idempotency_key);
        break;
      }
      case 'proposal.list': {
        data = { proposals: this.control.listProposals(owner, params.status ? String(params.status) : undefined) };
        break;
      }
      case 'proposal.decide': {
        const rev = params.expected_revision !== undefined ? String(params.expected_revision) : undefined;
        data = await this.control.decideProposal(
          owner,
          String(params.proposal_ref),
          {
            kind: params.kind ? String(params.kind) : undefined,
            option_id: params.option_id ? String(params.option_id) : undefined,
            reason: params.reason ? String(params.reason) : undefined,
          },
          input.idempotency_key,
          rev,
        );
        break;
      }
      case 'media.generate':
        data = await mediaServiceFor(this.control).submitJob(owner, input.idempotency_key, params);
        break;
      case 'media.reconcile':
        data = await mediaServiceFor(this.control).reconcileJob(owner, String(params.job_ref));
        break;
      case 'media.adopt':
        data = await mediaServiceFor(this.control).adoptCandidate(owner, String(params.job_ref), String(params.candidate_id));
        break;
      case 'crew.session.create': {
        const session = scenarioServiceFor(this.control).createCrewSession(owner, params);
        await commerceHub(this.control).store.settle();
        data = { session };
        break;
      }
      case 'crew.anchor.freeze': {
        const session = scenarioServiceFor(this.control).freezeAnchor(
          owner,
          String(params.session_ref),
          String(params.anchor_id),
          String(params.reference_uri),
        );
        await commerceHub(this.control).store.settle();
        data = { session };
        break;
      }
      case 'crew.episode.render':
        data = {
          session: await scenarioServiceFor(this.control).renderEpisodeBatch(owner, String(params.session_ref), {
            ...(params.lane === 'off_peak' || params.lane === 'fast' ? { lane: params.lane } : {}),
            ...(typeof params.confirmed === 'boolean' ? { confirmed: params.confirmed } : {}),
          }),
        };
        break;
      case 'crew.shot.reroll':
        data = await scenarioServiceFor(this.control).rerollShotSlot(
          owner,
          String(params.session_ref),
          String(params.shot_id),
          {
            slot: String(params.slot) as ShotSlotKind,
            ...(typeof params.prompt_override === 'string' ? { prompt_override: params.prompt_override } : {}),
            ...(typeof params.dialogue_override === 'string' ? { dialogue_override: params.dialogue_override } : {}),
            ...(typeof params.confirmed === 'boolean' ? { confirmed: params.confirmed } : {}),
          },
        );
        break;
      case 'playbook.skillify':
        data = scenarioServiceFor(this.control).skillify(owner, input.idempotency_key, {
          source_kind: params.source_kind === 'crew_session' || params.source_kind === 'lesson' ? params.source_kind : 'run',
          source_ref: String(params.source_ref),
          ...(typeof params.name === 'string' ? { name: params.name } : {}),
          ...(typeof params.lesson_rule === 'string' ? { lesson_rule: params.lesson_rule } : {}),
          ...(typeof params.create_prompt_app === 'boolean' ? { create_prompt_app: params.create_prompt_app } : {}),
        });
        break;
      case 'pane.deck.get':
        data = paneServiceFor(this.control).getThreadPaneDeck(
          owner,
          params.thread_kind === 'team' ? 'team' : 'bot',
          String(params.thread_ref),
          { ...(typeof params.space_ref === 'string' ? { space_ref: params.space_ref } : {}) },
        );
        break;
      case 'pane.webapp.publish': {
        data = paneServiceFor(this.control).publishWebApp(owner, input.idempotency_key, params);
        await commerceHub(this.control).store.settle();
        break;
      }
      case 'pane.set': {
        data = paneServiceFor(this.control).setAgentPane(owner, input.idempotency_key, params);
        await commerceHub(this.control).store.settle();
        break;
      }
      case 'pane.layout':
        data = { panes: paneServiceFor(this.control).layoutAgentPanes(owner, params) };
        break;
      case 'pane.list':
        data = {
          panes: paneServiceFor(this.control).listAgentPanes(owner, params.thread_kind === 'team' ? 'team' : 'bot', String(params.thread_ref ?? ''), params.include_archived === true),
        };
        break;
      case 'workspace.list':
        data = paneServiceFor(this.control).workspaceList(owner, String(params.bot_ref), typeof params.path === 'string' ? params.path : undefined);
        break;
      case 'workspace.read':
        data = await paneServiceFor(this.control).workspaceRead(owner, String(params.bot_ref), String(params.path ?? ''));
        break;
      case 'stats.board':
        data = computeUsageBoard(this.control, owner, parseRange(typeof params.range === 'string' ? params.range : undefined));
        break;
      case 'stats.rollup':
        data = computeRollup(this.control, owner, parseRange(typeof params.range === 'string' ? params.range : undefined));
        break;
      case 'plugin.list': case 'plugin.get': case 'plugin.install': case 'plugin.enable': case 'plugin.disable': case 'plugin.kill':
      case 'skill.asset.list': case 'skill.asset.get': case 'skill.asset.tag': case 'skill.asset.import': case 'skill.asset.bind': case 'skill.asset.unbind':
      case 'connector.link.list': case 'connector.link.set': case 'connector.link.remove':
        data = await runExtensionAction(this.control, owner, actionName, params);
        break;
      case 'stats.swimlane':
        data = computeSwimlane(this.control, owner, {
          from: typeof params.from === 'string' ? params.from : null,
          to: typeof params.to === 'string' ? params.to : null,
          bot_ref: typeof params.bot_ref === 'string' ? params.bot_ref : null,
          include_steps: params.include_steps === true,
        });
        break;
      case 'commerce.entitlement.get':
        data = commerceHub(this.control).commerce.getEntitlement(owner);
        break;
      case 'commerce.quote': {
        const activeHostedSites = commerceHub(this.control).store.list('hosted_site', owner, (s) => s.state === 'active').length;
        data = commerceHub(this.control).commerce.quote(
          owner,
          {
            operation: String(params.operation) as QuoteOperationKind,
            ...(params.lane === 'off_peak' || params.lane === 'fast' ? { lane: params.lane } : {}),
            ...(params.resolution === '720p' || params.resolution === '1080p' ? { resolution: params.resolution } : {}),
            ...(params.duration_s === 5 || params.duration_s === 10 || params.duration_s === 15 ? { duration_s: params.duration_s } : {}),
            ...(typeof params.shot_count === 'number' ? { shot_count: params.shot_count } : {}),
            ...(params.quality === 'low' || params.quality === 'medium' || params.quality === 'high' || params.quality === 'auto' ? { quality: params.quality } : {}),
          },
          { active_hosted_sites: activeHostedSites },
        );
        break;
      }
      case 'asset.resolve': {
        const locked = this.control.store.deviceLocked.get(owner) ?? false;
        const uris = Array.isArray(params.uris) ? params.uris.map(String) : typeof params.uris === 'string' ? [params.uris] : [];
        const resolved = assetUriResolverFor(this.control).resolveMany(owner, uris, locked);
        data = params.include_excerpt === false
          ? {
              ...resolved,
              items: resolved.items.map(({ excerpt: _excerpt, ...rest }) => rest),
            }
          : resolved;
        break;
      }
      case 'asset.read': {
        const locked = this.control.store.deviceLocked.get(owner) ?? false;
        const encoding = params.encoding === 'base64' ? 'base64' : params.encoding === 'utf-8' ? 'utf-8' : undefined;
        data = assetUriResolverFor(this.control).readContent(
          owner,
          String(params.uri),
          {
            ...(typeof params.max_bytes === 'number' ? { maxBytes: params.max_bytes } : {}),
            ...(typeof params.offset === 'number' ? { offset: params.offset } : {}),
            ...(encoding ? { encoding } : {}),
          },
          locked,
        );
        break;
      }
      case 'asset.search': {
        const locked = this.control.store.deviceLocked.get(owner) ?? false;
        data = assetUriResolverFor(this.control).search(
          owner,
          {
            ...(typeof params.query === 'string' ? { q: params.query } : {}),
            ...(typeof params.kind === 'string' ? { kind: params.kind } : {}),
            ...(typeof params.tag === 'string' ? { tag: params.tag } : {}),
            ...(typeof params.collection === 'string' ? { collection: params.collection } : {}),
            ...(typeof params.domain === 'string' ? { domain: params.domain as AssetDomain } : {}),
            ...(typeof params.limit === 'number' ? { limit: params.limit } : {}),
          },
          locked,
        );
        break;
      }
      case 'asset.link': {
        const refs = Array.isArray(params.refs) ? params.refs.map(String) : typeof params.refs === 'string' ? [params.refs] : [];
        const format = params.format === 'markdown' ? 'markdown' : 'uri';
        data = assetUriResolverFor(this.control).mintLinks(owner, refs, format);
        break;
      }
      case 'asset.organize': {
        const locked = this.control.store.deviceLocked.get(owner) ?? false;
        const rawRef = String(params.artifact_ref).trim();
        let artifactRef = rawRef;
        if (rawRef.startsWith(LARES_ASSET_URI_PREFIX)) {
          const parsed = parseLaresAssetUri(rawRef);
          if (!parsed.ok || parsed.value.kind !== 'artifact') {
            throw new ControlPlaneApiError(
              400,
              'invalid_argument',
              'asset.organize requires an artifact_ref (art_*) or lares://asset/art_* URI.',
              false,
              'pa asset search',
            );
          }
          artifactRef = parsed.value.ref;
        }
        const expectedRevision = typeof params.expected_revision === 'number' ? params.expected_revision : undefined;
        const patchInput: { tags?: string[]; collection?: string | null; note?: string | null } = {};
        if (Array.isArray(params.tags)) patchInput.tags = params.tags.map(String);
        if (params.collection !== undefined) {
          if (params.collection !== null && typeof params.collection !== 'string') {
            throw new ControlPlaneApiError(400, 'invalid_argument', 'collection must be a string or null.');
          }
          patchInput.collection = params.collection;
        }
        if (params.note !== undefined) {
          if (params.note !== null && typeof params.note !== 'string') {
            throw new ControlPlaneApiError(400, 'invalid_argument', 'note must be a string or null.');
          }
          patchInput.note = params.note;
        }
        const artifact = this.control.artifacts.patch(owner, artifactRef, patchInput, expectedRevision, locked);
        data = {
          artifact,
          agent_uri: formatLaresAssetUri(artifact.artifact_ref),
        };
        break;
      }
      default:
        throw new ControlPlaneApiError(400, 'UNKNOWN_ACTION', `Unsupported action "${actionName}".`);
    }

    const projected = data && typeof data === 'object' && 'run' in data && (data as { run?: unknown }).run
      ? { ...data as Record<string, unknown>, ...(this.control.projectAsyncAdmission((data as { run: import('./core.js').Run }).run, (data as { run: import('./core.js').Run }).run.receipt_ref)) }
      : data;
    return {
      schema_version: 'assistant.mcp.execute.v1',
      status: 'success',
      action: descriptor.action,
      digest_sha256_16: descriptor.digest_sha256_16,
      data: projected,
    };
  }

  async execute(
    owner: string,
    input: { action: string; params?: Record<string, unknown>; idempotency_key?: string; confirm_digest?: string; payload_digest?: string },
  ): Promise<{ schema_version: string; status: string; action: string; digest_sha256_16: string; data: unknown; canonical_result?: ReturnType<typeof projectCanonicalResult> }> {
    const advertised = advertisedAction(input.action);
    // Preserve the released MCP protocol faults. Canonical results cover business outcomes after protocol validation.
    if (isGrowthAction(input.action) || isResearchAction(input.action) || input.action.startsWith('decision.') || input.action.startsWith('video.decision.')) return this.executeLegacy(owner, input);
    if (!advertised || (advertised.idempotency_required && !input.idempotency_key) || advertised.approval.confirm_digest) {
      return await this.executeLegacy(owner, input);
    }
    let legacyData: Record<string, unknown> | undefined;
    const result = await this.applicationPort.execute({
      action: input.action,
      params: input.params ?? {},
      identity: { owner_ref: owner, actor_ref: owner, source_kind: 'mcp', client_ref: 'mcp', request_ref: `mcp_${input.idempotency_key ?? input.action}` },
      idempotency_key: input.idempotency_key,
      confirm_digest: input.confirm_digest,
      payload_digest: input.payload_digest,
    }, async (request, command) => {
      const legacy = await this.executeLegacy(owner, { action: request.action, params: request.params, idempotency_key: request.idempotency_key, confirm_digest: request.confirm_digest ?? undefined });
      const data = legacy.data as Record<string, unknown> | undefined;
      legacyData = data;
      const run = data && typeof data.run_ref === 'string' ? { kind: 'run', ref: data.run_ref, revision: 1 } : null;
      const replayed = command.action === 'swarm.post' && data?.replayed === true;
      return buildCanonicalResult({ command_ref: command.command_ref, action: command.action, status: replayed ? 'replayed' : 'succeeded',
        replayed, outcome: 'completed', resource: run, accepted_at: new Date().toISOString() });
    }, advertised.domain === 'swarm' ? 'effect' : 'application').catch((error: unknown) => {
      if (advertised.domain === 'swarm' && error instanceof ApplicationValidationError) {
        throw new ControlPlaneApiError(400, 'invalid_argument', 'Invalid swarm action parameters.', false, advertised.cli_equivalent);
      }
      throw error;
    });
    const descriptor = advertised;
    return {
      schema_version: 'assistant.mcp.execute.v1',
      status: result.status === 'failed' ? 'failed' : 'success',
      action: result.action,
      digest_sha256_16: descriptor?.digest_sha256_16 ?? result.command_ref,
      canonical_result: projectCanonicalResult(result),
      data: legacyData ?? {},
    };
  }

  readResource(owner: string, uri: string) {
    if (!resourceEnabled(uri)) throw new ControlPlaneApiError(404, 'resource_not_found', `Unknown MCP resource URI "${uri}".`);
    if (uri.startsWith(LARES_ASSET_URI_PREFIX)) {
      const locked = this.control.store.deviceLocked.get(owner) ?? false;
      const resolver = assetUriResolverFor(this.control);
      const resolved = resolver.resolveOne(owner, uri, locked);
      if (resolved.status === 'invalid') {
        throw new ControlPlaneApiError(
          400,
          resolved.error_code ?? 'invalid_argument',
          resolved.reason ?? `Invalid opaque asset URI "${uri}".`,
          false,
          'Use lares://asset/(art|ast)_<opaque>',
        );
      }
      if (resolved.status === 'not_found') {
        throw new ControlPlaneApiError(
          404,
          'not_found',
          resolved.reason ?? `Asset not found for URI "${uri}".`,
          false,
          'pa.execute --action asset.search',
        );
      }
      if (resolved.status === 'locked') {
        throw new ControlPlaneApiError(
          423,
          'device_locked',
          resolved.reason ?? 'Device is locked; asset content is unavailable.',
          false,
          'unlock_device',
        );
      }
      if (resolved.status === 'sensitive_blocked') {
        throw new ControlPlaneApiError(
          403,
          'sensitive_path_blocked',
          resolved.reason ?? 'Asset is blocked by the sensitive path denylist.',
          false,
        );
      }
      let contentBlock: ReturnType<typeof resolver.readContent> | null = null;
      try {
        contentBlock = resolver.readContent(owner, uri, { maxBytes: 65536 }, locked);
      } catch (err) {
        if (err instanceof ControlPlaneApiError && err.code === 'no_content') {
          contentBlock = null;
        } else {
          throw err;
        }
      }
      return {
        contents: [
          {
            uri: resolved.uri,
            mimeType: 'application/json',
            text: JSON.stringify(
              {
                schema: LARES_ASSET_URI_SCHEMA,
                asset: resolved,
                ...(contentBlock ? { content: contentBlock } : {}),
              },
              null,
              2,
            ),
          },
        ],
      };
    }
    switch (uri) {
      case 'pa://swarm/brief':
        return { contents: [{ uri, mimeType: 'application/json', text: JSON.stringify(sanitizePackValue(buildSwarmSituationalBrief(this.control, owner))) }] };
      case 'pa://capabilities':
        return {
          contents: [
            {
              uri,
              mimeType: 'application/json',
              text: JSON.stringify(this.capabilities(owner), null, 2),
            },
          ],
        };
      case 'pa://action-catalog':
        return {
          contents: [
            {
              uri,
              mimeType: 'application/json',
              text: JSON.stringify(
                applicationCatalogDocument(),
                null,
                2,
              ),
            },
          ],
        };
      case 'pa://agent-teams/playbooks':
        return {
          contents: [
            {
              uri,
              mimeType: 'application/json',
              text: JSON.stringify({ playbooks: TEAM_PLAYBOOKS }, null, 2),
            },
          ],
        };
      case 'pa://herdr/templates':
        return {
          contents: [
            {
              uri,
              mimeType: 'application/json',
              text: JSON.stringify({ templates: this.control.listHerdrTemplates() }, null, 2),
            },
          ],
        };
      case 'pa://guide/mcp-client-without-cli':
        return {
          contents: [
            {
              uri,
              mimeType: 'text/markdown',
              text: MCP_GUIDE_MARKDOWN,
            },
          ],
        };
      case 'pa://docs/social-v3':
        return {
          contents: [
            {
              uri,
              mimeType: 'text/markdown',
              text: [
                '# Social WorkOS V3 Intelligence Contract (No-Local-CLI)',
                '',
                '- **Temporal Memory (`social.memory.admit` / `social.memory.resolve` / `social.memory.context_pack`)**:',
                '  Same-space/same-topic facts supersede older active facts (`superseded`) or enter `contested` until resolved (`keep` | `discard`).',
                '  ContextPacks are space-isolated and strictly bounded to `<= 2048` bytes.',
                '- **Independent Verifier (`social.verifier.review`)**:',
                '  Self-review (`author_ref === reviewer_ref`) is rejected with `400 self_review_forbidden`.',
                '  Checks: `citation`, `budget`, `consistency`, `taste`. Round 2 failure escalates to `needs_human`.',
                '- **Guarded Event Watchers (`social.watcher.ingest`)**:',
                '  Enforces `autonomy_ceiling <= 1`, Drizzle-persisted `(space_ref, watcher_ref, idempotency_key)` deduplication, `>= 60s` cooldown, and writes a Tier-1 `[untrusted_event]` inbox draft.',
                '- **Browser Copilot & Demo-to-Playbook (`social.copilot.takeover` / `social.copilot.synthesize`)**:',
                '  Pauses automation on CAPTCHA/login walls without capturing credentials; synthesizes digest-locked declarative playbooks (`executable_code: false`, typed input placeholders).',
                '- **Federation Mirror & Guest Passes (`social.federation.guest_pass` / `social.federation.mirror_digest`)**:',
                '  Exports scrubbed group digests (`personal_memory_included: false`) and issues short-lived, turn-capped, SHA-256 hash-verified A2A guest passes (`autonomy_ceiling <= 1`).',
              ].join('\n'),
            },
          ],
        };
      case 'pa://scenarios/matrix':
        return {
          contents: [
            {
              uri,
              mimeType: 'application/json',
              text: JSON.stringify(
                { schema: 'assistant.scenario_matrix.v1', scenarios: scenarioServiceFor(this.control).listMatrix() },
                null,
                2,
              ),
            },
          ],
        };
      case 'pa://docs/lares-v4-multimodal-panes':
        return {
          contents: [
            {
              uri,
              mimeType: 'text/markdown',
              text: [
                '# Lares v4 Multimodal Media, Crew Playbooks, Adaptive Panes & Commerce Guide (No-Local-CLI)',
                '',
                '- **Image & Video (`media.generate` / `media.reconcile` / `media.adopt`)**:',
                '  Image defaults to `openai/gpt-image-2.5-sunburst` (`--quality high`, explicit pixel `WxH`, rejects `2k` and local client file paths).',
                '  Video supports `aigora_gateway` and `scaena_shot` routes. Ambiguous outcomes enter `unknown` (`reconcile_required: true`) — call `media.reconcile`, never blind retry.',
                '- **Manga-Drama Anchor Gate & Slot Reroll (`crew.session.create` / `crew.anchor.freeze` / `crew.episode.render` / `crew.shot.reroll`)**:',
                '  Batch episode video rendering is blocked until all lead character anchors are frozen (`eikona://artifact/<id>` or `art_<id>`). `crew.shot.reroll` regenerates a single slot (`still_frame` | `video_clip` | `voiceover` | `dialogue`) without altering sibling shots.',
                '- **Adaptive Panes & Sandboxed WebApps (`pane.deck.get` / `pane.webapp.publish`)**:',
                '  WebApps run inside `sandbox="allow-scripts"` (`allow-same-origin` is strictly forbidden) with external scripts/secrets stripped and read-only `lares:data-feed` updates.',
                '- **Commerce & Quotes (`commerce.entitlement.get` / `commerce.quote`)**:',
                '  Supports `self_hosted_byok` (zero platform surcharge) and `managed_cloud` (`free` | `plus` | `pro` | `studio`, `off_peak` 50% discount). Unknown balances are always `null`, never `0`.',
              ].join('\n'),
            },
          ],
        };
      default:
        throw new ControlPlaneApiError(404, 'resource_not_found', `Unknown MCP resource URI "${uri}".`);
    }
  }

  async handleRpc(req: JsonRpcRequest, owner = this.defaultOwner): Promise<JsonRpcResponse | null> {
    if (!req || req.jsonrpc !== '2.0' || typeof req.method !== 'string') {
      return {
        jsonrpc: '2.0',
        id: req?.id ?? null,
        error: { code: -32600, message: 'Invalid JSON-RPC 2.0 request.' },
      };
    }
    if (req.id === undefined) {
      // Notification (e.g. notifications/initialized)
      return null;
    }

    try {
      switch (req.method) {
        case 'initialize':
          return {
            jsonrpc: '2.0',
            id: req.id,
            result: {
              protocolVersion: '2024-11-05',
              serverInfo: {
                name: 'personal-assistant-mcp',
                version: '0.1.0',
              },
              capabilities: {
                tools: { listChanged: false },
                resources: { subscribe: false, listChanged: false },
              },
            },
          };
        case 'ping':
          return { jsonrpc: '2.0', id: req.id, result: {} };
        case 'tools/list':
          return {
            jsonrpc: '2.0',
            id: req.id,
            result: { tools: MCP_TOOLS },
          };
        case 'resources/list':
          return {
            jsonrpc: '2.0',
            id: req.id,
            result: { resources: availableMcpResources() },
          };
        case 'resources/templates/list':
          return {
            jsonrpc: '2.0',
            id: req.id,
            result: { resourceTemplates: MCP_RESOURCE_TEMPLATES },
          };
        case 'resources/read': {
          const uri = String((req.params ?? {}).uri ?? '');
          return {
            jsonrpc: '2.0',
            id: req.id,
            result: this.readResource(owner, uri),
          };
        }
        case 'tools/call': {
          const toolName = String((req.params ?? {}).name ?? '');
          const args = ((req.params ?? {}).arguments ?? {}) as Record<string, unknown>;
          if (toolName === 'pa.search') {
            const payload = this.search(owner, {
              query: args.query ? String(args.query) : undefined,
              domain: args.domain ? String(args.domain) : undefined,
              include_live_resources: args.include_live_resources !== false,
            });
            return {
              jsonrpc: '2.0',
              id: req.id,
              result: {
                content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }],
                structuredContent: payload,
                isError: false,
              },
            };
          }
          if (toolName === 'pa.execute') {
            const payload = await this.execute(owner, {
              action: String(args.action ?? ''),
              params: (args.params as Record<string, unknown> | undefined) ?? {},
              idempotency_key: args.idempotency_key ? String(args.idempotency_key) : undefined,
              confirm_digest: args.confirm_digest ? String(args.confirm_digest) : undefined,
            });
            return {
              jsonrpc: '2.0',
              id: req.id,
              result: {
                content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }],
                structuredContent: payload,
                isError: false,
              },
            };
          }
          if (toolName === 'agent_plan') {
            const action = String(args.action ?? 'enter');
            const result = action === 'enter'
              ? await this.control.plans.create(owner, { thread_key: String(args.thread_key ?? 'mcp:' + owner), owner_ref: owner, title: String(args.title ?? 'Agent plan'), mode: args.mode ?? 'autonomous', execution_policy: args.execution_policy ?? 'approve_then_auto', cli_adapter: { runtime_ref: 'rt_pa_native', kind: 'pa_native', plan_support: 'native' }, markdown: String(args.markdown ?? 'Plan'), decisions: args.decision ? [args.decision] : [], steps: Array.isArray(args.steps) ? args.steps : [] }, 'mcp-agent-plan-' + String(args.plan_ref ?? crypto.randomUUID()))
              : action === 'ask_decisions' ? await this.control.plans.askDecisions(owner, String(args.plan_ref), args.decision ? [args.decision] : [])
              : action === 'propose' ? await this.control.plans.propose(owner, String(args.plan_ref), args)
              : action === 'execute' ? await this.control.plans.execute(owner, String(args.plan_ref))
              : await this.control.plans.updateStep(owner, String(args.plan_ref), String(args.step_id), String(args.status) as never, args.evidence_summary ? String(args.evidence_summary) : undefined);
            return { jsonrpc: '2.0', id: req.id, result: { content: [{ type: 'text', text: JSON.stringify(result) }], structuredContent: result, isError: false } };
          }
          if (isFleetTool(toolName)) {
            const payload = await callFleetTool(this.control, owner, toolName, args);
            return {
              jsonrpc: '2.0',
              id: req.id,
              result: { content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }], structuredContent: payload, isError: false },
            };
          }
          return {
            jsonrpc: '2.0',
            id: req.id,
            error: {
              code: -32602,
              message: `Unknown tool "${toolName}". Expected "pa.search" or "pa.execute".`,
            },
          };
        }
        default:
          return {
            jsonrpc: '2.0',
            id: req.id,
            error: { code: -32601, message: `Method not found: ${req.method}` },
          };
      }
    } catch (err) {
      if (err instanceof ControlPlaneApiError) {
        return {
          jsonrpc: '2.0',
          id: req.id,
          error: {
            code: err.code === 'UNKNOWN_ACTION' || err.status === 400 ? -32602 : -32000,
            message: err.message,
            data: {
              code: err.code,
              status: err.status,
              retryable: err.retryable,
              recovery: err.recovery,
            },
          },
        };
      }
      return {
        jsonrpc: '2.0',
        id: req.id,
        error: {
          code: -32603,
          message: err instanceof Error ? err.message : 'Internal MCP error',
        },
      };
    }
  }
}
