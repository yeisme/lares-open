import { describe, expect, test } from 'bun:test'
import {
  ASSET_DOMAINS,
  ASSET_HEALTH_STATES,
  ASSET_HUB_API,
  ASSET_HUB_CAPABILITY_FLAGS,
  ASSET_RECORD_SCHEMA,
  ASSET_SUBSCRIPTION_SCHEMA,
  ASSET_SUMMARY_SCHEMA,
  CLEANUP_PROPOSAL_SCHEMA,
  CLEANUP_PROPOSAL_STATUSES,
  DEFAULT_SENSITIVE_PATH_DENYLIST,
  DEFAULT_SUBSCRIPTION_REMIND_DAYS,
  DESKTOP_ONBOARDING_SCHEMA,
  STEWARD_BRIEF_SCHEMA,
  assetCollectorListSchema,
  assetRecordListSchema,
  assetSyncResultListSchema,
  cleanupProposalListSchema,
  isAssetDomain,
  isAssetHealthState,
  isCleanupProposalStatus,
  isSensitivePathDenied,
  isValidIsoDate,
  isValidIsoDateTime,
  parseAssetCollectorView,
  parseAssetRecord,
  parseAssetSummary,
  parseAssetSyncResult,
  parseCleanupProposal,
  parseDesktopOnboardingState,
  parseProposalDecisionInput,
  parseStewardBrief,
  parseSubscriptionCreateInput,
  parseSubscriptionItem,
  stewardBriefListSchema,
  subscriptionListSchema,
  verifyProposalDecision,
} from '../src/assets-hub'

const NOW = '2026-11-27T08:00:00Z'
const LATER = '2026-11-28T08:00:00Z'

const sampleRecord = () => ({
  schema: ASSET_RECORD_SCHEMA,
  asset_ref: 'asset_1',
  owner_ref: 'owner_1',
  domain: 'file_workspace' as const,
  collector_id: 'collector_workspace',
  external_key: 'ws:opaque_abc123',
  display_name: 'lares-repo',
  health_state: 'healthy' as const,
  opaque_ref: 'lb_grant_9f8e7d6c',
  size_bytes: 1048576,
  tags: ['git', 'typescript'],
  observed_at: NOW,
  updated_at: NOW,
})

const sampleProposal = () => ({
  schema: CLEANUP_PROPOSAL_SCHEMA,
  proposal_ref: 'prop_1',
  owner_ref: 'owner_1',
  brief_ref: 'brief_1',
  checkpoint_id: 'cp_hardstop_1',
  status: 'pending_approval' as const,
  action_kind: 'delete_cache' as const,
  title: '清理冗余构建缓存',
  summary: '释放 2.4GB 已过期临时产物',
  proposal_digest: 'sha256:abcdef1234567890',
  risk_score: 35,
  affected_assets: [
    {
      asset_ref: 'asset_1',
      domain: 'file_workspace' as const,
      display_name: 'temp-build-cache',
      opaque_ref: 'lb_grant_9f8e7d6c',
    },
  ],
  estimated_reclaim_bytes: 2_576_980_377,
  irreversible_note: '删除后无法从回收站自动恢复，需重新构建缓存。',
  expires_at: LATER,
  created_at: NOW,
  updated_at: NOW,
})

