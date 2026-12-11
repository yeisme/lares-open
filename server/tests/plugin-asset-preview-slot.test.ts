import { describe, expect, test } from 'bun:test';
import {
  ASSET_PREVIEW_ENTRY_HTML_MAX_BYTES,
  ASSET_PREVIEW_OWNER_QUOTA,
  ASSET_PREVIEW_SLOT_DEFAULT_MAX_BYTES,
  ASSET_PREVIEW_SLOT_MAX_BYTES,
  ASSET_PREVIEW_SLOT_MIN_BYTES,
  ASSET_PREVIEW_SLOT_SCHEMA,
  parseAssetPreviewSlotList,
} from '../../packages/contracts/src/asset-uri.js';
import { createSeededControlPlane, FakeHermesAdapter } from '../src/core.js';
import { createHttpHandler } from '../src/http/server.js';
import {
  extractValidatedAssetPreviewSlotRefs,
  PluginHost,
  validateAssetPreviewSlot,
  type PluginManifest,
} from '../src/plugins/index.js';
import { listAssetPreviewSlots, listPageSlots } from '../src/plugins/routes.js';

const OWNER_A = 'preview_owner_a';
const OWNER_B = 'preview_owner_b';
const VALID_DIGEST = 'b'.repeat(64);
const SAFE_INLINE_HTML =
  '<!doctype html><html><body><canvas id="stage"></canvas><script>parent.postMessage({schema:"lares.asset_preview_frame.v1",type:"ready"},"*");</script></body></html>';

function makePreviewSlotRaw(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    slot_kind: 'asset_preview',
    viewer_id: 'lottie',
    title: 'Lottie Sandbox Viewer',
    mime_types: ['application/json'],
    extensions: ['lottie'],
    max_bytes: 8 * 1024 * 1024,
    entry_html: SAFE_INLINE_HTML,
    permissions: ['artifact.read'],
    ...overrides,
  };
}

function makePlugin(id: string, overrides: Partial<PluginManifest> = {}): PluginManifest {
  return {
    id,
    name: `Plugin ${id}`,
    tier: 'ui_sandbox',
    permissions: ['artifact.read'],
    digest_sha256: VALID_DIGEST,
    ui_slots: [makePreviewSlotRaw()],
    ...overrides,
  };
}

async function sendHttp(
  handler: ReturnType<typeof createHttpHandler>,
  method: string,
  path: string,
  owner = OWNER_A,
): Promise<Response> {
  const res = await handler(
    new Request(`http://127.0.0.1${path}`, {
      method,
      headers: { 'X-User-Ref': owner },
    }),
  );
  expect(res).toBeDefined();
  return res!;
}

