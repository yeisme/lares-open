import { describe, expect, test } from 'bun:test';
import { reviewDeliverable, VerifierError } from '../../src/social/verifier.js';

const checks = { citation: true, budget: true, consistency: true, taste: true };

describe('verifier loop', () => {
  test('rejects self review', () => {
    expect(() => reviewDeliverable({ author_ref: 'bot_a', reviewer_ref: 'bot_a', round: 1, checks })).toThrow(VerifierError);
  });

  test('stamps verified when all four checks pass', () => {
    expect(reviewDeliverable({ author_ref: 'bot_a', reviewer_ref: 'bot_v', round: 1, checks }).verdict).toBe('verified');
  });

  test('asks for rework once, then escalates to a human', () => {
    const bad = { ...checks, citation: false };
    expect(reviewDeliverable({ author_ref: 'bot_a', reviewer_ref: 'bot_v', round: 1, checks: bad }).verdict).toBe('rework');
    expect(reviewDeliverable({ author_ref: 'bot_a', reviewer_ref: 'bot_v', round: 2, checks: bad }).verdict).toBe('needs_human');
  });
});
