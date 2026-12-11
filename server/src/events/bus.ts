import type { DispatchRule } from './trigger-rule.js'
import { sql } from 'drizzle-orm'
import { isDeepStrictEqual } from 'node:util'
import { AgentEventEnvelopeSchema, type AgentEventEnvelope, type DeadLetterEntry, type HookAuditRecord } from '../../../packages/contracts/src/agent-events.js'
import type { AssistantDb } from '../db/client.js'
import { ControlPlaneApiError } from '../errors.js'

export type EventInput = Omit<AgentEventEnvelope, 'seq' | 'event_id' | 'occurred_at'> & Partial<Pick<AgentEventEnvelope, 'event_id' | 'occurred_at'>>
export type Delivery = {
  id: string; event: AgentEventEnvelope; rule: DispatchRule; attempts: number
  bucket_key?: string; retry_at?: number
  status: 'queued' | 'running' | 'awaiting_approval'; approved?: boolean; ancestors?: string[]; dlq_id?: string
}
export interface BucketReceipt {
  rule_id: string
  decision: 'queued' | 'approval_denied' | 'quiet_dropped' | 'quiet_queued' | 'probe_healthy' | 'delivered' | 'dead_letter'
  event_id: string
  tokens_used?: 0
  observed?: number
  run_ref?: string
}
export type TriggerAdmission = { rule_id: string; decision: string; idempotency_key?: string }
export type RoutingState = {
  seq: number; rules: DispatchRule[]; jobs: Delivery[]; dedupe: Record<string, number>; dlq: (DeadLetterEntry & { bucket_key?: string; run_ref?: string })[]
  buckets?: Record<string, BucketReceipt>; webhookKeys?: Record<string, string>
}
const initial = (): RoutingState => ({ seq: 0, rules: [], jobs: [], dedupe: {}, dlq: [] })
type Exec = Pick<AssistantDb, 'execute'>
export const missing = () => new ControlPlaneApiError(404, 'not_found', 'Resource not found.')
export const invalid = (message: string) => new ControlPlaneApiError(400, 'invalid_argument', message)

/** The owner row serializes seq allocation, dedupe and delivery admission in the same transaction. */
export class AgentEventBus {
  private lastSeq = 0
  private states = new Map<string, RoutingState>()
  private events = new Map<string, AgentEventEnvelope[]>()
  private audits: HookAuditRecord[] = []
  private locks = new Map<string, Promise<unknown>>()
  private streamListeners = new Map<string, Set<() => void>>()
  constructor(private db?: AssistantDb) {}
  admit?: (state: RoutingState, event: AgentEventEnvelope, ancestors: string[]) => TriggerAdmission[] | void
  wake?: (owner: string) => void

  /** Subscribe to push wakeups whenever new events commit for `owner` (replaces polling loops). */
  subscribeOwner(owner: string, listener: () => void): () => void {
    let set = this.streamListeners.get(owner)
    if (!set) {
      set = new Set()
      this.streamListeners.set(owner, set)
    }
    set.add(listener)
    return () => {
      const current = this.streamListeners.get(owner)
      if (!current) return
      current.delete(listener)
      if (current.size === 0) this.streamListeners.delete(owner)
    }
  }

  notifyOwner(owner: string): void {
    const set = this.streamListeners.get(owner)
    if (!set) return
    for (const fn of [...set]) {
      try { fn() } catch { /* ignore subscriber error */ }
    }
  }

