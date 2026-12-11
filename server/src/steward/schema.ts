import { jsonb, pgTable, primaryKey, text, timestamp } from 'drizzle-orm/pg-core';

/** 管家文档：设置 / 当日花费 / 晨报 / 提醒去重，每行一份 JSON */
export const stewardDocs = pgTable('steward_docs', {
  kind: text('kind').notNull(),
  ref: text('ref').notNull(),
  ownerRef: text('owner_ref').notNull(),
  data: jsonb('data_json').notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [primaryKey({ columns: [t.kind, t.ref] })]);
