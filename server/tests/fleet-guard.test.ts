import { afterEach, describe, expect, test } from 'bun:test';
import { assertFleetAccess, fleetOriginAllowed, isLoopbackAddress } from '../src/fleet/guard.js';

const req = (headers: Record<string, string> = {}) => new Request('http://hub.example:28991/v1/fleet', { headers: { host: 'hub.example:28991', ...headers } });
const from = (address: string) => ({ requestIP: () => ({ address }) });
const saved = { mode: process.env.PA_AUTH_MODE, origins: process.env.LARES_FLEET_ALLOWED_ORIGINS };
afterEach(() => {
  if (saved.mode === undefined) delete process.env.PA_AUTH_MODE; else process.env.PA_AUTH_MODE = saved.mode;
  if (saved.origins === undefined) delete process.env.LARES_FLEET_ALLOWED_ORIGINS; else process.env.LARES_FLEET_ALLOWED_ORIGINS = saved.origins;
});

describe('fleet guard', () => {
  test('loopback detection', () => {
    for (const a of ['127.0.0.1', '127.8.0.3', '::1', '::ffff:127.0.0.1']) expect(isLoopbackAddress(a)).toBe(true);
    for (const a of ['10.0.0.5', '192.168.1.2', '::ffff:10.1.1.1', '', undefined]) expect(isLoopbackAddress(a)).toBe(false);
  });

  test('dev_owner: only loopback clients reach fleet, reads included', () => {
    process.env.PA_AUTH_MODE = 'dev_owner';
    expect(() => assertFleetAccess(req(), from('127.0.0.1'), true)).not.toThrow();
    expect(() => assertFleetAccess(req(), from('192.168.1.20'), false)).toThrow(/dev_owner/);
    expect(() => assertFleetAccess(req(), from('192.168.1.20'), true)).toThrow(/dev_owner/);
  });

  test('session/proxy auth: remote clients allowed, origin still enforced on writes', () => {
    process.env.PA_AUTH_MODE = 'session';
    expect(() => assertFleetAccess(req(), from('192.168.1.20'), true)).not.toThrow();
    expect(() => assertFleetAccess(req({ origin: 'https://evil.example' }), from('192.168.1.20'), true)).toThrow(/Cross-origin/);
    expect(() => assertFleetAccess(req({ origin: 'https://evil.example' }), from('192.168.1.20'), false)).not.toThrow();
  });

  test('origin rules: same host, allowlist, loopback dev servers', () => {
    expect(fleetOriginAllowed(req())).toBe(true);
    expect(fleetOriginAllowed(req({ origin: 'https://hub.example:28991' }))).toBe(true);
    expect(fleetOriginAllowed(req({ origin: 'http://localhost:5173' }))).toBe(true);
    expect(fleetOriginAllowed(req({ origin: 'https://lares.example' }))).toBe(false);
    process.env.LARES_FLEET_ALLOWED_ORIGINS = 'https://lares.example, https://other.example';
    expect(fleetOriginAllowed(req({ origin: 'https://lares.example' }))).toBe(true);
    expect(fleetOriginAllowed(req({ origin: 'null' }))).toBe(false);
    expect(fleetOriginAllowed(req({ origin: 'https://localhost.evil.example' }))).toBe(false);
  });
});
