import { resolveExtensionFlagsFromEnv } from '../extensions/capability-gate.js';
import type { ControlPlane } from '../core.js';
import type { AssistantDb } from '../db/client.js';
import { ControlPlaneApiError } from '../errors.js';
import {
  CommerceEntitlementService,
  localFirstUnlocked,
  sha256Canonical,
  TIER_QUOTA_MATRIX,
  type BillingMode,
  type CloudTier,
  type CommerceEntitlementView,
  type CommerceQuoteResult,
  type CommercePackVerificationInput,
  type CommercePackVerificationResult,
  type ExecutionLane,
  type LocalFirstStatus,
  type QuoteInput,
  type QuoteOperationKind,
} from './service.js';
import { LaresV4Store, migrateLaresV4Db } from './store.js';

export {
  CommerceEntitlementService,
  LaresV4Store,
  localFirstUnlocked,
  migrateLaresV4Db,
  sha256Canonical,
  TIER_QUOTA_MATRIX,
  type BillingMode,
  type CloudTier,
  type CommerceEntitlementView,
  type CommerceQuoteResult,
  type CommercePackVerificationInput,
  type CommercePackVerificationResult,
  type ExecutionLane,
  type LocalFirstStatus,
  type QuoteInput,
  type QuoteOperationKind,
};

export interface LaresCommerceHub {
  readonly store: LaresV4Store;
  readonly commerce: CommerceEntitlementService;
}

const hubs = new WeakMap<ControlPlane, LaresCommerceHub>();

export function commerceHub(control: ControlPlane): LaresCommerceHub {
  let h = hubs.get(control);
  if (!h) {
    const store = new LaresV4Store();
    const commerce = new CommerceEntitlementService(store);
    h = { store, commerce };
    hubs.set(control, h);
  }
  return h;
}

export async function attachLaresV4Db(control: ControlPlane, db: AssistantDb): Promise<void> {
  await commerceHub(control).store.attach(db, resolveExtensionFlagsFromEnv());
}

const CORS = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'GET, POST, PATCH, DELETE, OPTIONS',
  'access-control-allow-headers': 'content-type, x-user-ref, idempotency-key, if-match, if-none-match',
};

function jsonCors(data: unknown, status = 200): Response {
  return Response.json(data, { status, headers: CORS });
}

export async function dispatchCommerceRoutes(
  request: Request,
  url: URL,
  owner: string,
  control: ControlPlane,
): Promise<Response | null | undefined> {
  if (!url.pathname.startsWith('/v1/commerce/')) return undefined;
  if (!resolveExtensionFlagsFromEnv().vertical_commerce) return null;
  const method = request.method.toUpperCase();
  if (method !== 'GET' && control.store.killSwitches.writer) {
    throw new ControlPlaneApiError(503, 'writer_unavailable', 'Writer kill-switch is active.');
  }
  const locked = control.store.deviceLocked.get(owner) ?? false;
  const { store, commerce } = commerceHub(control);
  const body = async (): Promise<Record<string, unknown>> => {
    const v = await request.json().catch(() => ({}));
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
  };

  if (url.pathname === '/v1/commerce/entitlement' && method === 'GET') {
    // Backward compatible: identical entitlement view as before, plus ONE additive key.
    // (Never spread the status object itself: it carries its own `schema`.)
    return jsonCors({ ...commerce.getEntitlement(owner), local_first: commerce.localFirstStatus(owner) });
  }
  // De-monetization status (Mira v7): additive, read-only, never blocks a local run.
  if (url.pathname === '/v1/commerce/local-first' && method === 'GET') {
    return jsonCors(commerce.localFirstStatus(owner));
  }
  if (url.pathname === '/v1/commerce/entitlement' && method === 'PATCH') {
    if (locked) throw new ControlPlaneApiError(423, 'device_locked', 'Device is locked; unlock before changing entitlement.');
    const operatorIntent = request.headers.get('x-lares-operator-intent');
    if (operatorIntent !== 'local_admin') {
      throw new ControlPlaneApiError(
        403,
        'permission_denied',
        'Mutating commercial entitlements over HTTP requires operator authorization header x-lares-operator-intent: local_admin.',
        false,
        'use_cli_or_operator_intent',
      );
    }
    const b = await body();
    const updated = commerce.configureEntitlement(owner, {
      ...(typeof b.billing_mode === 'string' ? { billing_mode: b.billing_mode as BillingMode } : {}),
      ...(typeof b.tier === 'string' ? { tier: b.tier as CloudTier } : {}),
      ...(typeof b.ledger_state === 'string' ? { ledger_state: b.ledger_state as 'ready' | 'unknown' } : {}),
      ...(typeof b.topup_add_credits === 'number' ? { topup_add_credits: b.topup_add_credits } : {}),
      ...(b.settled_spend_usd === null || typeof b.settled_spend_usd === 'number' ? { settled_spend_usd: b.settled_spend_usd } : {}),
      ...(typeof b.grant_pack_id === 'string' ? { grant_pack_id: b.grant_pack_id } : {}),
    });
    await store.settle();
    return jsonCors(updated);
  }
  if (url.pathname === '/v1/commerce/quote' && method === 'POST') {
    const b = await body();
    const activeHostedSites = store.list('hosted_site', owner, (s) => s.state === 'active').length;
    const validOps: QuoteOperationKind[] = [
      'image_single',
      'image_compare_3',
      'video_t2v',
      'video_i2v',
      'audio_tts',
      'audio_sfx',
      'drama_crew_batch',
      'hosted_webapp',
    ];
    const op = typeof b.operation === 'string' && (validOps as string[]).includes(b.operation)
      ? (b.operation as QuoteOperationKind)
      : undefined;
    if (!op) throw new ControlPlaneApiError(400, 'invalid_argument', 'Valid operation is required for commerce quote.');
    const q = commerce.quote(
      owner,
      {
        operation: op,
        ...(b.lane === 'off_peak' || b.lane === 'fast' ? { lane: b.lane } : {}),
        ...(b.resolution === '720p' || b.resolution === '1080p' ? { resolution: b.resolution } : {}),
        ...(b.duration_s === 5 || b.duration_s === 10 || b.duration_s === 15 ? { duration_s: b.duration_s } : {}),
        ...(typeof b.shot_count === 'number' ? { shot_count: b.shot_count } : {}),
        ...(b.quality === 'low' || b.quality === 'medium' || b.quality === 'high' || b.quality === 'auto' ? { quality: b.quality } : {}),
      },
      { active_hosted_sites: activeHostedSites },
    );
    return jsonCors(q);
  }
  if (url.pathname === '/v1/commerce/packs/verify' && method === 'POST') {
    const b = await body();
    if (typeof b.operation === 'string') {
      const operation = b.operation as QuoteOperationKind;
      const lane = b.lane === 'off_peak' || b.lane === 'fast' ? b.lane : undefined;
      const effectiveCredits = typeof b.effective_credits === 'number' ? b.effective_credits : undefined;
      return jsonCors(commerce.verifyCommercePacks(owner, { operation, ...(lane ? { lane } : {}), ...(effectiveCredits !== undefined ? { effective_credits: effectiveCredits } : {}) }));
    }
    const manifest = b.manifest && typeof b.manifest === 'object' && !Array.isArray(b.manifest)
      ? (b.manifest as Record<string, unknown>)
      : b;
    return jsonCors(commerce.verifyPackLicense(owner, manifest));
  }
  return undefined;
}
