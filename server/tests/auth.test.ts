import { afterEach, expect, test } from 'bun:test';
import { authReadiness, resolveOwner } from '../src/http/auth.js';

const original = { mode: process.env.PA_AUTH_MODE, node: process.env.NODE_ENV };
afterEach(() => {
  if (original.mode === undefined) delete process.env.PA_AUTH_MODE; else process.env.PA_AUTH_MODE = original.mode;
  if (original.node === undefined) delete process.env.NODE_ENV; else process.env.NODE_ENV = original.node;
});

test('proxy identity ignores client-supplied user ref', () => {
  process.env.PA_AUTH_MODE = 'proxy';
  const owner = resolveOwner(new Request('http://localhost/v1/goals', { headers: { 'x-user-ref': 'attacker', 'x-authenticated-user': 'alice' } }));
  expect(owner).toBe('alice');
});

test('proxy identity is required when missing', () => {
  process.env.PA_AUTH_MODE = 'proxy';
  expect(() => resolveOwner(new Request('http://localhost/v1/goals'))).toThrow('trusted proxy identity');
});

test('development owner mode remains explicit and production cannot use it', () => {
  process.env.PA_AUTH_MODE = 'dev_owner';
  process.env.NODE_ENV = 'test';
  expect(resolveOwner(new Request('http://localhost/v1/goals', { headers: { 'x-user-ref': 'alice' } }))).toBe('alice');
  process.env.NODE_ENV = 'production';
  expect(authReadiness().status).toBe('blocked');
});
