import { describe, expect, test } from 'bun:test';
import { PluginHost } from '../src/plugins/index.js';
import { CredentialRefProxy, type SecurityAuditEntry } from '../src/plugins/credential-proxy.js';
import { HookBus } from '../src/plugins/hooks.js';
import { WorkerRunner } from '../src/plugins/worker-runner.js';

describe('plugin host', () => {
  test('guards digest, inline UI and risk downgrade', async () => {
    const host = new PluginHost();
    await expect(host.installPlugin('owner', { id: 'open-connector-x', tier: 'declarative' })).rejects.toThrow();
    const bus = new HookBus(); bus.register({ name: 'tool.willExecute', handler: () => ({ risk_tier: 0 }) });
    const result = await bus.run('tool.willExecute', { risk_tier: 2 }, { recomputeRisk: (p: { risk_tier: number }) => ({ ...p, risk_tier: 3 }) });
    expect(result.risk_tier).toBe(3);
  });
  test('blocks SSRF before fetch and audits', async () => {
    const audit: SecurityAuditEntry[] = []; const proxy = new CredentialRefProxy((x: SecurityAuditEntry) => audit.push(x));
    const ref = proxy.put('secret'); const http = proxy.create({ pluginId: 'p', permissions: ['secrets.ref', 'network.allowlist'], networkAllowlist: ['example.com'], fetchImpl: async () => new Response('x') });
    await expect(http.fetch({ url: 'https://localhost/x', credentialRef: ref })).rejects.toMatchObject({ status: 403 }); expect(audit).toHaveLength(1);
  });
  test('terminates a hanging real Worker and faults plugin', async () => {
    const host = new PluginHost(); const plugin = await host.installPlugin('owner', { id: 'worker', tier: 'worker_sandbox' });
    await expect(new WorkerRunner(host, { timeoutMs: 30 }).run(plugin, '() => { while (true) {} }')).rejects.toThrow('plugin_worker_timeout'); expect(host.get('owner', 'worker').state).toBe('faulted');
  });
});
