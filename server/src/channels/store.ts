import { ConnectorStore } from './connector-store.js';
import { and, desc, eq, ne, sql } from 'drizzle-orm';
import { channelCounters, channelDeliveries, channelFeishuReceipts, channelSettings } from './schema.js';
import type { AssistantDb } from '../db/client.js';

/**
 * 通道设置与投递回执存储（memory-first + Drizzle 写穿，同 PushStore/StewardStore 模式）。
 *
 * 写穿约束（review P1）：
 * - pending Promise 有界：per-owner 串行队列超过上限时只丢弃最旧的未开始「投递插入」
 *   （settings / counter / receipt 写入永不丢弃；未开始的 settings / counter 会与最新写入合并）；
 *   所有 promise 均捕获拒绝，避免 UnhandledRejection。
 * - per-owner 写穿串行化：同一 owner 的写入按提交顺序执行，防止旧 revision 覆盖新 revision。
 * - 启动按 owner 各自窗口加载最近的投递回执（per-owner 最新 MAX_DELIVERIES_PER_OWNER 条），
 *   避免跨 owner 噪声挤掉其他 owner 回执。
 */

export type ChannelDeliveryStatus = 'sent' | 'failed' | 'unknown' | 'denied' | 'skipped' | 'suppressed';

export type StoredDeliveryRecord = {
  delivery_id: string;
  owner_ref: string;
  channel: string;
  event_type: string;
  dedupe_key?: string;
  status: ChannelDeliveryStatus;
  reason?: string;
  receipt_ref?: string;
  reconcile_required?: boolean;
  retry_after_ms?: number;
  detail?: string;
  feishu_seq?: number;
  created_at: string;
};

/** 每 owner 内存回执上限（同时是 listDeliveries 与 attach per-owner 窗口的最大条数）。 */
export const MAX_DELIVERIES_PER_OWNER = 200;
/** 飞书回执内存 LRU 上限（超出后可回查 DB）。 */
const FEISHU_RECEIPTS_CACHE_CAP = 4096;
/** per-owner 待写穿队列上限；超过后只丢弃最旧的未开始 delivery 插入（settings 写永不丢弃）。 */
const MAX_PENDING_PER_OWNER = 256;

type PendingWrite = {
  kind: 'settings' | 'delivery' | 'counter' | 'receipt';
  run: () => Promise<unknown>;
  dropped: { v: boolean };
  started: boolean;
};

export type StoredFeishuReceipt = {
  digest: string;
  result: Record<string, unknown>;
};

const parseJsonb = (v: unknown): Record<string, unknown> => {
  if (typeof v === 'string') {
    try {
      return JSON.parse(v) as Record<string, unknown>;
    } catch {
      return {};
    }
  }
  return v && typeof v === 'object' ? (v as Record<string, unknown>) : {};
};

const extractRows = (res: unknown): Array<Record<string, unknown>> => {
  if (Array.isArray(res)) return res as Array<Record<string, unknown>>;
  if (res && typeof res === 'object' && Array.isArray((res as { rows?: unknown }).rows)) {
    return (res as { rows: Array<Record<string, unknown>> }).rows;
  }
  return [];
};

export class ChannelStore {
  readonly center = new ConnectorStore();
  private settings = new Map<string, Record<string, unknown>>();
  private deliveries = new Map<string, StoredDeliveryRecord[]>();
  private counters = new Map<string, number>();
  private feishuReceipts = new Map<string, StoredFeishuReceipt>();
  private droppedDeliveries = new Map<string, number>();
  private db?: AssistantDb;
  /** per-owner 串行写穿队列（防旧 revision 覆盖新的）+ 有界 pending。 */
  private queues = new Map<string, { chain: Promise<unknown>; pending: PendingWrite[] }>();

