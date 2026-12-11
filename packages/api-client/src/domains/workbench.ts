import type { UiSnapshot } from '@pa/contracts'
import type { ApiHttpClient } from '../http'
import { ResumableEventStream, type ResumableEventStreamOptions } from '../stream'

export interface WorkbenchEventItem {
  id: string
  seq: number
  t: string
  agent_ref: string | null
  kind: string | null
  tool: string | null
  dur_ms: number | null
  ok: boolean | null
  files: string[] | null
  first_line: string | null
}

export interface WorkbenchEventDetail extends WorkbenchEventItem {
  raw: Record<string, unknown> | null
}

export interface WorkbenchEventsPage {
  events: WorkbenchEventItem[]
  next_seq: number
  truncated?: boolean
}

export interface WorkbenchSnapshotPayload {
  generated_at: string
  queues: {
    bots: Array<{ ref: string; name: string; state: string; elapsed_ms: number | null; tokens: number | null }>
    teams: Array<{ ref: string; name: string; state: string; elapsed_ms: number | null; tokens: number | null }>
    quests: Array<{ ref: string; name: string; state: string; elapsed_ms: number | null; tokens: number | null }>
    tasks: Array<{ ref: string; name: string; state: string; blocked_by: string[] | null }>
  }
  agents: Array<{
    ref: string
    name: string
    seq: number
    state: string
    elapsed_ms: number | null
    tokens: number | null
    parent_ref: string | null
    pane_ref: string | null
    last_event_at: string | null
  }>
  artifacts: Array<{
    ref: string
    kind: string
    title: string
    meta: string | null
    created_at: string
  }>
  telemetry: {
    calls_per_15s: number | null
    tool_stream: unknown
    tokens: { rate_per_s: number | null; series: unknown[] }
    tool_time: unknown
  }
}

export interface UiSnapshotQuery {
  sections?: readonly string[]
  include?: readonly string[]
}

export interface WorkbenchApi {
  getSnapshot(): Promise<WorkbenchSnapshotPayload>
  getUiSnapshot(query?: UiSnapshotQuery): Promise<UiSnapshot>
  listEvents(query?: { since?: number; limit?: number }): Promise<WorkbenchEventsPage>
  getEventDetail(eventId: string): Promise<WorkbenchEventDetail>
  openStream<T = { seq: number; events: WorkbenchEventItem[]; dropped: number }>(
    options?: Omit<ResumableEventStreamOptions<T>, 'url' | 'baseUrl'>,
  ): ResumableEventStream<T>
}

export function createWorkbenchApi(http: ApiHttpClient): WorkbenchApi {
  return {
    getSnapshot: () => http.get<WorkbenchSnapshotPayload>('/api/v1/workbench/snapshot', { useEtagCache: false }),
    getUiSnapshot: (query?: UiSnapshotQuery) =>
      http.get<UiSnapshot>('/v1/ui/snapshot', {
        query: query
          ? {
              ...(query.sections?.length ? { sections: query.sections.join(',') } : {}),
              ...(query.include?.length ? { include: query.include.join(',') } : {}),
            }
          : undefined,
      }),
    listEvents: (query) => http.get<WorkbenchEventsPage>('/api/v1/workbench/events', { query, useEtagCache: false }),
    getEventDetail: (eventId) =>
      http.get<WorkbenchEventDetail>(`/api/v1/workbench/events/${encodeURIComponent(eventId)}`),
    openStream: <T = { seq: number; events: WorkbenchEventItem[]; dropped: number }>(
      options?: Omit<ResumableEventStreamOptions<T>, 'url' | 'baseUrl'>,
    ) =>
      new ResumableEventStream<T>({
        url: '/api/v1/workbench/stream',
        baseUrl: http.baseUrl,
        credentials: http.getCredentials(),
        fetch: http.getFetch(),
        headers: () => ({ ...http.getDefaultHeaders(), ...http.getAuthHeaders() }),
        ...options,
      }),
  }
}
