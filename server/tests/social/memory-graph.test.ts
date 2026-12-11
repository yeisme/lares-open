import { describe, expect, test } from 'bun:test';
import { admitFact, factsForPrompt, type MemoryFact } from '../../src/social/memory-graph.js';

const base = (over: Partial<MemoryFact>): MemoryFact => ({
  fact_ref: 'fact_1',
  space_ref: 'space_co',
  topic: 'budget',
  text: 'Q4 budget is 50000',
  status: 'active',
  valid_from: '2026-11-01T00:00:00.000Z',
  ...over,
});

describe('temporal memory graph', () => {
  test('a newer fact on the same topic supersedes the old one and stays out of the prompt', () => {
    const first = base({});
    const stored = admitFact([first], base({ fact_ref: 'fact_2', text: 'Q4 budget is 20000', valid_from: '2026-11-11T00:00:00.000Z' }));
    expect(stored.find((f) => f.fact_ref === 'fact_1')?.status).toBe('superseded');
    expect(stored.find((f) => f.fact_ref === 'fact_1')?.superseded_by).toBe('fact_2');
    const prompt = factsForPrompt(stored, 'space_co');
    expect(prompt.map((f) => f.fact_ref)).toEqual(['fact_2']);
    expect(prompt.some((f) => f.status === 'superseded')).toBe(false);
  });

  test('does not leak another space into the context pack', () => {
    const stored = [base({ space_ref: 'space_home', text: 'piano on Saturday' })];
    expect(factsForPrompt(stored, 'space_co')).toEqual([]);
  });
});
