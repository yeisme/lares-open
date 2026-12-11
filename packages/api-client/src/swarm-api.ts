import {
  SwarmBoardPostResultSchema,
  SwarmDelegatedExecutionSchema,
  SwarmSituationalBriefSchema,
  SwarmViewProjectionSchema,
  type SwarmBoardPostInput,
  type SwarmBoardPostResult,
  type SwarmDelegatedExecution,
  type SwarmSituationalBrief,
  type SwarmViewProjection,
} from '@pa/contracts'
import { ResultHttpTransport, type TransportResult } from './transport-result'

export interface SwarmSituationalBriefQuery {
  compact?: boolean
  teamRef?: string
  botRef?: string
  signal?: AbortSignal
}

export interface SwarmBoardPostOptions {
  idempotencyKey?: string
}

export interface SwarmExecutionQuery {
  reconcile?: boolean
  signal?: AbortSignal
}

export interface SwarmTransport {
  getSwarmView(teamRef: string, signal?: AbortSignal): Promise<TransportResult<SwarmViewProjection>>
  postSwarmBoard(
    teamRef: string,
    input: SwarmBoardPostInput,
    options?: SwarmBoardPostOptions,
  ): Promise<TransportResult<SwarmBoardPostResult>>
  getDelegatedExecution(
    runRef: string,
    options?: SwarmExecutionQuery,
  ): Promise<TransportResult<SwarmDelegatedExecution>>
  getSituationalBrief(options?: SwarmSituationalBriefQuery): Promise<TransportResult<SwarmSituationalBrief>>
}

const teamBase = (teamRef: string) => `/v1/teams/${encodeURIComponent(teamRef)}`

export class HttpSwarmTransport extends ResultHttpTransport implements SwarmTransport {
  getSwarmView(teamRef: string, signal?: AbortSignal): Promise<TransportResult<SwarmViewProjection>> {
    return this.request(`${teamBase(teamRef)}/swarm-view`, SwarmViewProjectionSchema, { signal })
  }

  postSwarmBoard(
    teamRef: string,
    input: SwarmBoardPostInput,
    options: SwarmBoardPostOptions = {},
  ): Promise<TransportResult<SwarmBoardPostResult>> {
    const idempotencyKey = options.idempotencyKey ?? (input.wake_mentions ? true : undefined)
    return this.request(`${teamBase(teamRef)}/swarm-board/post`, SwarmBoardPostResultSchema, {
      method: 'POST',
      body: input,
      ...(idempotencyKey !== undefined ? { idempotencyKey } : {}),
    })
  }

  getDelegatedExecution(
    runRef: string,
    options: SwarmExecutionQuery = {},
  ): Promise<TransportResult<SwarmDelegatedExecution>> {
    const suffix = options.reconcile ? '/reconcile' : ''
    return this.request(
      `/v1/teams/executions/${encodeURIComponent(runRef)}${suffix}`,
      SwarmDelegatedExecutionSchema,
      { signal: options.signal, useEtagCache: !options.reconcile },
    )
  }

  getSituationalBrief(options: SwarmSituationalBriefQuery = {}): Promise<TransportResult<SwarmSituationalBrief>> {
    return this.request('/v1/swarm/situational-brief', SwarmSituationalBriefSchema, {
      query: {
        ...(options.compact ? { compact: 1 } : {}),
        ...(options.teamRef ? { team_ref: options.teamRef } : {}),
        ...(options.botRef ? { bot_ref: options.botRef } : {}),
      },
      signal: options.signal,
    })
  }
}

export function createSwarmTransport(options: { baseUrl?: string; fetch?: typeof fetch } = {}): SwarmTransport {
  return new HttpSwarmTransport(options.baseUrl, options.fetch)
}
