import type {
  AgentTeamItem,
  AgentTeamMember,
  AgentTeamMemberRole,
  AgentTeamPolicy,
  AsyncAdmissionResponse,
  TeamCollaborationMode,
  UiSnapshot,
} from '@pa/contracts'

/** 编队写操作：与 `/v1/agent-teams/**` 路由一一对应。 */
export type AgentTeamMutation =
  | {
      op: 'create'
      displayName: string
      purpose?: string
      leadBotRef: string
      goalRef?: string
      members?: { member_ref: string; kind: AgentTeamMember['kind'] }[]
      policy?: Partial<AgentTeamPolicy>
    }
  | {
      op: 'update'
      teamRef: string
      expectedRevision: number
      patch: {
        display_name?: string
        purpose?: string
        goal_ref?: string
        policy?: Partial<AgentTeamPolicy>
        /** 空字符串表示清除 */
        playbook_id?: string
        collaboration_mode?: TeamCollaborationMode
      }
    }
  | {
      op: 'add_member'
      teamRef: string
      memberRef: string
      kind: AgentTeamMember['kind']
      role?: Exclude<AgentTeamMemberRole, 'unsupported'>
    }
  | { op: 'remove_member'; teamRef: string; memberRef: string }
  | { op: 'pause'; teamRef: string }
  | { op: 'resume'; teamRef: string }
  | { op: 'dispatch'; teamRef: string; brief?: string; goalRef?: string; approvalTier?: number; /** 按剧本分阶段执行（staged_playbook_v1；服务端默认 false） */ staged?: boolean }

export interface AgentTeamMutationResult {
  snapshot: UiSnapshot
  team?: AgentTeamItem
  runRef?: string
  admission?: AsyncAdmissionResponse
  replayed?: boolean
}

export interface TeamPlaybookSummary {
  playbook_id: string
  name: string
  summary: string
}

export function normalizeTeamPlaybooks(raw: unknown): TeamPlaybookSummary[] {
  const list = (raw as { playbooks?: unknown } | null)?.playbooks
  if (!Array.isArray(list)) return []
  return list.flatMap((p) => {
    const r = (p ?? {}) as Record<string, unknown>
    if (typeof r.playbook_id !== 'string' || !r.playbook_id) return []
    return [{ playbook_id: r.playbook_id, name: typeof r.name === 'string' ? r.name : r.playbook_id, summary: typeof r.summary === 'string' ? r.summary : '' }]
  })
}
