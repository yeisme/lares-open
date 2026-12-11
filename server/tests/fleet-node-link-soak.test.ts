import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { fleetFor } from '../src/fleet/service.js';
import { ControlPlane } from '../src/core.js';
import { makeFleetSandbox, sleep, waitFor } from './helpers/fleet-env.js';

const sandbox = makeFleetSandbox();
const control = new ControlPlane();
const hub = fleetFor(control);

beforeAll(async () => {
  sandbox.apply();
  await hub.start('soak-owner');
  await waitFor(() => hub.machines('soak-owner')[0]?.state === 'connected', 8000, 'initial fake node connection');
});
afterAll(async () => { await hub.stop(); sandbox.restore(); });

describe('fleet node-link reconnect soak', () => {
  test('repeated test.exit cycles reconnect with bounded accounting and honest terminal state', async () => {
    const link = hub.testRt('mach_local')!.link!;
    let connected = 0;
    let disconnected = 0;
    const off = link.on((event) => {
      if (event.type === 'connected') connected++;
      if (event.type === 'disconnected') disconnected++;
    });
    try {
      for (let i = 0; i < 4; i++) {
        // test.exit may close stdin before its response reaches the requester; the disconnect is the evidence.
        void link.request('test.exit').catch(() => undefined);
        await waitFor(() => disconnected >= i + 1, 5000, `disconnect ${i + 1}`);
        await waitFor(() => hub.machines('soak-owner')[0]?.state === 'connected', 8000, `reconnect ${i + 1}`);
        expect(disconnected).toBeLessThanOrEqual((i + 1) * 2);
      }
      expect(connected).toBeGreaterThanOrEqual(1);
      expect(disconnected).toBe(4);
      expect(link.state).toBe('connected');
      await link.stop();
      await sleep(30);
      expect(link.state).toBe('stopped');
      expect(connected).toBeGreaterThanOrEqual(1);
      expect(disconnected).toBe(4);
    } finally { off(); }
  });
});
