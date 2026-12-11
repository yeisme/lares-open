import { eq } from 'drizzle-orm'
import type { AssistantDb } from '../db/client.js'
import { assistantState } from '../db/schema.js'
import { ControlPlaneApiError } from '../errors.js'
import type { CheckpointRecord } from '../../../packages/contracts/src/proactive/checkpoint.js'
import type { IntentContract } from '../../../packages/contracts/src/proactive/intent-contract.js'
import type { ProactiveTrigger } from '../../../packages/contracts/src/proactive/trigger.js'
import type { OutcomeReport } from '../../../packages/contracts/src/proactive/outcome-report.js'
import type { RollbackActionRef } from '../../../packages/contracts/src/proactive/outcome-report.js'
import { assertTrustedRollbackAction } from './rollback-action.js'
import { mkdir, rm, writeFile } from 'node:fs/promises'
import { dirname, isAbsolute, relative, resolve } from 'node:path'

export type ProactiveEvent = {
  eventSeq: number
  event: 'contract.updated' | 'checkpoint.opened' | 'checkpoint.resolved' | 'report.ready' | 'trigger.fired'
  ownerRef: string
  payload: Record<string, unknown>
}

export type ProactiveAudit = {
  auditId: string
  triggerId: string
  dedupeKey: string
  decision: string
  runId: string | null
  timestampIso: string
}
export type RollbackAudit = { auditId: string; reportId: string; snapshotId: string; timestampIso: string }
export type RollbackSnapshotDescriptor = {
  snapshotId: string
  rollbackActionRef: RollbackActionRef
  kind: 'state' | 'worktree'
  allowedPaths: string[]
  state?: Record<string, unknown>
  worktree?: { root: string; files: Array<{ path: string; content: string | null }> }
}

type PersistedProactiveState = {
  contracts: IntentContract[]
  checkpoints: CheckpointRecord[]
  triggers: ProactiveTrigger[]
  reports: OutcomeReport[]
  audits: ProactiveAudit[]
  rollbackAudits: RollbackAudit[]
  rollbackSnapshots: RollbackSnapshotDescriptor[]
  quietQueue: Array<{ triggerId: string; eventPayload: Record<string, unknown>; queuedAtIso: string }>
  resolutions: Array<[string, unknown]>
  events: ProactiveEvent[]
}

export class ProactiveStore {
  /** Bound by the HTTP adapter so proactive mutations share control-plane gates. */
  control?: { killSwitches?: { writer?: boolean; surface?: boolean }; deviceLocked?: Map<string, boolean> }
  readonly contracts = new Map<string, IntentContract>()
  readonly checkpoints = new Map<string, CheckpointRecord>()
  readonly triggers = new Map<string, ProactiveTrigger>()
  readonly reports = new Map<string, OutcomeReport>()
  readonly audits: ProactiveAudit[] = []
  readonly rollbackAudits: RollbackAudit[] = []
  readonly resolutions = new Map<string, unknown>()
  readonly events: ProactiveEvent[] = []
  readonly quietQueue: Array<{ triggerId: string; eventPayload: Record<string, unknown>; queuedAtIso: string }> = []
  private readonly listeners = new Set<(event: ProactiveEvent) => void>()
  private revision = 0
  private loaded = false
  private loading?: Promise<void>
  private persisted?: PersistedProactiveState
  private readonly rollbackSnapshots = new Map<string, { descriptor?: RollbackSnapshotDescriptor; restore?: () => Promise<void> | void }>()

  constructor(readonly ownerRef: string, private db?: AssistantDb) { this.persisted = this.snapshot() }

  assertWritable(): void {
    if (this.control?.killSwitches?.writer || this.control?.killSwitches?.surface) {
      throw new ControlPlaneApiError(503, 'writer_unavailable', 'Writer or surface kill-switch is active; mutations are blocked fail-closed.', true, 'inspect_kill_switches')
    }
    if (this.control?.deviceLocked?.get(this.ownerRef)) {
      throw new ControlPlaneApiError(423, 'device_locked', 'Device is locked; unlock before changing proactive state.', false, 'unlock_device')
    }
  }

