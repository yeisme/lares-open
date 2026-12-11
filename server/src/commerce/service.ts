import { createHash } from 'node:crypto';
import { ControlPlaneApiError } from '../errors.js';
import type { LaresV4Record, LaresV4Store } from './store.js';

export const BILLING_MODES = ['self_hosted_byok', 'managed_cloud'] as const;
export type BillingMode = (typeof BILLING_MODES)[number];

export const CLOUD_TIERS = ['free', 'plus', 'pro', 'studio'] as const;
export type CloudTier = (typeof CLOUD_TIERS)[number];

export const EXECUTION_LANES = ['fast', 'off_peak'] as const;
export type ExecutionLane = (typeof EXECUTION_LANES)[number];

export type LedgerSyncState = 'ready' | 'unknown';

export interface TierQuotaSpec {
  tier: CloudTier;
  concurrent_runs: number;
  hosted_sites: number;
  cloud_watchers: number;
  monthly_fast_credits: number;
  daily_refresh_credits: number;
  max_video_resolution: '720p' | '1080p';
  max_video_duration_s: 5 | 10 | 15;
  pro_packs: boolean;
}

export const TIER_QUOTA_MATRIX: Record<CloudTier, TierQuotaSpec> = {
  free: {
    tier: 'free',
    concurrent_runs: 1,
    hosted_sites: 3,
    cloud_watchers: 1,
    monthly_fast_credits: 0,
    daily_refresh_credits: 50,
    max_video_resolution: '720p',
    max_video_duration_s: 5,
    pro_packs: false,
  },
  plus: {
    tier: 'plus',
    concurrent_runs: 3,
    hosted_sites: 20,
    cloud_watchers: 5,
    monthly_fast_credits: 2000,
    daily_refresh_credits: 100,
    max_video_resolution: '720p',
    max_video_duration_s: 10,
    pro_packs: false,
  },
  pro: {
    tier: 'pro',
    concurrent_runs: 8,
    hosted_sites: 100,
    cloud_watchers: 20,
    monthly_fast_credits: 11000,
    daily_refresh_credits: 100,
    max_video_resolution: '1080p',
    max_video_duration_s: 15,
    pro_packs: true,
  },
  studio: {
    tier: 'studio',
    concurrent_runs: 16,
    hosted_sites: 250,
    cloud_watchers: 50,
    monthly_fast_credits: 27000,
    daily_refresh_credits: 200,
    max_video_resolution: '1080p',
    max_video_duration_s: 15,
    pro_packs: true,
  },
};

export interface CommerceEntitlementRecord extends LaresV4Record {
  schema: 'assistant.commerce_entitlement.v1';
  billing_mode: BillingMode;
  tier: CloudTier;
  ledger_state: LedgerSyncState;
  last_refresh_day: string;
  daily_refresh_balance: number | null;
  monthly_fast_balance: number | null;
  topup_balance: number | null;
  settled_spend_usd: number | null;
  verified_pack_ids: string[];
  updated_at: string;
}

export interface CommerceEntitlementView {
  schema: 'assistant.commerce_entitlement.v1';
  owner_ref: string;
  billing_mode: BillingMode;
  tier: CloudTier;
  ledger_state: LedgerSyncState;
  quotas: {
    concurrent_runs: number | null;
    hosted_sites: number | null;
    cloud_watchers: number | null;
    max_video_resolution: '720p' | '1080p';
    max_video_duration_s: 5 | 10 | 15;
    pro_packs: boolean;
  };
  credits: {
    available_total: number | null;
    daily_refresh_balance: number | null;
    monthly_fast_balance: number | null;
    topup_balance: number | null;
    settled_spend_usd: number | null;
    off_peak_discount_pct: 50;
  };
  verified_pack_ids: string[];
  revision: number;
  updated_at: string;
}

export type QuoteOperationKind =
  | 'image_single'
  | 'image_compare_3'
  | 'video_t2v'
  | 'video_i2v'
  | 'audio_tts'
  | 'audio_sfx'
  | 'drama_crew_batch'
  | 'hosted_webapp';

