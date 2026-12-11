import {
  ApprovalGrantSchema, ApprovalGrantsResponseSchema, WorkspaceInfoSchema, WorkspaceMemberSchema, WorkspaceMembersResponseSchema, WorkspacesResponseSchema,
  type ApprovalGrantInput, type WorkspaceMemberInput,
} from '@pa/contracts'
import { ResultHttpTransport } from './transport-result'

const grants = '/v1/approvals/grants'
const workspaces = '/v1/workspaces'
const workspacePath = (ref: string) => workspaces + '/' + encodeURIComponent(ref)
const grantPath = (workspace: string, ref?: string) =>
  grants + (ref ? '/' + encodeURIComponent(ref) : '') + '?workspace_ref=' + encodeURIComponent(workspace)

export class WorkspaceGrantsApi extends ResultHttpTransport {
  listWorkspaces(signal?: AbortSignal) {
    return this.request(workspaces, WorkspacesResponseSchema, { signal })
  }
  getWorkspace(workspace: string) {
    return this.request(workspacePath(workspace), WorkspaceInfoSchema)
  }
  createWorkspace(name: string, fromWorkspace?: string) {
    return this.request(workspaces + (fromWorkspace ? '?workspace_ref=' + encodeURIComponent(fromWorkspace) : ''),
      WorkspaceInfoSchema, { method: 'POST', body: { name } })
  }
  listMembers(workspace: string) {
    return this.request(workspacePath(workspace) + '/members', WorkspaceMembersResponseSchema)
  }
  setMember(workspace: string, member: WorkspaceMemberInput) {
    return this.request(workspacePath(workspace) + '/members', WorkspaceMemberSchema, { method: 'POST', body: member })
  }
  removeMember(workspace: string, user: string) {
    return this.request(workspacePath(workspace) + '/members/' + encodeURIComponent(user), WorkspaceMemberSchema, { method: 'DELETE' })
  }
  listGrants(workspace: string, signal?: AbortSignal) {
    return this.request(grantPath(workspace), ApprovalGrantsResponseSchema, { signal })
  }
  getGrant(workspace: string, ref: string) {
    return this.request(grantPath(workspace, ref), ApprovalGrantSchema)
  }
  createGrant(workspace: string, input: ApprovalGrantInput) {
    return this.request(grantPath(workspace), ApprovalGrantSchema, { method: 'POST', body: input })
  }
  updateGrant(workspace: string, ref: string, patch: Partial<ApprovalGrantInput>) {
    return this.request(grantPath(workspace, ref), ApprovalGrantSchema, { method: 'PATCH', body: patch })
  }
  revokeGrant(workspace: string, ref: string) {
    return this.request(grantPath(workspace, ref), ApprovalGrantSchema, { method: 'DELETE' })
  }
}