  static async open(ownerRef: string, db?: AssistantDb): Promise<ProactiveStore> {
    const store = new ProactiveStore(ownerRef, db)
    await store.load()
    return store
  }

  async attach(db: AssistantDb): Promise<void> {
    if (this.db && this.db !== db) throw new Error('proactive_store_already_attached')
    this.db = db
    await this.load()
  }

  private key(): string { return `proactive:${this.ownerRef}` }

  async load(): Promise<void> {
    if (!this.db || this.loaded) return
    this.loading ??= this.loadFromDb(this.db).then(() => { this.loaded = true }).finally(() => { this.loading = undefined })
    await this.loading
  }

  private async loadFromDb(db: AssistantDb): Promise<void> {
    const rows = await db.select().from(assistantState).where(eq(assistantState.key, this.key()))
    const state = rows[0]?.state as Partial<PersistedProactiveState> | undefined
    if (!state) return
    for (const value of state.contracts ?? []) this.contracts.set(value.contractId, value)
    for (const value of state.checkpoints ?? []) this.checkpoints.set(value.checkpointId, value)
    for (const value of state.triggers ?? []) this.triggers.set(value.triggerId, value)
    for (const value of state.reports ?? []) this.reports.set(value.reportId, value)
    this.audits.push(...(state.audits ?? []))
    this.rollbackAudits.push(...(state.rollbackAudits ?? []))
    for (const descriptor of state.rollbackSnapshots ?? []) this.rollbackSnapshots.set(descriptor.snapshotId, { descriptor })
    this.quietQueue.push(...(state.quietQueue ?? []))
    for (const [key, value] of state.resolutions ?? []) this.resolutions.set(key, value)
    this.events.push(...(state.events ?? []))
    this.revision = rows[0]?.revision ?? 0
    this.persisted = structuredClone(this.snapshot())
  }

  private snapshot(): PersistedProactiveState {
    return {
      contracts: [...this.contracts.values()],
      checkpoints: [...this.checkpoints.values()],
      triggers: [...this.triggers.values()],
      reports: [...this.reports.values()],
      audits: [...this.audits],
      rollbackAudits: [...this.rollbackAudits],
      rollbackSnapshots: [...this.rollbackSnapshots.values()].flatMap((entry) => entry.descriptor ? [entry.descriptor] : []),
      quietQueue: [...this.quietQueue],
      resolutions: [...this.resolutions.entries()],
      events: [...this.events],
    }
  }

  async save(): Promise<void> {
    if (!this.db) return
    // A write must be based on a loaded snapshot, not on an empty lazy store.
    if (!this.loaded) throw new Error('proactive_store_not_loaded')
    const nextRevision = this.revision + 1
    const next = structuredClone(this.snapshot())
    try {
      await this.db.insert(assistantState).values({ key: this.key(), ownerRef: this.ownerRef, revision: nextRevision, state: next })
        .onConflictDoUpdate({ target: assistantState.key, set: { ownerRef: this.ownerRef, revision: nextRevision, state: next, updatedAt: new Date() } })
      this.revision = nextRevision
      this.persisted = next
    } catch (error) {
      this.restorePersisted()
      throw error
    }
  }

  registerRollbackSnapshot(snapshotId: string, restore: () => Promise<void> | void): void {
    if (!snapshotId.trim()) throw new Error('rollback_snapshot_required')
    this.rollbackSnapshots.set(snapshotId, { restore })
  }

