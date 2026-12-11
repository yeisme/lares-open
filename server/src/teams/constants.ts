/** Team 世界的编队上限与协作方式；core.ts 原样再导出以保持旧 import 路径。 */
export const TEAM_COLLABORATION_MODES = ['sequential', 'parallel', 'review_loop'] as const;
export type TeamCollaborationMode = (typeof TEAM_COLLABORATION_MODES)[number];
export const MAX_SUBAGENT_DEPTH = 1;
export const MAX_SUBAGENT_DEPTH_CEILING = 8;
export const MAX_TEAM_MEMBERS = 8;
export const DEFAULT_MAX_QUEUED_RUNS = 8;

/** Legacy workspaces default to one child level. An invalid setting cannot disable the guard. */
export function subagentDepthLimit(teamLimit?: number) {
  const value = teamLimit ?? Number(process.env.PA_MAX_SUBAGENT_DEPTH ?? MAX_SUBAGENT_DEPTH);
  return Number.isSafeInteger(value) && value >= 0 ? Math.min(value, MAX_SUBAGENT_DEPTH_CEILING) : MAX_SUBAGENT_DEPTH;
}
