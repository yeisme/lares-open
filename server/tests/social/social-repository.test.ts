import { describe, expect, test } from 'bun:test';
import { createPgliteAssistantDb } from '../../src/db/client.js';
import { SocialRepository } from '../../src/social/repository.js';

describe('social repository drizzle write-through', () => {
  test('persists and reloads a space without raw business SQL', async () => {
    const opened = await createPgliteAssistantDb('memory://');
    try {
      const first = new SocialRepository();
      await first.attach(opened.db);
      first.put('space', { ref: 'space_a', owner_ref: 'yeisme', space_ref: 'space_a', revision: 1, name: '公司' });
      await first.settle();

      const second = new SocialRepository();
      await second.attach(opened.db);
      expect(second.get('space', 'space_a', 'yeisme')?.name).toBe('公司');
      expect(second.get('space', 'space_a', 'other')).toBeUndefined();
    } finally {
      await opened.close();
    }
  });
});
