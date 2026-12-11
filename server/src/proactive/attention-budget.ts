import { ProactiveStore } from './store.js'

export type AttentionDecision = {
  mode: 'interrupt' | 'digest'
  ownerRef: string
  day: string
  count: number
  limit: number
  hardStop: boolean
  digestId: string | null
}

type AttentionLedger = { count: number; digest: string[] }

const isLedger = (value: unknown): value is AttentionLedger => {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false
  const record = value as Record<string, unknown>
  return typeof record.count === 'number' && Number.isInteger(record.count) && record.count >= 0 && Array.isArray(record.digest) && record.digest.every((item) => typeof item === 'string')
}

export class AttentionBudget {
  constructor(readonly ownerRef: string, private readonly store?: ProactiveStore, readonly limit = 8) {
    if (!ownerRef.trim()) throw new Error('owner_ref_required')
    if (!Number.isInteger(limit) || limit < 1) throw new Error('attention_limit_invalid')
  }

  private key(day: string): string { return `attention:${this.ownerRef}:${day}` }

  private ledger(day: string): AttentionLedger {
    const existing = this.store?.resolutions.get(this.key(day))
    if (isLedger(existing)) return existing
    return { count: 0, digest: [] }
  }

  async request(day: string, summary: string, hardStop = false): Promise<AttentionDecision> {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) throw new Error('attention_day_invalid')
    if (!summary.trim()) throw new Error('attention_summary_required')
    const ledger = this.ledger(day)
    if (hardStop) {
      return { mode: 'interrupt', ownerRef: this.ownerRef, day, count: ledger.count, limit: this.limit, hardStop: true, digestId: null }
    }
    if (ledger.count < this.limit) {
      ledger.count += 1
      this.store?.resolutions.set(this.key(day), ledger)
      await this.store?.save()
      return { mode: 'interrupt', ownerRef: this.ownerRef, day, count: ledger.count, limit: this.limit, hardStop: false, digestId: null }
    }
    ledger.digest.push(summary)
    this.store?.resolutions.set(this.key(day), ledger)
    await this.store?.save()
    return { mode: 'digest', ownerRef: this.ownerRef, day, count: ledger.count, limit: this.limit, hardStop: false, digestId: this.key(day) }
  }

  count(day: string): number { return this.ledger(day).count }
  digest(day: string): string[] { return [...this.ledger(day).digest] }
}