  async attach(db: AssistantDb): Promise<void> {
    await db.execute(
      sql`CREATE TABLE IF NOT EXISTS channel_settings (owner_ref text PRIMARY KEY, data_json jsonb NOT NULL, updated_at timestamptz NOT NULL DEFAULT now())`,
    );
    await db.execute(
      sql`CREATE TABLE IF NOT EXISTS channel_deliveries (delivery_id text PRIMARY KEY, owner_ref text NOT NULL, channel text NOT NULL, event_type text NOT NULL, dedupe_key text, status text NOT NULL, data_json jsonb NOT NULL, created_at timestamptz NOT NULL DEFAULT now())`,
    );
    await db.execute(
      sql`CREATE INDEX IF NOT EXISTS channel_deliveries_owner_created_idx ON channel_deliveries (owner_ref, created_at DESC)`,
    );
    await db.execute(
      sql`CREATE TABLE IF NOT EXISTS channel_counters (counter_key text PRIMARY KEY, value bigint NOT NULL)`,
    );
    await db.execute(
      sql`CREATE TABLE IF NOT EXISTS channel_feishu_receipts (receipt_key text PRIMARY KEY, owner_ref text NOT NULL, digest text NOT NULL, result_json jsonb NOT NULL, updated_at timestamptz NOT NULL DEFAULT now())`,
    );
    await this.center.attach(db);
    this.db = db;
    for (const r of await db.select().from(channelSettings)) {
      this.settings.set(r.ownerRef, parseJsonb(r.data));
    }
    for (const c of await db.select().from(channelCounters)) {
      if (c.counterKey.startsWith('feishu_seq:')) {
        const owner = c.counterKey.slice('feishu_seq:'.length);
        const val = Number(c.value);
        if (Number.isFinite(val)) {
          this.counters.set(owner, Math.max(this.counters.get(owner) ?? 0, val));
        }
      }
    }
    const receiptRows = await db
      .select()
      .from(channelFeishuReceipts)
      .orderBy(desc(channelFeishuReceipts.updatedAt))
      .limit(FEISHU_RECEIPTS_CACHE_CAP);
    for (const rr of [...receiptRows].reverse()) {
      this.cacheFeishuReceipt(rr.receiptKey, { digest: rr.digest, result: parseJsonb(rr.result) });
    }
    // 按 owner 各自窗口加载最新 MAX_DELIVERIES_PER_OWNER 条（避免跨 owner 噪声挤掉其他 owner 回执）。
    const rawExec = await db.execute(sql`
      SELECT delivery_id, owner_ref, data_json, created_at
      FROM (
        SELECT
          delivery_id,
          owner_ref,
          data_json,
          created_at,
          ROW_NUMBER() OVER (PARTITION BY owner_ref ORDER BY created_at DESC, delivery_id DESC) AS rn
        FROM channel_deliveries
      ) t
      WHERE rn <= ${MAX_DELIVERIES_PER_OWNER}
      ORDER BY created_at ASC, delivery_id ASC
    `);
    for (const r of extractRows(rawExec)) {
      const deliveryId = typeof r.delivery_id === 'string' ? r.delivery_id : '';
      const ownerRef = typeof r.owner_ref === 'string' ? r.owner_ref : '';
      if (!deliveryId || !ownerRef) continue;
      const rec = parseJsonb(r.data_json) as unknown as StoredDeliveryRecord;
      if (!rec || typeof rec.delivery_id !== 'string') continue;
      const createdAt =
        r.created_at instanceof Date ? r.created_at.toISOString() : typeof r.created_at === 'string' ? r.created_at : rec.created_at;
      this.pushMemoryDelivery(ownerRef, { ...rec, delivery_id: deliveryId, owner_ref: ownerRef, created_at: createdAt });
      if (typeof rec.feishu_seq === 'number' && Number.isFinite(rec.feishu_seq)) {
        this.counters.set(ownerRef, Math.max(this.counters.get(ownerRef) ?? 0, rec.feishu_seq));
      }
    }
  }

  reset(): void {
    this.center.reset();
    this.settings.clear();
    this.deliveries.clear();
    this.counters.clear();
    this.feishuReceipts.clear();
    this.droppedDeliveries.clear();
    this.queues.clear();
    this.db = undefined;
  }

  async settle(): Promise<void> {
    await Promise.all([...this.queues.values()].map((q) => q.chain));
  }

  getSettings<T extends Record<string, unknown>>(owner: string): T | undefined {
    const v = this.settings.get(owner);
    return v ? (structuredClone(v) as T) : undefined;
  }

  putSettings(owner: string, data: Record<string, unknown>): void {
    const copy = structuredClone(data) as Record<string, unknown>;
    this.settings.set(owner, copy);
    if (this.db) {
      const db = this.db;
      this.enqueue(owner, 'settings', async () => {
        const now = new Date();
        await db
          .insert(channelSettings)
          .values({ ownerRef: owner, data: copy, updatedAt: now })
          .onConflictDoUpdate({ target: channelSettings.ownerRef, set: { data: copy, updatedAt: now } });
      });
    }
  }

  /** 分配飞书序号：DB 模式由数据库原子递增并返回值；无 DB 时仅保证进程内单调。 */
  async allocateFeishuSeq(owner: string): Promise<number> {
    if (this.db) {
      const key = `feishu_seq:${owner}`;
      const rows = extractRows(await this.db.execute(sql`
        INSERT INTO channel_counters (counter_key, value) VALUES (${key}, 1)
        ON CONFLICT (counter_key) DO UPDATE SET value = channel_counters.value + 1
        RETURNING value
      `));
      const value = Number(rows[0]?.value);
      if (!Number.isFinite(value)) throw new Error('feishu_counter_allocation_failed');
      this.counters.set(owner, Math.max(this.counters.get(owner) ?? 0, value));
      return value;
    }
    const next = (this.counters.get(owner) ?? 0) + 1;
    this.counters.set(owner, next);
    return next;
  }

