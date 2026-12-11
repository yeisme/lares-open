import { jsonb, pgTable, primaryKey, text, timestamp } from 'drizzle-orm/pg-core';

/** Fleet 文档：machine / probe / thread / quota / audit，每行一份 JSON。遥测采样只在内存。 */
export const fleetDocs = pgTable('fleet_docs', {
  kind: text('kind').notNull(),
  ref: text('ref').notNull(),
  ownerRef: text('owner_ref').notNull(),
  data: jsonb('data_json').notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [primaryKey({ columns: [t.kind, t.ref] })]);