  static async open(db: AssistantDb) {
    await db.execute(sql`CREATE SEQUENCE IF NOT EXISTS agent_event_seq`)
    await db.execute(sql`CREATE TABLE IF NOT EXISTS agent_event_owners (owner_ref text PRIMARY KEY, state jsonb NOT NULL)`)
    await db.execute(sql`CREATE TABLE IF NOT EXISTS agent_event_log (owner_ref text NOT NULL, seq bigint NOT NULL, event_id text NOT NULL, idem text NOT NULL, correlation_id text NOT NULL, envelope jsonb NOT NULL, PRIMARY KEY (owner_ref, seq), UNIQUE(owner_ref, event_id), UNIQUE(owner_ref, idem))`)
    await db.execute(sql`CREATE TABLE IF NOT EXISTS agent_hook_audits (seq bigserial PRIMARY KEY, owner_ref text NOT NULL, record jsonb NOT NULL)`)
    return new AgentEventBus(db)
  }
  async owners(): Promise<string[]> {
    if (!this.db) return [...this.states.keys()]
    const rows = await this.db.execute(sql`SELECT owner_ref FROM agent_event_owners`)
    return rows.map(row => String(row.owner_ref))
  }
  async head(owner: string): Promise<number> {
    if (!this.db) return this.states.get(owner)?.seq ?? 0
    const rows = await this.db.execute(sql`SELECT MAX(seq) AS seq FROM agent_event_log WHERE owner_ref = ${owner}`)
    return Number(rows[0]?.seq ?? 0)
  }
  async state(owner: string): Promise<RoutingState> {
    if (!this.db) return structuredClone(this.states.get(owner) ?? initial())
    const rows = await this.db.execute(sql`SELECT state FROM agent_event_owners WHERE owner_ref = ${owner}`)
    return (rows[0]?.state as RoutingState) ?? initial()
  }
  async change<T>(owner: string, work: (state: RoutingState, tx?: Exec) => T | Promise<T>): Promise<T> {
    if (this.db) {
      let seqAdvanced = false
      const res = await this.db.transaction(async tx => {
        await tx.execute(sql`INSERT INTO agent_event_owners (owner_ref, state) VALUES (${owner}, ${JSON.stringify(initial())}::jsonb) ON CONFLICT DO NOTHING`)
        const rows = await tx.execute(sql`SELECT state FROM agent_event_owners WHERE owner_ref = ${owner} FOR UPDATE`)
        const state = rows[0].state as RoutingState
        const seqBefore = state.seq
        const before = JSON.stringify(state)
        const result = await work(state, tx)
        seqAdvanced = state.seq > seqBefore
        const after = JSON.stringify(state)
        if (after !== before) await tx.execute(sql`UPDATE agent_event_owners SET state = ${after}::jsonb WHERE owner_ref = ${owner}`)
        return result
      })
      if (seqAdvanced) this.notifyOwner(owner)
      return res
    }
    let seqAdvanced = false
    const op = (this.locks.get(owner) ?? Promise.resolve()).catch(() => {}).then(async () => {
      const state = structuredClone(this.states.get(owner) ?? initial())
      const seqBefore = state.seq
      const result = await work(state)
      seqAdvanced = state.seq > seqBefore
      this.states.set(owner, state)
      return structuredClone(result)
    })
    this.locks.set(owner, op)
    try {
      const out = await op
      if (seqAdvanced) this.notifyOwner(owner)
      return out
    } finally { if (this.locks.get(owner) === op) this.locks.delete(owner) }
  }
  async publish(input: EventInput, ancestors: string[] = []): Promise<AgentEventEnvelope> {
    return (await this.dispatchDomainEvent(input, ancestors)).event
  }
  async dispatchDomainEvent(input: EventInput, ancestors: string[] = []) {
    const owner = input.owner_ref
    const result = await this.change(owner, (state, tx) => this.append(state, tx, input, ancestors))
    this.wake?.(owner)
    return result
  }
  /** Called under the owner lock so a scheduled cursor, event and job commit together. */
  async append(state: RoutingState, tx: Exec | undefined, input: EventInput, ancestors: string[], route = true) {
    const event = AgentEventEnvelopeSchema.parse({ ...input, seq: 1, event_id: input.event_id ?? crypto.randomUUID(), occurred_at: input.occurred_at ?? new Date().toISOString() })
    if (event.causation_id === undefined) delete event.causation_id
    const owner = event.owner_ref
    const log = this.events.get(owner) ?? []
    const prior = tx ? (await tx.execute(sql`SELECT envelope FROM agent_event_log WHERE owner_ref = ${owner} AND (idem = ${event.idempotency_key} OR event_id = ${event.event_id})`))[0]?.envelope as AgentEventEnvelope | undefined
      : log.find(e => e.idempotency_key === event.idempotency_key || e.event_id === event.event_id)
    if (prior) {
      if (!isDeepStrictEqual(prior, { ...event, seq: prior.seq, event_id: input.event_id === undefined ? prior.event_id : event.event_id, occurred_at: input.occurred_at ?? prior.occurred_at })) {
        throw new ControlPlaneApiError(409, 'idempotency_conflict', 'Event identity was already used with different content.')
      }
      return { event: prior, decision: 'deduped' as const, deliveries: [] }
    }
    event.seq = tx
      ? Number((await tx.execute(sql`SELECT nextval('agent_event_seq') AS seq`))[0].seq)
      : ++this.lastSeq
    state.seq = event.seq
    const deliveries = (route && this.admit?.(state, event, ancestors)) || []
    if (tx) await tx.execute(sql`INSERT INTO agent_event_log (owner_ref, seq, event_id, idem, correlation_id, envelope) VALUES
      (${owner}, ${event.seq}, ${event.event_id}, ${event.idempotency_key}, ${event.correlation_id}, ${JSON.stringify(event)}::jsonb)`)
    else { log.push(structuredClone(event)); this.events.set(owner, log) }
    return { event, decision: 'published' as const, deliveries }
  }
  async read(owner: string, after = 0, correlation?: string, limit = 256): Promise<AgentEventEnvelope[]> {
    if (!this.db) return structuredClone((this.events.get(owner) ?? []).filter(e => e.seq > after && (!correlation || e.correlation_id === correlation)).slice(0, limit))
    const rows = await this.db.execute(sql`SELECT envelope FROM agent_event_log WHERE owner_ref = ${owner} AND seq > ${after}
      ${correlation ? sql`AND correlation_id = ${correlation}` : sql``} ORDER BY seq LIMIT ${limit}`)
    return rows.map(row => row.envelope as AgentEventEnvelope)
  }
  async recent(owner: string, limit = 256): Promise<AgentEventEnvelope[]> {
    if (!this.db) return structuredClone((this.events.get(owner) ?? []).slice(-limit))
    const rows = await this.db.execute(sql`SELECT envelope FROM agent_event_log WHERE owner_ref = ${owner} ORDER BY seq DESC LIMIT ${limit}`)
    return rows.reverse().map(row => row.envelope as AgentEventEnvelope)
  }
  async eventById(owner: string, id: string, tx = this.db as Exec | undefined): Promise<AgentEventEnvelope | undefined> {
    if (!tx) return this.events.get(owner)?.find(e => e.event_id === id)
    const rows = await tx.execute(sql`SELECT envelope FROM agent_event_log WHERE owner_ref = ${owner} AND event_id = ${id}`)
    return rows[0]?.envelope as AgentEventEnvelope | undefined
  }
  async recordAudit(audit: HookAuditRecord) {
    if (!this.db) { this.audits.push(structuredClone(audit)); return }
    await this.db.execute(sql`INSERT INTO agent_hook_audits (owner_ref, record) VALUES (${audit.owner_ref}, ${JSON.stringify(audit)}::jsonb)`)
  }
  async listAudits(owner: string): Promise<HookAuditRecord[]> {
    if (!this.db) return structuredClone(this.audits.filter(r => r.owner_ref === owner).slice(-256))
    const rows = await this.db.execute(sql`SELECT record FROM agent_hook_audits WHERE owner_ref = ${owner} ORDER BY seq DESC LIMIT 256`)
    return rows.reverse().map(row => row.record as HookAuditRecord)
  }
}