export interface QuoteInput {
  operation: QuoteOperationKind;
  lane?: ExecutionLane;
  resolution?: '720p' | '1080p';
  duration_s?: 5 | 10 | 15;
  shot_count?: number;
  quality?: 'low' | 'medium' | 'high' | 'auto';
}

export type BudgetGuardAction = 'allow' | 'require_confirm' | 'reconcile_required' | 'upgrade_or_byok';

export interface CommerceQuoteResult {
  schema: 'assistant.commerce_quote.v1';
  billing_mode: BillingMode;
  tier: CloudTier;
  operation: QuoteOperationKind;
  lane: ExecutionLane;
  fast_credits: number;
  off_peak_credits: number;
  effective_credits: number;
  available_credits: number | null;
  tier_allowed: boolean;
  tier_block_reason?: string;
  budget_guard_action: BudgetGuardAction;
  deduction_plan: {
    from_daily_refresh: number;
    from_monthly_fast: number;
    from_topup: number;
  } | null;
  /**
   * De-monetization (Mira v7): present (always `true`) on every self_hosted_byok quote
   * while local-first unlock is active. Additive; absent on managed_cloud quotes.
   */
  deprecated_local_unlocked?: true;
}

/**
 * De-monetization switch (Mira v7). Local-first runs are unlocked by default:
 * `LARES_LOCAL_FIRST_UNLOCKED` is read as a boolean and only an explicit "0"/"false"
 * re-enables legacy gating. Never set this to re-block BYOK runs in production.
 */
export function localFirstUnlocked(env: NodeJS.ProcessEnv = process.env): boolean {
  const v = env.LARES_LOCAL_FIRST_UNLOCKED?.trim().toLowerCase();
  return !(v === '0' || v === 'false' || v === 'off');
}

export interface LocalFirstStatus {
  schema: 'assistant.commerce_local_first.v1';
  owner_ref: string;
  billing_mode: BillingMode;
  /** True when local (self-hosted / BYOK) runs cannot be blocked by a 402. */
  local_first: boolean;
  /** Legacy monetization is deprecated for this owner; kept for backward-compatible clients. */
  deprecated_local_unlocked: boolean;
  /** Invariant: always false when local_first is true. */
  local_runs_blocked: boolean;
}

export interface CommercePackVerificationInput {
  operation: QuoteOperationKind;
  lane?: ExecutionLane;
  effective_credits?: number;
}

export interface CommercePackVerificationResult {
  verified: boolean;
  pack_ids: string[];
  reason?: string;
}

