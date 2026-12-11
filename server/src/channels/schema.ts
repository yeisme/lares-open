import { bigint, index, jsonb, pgTable, text, timestamp } from 'drizzle-orm/pg-core';

/** 每位用户的通知通道设置（密钥仅存服务端与该行 JSON；视图永不回传明文）。 */
export const channelSettings = pgTable('channel_settings', {
  ownerRef: text('owner_ref').primaryKey(),
  data: jsonb('data_json').notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

/** 通道投递回执（健康状态 / 去重审计 / 最近投递展示；不含明文凭据或消息敏感正文）。 */
export const channelDeliveries = pgTable(
  'channel_deliveries',
  {
    deliveryId: text('delivery_id').primaryKey(),
    ownerRef: text('owner_ref').notNull(),
    channel: text('channel').notNull(),
    eventType: text('event_type').notNull(),
    dedupeKey: text('dedupe_key'),
    status: text('status').notNull(),
    data: jsonb('data_json').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index('channel_deliveries_owner_created_idx').on(table.ownerRef, table.createdAt)],
);

/** 通道单调计数器（如每 owner 的飞书幂等序号；重启/淘汰后绝不回退）。 */
export const channelCounters = pgTable('channel_counters', {
  counterKey: text('counter_key').primaryKey(),
  value: bigint('value', { mode: 'number' }).notNull(),
});

/** 飞书出站幂等回执持久化（用于重启后 unknown 对账不重发与同 key 幂等重放）。 */
export const channelFeishuReceipts = pgTable('channel_feishu_receipts', {
  receiptKey: text('receipt_key').primaryKey(),
  ownerRef: text('owner_ref').notNull(),
  digest: text('digest').notNull(),
  result: jsonb('result_json').notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});
