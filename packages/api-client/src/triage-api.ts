import {
  TriageIntakeSchema, TriageListSchema, type TriageCreate, type TriageIntake, type TriageTransition,
} from '@pa/contracts'
import { ResultHttpTransport } from './transport-result'

function path(workspace: string, suffix = '', state?: TriageIntake['state']) {
  const params = new URLSearchParams({ workspace_ref: workspace })
  if (state) params.set('state', state)
  return '/v1/triage' + suffix + '?' + params
}

export class TriageApi extends ResultHttpTransport {
  list(workspace: string, state?: TriageIntake['state'], signal?: AbortSignal) {
    return this.request(path(workspace, '', state), TriageListSchema, { signal })
  }
  create(workspace: string, input: TriageCreate) {
    return this.request(path(workspace), TriageIntakeSchema, { method: 'POST', body: input })
  }
  transition(workspace: string, ref: string, input: TriageTransition) {
    return this.request(path(workspace, '/' + encodeURIComponent(ref) + '/transition'), TriageIntakeSchema, { method: 'POST', body: input })
  }
}
