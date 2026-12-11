import { pgTable, text, timestamp } from 'drizzle-orm/pg-core';

export const authOwners = pgTable('auth_owners', {
  ownerRef: text('owner_ref').primaryKey(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

export const authDevices = pgTable('auth_devices', {
  deviceId: text('device_id').primaryKey(),
  ownerRef: text('owner_ref').notNull(),
  name: text('name').notNull(),
  tokenHash: text('token_hash').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  lastSeenAt: timestamp('last_seen_at', { withTimezone: true }).notNull().defaultNow(),
});

export const authPairingCodes = pgTable('auth_pairing_codes', {
  codeHash: text('code_hash').primaryKey(),
  ownerRef: text('owner_ref').notNull(),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
});
