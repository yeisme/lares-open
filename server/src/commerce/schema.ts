import { index, integer, jsonb, pgTable, text, timestamp } from 'drizzle-orm/pg-core';

const emptyJson = {};

/**
 * Lares v4 additive Drizzle tables (PGlite & PostgreSQL isomorphic).
 * Covers multimodal media jobs, commercial entitlements/credits, hosted sandbox webapps,
 * scenario crew sessions, and proactive initiative drafts.
 */
export const laresMediaJobs = pgTable('lares_media_jobs', {
  jobRef: text('job_ref').primaryKey(),
  ownerRef: text('owner_ref').notNull(),
  kind: text('kind').notNull(),
  route: text('route').notNull(),
  status: text('status').notNull().default('queued'),
  revision: integer('revision').notNull().default(1),
  dataJson: jsonb('data_json').notNull().default(emptyJson),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  index('lares_media_jobs_owner_status_idx').on(t.ownerRef, t.status, t.updatedAt),
]);

export const laresCommerceEntitlements = pgTable('lares_commerce_entitlements', {
  ownerRef: text('owner_ref').primaryKey(),
  billingMode: text('billing_mode').notNull().default('self_hosted_byok'),
  tier: text('tier').notNull().default('free'),
  revision: integer('revision').notNull().default(1),
  dataJson: jsonb('data_json').notNull().default(emptyJson),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const laresHostedSites = pgTable('lares_hosted_sites', {
  siteRef: text('site_ref').primaryKey(),
  ownerRef: text('owner_ref').notNull(),
  threadKey: text('thread_key'),
  state: text('state').notNull().default('active'),
  revision: integer('revision').notNull().default(1),
  dataJson: jsonb('data_json').notNull().default(emptyJson),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  index('lares_hosted_sites_owner_state_idx').on(t.ownerRef, t.state, t.updatedAt),
]);

export const laresCrewSessions = pgTable('lares_crew_sessions', {
  sessionRef: text('session_ref').primaryKey(),
  ownerRef: text('owner_ref').notNull(),
  scenarioId: text('scenario_id').notNull(),
  playbookId: text('playbook_id').notNull(),
  status: text('status').notNull().default('active'),
  revision: integer('revision').notNull().default(1),
  dataJson: jsonb('data_json').notNull().default(emptyJson),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  index('lares_crew_sessions_owner_idx').on(t.ownerRef, t.updatedAt),
]);

export const laresProactiveDrafts = pgTable('lares_proactive_drafts', {
  draftRef: text('draft_ref').primaryKey(),
  ownerRef: text('owner_ref').notNull(),
  status: text('status').notNull().default('pending'),
  revision: integer('revision').notNull().default(1),
  dataJson: jsonb('data_json').notNull().default(emptyJson),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  index('lares_proactive_drafts_owner_status_idx').on(t.ownerRef, t.status, t.updatedAt),
]);
