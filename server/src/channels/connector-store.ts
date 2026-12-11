import { sql } from 'drizzle-orm';
import type { ConnectorV2DeliveryLog as ConnectorDeliveryLog, ConnectorStats24h } from '../../../packages/contracts/src/connectors-v2.js';
import type { AssistantDb } from '../db/client.js';
import type { Connector, InboxEntry } from './connector-types.js';

export type EgressFence = { id: string; retry_at?: number; unknown_delivery_refs?: string[] };
export type Reconciliation = {
  id: string;
  connector_id: string;
  outcome: 'effect_confirmed' | 'no_effect_proven';
  evidence_ref: string;
};
type Entities = { resolution: Reconciliation; conversation: InboxEntry; card: import('./approval-cards.js').ApprovalCard; fence: EgressFence; connector: Connector; inbox: InboxEntry; delivery: ConnectorDeliveryLog };
type Kind = keyof Entities;
type Row = { owner_ref: string; kind: Kind; id: string; data: Entities[Kind] };

// One transaction contains the inbox change and its receipt. A provider call runs outside it.
export class ConnectorRows {
  constructor(private readonly owner: string, private readonly db?: AssistantDb, private readonly rows = new Map<string, Row>()) {}

  async get<K extends Kind>(kind: K, id: string): Promise<Entities[K] | undefined> {
    const row = this.db ? (await this.db.execute(sql`SELECT data FROM channel_center_records WHERE owner_ref = ${this.owner} AND kind = ${kind} AND id = ${id}`))[0] : this.rows.get(kind + ':' + id);
    if (!row || (!this.db && (row.owner_ref !== this.owner || row.kind !== kind))) return undefined;
    return structuredClone(row.data) as Entities[K];
  }

  async list<K extends Kind>(kind: K): Promise<Entities[K][]> {
    const rows = this.db ? await this.db.execute(sql`SELECT data FROM channel_center_records WHERE owner_ref = ${this.owner} AND kind = ${kind}`) : [...this.rows.values()].filter(r => r.owner_ref === this.owner && r.kind === kind);
    return rows.map(r => structuredClone(r.data) as Entities[K]);
  }

  async deliveries(id: string): Promise<ConnectorDeliveryLog[]> {
    if (this.db) {
      const rows = await this.db.execute(sql`SELECT data FROM channel_center_records WHERE owner_ref = ${this.owner} AND kind = 'delivery' AND data->>'connector_id' = ${id} ORDER BY data->>'created_at' DESC, id DESC`);
      return rows.map(r => r.data as ConnectorDeliveryLog);
    }
    return (await this.list('delivery')).filter(d => d.connector_id === id).sort((a,b) => b.created_at.localeCompare(a.created_at));
  }
  async frameworkIds(): Promise<Set<string>> {
    if (!this.db) return new Set();
    // The office catalog hydrates rows for multiple owners without carrying
    // owner_ref in its public facade. Consult the authoritative relation.
    const [table] = await this.db.execute(sql`SELECT to_regclass('assistant_connectors') AS name`);
    if (!table?.name) return new Set();
    const rows = await this.db.execute(sql`SELECT connector_ref FROM assistant_connectors WHERE owner_ref = ${this.owner}`);
    return new Set(rows.map(row => String(row.connector_ref)));
  }

  async stats24h(now: number): Promise<Map<string, ConnectorStats24h>> {
    const since = new Date(now - 86_400_000).toISOString();
    const stats = new Map<string, ConnectorStats24h>();
    if (this.db) {
      const groups = await this.db.execute(sql`SELECT data->>'connector_id' AS id,
        count(*) FILTER (WHERE data->>'direction' = 'inbound' AND data->>'status' = 'ok') AS received,
        count(*) FILTER (WHERE data->>'direction' = 'outbound' AND data->>'status' = 'ok') AS sent,
        count(*) FILTER (WHERE data->>'status' = 'failed') AS failed,
        count(*) FILTER (WHERE data->>'status' = 'unknown') AS unknown
        FROM channel_center_records WHERE owner_ref = ${this.owner} AND kind = 'delivery' AND data->>'created_at' >= ${since}
        GROUP BY data->>'connector_id'`);
      for (const r of groups) stats.set(String(r.id), { received: Number(r.received), sent: Number(r.sent), failed: Number(r.failed), unknown: Number(r.unknown) });
    } else {
      for (const row of this.rows.values()) {
        if (row.kind !== 'delivery' || row.owner_ref !== this.owner) continue;
        const d = row.data as ConnectorDeliveryLog;
        if (d.created_at < since) continue;
        const counts = stats.get(d.connector_id) ?? { received: 0, sent: 0, failed: 0, unknown: 0 };
        if (d.status === 'ok') counts[d.direction === 'inbound' ? 'received' : 'sent']++;
        if (d.status === 'failed' || d.status === 'unknown') counts[d.status]++;
        stats.set(d.connector_id, counts);
      }
    }
    return stats;
  }