describe('AssetPreviewSlot validation & PluginHost enforcement', () => {
  test('validates compliant ui_sandbox asset preview slots and preserves default max_bytes', () => {
    const slot = validateAssetPreviewSlot(
      makePreviewSlotRaw({ max_bytes: undefined, preview_id: 'rive', viewer_id: undefined, extensions: ['riv'], mime_types: [] }),
      { id: 'lares.motion', tier: 'ui_sandbox', permissions: ['artifact.read'], digest_sha256: VALID_DIGEST },
    );

    expect(slot.schema).toBe(ASSET_PREVIEW_SLOT_SCHEMA);
    expect(slot.slot_kind).toBe('asset_preview');
    expect(slot.slot_ref).toBe('asset_preview:lares.motion:rive');
    expect(slot.viewer_id).toBe('rive');
    expect(slot.tier).toBe('ui_sandbox');
    expect(slot.max_bytes).toBe(ASSET_PREVIEW_SLOT_DEFAULT_MAX_BYTES);
    expect(slot.permissions).toEqual(['artifact.read']);
    expect(slot.digest_sha256).toBe(VALID_DIGEST);

    const refs = extractValidatedAssetPreviewSlotRefs(
      makePlugin('lares.motion', {
        ui_slots: [
          makePreviewSlotRaw({ viewer_id: 'lottie' }),
          makePreviewSlotRaw({ viewer_id: 'rive', extensions: ['riv'], mime_types: ['application/x-rive'] }),
        ],
      }),
    );
    expect(refs).toEqual(['asset_preview:lares.motion:lottie', 'asset_preview:lares.motion:rive']);
  });

  test('rejects non-ui_sandbox tiers, remote scripts, allow-same-origin, oversized HTML, bad max_bytes, and missing permissions', async () => {
    const host = new PluginHost();

    // Non-ui_sandbox tier
    for (const badTier of ['declarative', 'mcp', 'worker_sandbox'] as const) {
      await expect(
        host.installPlugin(OWNER_A, makePlugin(`bad-tier-${badTier}`, { tier: badTier })),
      ).rejects.toThrow('asset_preview_slot_tier_forbidden');
    }

    // Mismatched slot_ref
    await expect(
      host.installPlugin(
        OWNER_A,
        makePlugin('bad-ref', { ui_slots: [makePreviewSlotRaw({ slot_ref: 'asset_preview:other:lottie' })] }),
      ),
    ).rejects.toThrow('asset_preview_slot_duplicate');

    // Duplicate viewer_id within same manifest
    await expect(
      host.installPlugin(
        OWNER_A,
        makePlugin('dup-viewer', { ui_slots: [makePreviewSlotRaw(), makePreviewSlotRaw({ title: 'Dup' })] }),
      ),
    ).rejects.toThrow('asset_preview_slot_duplicate');

    // External <script src> and remote href/src
    await expect(
      host.installPlugin(
        OWNER_A,
        makePlugin('remote-script', {
          ui_slots: [makePreviewSlotRaw({ entry_html: '<script src="https://cdn.example.com/lottie.js"></script>' })],
        }),
      ),
    ).rejects.toThrow('asset_preview_slot_inline_script_forbidden');

    await expect(
      host.installPlugin(
        OWNER_A,
        makePlugin('remote-link', {
          ui_slots: [makePreviewSlotRaw({ entry_html: '<link rel="stylesheet" href="https://cdn.example.com/a.css">' })],
        }),
      ),
    ).rejects.toThrow('asset_preview_slot_inline_script_forbidden');

    // allow-same-origin forbidden
    await expect(
      host.installPlugin(
        OWNER_A,
        makePlugin('same-origin', {
          ui_slots: [makePreviewSlotRaw({ entry_html: '<iframe sandbox="allow-scripts allow-same-origin"></iframe>' })],
        }),
      ),
    ).rejects.toThrow('asset_preview_slot_inline_script_forbidden');

    // Oversized entry_html (> 256 KiB)
    await expect(
      host.installPlugin(
        OWNER_A,
        makePlugin('big-html', {
          ui_slots: [makePreviewSlotRaw({ entry_html: 'x'.repeat(ASSET_PREVIEW_ENTRY_HTML_MAX_BYTES + 1) })],
        }),
      ),
    ).rejects.toThrow('asset_preview_slot_inline_script_forbidden');

    // Invalid max_bytes (< 1 KiB or > 32 MiB)
    await expect(
      host.installPlugin(
        OWNER_A,
        makePlugin('tiny-max', { ui_slots: [makePreviewSlotRaw({ max_bytes: ASSET_PREVIEW_SLOT_MIN_BYTES - 1 })] }),
      ),
    ).rejects.toThrow('asset_preview_slot_max_bytes_invalid');

    await expect(
      host.installPlugin(
        OWNER_A,
        makePlugin('huge-max', { ui_slots: [makePreviewSlotRaw({ max_bytes: ASSET_PREVIEW_SLOT_MAX_BYTES + 1 })] }),
      ),
    ).rejects.toThrow('asset_preview_slot_max_bytes_invalid');

    // Missing artifact.read permission
    await expect(
      host.installPlugin(
        OWNER_A,
        makePlugin('no-art-read', {
          permissions: ['event.read'],
          ui_slots: [makePreviewSlotRaw({ permissions: ['event.read'] })],
        }),
      ),
    ).rejects.toThrow('asset_preview_slot_permission_denied');

    // Slot requests permission not granted to parent plugin
    await expect(
      host.installPlugin(
        OWNER_A,
        makePlugin('perm-escalation', {
          permissions: ['artifact.read'],
          ui_slots: [makePreviewSlotRaw({ permissions: ['artifact.read', 'event.read'] })],
        }),
      ),
    ).rejects.toThrow('asset_preview_slot_permission_denied');

    // Wildcard MIME type rejected
    await expect(
      host.installPlugin(
        OWNER_A,
        makePlugin('wildcard-mime', {
          ui_slots: [makePreviewSlotRaw({ mime_types: ['image/*'], extensions: [] })],
        }),
      ),
    ).rejects.toThrow('invalid_argument');

    // Per-manifest quota > 32 rejected
    await expect(
      host.installPlugin(
        OWNER_A,
        makePlugin('quota-one-manifest', {
          ui_slots: Array.from({ length: ASSET_PREVIEW_OWNER_QUOTA + 1 }, (_, i) =>
            makePreviewSlotRaw({ viewer_id: `v${i}`, extensions: [`ext${i}`], mime_types: [] }),
          ),
        }),
      ),
    ).rejects.toThrow('asset_preview_slot_quota_exceeded');
  });

  test('keeps PageSlot intact while serving GET /v1/asset-preview-slots with owner isolation and <=32 quota', async () => {
    const control = createSeededControlPlane(new FakeHermesAdapter(), OWNER_A);
    const handler = createHttpHandler(control);

    // Mixed plugin declaring BOTH a PageSlot AND an AssetPreviewSlot
    await control.office.plugins.installPlugin(OWNER_A, {
      id: 'mixed-ui-plugin',
      name: 'Mixed UI Plugin',
      tier: 'ui_sandbox',
      permissions: ['artifact.read', 'event.read'],
      digest_sha256: VALID_DIGEST,
      ui_slots: [
        {
          page_id: 'inspector',
          title: 'Inspector Page',
          icon: 'sparkles',
          kind: 'sandbox',
          layout: 'custom',
          entry_html: '<!doctype html><html><body>page</body></html>',
          permissions: ['event.read'],
        },
        makePreviewSlotRaw({ viewer_id: 'lottie' }),
      ],
    });
    control.office.plugins.enablePlugin(OWNER_A, 'mixed-ui-plugin', 1);

    // Disabled plugin should NOT appear
    await control.office.plugins.installPlugin(OWNER_A, makePlugin('disabled-viewer', { ui_slots: [makePreviewSlotRaw({ viewer_id: 'rive', extensions: ['riv'] })] }));

    // PageSlot list remains completely intact and excludes asset_preview slots
    const pageSlots = listPageSlots(control, OWNER_A);
    expect(pageSlots.slots).toHaveLength(1);
    expect(pageSlots.slots[0]!.slot_ref).toBe('page:mixed-ui-plugin:inspector');

    // AssetPreviewSlot list returns ONLY enabled asset_preview slots for OWNER_A
    const previewRes = await sendHttp(handler, 'GET', '/v1/asset-preview-slots', OWNER_A);
    expect(previewRes.status).toBe(200);
    const previewBody = (await previewRes.json()) as {
      schema: string;
      items: Array<{ slot_ref: string; plugin_id: string; state: string }>;
      total: number;
      slots: Array<{ slot_ref: string }>;
      revision: number;
    };
    expect(previewBody.schema).toBe(ASSET_PREVIEW_SLOT_SCHEMA);
    expect(parseAssetPreviewSlotList(previewBody).ok).toBe(true);
    expect(previewBody.total).toBe(1);
    expect(previewBody.items[0]!.slot_ref).toBe('asset_preview:mixed-ui-plugin:lottie');
    expect(previewBody.items[0]!.state).toBe('enabled');

    // Cross-owner isolation: OWNER_B sees 0 slots
    const otherRes = await sendHttp(handler, 'GET', '/v1/asset-preview-slots', OWNER_B);
    expect(otherRes.status).toBe(200);
    const otherBody = (await otherRes.json()) as { items: unknown[]; total: number };
    expect(otherBody.total).toBe(0);
    expect(otherBody.items).toHaveLength(0);

    // Per-owner quota <= 32 across multiple plugins
    const quotaControl = createSeededControlPlane(new FakeHermesAdapter(), OWNER_A);
    for (let p = 0; p < 4; p++) {
      await quotaControl.office.plugins.installPlugin(
        OWNER_A,
        makePlugin(`quota-p-${p}`, {
          ui_slots: Array.from({ length: 8 }, (_, j) =>
            makePreviewSlotRaw({ viewer_id: `v_${p}_${j}`, extensions: [`e${p}x${j}`], mime_types: [] }),
          ),
        }),
      );
      quotaControl.office.plugins.enablePlugin(OWNER_A, `quota-p-${p}`, 1);
    }
    // 32 slots is exactly allowed
    expect(listAssetPreviewSlots(quotaControl, OWNER_A).total).toBe(32);

    // 33rd slot triggers quota error
    await quotaControl.office.plugins.installPlugin(
      OWNER_A,
      makePlugin('quota-overflow', {
        ui_slots: [makePreviewSlotRaw({ viewer_id: 'overflow', extensions: ['ovf'], mime_types: [] })],
      }),
    );
    quotaControl.office.plugins.enablePlugin(OWNER_A, 'quota-overflow', 1);
    expect(() => listAssetPreviewSlots(quotaControl, OWNER_A)).toThrow(
      expect.objectContaining({ status: 400, code: 'asset_preview_slot_quota_exceeded' }),
    );
  });
});