  currentFeishuSeq(owner: string): number {
    return this.counters.get(owner) ?? 0;
  }

  private cacheFeishuReceipt(key: string, value: StoredFeishuReceipt): void {
    this.feishuReceipts.delete(key);
    this.feishuReceipts.set(key, structuredClone(value));
    while (this.feishuReceipts.size > FEISHU_RECEIPTS_CACHE_CAP) {
      const oldest = this.feishuReceipts.keys().next().value;
      if (oldest === undefined) break;
      this.feishuReceipts.delete(oldest);
    }
  }

  async lookupFeishuReceiptAsync(owner: string, idempotencyKey: string): Promise<StoredFeishuReceipt | undefined> {
    const key = `${owner}|${idempotencyKey}`;
    const mem = this.feishuReceipts.get(key);
    if (mem) return structuredClone(mem);
    if (!this.db) return undefined;
    const rows = await this.db
      .select()
      .from(channelFeishuReceipts)
      .where(eq(channelFeishuReceipts.receiptKey, key))
      .limit(1);
    const r = rows[0];
    if (!r) return undefined;
    const rec: StoredFeishuReceipt = { digest: r.digest, result: parseJsonb(r.result) };
    this.cacheFeishuReceipt(key, rec);
    return structuredClone(rec);
  }

  saveFeishuReceipt(owner: string, idempotencyKey: string, digest: string, result: Record<string, unknown>): void {
    const key = `${owner}|${idempotencyKey}`;
    const copy: StoredFeishuReceipt = { digest, result: structuredClone(result) };
    this.cacheFeishuReceipt(key, copy);
    if (this.db) {
      const db = this.db;
      this.enqueue(owner, 'receipt', async () => {
        const now = new Date();
        await db
          .insert(channelFeishuReceipts)
          .values({ receiptKey: key, ownerRef: owner, digest: copy.digest, result: copy.result, updatedAt: now })
          .onConflictDoUpdate({
            target: channelFeishuReceipts.receiptKey,
            set: { digest: copy.digest, result: copy.result, updatedAt: now },
          });
      });
    }
  }

  /** 检查是否存在同一 (owner, dedupeKey) 的未对账 unknown 飞书回执（含 DB 回查）。 */
  async findUnknownFeishuDelivery(owner: string, dedupeKey: string): Promise<StoredDeliveryRecord | undefined> {
    return this.findUnknownDelivery(owner, 'feishu', dedupeKey);
  }

  async findUnknownDelivery(owner: string, channel: string, dedupeKey: string): Promise<StoredDeliveryRecord | undefined> {
    const list = this.deliveries.get(owner) ?? [];
    for (let i = list.length - 1; i >= 0; i--) {
      const d = list[i]!;
      if (d.channel === channel && d.dedupe_key === dedupeKey && d.status === 'unknown') {
        return structuredClone(d);
      }
    }
    if (!this.db) return undefined;
    const rows = await this.db
      .select()
      .from(channelDeliveries)
      .where(
        and(
          eq(channelDeliveries.ownerRef, owner),
          eq(channelDeliveries.channel, channel),
          eq(channelDeliveries.dedupeKey, dedupeKey),
          eq(channelDeliveries.status, 'unknown'),
        ),
      )
      .orderBy(desc(channelDeliveries.createdAt))
      .limit(1);
    const r = rows[0];
    if (!r) return undefined;
    const rec = parseJsonb(r.data) as unknown as StoredDeliveryRecord;
    return { ...rec, delivery_id: r.deliveryId, owner_ref: r.ownerRef, created_at: r.createdAt.toISOString() };
  }

  /** 查找同 owner/channel/dedupeKey 的测试投递回执（排除 skipped/suppressed 门禁记录）。 */
  async findTestDelivery(owner: string, channel: string, dedupeKey: string): Promise<StoredDeliveryRecord | undefined> {
    const list = this.deliveries.get(owner) ?? [];
    for (let i = list.length - 1; i >= 0; i--) {
      const d = list[i]!;
      if (
        d.channel === channel &&
        d.event_type === 'channel.test' &&
        d.dedupe_key === dedupeKey &&
        d.status !== 'skipped' &&
        d.status !== 'suppressed'
      ) {
        return structuredClone(d);
      }
    }
    if (!this.db) return undefined;
    const rows = await this.db
      .select()
      .from(channelDeliveries)
      .where(
        and(
          eq(channelDeliveries.ownerRef, owner),
          eq(channelDeliveries.channel, channel),
          eq(channelDeliveries.eventType, 'channel.test'),
          eq(channelDeliveries.dedupeKey, dedupeKey),
          ne(channelDeliveries.status, 'skipped'),
          ne(channelDeliveries.status, 'suppressed'),
        ),
      )
      .orderBy(desc(channelDeliveries.createdAt))
      .limit(1);
    const r = rows[0];
    if (!r) return undefined;
    const rec = parseJsonb(r.data) as unknown as StoredDeliveryRecord;
    return { ...rec, delivery_id: r.deliveryId, owner_ref: r.ownerRef, created_at: r.createdAt.toISOString() };
  }

