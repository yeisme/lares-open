import { expect, test } from 'bun:test';
import { createCommercialApi } from '../../packages/api-client/src/commercial-api.js';
import { ApiHttpClient } from '../../packages/api-client/src/http.js';
import { ControlPlane } from './core.js';
import { dispatchPackRoutes } from './packs/routes.js';
import { dispatchOnboardingRoutes } from './onboarding/routes.js';
import { dispatchLaresRoutes } from './lares/routes.js';

test('commercial SDK exchanges the six production wire formats with the real route handlers', async () => {
  const owner = 'commercial-wire';
  const control = new ControlPlane();
  const requests: string[] = [];
  const routes = [dispatchPackRoutes, dispatchOnboardingRoutes, dispatchLaresRoutes];
  const api = createCommercialApi(new ApiHttpClient({
    baseUrl: 'http://localhost',
    fetch: (async (input, init) => {
      const request = new Request(input, init);
      const url = new URL(request.url);
      requests.push(request.method + ' ' + url.pathname);
      for (const route of routes) {
        const response = await route(request, url, owner, control);
        if (response) return response;
      }
      throw new Error('Unmatched SDK route.');
    }) as typeof fetch,
  }));
  const { items, total } = await api.listPacks();
  expect(total).toBeGreaterThan(0);
  const pack = items[0]!;
  expect(await api.importPack(pack)).toMatchObject({ pack_id: pack.pack_id, roles_imported: pack.roles.length });
  expect(await api.exportPack()).toMatchObject({ schema: 'lares.pack.v1', source: 'exported' });
  expect(await api.getOnboardingProbes()).toMatchObject({ schema: 'assistant.onboarding_probes.v1', local_hub: { ready: expect.any(Boolean) } });
  expect(await api.applyOnboarding({ usage_mode: 'simple', show_herdr_layer: false, provider_kind: 'local_cli' }))
    .toMatchObject({ applied: true, default_runtime_ref: 'rt_claude_code' });
  const catalog = await api.getLaresCatalog();
  expect(catalog.archetypes.length).toBeGreaterThan(0);
  expect(catalog.packs.length).toBeGreaterThan(0);
  expect(requests).toEqual(['GET /v1/packs', 'POST /v1/packs/import', 'GET /v1/packs/export',
    'GET /v1/onboarding/probes', 'POST /v1/onboarding/apply', 'GET /v1/lares/catalog']);
});
