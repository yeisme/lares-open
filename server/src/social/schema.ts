import { integer, jsonb, pgTable, text, timestamp, index } from 'drizzle-orm/pg-core';

/** Social WorkOS v2 tables share one document-shaped layout (ref + owner + revision + json). */
function docTable(name: string) {
  return pgTable(name, {
    ref: text('ref').primaryKey(),
    ownerRef: text('owner_ref').notNull(),
    spaceRef: text('space_ref'),
    revision: integer('revision').notNull().default(1),
    dataJson: jsonb('data_json').notNull().default({}),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  }, (t) => [index(`${name}_owner_idx`).on(t.ownerRef, t.updatedAt)]);
}

export const orgSpaces = docTable('org_spaces');
export const botGenomes = docTable('bot_genomes');
export const groupThreads = docTable('group_threads');
export const groupOrchestrationState = docTable('group_orchestration_state');
export const marketInstalls = docTable('market_installs');
export const canvasDocs = docTable('canvas_docs');
export const canvasHunks = docTable('canvas_hunks');
export const missions = docTable('missions');
export const approvalLeases = docTable('approval_leases');
export const rhythmBriefs = docTable('rhythm_briefs');
export const tasteRules = docTable('taste_rules');
export const serendipityLedger = docTable('serendipity_ledger');
export const socialMemory = docTable('social_memory_items');
export const verifierReceipts = docTable('verifier_receipts');
export const watcherEvents = docTable('watcher_events');
export const browserCopilots = docTable('browser_copilots');
export const federationBridges = docTable('federation_bridges');
export const canvasWritebacks = docTable('canvas_writebacks');

export const SOCIAL_KINDS = {
  space: 'org_spaces',
  genome: 'bot_genomes',
  group: 'group_threads',
  orch: 'group_orchestration_state',
  install: 'market_installs',
  canvas_doc: 'canvas_docs',
  hunk: 'canvas_hunks',
  mission: 'missions',
  lease: 'approval_leases',
  brief: 'rhythm_briefs',
  taste: 'taste_rules',
  spark: 'serendipity_ledger',
  memory: 'social_memory_items',
  verifier: 'verifier_receipts',
  watcher: 'watcher_events',
  copilot: 'browser_copilots',
  federation: 'federation_bridges',
  writeback: 'canvas_writebacks',
} as const;
export type SocialKind = keyof typeof SOCIAL_KINDS;