  async messageCounts(): Promise<Map<string, number>> {
    const since = new Date(Date.now() - 86400000).toISOString();
    if (this.db) {
      const counts = await this.db.execute(sql`SELECT data->>'connector_id' AS connector_id, count(*) AS n FROM channel_center_records WHERE owner_ref = ${this.owner} AND kind = 'delivery' AND data->>'direction' = 'inbound' AND data->>'status' = 'ok' AND data->>'created_at' >= ${since} GROUP BY data->>'connector_id'`);
      return new Map(counts.map(r => [String(r.connector_id), Number(r.n)]));
    }
    const counts = new Map<string, number>();
    for (const row of this.rows.values()) {
      if (row.kind !== 'delivery' || row.owner_ref !== this.owner) continue;
      const d = row.data as ConnectorDeliveryLog;
      if (d.direction === 'inbound' && d.status === 'ok' && d.created_at >= since) counts.set(d.connector_id, (counts.get(d.connector_id) || 0) + 1);
    }
    return counts;
  }

  async put<K extends Kind>(kind: K, data: Entities[K]) {
    if (this.db) {
      await this.db.execute(sql`INSERT INTO channel_center_records (owner_ref, kind, id, data) VALUES (${this.owner}, ${kind}, ${data.id}, ${JSON.stringify(data)}::jsonb)
        ON CONFLICT (owner_ref, kind, id) DO UPDATE SET data = EXCLUDED.data`);
    } else this.rows.set(kind + ':' + data.id, { owner_ref: this.owner, kind, id: data.id, data: structuredClone(data) });
  }

  async pruneCards(now: number) {
    if (this.db) await this.db.execute(sql`DELETE FROM channel_center_records WHERE owner_ref = ${this.owner} AND kind = 'card' AND (data->>'expires')::bigint <= ${now}`);
    else for (const card of await this.list('card')) if (card.expires <= now) this.rows.delete('card:' + card.id);
  }

  removeConnector(id: string) { return this.remove('connector', id); }

  async remove(kind: Kind, id: string) {
    if (this.db) await this.db.execute(sql`DELETE FROM channel_center_records WHERE owner_ref = ${this.owner} AND kind = ${kind} AND id = ${id}`);
    else this.rows.delete(kind + ':' + id);
  }
}

export class ConnectorStore {
  private db?: AssistantDb;
  private owners = new Map<string, Map<string, Row>>();
  private chains = new Map<string, Promise<unknown>>();

  async attach(db: AssistantDb) {
    if (this.db === db) return;
    await db.execute(sql`CREATE TABLE IF NOT EXISTS channel_center_records (owner_ref text NOT NULL, kind text NOT NULL, id text NOT NULL, data jsonb NOT NULL, PRIMARY KEY(owner_ref, kind, id))`);
    await db.execute(sql`CREATE INDEX IF NOT EXISTS channel_center_delivery_idx ON channel_center_records (owner_ref, (data->>'connector_id'), (data->>'created_at')) WHERE kind = 'delivery'`);
    this.db = db;
  }

  reset() { this.db = undefined; this.owners.clear(); }
  async callbacks(kind: string, id: string | null): Promise<Array<{ owner: string; connector: Connector }>> {
    if (this.db) {
      const filter = id ? sql`AND id = ${id}` : sql``;
      const result = await this.db.execute(sql`SELECT owner_ref, data FROM channel_center_records WHERE kind = 'connector' AND data->>'kind' = ${kind} AND data->>'enabled' = 'true' ${filter}`);
      return result.map(r => ({ owner: String(r.owner_ref), connector: r.data as Connector }));
    }
    const found: Array<{ owner: string; connector: Connector }> = [];
    for (const [owner, rows] of this.owners) {
      for (const row of rows.values()) {
        if (row.kind !== 'connector' || (id && id !== row.id)) continue;
        const connector = row.data as Connector;
        if (connector.enabled && connector.kind === kind) found.push({ owner, connector: structuredClone(connector) });
      }
    }
    return found;
  }
  read(owner: string) { return new ConnectorRows(owner, this.db, this.owners.get(owner)); }
  async write<T>(owner: string, work: (rows: ConnectorRows) => Promise<T>): Promise<T> {
    if (this.db) return this.db.transaction(async tx => {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('channel_center'), hashtext(${owner}))`);
      return work(new ConnectorRows(owner, tx));
    });
    const run = (this.chains.get(owner) ?? Promise.resolve()).catch(() => {}).then(async () => {
      const copy = new Map(this.owners.get(owner));
      const result = await work(new ConnectorRows(owner, undefined, copy));
      this.owners.set(owner, copy);
      return result;
    });
    this.chains.set(owner, run);
    try { return await run; } finally { if (this.chains.get(owner) === run) this.chains.delete(owner); }
  }
}