describe('assets-hub contract', () => {
  test('constants, capability flags, denylist, and API routes are frozen', () => {
    expect(ASSET_DOMAINS).toEqual([
      'file_workspace',
      'artifact_knowledge',
      'compute_node',
      'model_quota',
      'subscription_custom',
    ])
    expect(ASSET_HEALTH_STATES).toEqual(['healthy', 'warning', 'critical', 'unknown'])
    expect(CLEANUP_PROPOSAL_STATUSES).toEqual([
      'pending_approval',
      'approved',
      'rejected',
      'expired',
      'executed',
      'unknown',
    ])
    expect(ASSET_HUB_CAPABILITY_FLAGS).toEqual(['asset_hub_v1', 'steward_patrol_v1'])
    expect(DEFAULT_SENSITIVE_PATH_DENYLIST).toEqual(['.ssh/', '.env*', '*.pem', '*.key'])
    expect(DEFAULT_SUBSCRIPTION_REMIND_DAYS).toBe(7)

    expect(ASSET_HUB_API.assets.summary).toBe('GET /v1/assets/summary')
    expect(ASSET_HUB_API.assets.records).toBe('GET /v1/assets/records')
    expect(ASSET_HUB_API.assets.collectors).toBe('GET /v1/assets/collectors')
    expect(ASSET_HUB_API.assets.sync).toBe('POST /v1/assets/sync')
    expect(ASSET_HUB_API.subscriptions.list).toBe('GET /v1/assets/subscriptions')
    expect(ASSET_HUB_API.steward.briefs).toBe('GET /v1/steward/briefs')
    expect(ASSET_HUB_API.steward.proposals).toBe('GET /v1/steward/proposals')
    expect(ASSET_HUB_API.steward.decideProposal).toBe('POST /v1/steward/proposals/:ref/decision')

    expect(isAssetDomain('compute_node')).toBe(true)
    expect(isAssetDomain('bank_account')).toBe(false)
    expect(isAssetHealthState('critical')).toBe(true)
    expect(isAssetHealthState('ok')).toBe(false)
    expect(isCleanupProposalStatus('pending_approval')).toBe(true)
    expect(isCleanupProposalStatus('auto_deleted')).toBe(false)
  })

  test('sensitive path denylist blocks .ssh/, .env*, *.pem, *.key and credential paths', () => {
    expect(isSensitivePathDenied('.ssh/id_rsa')).toBe(true)
    expect(isSensitivePathDenied('home/user/.ssh/authorized_keys')).toBe(true)
    expect(isSensitivePathDenied('.env')).toBe(true)
    expect(isSensitivePathDenied('apps/web/.env.local')).toBe(true)
    expect(isSensitivePathDenied('certs/server.pem')).toBe(true)
    expect(isSensitivePathDenied('keys/id_rsa.key')).toBe(true)
    expect(isSensitivePathDenied('keys/SERVER.KEY')).toBe(true)
    expect(isSensitivePathDenied('.aws/credentials')).toBe(true)
    expect(isSensitivePathDenied('src/index.ts')).toBe(false)
    expect(isSensitivePathDenied('docs/environment-guide.md')).toBe(false)
  })

  test('AssetRecord, AssetSummary, AssetCollectorView, and AssetSyncResult validate properly', () => {
    const rec = parseAssetRecord(sampleRecord())
    expect(rec.ok).toBe(true)

    // Rejects host absolute path in opaque_ref
    const badOpaque = parseAssetRecord({ ...sampleRecord(), opaque_ref: '/Users/yeisme/secret' })
    expect(badOpaque.ok).toBe(false)
    if (!badOpaque.ok) {
      expect(badOpaque.code).toBe('invalid_argument')
      expect(badOpaque.issues[0]?.fieldPath).toBe('opaque_ref')
    }

    // Rejects negative size_bytes
    const badSize = parseAssetRecord({ ...sampleRecord(), size_bytes: -1 })
    expect(badSize.ok).toBe(false)

    const summary = parseAssetSummary({
      schema: ASSET_SUMMARY_SCHEMA,
      observed_at: NOW,
      total_assets: 12,
      by_health: { healthy: 9, warning: 2, critical: 1, unknown: 0 },
      domains: [
        { domain: 'file_workspace', total: 4, healthy: 4, warning: 0, critical: 0, unknown: 0, last_observed_at: NOW },
        { domain: 'compute_node', total: 3, healthy: 2, warning: 0, critical: 1, unknown: 0, last_observed_at: NOW },
      ],
      redacted_skipped_total: 3,
      pending_proposals_count: 1,
    })
    expect(summary.ok).toBe(true)

    const collector = parseAssetCollectorView({
      collector_id: 'collector_workspace',
      display_name: '工作区只读采集器',
      domain: 'file_workspace',
      mode: 'readonly',
      enabled: true,
      status: 'ok',
      last_sync_at: NOW,
      asset_count: 4,
      redacted_skipped_count: 2,
    })
    expect(collector.ok).toBe(true)

    // Collectors must strictly be readonly
    const writableCollector = parseAssetCollectorView({
      collector_id: 'collector_workspace',
      display_name: 'Bad Collector',
      domain: 'file_workspace',
      mode: 'readwrite',
      enabled: true,
      status: 'ok',
      asset_count: 0,
      redacted_skipped_count: 0,
    })
    expect(writableCollector.ok).toBe(false)

    const sync = parseAssetSyncResult({
      collector_id: 'collector_workspace',
      domain: 'file_workspace',
      synced_at: NOW,
      upserted_count: 2,
      unchanged_count: 5,
      removed_count: 0,
      redacted_skipped_count: 4,
    })
    expect(sync.ok).toBe(true)
    if (sync.ok) {
      expect(sync.value.redacted_skipped_count).toBe(4)
    }
  })

  test('SubscriptionCreateInput and SubscriptionItem enforce cost, currency, ISO dates, and default remind_days_before=7', () => {
    const valid = parseSubscriptionCreateInput({
      name: 'lares.dev 域名',
      category: 'domain',
      provider: 'Cloudflare',
      cost_amount: 12.5,
      currency: 'USD',
      billing_cycle: 'yearly',
      expires_at: '2027-01-15',
    })
    expect(valid.ok).toBe(true)
    if (valid.ok) {
      expect(valid.value.remind_days_before).toBe(7)
      expect(valid.value.auto_renew).toBe(false)
    }

    // Zero cost (free tier API key with expiry) is allowed (non-negative)
    const freeTier = parseSubscriptionCreateInput({
      name: 'Free API Key',
      cost_amount: 0,
      currency: 'CNY',
      billing_cycle: 'one_time',
      expires_at: '2027-03-01T00:00:00Z',
    })
    expect(freeTier.ok).toBe(true)

    // Negative cost is rejected
    const negCost = parseSubscriptionCreateInput({
      name: 'Bad Cost',
      cost_amount: -5,
      currency: 'USD',
      billing_cycle: 'monthly',
      expires_at: '2027-01-15',
    })
    expect(negCost.ok).toBe(false)
    if (!negCost.ok) {
      expect(negCost.code).toBe('invalid_argument')
      expect(negCost.issues.some((i) => i.fieldPath === 'cost_amount')).toBe(true)
    }

    // Invalid currency (lowercase or wrong length) is rejected
    for (const badCurrency of ['usd', 'US', 'USDD', '123', '']) {
      const res = parseSubscriptionCreateInput({
        name: 'Bad Currency',
        cost_amount: 10,
        currency: badCurrency,
        billing_cycle: 'monthly',
        expires_at: '2027-01-15',
      })
      expect(res.ok).toBe(false)
    }

    // Invalid ISO dates (malformed, impossible calendar date, missing timezone on datetime) are rejected
    expect(isValidIsoDate('2026-02-30')).toBe(false)
    expect(isValidIsoDateTime('2026-11-27T08:00:00')).toBe(false)
    for (const badDate of ['not-a-date', '2026-02-30', '2026-13-01', '2026/05/01', '2026-11-27T08:00:00']) {
      const res = parseSubscriptionCreateInput({
        name: 'Bad Date',
        cost_amount: 10,
        currency: 'USD',
        billing_cycle: 'monthly',
        expires_at: badDate,
      })
      expect(res.ok).toBe(false)
      if (!res.ok) {
        expect(res.issues.some((i) => i.fieldPath === 'expires_at')).toBe(true)
      }
    }

    const item = parseSubscriptionItem({
      schema: ASSET_SUBSCRIPTION_SCHEMA,
      subscription_ref: 'sub_1',
      owner_ref: 'owner_1',
      name: 'OpenAI Plus',
      category: 'ai_subscription',
      cost_amount: 20,
      currency: 'USD',
      billing_cycle: 'monthly',
      expires_at: '2026-12-01T00:00:00Z',
      status: 'expiring_soon',
      created_at: NOW,
      updated_at: NOW,
    })
    expect(item.ok).toBe(true)
  })

  test('StewardBrief, CleanupProposal, and ProposalDecisionInput enforce digest and hard-stop invariants', () => {
    const brief = parseStewardBrief({
      schema: STEWARD_BRIEF_SCHEMA,
      brief_ref: 'brief_1',
      owner_ref: 'owner_1',
      routine_ref: 'routine_steward_daily',
      cadence: 'daily',
      observed_at: NOW,
      headline: '发现 1 台节点磁盘高于 85%，1 项订阅即将到期',
      domain_summaries: [
        { domain: 'compute_node', total: 2, healthy: 1, warning: 0, critical: 1, unknown: 0, last_observed_at: NOW },
      ],
      anomalies: [
        {
          anomaly_id: 'anom_1',
          kind: 'disk_high',
          severity: 'critical',
          domain: 'compute_node',
          title: 'mac-studio 磁盘使用率 89%',
          detail: '超过 85% 巡检阈值',
          asset_refs: ['asset_node_1'],
          cooldown_key: 'disk_high:asset_node_1',
          suggested_proposal_ref: 'prop_1',
        },
      ],
      asset_refs: ['asset_node_1'],
      proposal_refs: ['prop_1'],
      created_at: NOW,
    })
    expect(brief.ok).toBe(true)

    const proposal = parseCleanupProposal(sampleProposal())
    expect(proposal.ok).toBe(true)

    // Missing irreversible_note or empty affected_assets is rejected
    expect(parseCleanupProposal({ ...sampleProposal(), irreversible_note: '' }).ok).toBe(false)
    expect(parseCleanupProposal({ ...sampleProposal(), affected_assets: [] }).ok).toBe(false)
    expect(parseCleanupProposal({ ...sampleProposal(), risk_score: 101 }).ok).toBe(false)

    // ProposalDecisionInput requires non-empty proposal_digest
    const missingDigest = parseProposalDecisionInput({ decision: 'approve' })
    expect(missingDigest.ok).toBe(false)
    if (!missingDigest.ok) {
      expect(missingDigest.issues.some((i) => i.fieldPath === 'proposal_digest')).toBe(true)
    }

    const validDecision = parseProposalDecisionInput({
      decision: 'approve',
      proposal_digest: 'sha256:abcdef1234567890',
      note: '确认清理',
    })
    expect(validDecision.ok).toBe(true)

    if (proposal.ok && validDecision.ok) {
      // Matching digest succeeds
      expect(verifyProposalDecision(proposal.value, validDecision.value, NOW)).toEqual({ ok: true })
      // Mismatched digest fails closed
      expect(
        verifyProposalDecision(proposal.value, { decision: 'approve', proposal_digest: 'sha256:wrong' }, NOW),
      ).toEqual({ ok: false, code: 'approval_digest_mismatch' })
      // Expired proposal fails closed
      expect(verifyProposalDecision(proposal.value, validDecision.value, '2026-11-29T00:00:00Z')).toEqual({
        ok: false,
        code: 'approval_expired',
      })
      // Unknown proposal requires reconcile (no blind retry)
      expect(
        verifyProposalDecision({ ...proposal.value, status: 'unknown' }, validDecision.value, NOW),
      ).toEqual({ ok: false, code: 'reconcile_required' })
      // Already rejected/executed proposal is terminal
      expect(
        verifyProposalDecision({ ...proposal.value, status: 'rejected' }, validDecision.value, NOW),
      ).toEqual({ ok: false, code: 'resource_terminal' })
    }
  })

  test('DesktopOnboardingState validates runtime probes, opaque grants, and rejects raw host paths', () => {
    const valid = parseDesktopOnboardingState({
      schema: DESKTOP_ONBOARDING_SCHEMA,
      host_environment: 'desktop_mygo',
      device_locked: false,
      completed: true,
      skipped: false,
      runtime_probes: [
        {
          provider_id: 'ollama',
          display_name: 'Local Ollama',
          kind: 'local_ollama',
          status: 'available',
          models: ['qwen2.5-coder:14b'],
          probed_at: NOW,
        },
      ],
      workspace_grants: [
        {
          grant_token: 'lb_opaque_workspace_01',
          display_label: 'lares',
          access_mode: 'readonly',
          granted_at: NOW,
        },
      ],
      starter_team_initialized: true,
      starter_team_ref: 'team_founding_3',
      steward_routine_ref: 'routine_steward_daily',
      initial_brief_ref: 'brief_onboarding_1',
      updated_at: NOW,
    })
    expect(valid.ok).toBe(true)

    // Raw host path in grant_token must be rejected
    const leakedUnixPath = parseDesktopOnboardingState({
      schema: DESKTOP_ONBOARDING_SCHEMA,
      host_environment: 'desktop_mygo',
      device_locked: false,
      completed: false,
      skipped: false,
      runtime_probes: [],
      workspace_grants: [
        {
          grant_token: '/Users/yeisme/workspace/lares',
          display_label: 'lares',
          access_mode: 'readonly',
          granted_at: NOW,
        },
      ],
      starter_team_initialized: false,
      updated_at: NOW,
    })
    expect(leakedUnixPath.ok).toBe(false)

    const leakedWinPath = parseDesktopOnboardingState({
      schema: DESKTOP_ONBOARDING_SCHEMA,
      host_environment: 'desktop_mygo',
      device_locked: false,
      completed: false,
      skipped: false,
      runtime_probes: [],
      workspace_grants: [
        {
          grant_token: 'C:\\Users\\yeisme\\workspace',
          display_label: 'workspace',
          access_mode: 'readonly',
          granted_at: NOW,
        },
      ],
      starter_team_initialized: false,
      updated_at: NOW,
    })
    expect(leakedWinPath.ok).toBe(false)
  })

  test('all list endpoints use uniform { items, total } envelope and reject bare arrays', () => {
    const rec = sampleRecord()
    expect(assetRecordListSchema.safeParse({ items: [rec], total: 1 }).success).toBe(true)
    expect(assetRecordListSchema.safeParse([rec]).success).toBe(false)
    expect(assetRecordListSchema.safeParse({ items: [rec], total: -1 }).success).toBe(false)

    expect(assetCollectorListSchema.safeParse({ items: [], total: 0 }).success).toBe(true)
    expect(assetSyncResultListSchema.safeParse({ items: [], total: 0 }).success).toBe(true)
    expect(subscriptionListSchema.safeParse({ items: [], total: 0 }).success).toBe(true)
    expect(stewardBriefListSchema.safeParse({ items: [], total: 0 }).success).toBe(true)
    expect(cleanupProposalListSchema.safeParse({ items: [sampleProposal()], total: 1 }).success).toBe(true)
    expect(cleanupProposalListSchema.safeParse([sampleProposal()]).success).toBe(false)
  })
})
