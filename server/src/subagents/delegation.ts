import { DelegationPacketSchema, type DelegationPacket } from '../../../packages/contracts/src/dag-triage.js';
import { ControlPlaneApiError } from '../errors.js';
import type { Run } from '../runs/types.js';
import type { Store } from '../goals/store.js';
import type { RoutedGraphNode } from '../teams/run-graph.js';
import { MAX_SUBAGENT_DEPTH_CEILING, subagentDepthLimit } from '../teams/constants.js';

export interface DelegationInput {
  can_delegate?: boolean;
  max_depth?: number;
  constraints?: string[];
  allowed_asset_uris?: string[];
  node_ref?: string;
}

export interface DelegatedRun extends Run {
  delegation_packet?: DelegationPacket;
  run_graph?: RoutedGraphNode[];
  dag_root_ref?: string;
  dag_node_ref?: string;
  delegated_member_ref?: string;
  legacy_depth_error?: boolean;
}

export function assertMayDelegate(store: Store, parent: DelegatedRun, legacy: boolean) {
  // Brief workers have their own two-level contract. A recovered child with
  // missing ancestry/packet must never acquire a fresh delegation budget.
  const policy = parent.team_ref ? store.agentTeams.get(parent.team_ref)?.policy : undefined;
  const limit = parent.spawned_by === 'brief' ? 2 : subagentDepthLimit(policy?.max_subagent_depth);
  const packet = parent.delegation_packet;
  const ceiling = Math.min(limit, packet?.max_depth ?? limit);
  const depth = Math.max(parent.depth ?? 0, packet?.depth ?? 0);
  if (packet?.can_delegate === false || depth >= ceiling || (parent.parent_run_ref && !packet && parent.depth === undefined)) {
    const code = 'leaf_delegation_forbidden';
    store.emit('run.delegation_denied', parent.ref, { run_ref: parent.ref, owner_ref: parent.owner_ref },
      { code, depth, max_depth: ceiling }, parent.revision);
    // Older role-based clients branch on the original depth error. Include the
    // canonical denial in the structured details and audit event on both paths.
    const compatibility = legacy && (parent.legacy_depth_error || !packet) && depth >= ceiling;
    throw new ControlPlaneApiError(409, compatibility ? 'subagent_depth_exceeded' : code,
      'Leaf runs cannot delegate.', false, 'inspect_parent', undefined, { code, depth, max_depth: ceiling });
  }
  return { depth: depth + 1, ceiling };
}

export function makePacket(parent: DelegatedRun, input: DelegationInput, summary: string, uris: string[], depth: number, ceiling: number, node?: RoutedGraphNode) {
  const requested = input.max_depth ?? ceiling;
  if (!Number.isSafeInteger(requested) || requested < depth || requested > MAX_SUBAGENT_DEPTH_CEILING) {
    throw new ControlPlaneApiError(400, 'invalid_argument', 'Invalid delegation depth budget.');
  }
  const inherited = parent.delegation_packet;
  if (inherited && uris.some(uri => !inherited.allowed_asset_uris.includes(uri))) {
    throw new ControlPlaneApiError(403, 'delegation_asset_forbidden', 'Child asset is outside the parent packet.');
  }
  const max_depth = Math.min(ceiling, requested);
  const parsed = DelegationPacketSchema.safeParse({
    goal_ref: parent.goal_ref, task_summary: summary, allowed_asset_uris: uris,
    constraints: [...new Set([...(inherited?.constraints ?? []), ...(input.constraints ?? [])])],
    depth, max_depth, can_delegate: depth < max_depth && (node?.can_delegate ?? true) && (input.can_delegate ?? true),
  });
  if (!parsed.success) throw new ControlPlaneApiError(400, 'invalid_argument', 'Invalid delegation packet.');
  return parsed.data;
}
