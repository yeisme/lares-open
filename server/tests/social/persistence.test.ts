import { expect, test } from 'bun:test';
import { createPgliteAssistantDb } from '../../src/db/client.js';
import { SocialRepository } from '../../src/social/repository.js';
import { SOCIAL_KINDS } from '../../src/social/schema.js';

test('social migration is idempotent and records write through and reload on PGlite', async () => {
  const { db, close } = await createPgliteAssistantDb('memory://');
  try {
    const a = new SocialRepository();
    await a.attach(db);
    await a.attach(db);
    a.put('space', { ref: 'space_x', owner_ref: 'alice', revision: 2, name: 'Co', nested: { k: [1, 2] } });
    a.put('taste', { ref: 'rule_x', owner_ref: 'alice', space_ref: 'space_x', revision: 1, text: 't' });
    await a.settle();
    const b = new SocialRepository();
    await b.attach(db);
    expect(b.get('space', 'space_x', 'alice')).toMatchObject({ name: 'Co', revision: 2, nested: { k: [1, 2] } });
    expect(b.get('taste', 'rule_x', 'alice')?.space_ref).toBe('space_x');
    expect(b.get('space', 'space_x', 'mallory')).toBeUndefined();
    for (const table of ['org_spaces', 'bot_genomes', 'group_threads', 'group_orchestration_state', 'market_installs', 'canvas_docs', 'canvas_hunks', 'missions', 'approval_leases', 'rhythm_briefs', 'taste_rules', 'serendipity_ledger']) {
      expect((Object.values(SOCIAL_KINDS) as string[]).includes(table)).toBe(true);
    }
  } finally {
    await close();
  }
});
