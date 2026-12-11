import type { LaresMemoryTombstoneView, SystemMetricsSnapshot } from '@pa/contracts'
import {
  type BotMemoryEntryView,
  type BotMemoryLens,
  type ForgetMemoryResult,
  BotMemoryApiError,
  type BotMemoryTransport,
} from '@pa/api-client/bot-memory-api'

/** ?mode=mock：内存里的记忆与墓碑；没有演示指标（界面显示「连不上」） */
export class MockBotMemoryTransport implements BotMemoryTransport {
  readonly mode = 'mock' as const
  private readonly memories = new Map<string, BotMemoryEntryView[]>()
  private readonly tombstones = new Map<string, LaresMemoryTombstoneView[]>()
  private readonly replays = new Map<string, ForgetMemoryResult>()
  private seq = 0

  private mem(botRef: string) {
    let rows = this.memories.get(botRef)
    if (!rows) {
      rows = [
        { memory_ref: `mem_${botRef}_1`, bot_ref: botRef, topic: '偏好', text: '优先给精简结论，别长篇说教', importance: 0.8, hits: 3 },
        { memory_ref: `mem_${botRef}_2`, bot_ref: botRef, topic: '日程', text: '周五下午不排会', importance: 0.7, hits: 1 },
      ]
      this.memories.set(botRef, rows)
    }
    return rows
  }
  private snapshot(botRef: string): BotMemoryLens {
    return { memories: this.mem(botRef).map((m) => ({ ...m })), tombstones: [...(this.tombstones.get(botRef) ?? [])], locked: false }
  }

  async lens(botRef: string) {
    return this.snapshot(botRef)
  }
  async forget(botRef: string, input: { memoryRef?: string; phrase?: string; idempotencyKey: string }) {
    const prior = this.replays.get(`${botRef}:${input.idempotencyKey}`)
    if (prior) return { ...prior, replayed: true }
    const rows = this.mem(botRef)
    const hit = rows.find((m) => m.memory_ref === input.memoryRef)
    const phrase = (hit?.text ?? input.phrase ?? '').trim()
    if (!phrase) throw new BotMemoryApiError(400, 'invalid_argument', 'memory_ref or phrase is required.')
    const low = phrase.toLowerCase()
    this.memories.set(botRef, rows.filter((m) => m !== hit && !`${m.topic} ${m.text}`.toLowerCase().includes(low)))
    const tombstone: LaresMemoryTombstoneView = { schema: 'lares.memory_tombstone.v1', tombstone_ref: `tmb_mock_${++this.seq}`, bot_ref: botRef, topic_or_phrase: phrase, created_at: new Date().toISOString() }
    this.tombstones.set(botRef, [tombstone, ...(this.tombstones.get(botRef) ?? [])])
    const out = { replayed: false, tombstone, ...this.snapshot(botRef) }
    this.replays.set(`${botRef}:${input.idempotencyKey}`, out)
    return out
  }
  async patchDossier() {}
  async systemMetrics(): Promise<SystemMetricsSnapshot> {
    throw new BotMemoryApiError(501, 'mock_unavailable', '演示模式没有系统指标。')
  }
}