  /** 追加一条投递回执（内存 + 可选写穿；写穿失败只丢弃该行，不影响主流程）。 */
  appendDelivery(rec: StoredDeliveryRecord): void {
    const copy = structuredClone(rec);
    this.pushMemoryDelivery(rec.owner_ref, copy);
    if (this.db) {
      const db = this.db;
      const values = {
        deliveryId: copy.delivery_id,
        ownerRef: copy.owner_ref,
        channel: copy.channel,
        eventType: copy.event_type,
        dedupeKey: copy.dedupe_key ?? null,
        status: copy.status,
        data: copy,
        createdAt: new Date(copy.created_at),
      };
      this.enqueue(rec.owner_ref, 'delivery', async () => {
        await db.insert(channelDeliveries).values(values).onConflictDoNothing();
      });
    }
  }

  /** Number of delivery writes dropped by the bounded DB write-through queue for this owner. */
  droppedDeliveryCount(owner: string): number {
    return this.droppedDeliveries.get(owner) ?? 0;
  }

  listDeliveries(owner: string, limit = 50): StoredDeliveryRecord[] {
    const list = this.deliveries.get(owner) ?? [];
    const n = Math.max(1, Math.min(MAX_DELIVERIES_PER_OWNER, Math.floor(limit) || 50));
    return list.slice(-n).reverse().map((d) => structuredClone(d));
  }

  /** 全部投递回执（按 owner 过滤），供 24h 统计使用；只读内存。 */
  deliveriesFor(owner: string, limit = MAX_DELIVERIES_PER_OWNER): StoredDeliveryRecord[] {
    const list = this.deliveries.get(owner) ?? [];
    return list.slice(-limit).map((d) => structuredClone(d));
  }

  private pushMemoryDelivery(owner: string, rec: StoredDeliveryRecord): void {
    const list = this.deliveries.get(owner) ?? [];
    list.push(rec);
    if (list.length > MAX_DELIVERIES_PER_OWNER) {
      list.splice(0, list.length - MAX_DELIVERIES_PER_OWNER);
    }
    this.deliveries.set(owner, list);
  }

  /**
   * per-owner 串行 + 有界写穿；
   * - 未开始的 settings / counter 写可被同一 owner 最新写入合并（永不丢弃最新状态）；
   * - 队列超限只允许丢弃最旧的未开始 delivery 插入（settings / counter / receipt 永不丢弃）。
   */
  private enqueue(owner: string, kind: PendingWrite['kind'], run: () => Promise<unknown>): void {
    let q = this.queues.get(owner);
    if (!q) {
      q = { chain: Promise.resolve(), pending: [] };
      this.queues.set(owner, q);
    }
    if (kind === 'settings' || kind === 'counter') {
      for (let i = q.pending.length - 1; i >= 0; i--) {
        const prev = q.pending[i]!;
        if (!prev.started && prev.kind === kind) {
          prev.dropped.v = true;
          q.pending.splice(i, 1);
        }
      }
    }
    const write: PendingWrite = { kind, run, dropped: { v: false }, started: false };
    q.pending.push(write);
    while (q.pending.length > MAX_PENDING_PER_OWNER) {
      const idx = q.pending.findIndex((w) => w.kind === 'delivery' && !w.started && !w.dropped.v);
      if (idx < 0) break;
      const [victim] = q.pending.splice(idx, 1);
      if (victim) {
        victim.dropped.v = true;
        if (victim.kind === 'delivery') this.droppedDeliveries.set(owner, (this.droppedDeliveries.get(owner) ?? 0) + 1);
      }
    }
    const step = q.chain.then(async () => {
      if (write.dropped.v) return;
      write.started = true;
      try {
        await write.run();
      } catch {
        // 写穿失败：吞掉，避免 UnhandledRejection；内存态已是最新。
      }
    });
    q.chain = step;
    void step.finally(() => {
      const cur = this.queues.get(owner);
      if (!cur) return;
      const idx = cur.pending.indexOf(write);
      if (idx >= 0) cur.pending.splice(idx, 1);
      if (cur.pending.length === 0 && cur.chain === step) this.queues.delete(owner);
    });
  }
}

export const channelStore = new ChannelStore();
export async function attachChannelDb(db: AssistantDb): Promise<void> {
  await channelStore.attach(db);
}
