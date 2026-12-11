import { TeamRunGraphSchema, type DagRuntimeKind, type TeamRunGraph } from '../../../packages/contracts/src/dag-triage.js';
import { ControlPlaneApiError } from '../errors.js';

export type GraphCandidate = { member_ref: string; runtime_kind: DagRuntimeKind; runtime_ref: string; capability_tags: readonly string[] };
export type RoutedGraphNode = TeamRunGraph['nodes'][number] & Pick<GraphCandidate, 'member_ref' | 'runtime_ref'>;

/** Validate the entire plan before admitting the lead. Roster order breaks capability ties. */
export function routeTeamRunGraph(input: TeamRunGraph, candidates: readonly GraphCandidate[], maxDepth: number, maxFanout: number): RoutedGraphNode[] {
  const result = TeamRunGraphSchema.safeParse(input);
  if (!result.success) throw new ControlPlaneApiError(400, 'invalid_argument', 'Invalid TeamRunGraph.');
  const nodes = result.data.nodes;
  const byRef = new Map(nodes.map(n => [n.node_ref, n]));
  if (byRef.size !== nodes.length) throw new ControlPlaneApiError(400, 'invalid_argument', 'Duplicate DAG node ref.');
  const depths = new Map<string, number>();
  const visiting = new Set<string>();
  const fanout = new Map<string, number>();
  function visit(node: typeof nodes[number]): number {
    const known = depths.get(node.node_ref);
    if (known !== undefined) return known;
    if (visiting.has(node.node_ref)) throw new ControlPlaneApiError(409, 'dag_cycle_detected', 'Cycle at DAG node ' + node.node_ref);
    visiting.add(node.node_ref);
    let depth = 1;
    for (const dep of new Set(node.depends_on)) {
      const predecessor = byRef.get(dep);
      if (!predecessor) throw new ControlPlaneApiError(400, 'invalid_argument', 'Unknown DAG dependency ' + dep);
      depth = Math.max(depth, visit(predecessor) + 1);
      fanout.set(dep, (fanout.get(dep) ?? 0) + 1);
    }
    visiting.delete(node.node_ref);
    depths.set(node.node_ref, depth);
    return depth;
  }
  for (const node of nodes) visit(node);
  if (Math.max(...depths.values()) > maxDepth) throw new ControlPlaneApiError(409, 'dag_depth_exceeded', 'DAG exceeds the team depth limit.');
  if (Math.max(nodes.filter(n => !n.depends_on.length).length, ...fanout.values()) > maxFanout) {
    throw new ControlPlaneApiError(409, 'dag_fanout_exceeded', 'DAG exceeds the team fan-out limit.');
  }
  return nodes.map(node => {
    const match = candidates.find(m => m.runtime_kind === node.runtime_kind && node.capability_tags.every(tag => m.capability_tags.includes(tag)));
    if (!match) throw new ControlPlaneApiError(409, 'dag_capability_unavailable', 'No matching team member for ' + node.node_ref);
    return { ...node, member_ref: match.member_ref, runtime_ref: match.runtime_ref };
  });
}
