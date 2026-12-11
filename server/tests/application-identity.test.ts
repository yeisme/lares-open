import { describe, expect, test } from 'bun:test';
import { assertOwnerScope, normalizeApplicationIdentity, ownerScoped, ownerNotFound } from '../src/application/identity.js';

describe('application identity boundary', () => {
  test('normalizes owner, actor, source, and request correlation', () => {
    expect(normalizeApplicationIdentity({ owner: ' owner-a ', actor: 'actor-a', source_kind: 'http', client_ref: 'client', request_id: 'req-1' })).toEqual({ owner_ref: 'owner-a', actor_ref: 'actor-a', source: { kind: 'http', client_ref: 'client', request_ref: 'req-1' }, correlation_ref: 'req-1' });
  });
  test('rejects adapter contexts without identity', () => {
    expect(() => normalizeApplicationIdentity({ source_kind: 'cli', client_ref: 'c', request_ref: 'r' })).toThrow('owner and actor identity are required');
  });
  test('foreign owner is indistinguishable from missing', () => {
    expect(ownerScoped('owner-b', 'owner-a', () => ({ ref: 'secret' }))).toBeNull();
    expect(ownerScoped('owner-a', 'owner-a', () => null)).toBeNull();
    expect(() => assertOwnerScope('owner-b', 'owner-a')).toThrow('resource not found');
    expect(() => ownerNotFound()).toThrow('resource not found');
  });
  test('identity result cannot carry aggregate handles', () => {
    const normalized = normalizeApplicationIdentity({ owner_ref: 'o', actor_ref: 'a', source_kind: 'mcp', client_ref: 'c', request_ref: 'r', aggregate: { write: true } });
    expect(Object.keys(normalized)).toEqual(['owner_ref', 'actor_ref', 'source', 'correlation_ref']);
  });
});