  registerRollbackDescriptor(snapshotId: string, descriptor: Omit<RollbackSnapshotDescriptor, 'snapshotId'>, restore?: () => Promise<void> | void): void {
    if (!snapshotId.trim()) throw new Error('rollback_snapshot_required')
    if (descriptor.rollbackActionRef) assertTrustedRollbackAction(descriptor.rollbackActionRef)
    this.rollbackSnapshots.set(snapshotId, { descriptor: { ...descriptor, snapshotId }, ...(restore ? { restore } : {}) })
  }

  async restoreRollbackSnapshot(snapshotId: string): Promise<boolean> {
    const entry = this.rollbackSnapshots.get(snapshotId)
    if (!entry) return false
    if (entry.restore) { await entry.restore(); return true }
    const descriptor = entry.descriptor
    if (!descriptor) return false
    assertTrustedRollbackAction(descriptor.rollbackActionRef)
    if (descriptor.kind !== 'worktree' || !descriptor.worktree) return false
    const root = resolve(descriptor.worktree.root)
    if (!isAbsolute(descriptor.worktree.root) || descriptor.allowedPaths.length === 0) return false
    for (const file of descriptor.worktree.files) {
      const rel = relative(root, resolve(root, file.path))
      if (!rel || rel.startsWith('..') || isAbsolute(rel)) return false
      const allowed = descriptor.allowedPaths.some((prefix) => rel === prefix || rel.startsWith(`${prefix.replace(/\\+$/, '')}/`))
      if (!allowed) return false
    }
    for (const file of descriptor.worktree.files) {
      const path = resolve(root, file.path)
      if (file.content === null) await rm(path, { force: true })
      else { await mkdir(dirname(path), { recursive: true }); await writeFile(path, file.content, 'utf8') }
    }
    return true
  }

  private restorePersisted(): void {
    if (!this.persisted) { this.contracts.clear(); this.checkpoints.clear(); this.triggers.clear(); this.reports.clear(); this.audits.length = 0; this.rollbackAudits.length = 0; this.quietQueue.length = 0; this.resolutions.clear(); this.events.length = 0; this.rollbackSnapshots.clear(); return }
    this.contracts.clear(); for (const value of this.persisted.contracts) this.contracts.set(value.contractId, structuredClone(value))
    this.checkpoints.clear(); for (const value of this.persisted.checkpoints) this.checkpoints.set(value.checkpointId, structuredClone(value))
    this.triggers.clear(); for (const value of this.persisted.triggers) this.triggers.set(value.triggerId, structuredClone(value))
    this.reports.clear(); for (const value of this.persisted.reports) this.reports.set(value.reportId, structuredClone(value))
    this.audits.splice(0, this.audits.length, ...structuredClone(this.persisted.audits))
    this.rollbackAudits.splice(0, this.rollbackAudits.length, ...structuredClone(this.persisted.rollbackAudits ?? []))
    this.rollbackSnapshots.clear(); for (const descriptor of this.persisted.rollbackSnapshots ?? []) this.rollbackSnapshots.set(descriptor.snapshotId, { descriptor: structuredClone(descriptor) })
    this.quietQueue.splice(0, this.quietQueue.length, ...(this.persisted.quietQueue ?? []))
    this.resolutions.clear(); for (const [key, value] of this.persisted.resolutions) this.resolutions.set(key, structuredClone(value))
    this.events.splice(0, this.events.length, ...structuredClone(this.persisted.events))
  }

  publish(event: ProactiveEvent['event'], payload: Record<string, unknown>): ProactiveEvent {
    const item: ProactiveEvent = { eventSeq: this.events.length + 1, event, ownerRef: this.ownerRef, payload }
    this.events.push(item)
    for (const listener of this.listeners) listener(item)
    return item
  }

  subscribe(listener: (event: ProactiveEvent) => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  eventsSince(lastEventId: number): ProactiveEvent[] { return this.events.filter((event) => event.eventSeq > lastEventId) }

  assertOwner(owner: string): void {
    if (owner !== this.ownerRef) throw new Error('owner_scope_violation')
  }
}