function canonicalJson(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonicalJson).join(',')}]`;
  if (v && typeof v === 'object') {
    const o = v as Record<string, unknown>;
    return `{${Object.keys(o).sort().filter((k) => o[k] !== undefined).map((k) => `${JSON.stringify(k)}:${canonicalJson(o[k])}`).join(',')}}`;
  }
  return JSON.stringify(v) ?? 'null';
}

export function sha256Canonical(v: unknown): string {
  return `sha256:${createHash('sha256').update(canonicalJson(v)).digest('hex')}`;
}

function baseFastCredits(input: QuoteInput): number {
  switch (input.operation) {
    case 'image_single': {
      if (input.quality === 'low') return 4;
      if (input.quality === 'medium') return 8;
      return 15;
    }
    case 'image_compare_3': {
      if (input.quality === 'low') return 12;
      if (input.quality === 'medium') return 24;
      return 42;
    }
    case 'video_t2v':
    case 'video_i2v': {
      const dur = input.duration_s ?? 5;
      const resMult = input.resolution === '1080p' ? 2 : 1;
      const per5s = input.operation === 'video_i2v' ? 36 : 30;
      return Math.round((dur / 5) * per5s * resMult);
    }
    case 'audio_tts': {
      if (input.quality === 'low') return 2;
      if (input.quality === 'medium') return 4;
      return 6;
    }
    case 'audio_sfx': {
      if (input.quality === 'low') return 2;
      if (input.quality === 'medium') return 3;
      return 5;
    }
    case 'drama_crew_batch': {
      const shots = Math.max(1, Math.min(24, Math.round(input.shot_count ?? 4)));
      const resMult = input.resolution === '1080p' ? 2 : 1;
      return shots * 40 * resMult;
    }
    case 'hosted_webapp':
      return 0;
  }
}

export class CommerceEntitlementService {
  now: () => Date = () => new Date();

  constructor(private readonly store: LaresV4Store) {}

  private todayUtc(): string {
    return this.now().toISOString().slice(0, 10);
  }

  private ensureRecord(owner: string): CommerceEntitlementRecord {
    const today = this.todayUtc();
    let rec = this.store.get<CommerceEntitlementRecord>('entitlement', owner, owner);
    if (!rec) {
      rec = {
        ref: owner,
        owner_ref: owner,
        revision: 1,
        schema: 'assistant.commerce_entitlement.v1',
        billing_mode: 'self_hosted_byok',
        tier: 'free',
        ledger_state: 'ready',
        last_refresh_day: today,
        daily_refresh_balance: TIER_QUOTA_MATRIX.free.daily_refresh_credits,
        monthly_fast_balance: 0,
        topup_balance: 0,
        settled_spend_usd: null, // BYOK upstream spend is unknown until an Aigora receipt settles; NEVER fake 0
        verified_pack_ids: [],
        updated_at: this.now().toISOString(),
      };
      return this.store.put('entitlement', rec);
    }
    if (
      rec.ledger_state !== 'unknown' &&
      (rec.daily_refresh_balance === undefined ||
        rec.monthly_fast_balance === undefined ||
        rec.topup_balance === undefined)
    ) {
      // Fail closed if hydrated JSON had missing/corrupt balance fields: never coerce undefined to 0
      rec.ledger_state = 'unknown';
      rec.daily_refresh_balance = null;
      rec.monthly_fast_balance = null;
      rec.topup_balance = null;
      rec.settled_spend_usd = null;
    }
    if (rec.ledger_state === 'ready' && rec.last_refresh_day !== today) {
      const spec = TIER_QUOTA_MATRIX[rec.tier];
      rec.daily_refresh_balance = spec.daily_refresh_credits;
      rec.last_refresh_day = today;
      rec.revision += 1;
      rec.updated_at = this.now().toISOString();
      rec = this.store.put('entitlement', rec);
    }
    return rec;
  }

  getEntitlement(owner: string): CommerceEntitlementView {
    const rec = this.ensureRecord(owner);
    return this.toView(rec);
  }

  /**
   * De-monetization status for an owner (Mira v7). Additive and read-only: it never
   * changes billing_mode or balances. Local-first is a property of the build, so it is
   * reported honestly even for owners who later switch to managed_cloud.
   */
  localFirstStatus(owner: string): LocalFirstStatus {
    const rec = this.ensureRecord(owner);
    const unlocked = localFirstUnlocked();
    const isByok = rec.billing_mode === 'self_hosted_byok';
    return {
      schema: 'assistant.commerce_local_first.v1',
      owner_ref: rec.owner_ref,
      billing_mode: rec.billing_mode,
      local_first: unlocked && isByok,
      deprecated_local_unlocked: unlocked,
      // Invariant: a BYOK owner is never blocked while local-first is unlocked.
      local_runs_blocked: !(unlocked && isByok),
    };
  }

  /**
   * Regression tripwire: a self_hosted_byok quote must always be allowed while
   * local-first is unlocked. Throws (409, never 402) if that invariant is ever broken.
   */
  assertLocalRunUnlocked(owner: string, input: QuoteInput): void {
    const rec = this.ensureRecord(owner);
    if (rec.billing_mode !== 'self_hosted_byok' || !localFirstUnlocked()) return;
    const q = this.quote(owner, input);
    if (!q.tier_allowed || q.budget_guard_action === 'upgrade_or_byok') {
      throw new ControlPlaneApiError(
        409,
        'local_first_invariant_violation',
        'A local (self-hosted BYOK) run was blocked by a commerce gate. Local-first runs are unlocked; this is a bug, not a quota.',
        false,
        'inspect_commerce_gate',
      );
    }
  }

  private toView(rec: CommerceEntitlementRecord): CommerceEntitlementView {
    const spec = TIER_QUOTA_MATRIX[rec.tier];
    const isByok = rec.billing_mode === 'self_hosted_byok';
    const unknown = rec.ledger_state === 'unknown';

    const daily = unknown ? null : rec.daily_refresh_balance;
    const monthly = unknown ? null : rec.monthly_fast_balance;
    const topup = unknown ? null : rec.topup_balance;
    let availableTotal: number | null = null;
    if (!isByok && !unknown && daily !== null && monthly !== null && topup !== null) {
      availableTotal = daily + monthly + topup;
    }

    return {
      schema: 'assistant.commerce_entitlement.v1',
      owner_ref: rec.owner_ref,
      billing_mode: rec.billing_mode,
      tier: rec.tier,
      ledger_state: rec.ledger_state,
      quotas: isByok
        ? {
            concurrent_runs: null,
            hosted_sites: null,
            cloud_watchers: null,
            max_video_resolution: '1080p',
            max_video_duration_s: 15,
            pro_packs: true,
          }
        : {
            concurrent_runs: spec.concurrent_runs,
            hosted_sites: spec.hosted_sites,
            cloud_watchers: spec.cloud_watchers,
            max_video_resolution: spec.max_video_resolution,
            max_video_duration_s: spec.max_video_duration_s,
            pro_packs: spec.pro_packs,
          },
      credits: {
        available_total: availableTotal,
        daily_refresh_balance: isByok ? null : daily,
        monthly_fast_balance: isByok ? null : monthly,
        topup_balance: isByok ? null : topup,
        settled_spend_usd: unknown ? null : rec.settled_spend_usd,
        off_peak_discount_pct: 50,
      },
      verified_pack_ids: [...rec.verified_pack_ids],
      revision: rec.revision,
      updated_at: rec.updated_at,
    };
  }

  configureEntitlement(
    owner: string,
    patch: {
      billing_mode?: BillingMode;
      tier?: CloudTier;
      ledger_state?: LedgerSyncState;
      topup_add_credits?: number;
      settled_spend_usd?: number | null;
      grant_pack_id?: string;
    },
  ): CommerceEntitlementView {
    const rec = this.ensureRecord(owner);
    if (patch.billing_mode !== undefined) {
      if (!(BILLING_MODES as readonly string[]).includes(patch.billing_mode)) {
        throw new ControlPlaneApiError(400, 'invalid_argument', 'Unsupported billing_mode.');
      }
      rec.billing_mode = patch.billing_mode;
    }
    if (patch.tier !== undefined) {
      if (!(CLOUD_TIERS as readonly string[]).includes(patch.tier)) {
        throw new ControlPlaneApiError(400, 'invalid_argument', 'Unsupported cloud tier.');
      }
      rec.tier = patch.tier;
      const spec = TIER_QUOTA_MATRIX[patch.tier];
      if (rec.ledger_state !== 'unknown') {
        rec.monthly_fast_balance = spec.monthly_fast_credits;
        rec.daily_refresh_balance = spec.daily_refresh_credits;
      }
    }
    if (patch.ledger_state !== undefined) {
      if (patch.ledger_state !== 'ready' && patch.ledger_state !== 'unknown') {
        throw new ControlPlaneApiError(400, 'invalid_argument', 'ledger_state must be ready or unknown.');
      }
      rec.ledger_state = patch.ledger_state;
      if (patch.ledger_state === 'unknown') {
        rec.daily_refresh_balance = null;
        rec.monthly_fast_balance = null;
        rec.topup_balance = null;
        rec.settled_spend_usd = null;
      } else if (rec.daily_refresh_balance === null) {
        const spec = TIER_QUOTA_MATRIX[rec.tier];
        rec.daily_refresh_balance = spec.daily_refresh_credits;
        rec.monthly_fast_balance = spec.monthly_fast_credits;
        rec.topup_balance = 0;
      }
    }
    if (patch.topup_add_credits !== undefined) {
      if (!Number.isInteger(patch.topup_add_credits) || patch.topup_add_credits < 0 || patch.topup_add_credits > 1_000_000) {
        throw new ControlPlaneApiError(400, 'invalid_argument', 'topup_add_credits must be an integer in 0..1000000.');
      }
      if (rec.ledger_state === 'unknown') {
        throw new ControlPlaneApiError(409, 'reconcile_required', 'Credit ledger is unknown; reconcile before applying top-up.');
      }
      rec.topup_balance = (rec.topup_balance ?? 0) + patch.topup_add_credits;
    }
    if (patch.settled_spend_usd !== undefined) {
      if (patch.settled_spend_usd !== null && (typeof patch.settled_spend_usd !== 'number' || patch.settled_spend_usd < 0)) {
        throw new ControlPlaneApiError(400, 'invalid_argument', 'settled_spend_usd must be null or >= 0.');
      }
      rec.settled_spend_usd = patch.settled_spend_usd;
    }
    if (patch.grant_pack_id && !rec.verified_pack_ids.includes(patch.grant_pack_id)) {
      rec.verified_pack_ids.push(patch.grant_pack_id);
    }
    rec.revision += 1;
    rec.updated_at = this.now().toISOString();
    return this.toView(this.store.put('entitlement', rec));
  }

  quote(owner: string, input: QuoteInput, context: { active_hosted_sites?: number } = {}): CommerceQuoteResult {
    const rec = this.ensureRecord(owner);
    const lane: ExecutionLane = input.lane === 'off_peak' ? 'off_peak' : 'fast';
    const fast = baseFastCredits(input);
    const offPeak = Math.ceil(fast * 0.5);
    const effective = lane === 'off_peak' ? offPeak : fast;

    if (rec.billing_mode === 'self_hosted_byok') {
      return {
        schema: 'assistant.commerce_quote.v1',
        billing_mode: 'self_hosted_byok',
        tier: rec.tier,
        operation: input.operation,
        lane,
        fast_credits: 0,
        off_peak_credits: 0,
        effective_credits: 0,
        available_credits: null,
        tier_allowed: true,
        budget_guard_action: fast >= 60 ? 'require_confirm' : 'allow',
        deduction_plan: null,
        // Local-first: a BYOK quote can never produce a 402. The flag is additive metadata.
        ...(localFirstUnlocked() ? { deprecated_local_unlocked: true as const } : {}),
      };
    }

    const spec = TIER_QUOTA_MATRIX[rec.tier];
    let tierAllowed = true;
    let tierBlockReason: string | undefined;

    if ((input.operation === 'video_t2v' || input.operation === 'video_i2v' || input.operation === 'drama_crew_batch')) {
      if (input.resolution === '1080p' && spec.max_video_resolution !== '1080p') {
        tierAllowed = false;
        tierBlockReason = `Tier ${rec.tier} caps video resolution at ${spec.max_video_resolution}; upgrade to pro/studio or switch to self_hosted_byok.`;
      } else if ((input.duration_s ?? 5) > spec.max_video_duration_s) {
        tierAllowed = false;
        tierBlockReason = `Tier ${rec.tier} caps video duration at ${spec.max_video_duration_s}s; upgrade tier or switch to self_hosted_byok.`;
      }
    }
    if (input.operation === 'hosted_webapp' && (context.active_hosted_sites ?? 0) >= spec.hosted_sites) {
      tierAllowed = false;
      tierBlockReason = `Tier ${rec.tier} allows at most ${spec.hosted_sites} active hosted webapps.`;
    }

    if (rec.ledger_state === 'unknown' || rec.daily_refresh_balance === null || rec.monthly_fast_balance === null || rec.topup_balance === null) {
      return {
        schema: 'assistant.commerce_quote.v1',
        billing_mode: 'managed_cloud',
        tier: rec.tier,
        operation: input.operation,
        lane,
        fast_credits: fast,
        off_peak_credits: offPeak,
        effective_credits: effective,
        available_credits: null,
        tier_allowed: tierAllowed,
        ...(tierBlockReason ? { tier_block_reason: tierBlockReason } : {}),
        budget_guard_action: tierAllowed ? 'reconcile_required' : 'upgrade_or_byok',
        deduction_plan: null,
      };
    }

    const available = rec.daily_refresh_balance + rec.monthly_fast_balance + rec.topup_balance;
    if (!tierAllowed || available < effective) {
      return {
        schema: 'assistant.commerce_quote.v1',
        billing_mode: 'managed_cloud',
        tier: rec.tier,
        operation: input.operation,
        lane,
        fast_credits: fast,
        off_peak_credits: offPeak,
        effective_credits: effective,
        available_credits: available,
        tier_allowed: tierAllowed,
        ...(tierBlockReason
          ? { tier_block_reason: tierBlockReason }
          : { tier_block_reason: `Insufficient credits (${available} < ${effective}); add top-up, use off_peak lane, or switch to self_hosted_byok.` }),
        budget_guard_action: 'upgrade_or_byok',
        deduction_plan: null,
      };
    }

    let rem = effective;
    const fromDaily = Math.min(rec.daily_refresh_balance, rem);
    rem -= fromDaily;
    const fromMonthly = Math.min(rec.monthly_fast_balance, rem);
    rem -= fromMonthly;
    const fromTopup = Math.min(rec.topup_balance, rem);

    return {
      schema: 'assistant.commerce_quote.v1',
      billing_mode: 'managed_cloud',
      tier: rec.tier,
      operation: input.operation,
      lane,
      fast_credits: fast,
      off_peak_credits: offPeak,
      effective_credits: effective,
      available_credits: available,
      tier_allowed: true,
      budget_guard_action: effective >= 50 ? 'require_confirm' : 'allow',
      deduction_plan: {
        from_daily_refresh: fromDaily,
        from_monthly_fast: fromMonthly,
        from_topup: fromTopup,
      },
    };
  }

  /**
   * Deducts credits deterministically using priority: daily_refresh -> monthly_fast -> topup.
   */
  charge(owner: string, input: QuoteInput & { confirmed?: boolean }): { quote: CommerceQuoteResult; entitlement: CommerceEntitlementView } {
    const q = this.quote(owner, input);
    if (!q.tier_allowed || q.budget_guard_action === 'upgrade_or_byok') {
      throw new ControlPlaneApiError(402, 'quota_exceeded', q.tier_block_reason ?? 'Tier or credit limit exceeded.', false, 'upgrade_tier_or_use_byok');
    }
    if (q.budget_guard_action === 'reconcile_required') {
      throw new ControlPlaneApiError(409, 'reconcile_required', 'Credit ledger balance is unknown; reconcile with Aigora before spending.', false, 'reconcile_commerce_ledger');
    }
    if (q.budget_guard_action === 'require_confirm' && !input.confirmed) {
      throw new ControlPlaneApiError(409, 'confirmation_required', `Operation requires explicit confirmation for ${q.effective_credits} credits (or high-cost BYOK run).`, false, 'pass_confirmed_true');
    }
    const rec = this.ensureRecord(owner);
    const expectedRev = rec.revision;
    if (rec.billing_mode === 'managed_cloud' && q.deduction_plan) {
      if (
        typeof rec.daily_refresh_balance !== 'number' ||
        typeof rec.monthly_fast_balance !== 'number' ||
        typeof rec.topup_balance !== 'number'
      ) {
        throw new ControlPlaneApiError(409, 'reconcile_required', 'Credit ledger balance is unknown; reconcile before spending.');
      }
      rec.daily_refresh_balance -= q.deduction_plan.from_daily_refresh;
      rec.monthly_fast_balance -= q.deduction_plan.from_monthly_fast;
      rec.topup_balance -= q.deduction_plan.from_topup;
      rec.revision += 1;
      rec.updated_at = this.now().toISOString();
      this.store.putIfRevision('entitlement', rec, expectedRev);
    }
    return { quote: q, entitlement: this.toView(rec) };
  }

  refund(
    owner: string,
    plan: { from_daily_refresh: number; from_monthly_fast: number; from_topup: number } | null | undefined,
  ): CommerceEntitlementView {
    const rec = this.ensureRecord(owner);
    if (!plan || rec.billing_mode !== 'managed_cloud' || rec.ledger_state === 'unknown') {
      return this.toView(rec);
    }
    const expectedRev = rec.revision;
    if (typeof rec.daily_refresh_balance === 'number') rec.daily_refresh_balance += plan.from_daily_refresh;
    if (typeof rec.monthly_fast_balance === 'number') rec.monthly_fast_balance += plan.from_monthly_fast;
    if (typeof rec.topup_balance === 'number') rec.topup_balance += plan.from_topup;
    rec.revision += 1;
    rec.updated_at = this.now().toISOString();
    return this.toView(this.store.putIfRevision('entitlement', rec, expectedRev));
  }

  /**
   * Verifies declarative pack license seal (zero executable code, SHA-256 digest match, pro_verified entitlement check).
   */
  verifyPackLicense(
    owner: string,
    manifest: Record<string, unknown>,
  ): { verified: boolean; pack_id: string; license_tier: 'community' | 'pro_verified'; manifest_digest: string } {
    const FORBIDDEN_KEY_RE = /(?:^|[_-])(?:script|code|eval|exec|command|argv|shell)(?:$|[_-])/i;
    const walk = (v: unknown): void => {
      if (Array.isArray(v)) {
        v.forEach(walk);
        return;
      }
      if (!v || typeof v !== 'object') return;
      for (const [k, child] of Object.entries(v as Record<string, unknown>)) {
        if (FORBIDDEN_KEY_RE.test(k)) {
          throw new ControlPlaneApiError(400, 'invalid_argument', `Executable field "${k}" is forbidden in pack manifests.`);
        }
        walk(child);
      }
    };
    walk(manifest);

    const { manifest_digest, ...body } = manifest;
    const expected = sha256Canonical(body);
    if (typeof manifest_digest !== 'string' || manifest_digest !== expected) {
      throw new ControlPlaneApiError(400, 'invalid_argument', `Pack manifest_digest mismatch (expected ${expected}).`);
    }
    const packId = typeof manifest.pack_id === 'string' && manifest.pack_id.trim() ? manifest.pack_id.trim() : '';
    if (!packId) throw new ControlPlaneApiError(400, 'invalid_argument', 'pack_id is required.');
    const licenseTier = manifest.license_tier === 'pro_verified' ? 'pro_verified' : 'community';

    if (licenseTier === 'pro_verified') {
      const ent = this.getEntitlement(owner);
      const allowed = ent.quotas.pro_packs || ent.verified_pack_ids.includes(packId);
      if (!allowed) {
        throw new ControlPlaneApiError(403, 'permission_denied', `Pack "${packId}" requires pro/studio tier, BYOK mode, or explicit pack grant.`);
      }
    }
    return { verified: true, pack_id: packId, license_tier: licenseTier, manifest_digest: expected };
  }

  /** Verifies the entitlement gate used immediately before a crew/media render. */
  verifyCommercePacks(owner: string, input: CommercePackVerificationInput): CommercePackVerificationResult {
    const validOperations: QuoteOperationKind[] = [
      'image_single',
      'image_compare_3',
      'video_t2v',
      'video_i2v',
      'audio_tts',
      'audio_sfx',
      'drama_crew_batch',
      'hosted_webapp',
    ];
    if (!validOperations.includes(input.operation)) {
      throw new ControlPlaneApiError(400, 'invalid_argument', 'Unsupported commerce operation.');
    }
    if (input.lane !== undefined && input.lane !== 'fast' && input.lane !== 'off_peak') {
      throw new ControlPlaneApiError(400, 'invalid_argument', 'lane must be fast or off_peak.');
    }
    if (input.effective_credits !== undefined && (!Number.isInteger(input.effective_credits) || input.effective_credits < 0)) {
      throw new ControlPlaneApiError(400, 'invalid_argument', 'effective_credits must be a non-negative integer.');
    }

    const entitlement = this.getEntitlement(owner);
    const packIds = [...entitlement.verified_pack_ids];
    if (input.operation !== 'drama_crew_batch') return { verified: true, pack_ids: packIds };
    if (entitlement.ledger_state === 'unknown') {
      return { verified: false, pack_ids: [], reason: 'Credit ledger is unknown; reconcile before verifying crew packs.' };
    }
    if (!entitlement.quotas.pro_packs) {
      return { verified: false, pack_ids: [], reason: 'Current entitlement does not include verified crew packs.' };
    }
    return { verified: true, pack_ids: packIds };
  }
}
