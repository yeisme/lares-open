import { resolveExtensionFlagsFromEnv } from '../extensions/capability-gate.js';
import { randomUUID } from 'node:crypto';
import { which } from 'bun';
import type { ControlPlane } from '../core.js';
import { ControlPlaneApiError } from '../errors.js';
import { commerceHub, sha256Canonical, TIER_QUOTA_MATRIX } from '../commerce/index.js';
import type { CommerceEntitlementRecord } from '../commerce/service.js';
import type { LaresV4Record } from '../commerce/store.js';
import type { MediaJobRecord } from '../media/index.js';
import { scenarioServiceFor } from '../scenarios/index.js';
import { socialHub } from '../social/routes.js';
import { AGENT_PANE_KINDS, AgentPaneStore, type AgentPaneRecord } from './agent-panes.js';
import { listWorkspace, readWorkspaceFile } from './workspace.js';

export const PANE_KINDS = [
  'bot_profile_compact',
  'storyboard_cast',
  'script_outline_diff',
  'live_webapp_sandbox',
  ...AGENT_PANE_KINDS,
] as const;
export type AdaptivePaneKind = (typeof PANE_KINDS)[number];

export const STRICT_WEBAPP_CSP =
  "default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:; script-src 'unsafe-inline'; connect-src 'none'; base-uri 'none'; form-action 'none'";

export interface HostedWebAppRecord extends LaresV4Record {
  schema: 'assistant.hosted_webapp.v1';
  site_ref: string;
  thread_key: string;
  title: string;
  state: 'active' | 'archived';
  iframe_sandbox: 'allow-scripts';
  allow_same_origin: false;
  csp: string;
  compiled_html: string;
  data_feed: Record<string, unknown>;
  stripped_elements: string[];
  redacted_secrets: boolean;
  bundle_digest: string;
  created_at: string;
  updated_at: string;
}

export interface AmbientHudTelemetry {
  grounding: {
    active_memory_count: number;
    temporal_fact_count: number;
    contested_fact_count: number;
    pinax_linked: boolean;
  };
  budget_and_credits: {
    billing_mode: 'self_hosted_byok' | 'managed_cloud';
    tier: 'free' | 'plus' | 'pro' | 'studio';
    available_credits: number | null;
    space_remaining_units: number | null;
    settled_spend_usd: number | null;
  };
  agent_team_pulse: {
    active_runs: number;
    max_depth_active: number;
    waiting_approvals: number;
    unknown_reconcile_runs: number;
    auto_turn_cap: 4;
  };
  ecosystem_readiness: Record<EcosystemReadinessKey, 'ready' | 'configured_gateway' | 'optional_cli_missing'>;
}

/**
 * Readiness channel keys —— 镜像 `@pa/contracts` `ECOSYSTEM_READINESS_KEYS`
 * （packages/contracts/src/ecosystem.ts，单一真源；一致性由 server/tests/ecosystem-delegators.test.ts 断言）。
 * `aigora_video` 对应 `gateway` 委托器（视频通道），`anatomia` 暂无 HUD 通道。
 */
const ECOSYSTEM_READINESS_KEYS = ['eikona', 'aigora_video', 'scaena', 'sonora', 'auctra', 'pinax', 'drivebridge'] as const;
type EcosystemReadinessKey = (typeof ECOSYSTEM_READINESS_KEYS)[number];

const SECRET_RE = /(?:sk-[A-Za-z0-9_-]{16,}|Bearer\s+[A-Za-z0-9._-]{16,}|AKIA[0-9A-Z]{12,})/g;
const EXTERNAL_SCRIPT_RE = /<script\b[^>]*\bsrc\s*=\s*["'][^"']*["'][^>]*>[\s\S]*?<\/script>|<script\b[^>]*\bsrc\s*=\s*["'][^"']*["'][^>]*\/?>/gi;
const EXTERNAL_LINK_RE = /<link\b[^>]*\bhref\s*=\s*["']https?:\/\/[^"']*["'][^>]*\/?>/gi;
const EMBED_FRAME_RE = /<(?:iframe|object|embed)\b[\s\S]*?(?:<\/(?:iframe|object|embed)>|\/?>)/gi;
const EXTERNAL_FORM_RE = /(<form\b[^>]*)\baction\s*=\s*["']https?:\/\/[^"']*["']/gi;

function rid(prefix: string): string {
  return `${prefix}_${randomUUID().replaceAll('-', '').slice(0, 16)}`;
}

function scrubObjectSecrets(value: unknown): { cleaned: unknown; redacted: boolean } {
  if (typeof value === 'string') {
    if (SECRET_RE.test(value)) {
      SECRET_RE.lastIndex = 0;
      return { cleaned: value.replace(SECRET_RE, '[REDACTED_SECRET]'), redacted: true };
    }
    return { cleaned: value, redacted: false };
  }
  if (Array.isArray(value)) {
    let anyRedacted = false;
    const out = value.map((item) => {
      const res = scrubObjectSecrets(item);
      if (res.redacted) anyRedacted = true;
      return res.cleaned;
    });
    return { cleaned: out, redacted: anyRedacted };
  }
  if (value && typeof value === 'object') {
    let anyRedacted = false;
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      const res = scrubObjectSecrets(v);
      if (res.redacted) anyRedacted = true;
      out[k] = res.cleaned;
    }
    return { cleaned: out, redacted: anyRedacted };
  }
  return { cleaned: value, redacted: false };
}

/**
 * Compiles and sanitizes a dynamic WebApp HTML bundle for `<iframe sandbox="allow-scripts">`
 * (NEVER `allow-same-origin`). Strips all external scripts, stylesheets, nested frames, external
 * form actions, and plaintext credentials, then injects a read-only `lares:data-feed` receiver.
 */
export function compileSafeWebAppBundle(
  rawHtml: string,
  rawDataFeed: Record<string, unknown> = {},
): {
  compiled_html: string;
  data_feed: Record<string, unknown>;
  stripped_elements: string[];
  redacted_secrets: boolean;
  bundle_digest: string;
} {
  if (!rawHtml.trim() || Buffer.byteLength(rawHtml) > 256 * 1024) {
    throw new ControlPlaneApiError(400, 'invalid_argument', 'WebApp HTML body is required and must not exceed 256 KiB.');
  }

  const stripped: string[] = [];
  let body = rawHtml;
  let redactedSecrets = false;

  if (EXTERNAL_SCRIPT_RE.test(body)) {
    EXTERNAL_SCRIPT_RE.lastIndex = 0;
    body = body.replace(EXTERNAL_SCRIPT_RE, '');
    stripped.push('external_script');
  }
  if (EXTERNAL_LINK_RE.test(body)) {
    EXTERNAL_LINK_RE.lastIndex = 0;
    body = body.replace(EXTERNAL_LINK_RE, '');
    stripped.push('external_stylesheet');
  }
  if (EMBED_FRAME_RE.test(body)) {
    EMBED_FRAME_RE.lastIndex = 0;
    body = body.replace(EMBED_FRAME_RE, '');
    stripped.push('nested_frame_or_object');
  }
  if (EXTERNAL_FORM_RE.test(body)) {
    EXTERNAL_FORM_RE.lastIndex = 0;
    body = body.replace(EXTERNAL_FORM_RE, '$1');
    stripped.push('external_form_action');
  }
  if (SECRET_RE.test(body)) {
    SECRET_RE.lastIndex = 0;
    body = body.replace(SECRET_RE, '[REDACTED_SECRET]');
    redactedSecrets = true;
  }

  const scrubbedFeed = scrubObjectSecrets(rawDataFeed);
  if (scrubbedFeed.redacted) redactedSecrets = true;
  const safeFeed = (scrubbedFeed.cleaned as Record<string, unknown>) ?? {};
  const escapedFeedJson = JSON.stringify(safeFeed)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');

  const bridgeBootstrap = [
    '<script>',
    `window.__LARES_DATA_FEED__ = Object.freeze(${escapedFeedJson});`,
    "window.addEventListener('message', function(ev) {",
    '  if (ev.source !== window.parent) return;',
    "  if (ev && ev.data && ev.data.channel === 'lares:data-feed' && typeof ev.data.payload === 'object') {",
    '    window.__LARES_DATA_FEED__ = Object.freeze(ev.data.payload);',
    "    window.dispatchEvent(new CustomEvent('lares:feed-updated', { detail: window.__LARES_DATA_FEED__ }));",
    '  }',
    '});',
    '</script>',
  ].join('');

  const compiledHtml = [
    '<!doctype html><html lang="zh-CN"><head>',
    `<meta http-equiv="Content-Security-Policy" content="${STRICT_WEBAPP_CSP}">`,
    '<meta name="referrer" content="no-referrer">',
    '<meta charset="utf-8">',
    '<style>:root{color-scheme:light dark}html,body{margin:0;padding:0;background:transparent;color:CanvasText;font:13px/1.6 system-ui,sans-serif}body{padding:12px}</style>',
    bridgeBootstrap,
    '</head><body>',
    body,
    '</body></html>',
  ].join('');

  const bundleDigest = sha256Canonical({ compiled_html: compiledHtml, data_feed: safeFeed });
  return {
    compiled_html: compiledHtml,
    data_feed: safeFeed,
    stripped_elements: stripped,
    redacted_secrets: redactedSecrets,
    bundle_digest: bundleDigest,
  };
}

export class AdaptivePaneService {
  hasCli: (bin: string) => boolean = (bin) => Boolean(which(bin));
  now: () => string = () => new Date().toISOString();

  constructor(private readonly control: ControlPlane) {}

  private hub() {
    return commerceHub(this.control);
  }

  private emitPaneEvent(owner: string, threadKey: string, recommended: AdaptivePaneKind): void {
    const locked = this.control.store.deviceLocked.get(owner) ?? false;
    this.control.store.emit(
      'pane.deck.updated',
      threadKey,
      { owner_ref: owner },
      locked
        ? { thread_key: threadKey, recommended_pane: recommended, redacted_preview: '已保护（锁屏）' }
        : { thread_key: threadKey, recommended_pane: recommended },
      1,
      'product',
    );
  }

  publishWebApp(
    owner: string,
    idempotencyKey: string | undefined,
    raw: Record<string, unknown>,
  ): { replayed: boolean; site: Record<string, unknown> } {
    if (this.control.store.deviceLocked.get(owner)) {
      throw new ControlPlaneApiError(423, 'device_locked', 'Device is locked; unlock before publishing a dynamic webapp.');
    }
    if (!idempotencyKey) {
      throw new ControlPlaneApiError(400, 'idempotency_key_required', 'Publishing a dynamic webapp requires an Idempotency-Key.');
    }
    if (raw.allow_same_origin === true || (typeof raw.iframe_sandbox === 'string' && raw.iframe_sandbox.includes('allow-same-origin'))) {
      throw new ControlPlaneApiError(
        400,
        'invalid_argument',
        'allow-same-origin is strictly forbidden for dynamic sandbox webapps; only sandbox="allow-scripts" is permitted.',
      );
    }

    const { store } = this.hub();
    const scope = `${owner}:webapp:${idempotencyKey}`;
    const digest = JSON.stringify(raw);
    const prior = store.checkIdempotency<string>(scope, digest);
    if (prior.hit) {
      if (prior.conflict) throw new ControlPlaneApiError(409, 'idempotency_conflict', 'Conflicting webapp payload for Idempotency-Key.');
      const existing = store.get<HostedWebAppRecord>('hosted_site', prior.result!, owner)!;
      return { replayed: true, site: this.projectSite(owner, existing) };
    }

    // Hosted sites use the persisted plan limit even when commerce routes are disabled.
    const quota = store.get<CommerceEntitlementRecord>('entitlement', owner, owner);
    if (quota && quota.billing_mode !== 'self_hosted_byok') {
      const limit = TIER_QUOTA_MATRIX[quota.tier].hosted_sites;
      const activeCount = store.list<HostedWebAppRecord>('hosted_site', owner, site => site.state === 'active').length;
      if (activeCount >= limit) {
        throw new ControlPlaneApiError(402, 'quota_exceeded', `Tier ${quota.tier} allows at most ${limit} active hosted webapps.`, false, 'archive_old_site_or_upgrade');
      }
    }

    const threadKind = raw.thread_kind === 'team' ? 'team' : 'bot';
    const threadRef = typeof raw.thread_ref === 'string' && raw.thread_ref.trim() ? raw.thread_ref.trim() : 'bot_chief_of_staff';
    const threadKey = typeof raw.thread_key === 'string' && raw.thread_key.trim() ? raw.thread_key.trim() : `${threadKind}:${threadRef}`;
    const title = typeof raw.title === 'string' && raw.title.trim() ? raw.title.trim().slice(0, 120) : '动态数据看板';
    const html = typeof raw.html === 'string' ? raw.html : '';
    const feed = raw.data_feed && typeof raw.data_feed === 'object' && !Array.isArray(raw.data_feed)
      ? (raw.data_feed as Record<string, unknown>)
      : {};

    const compiled = compileSafeWebAppBundle(html, feed);
    const siteRef = rid('site');
    const createdAt = this.now();

    const record: HostedWebAppRecord = {
      ref: siteRef,
      owner_ref: owner,
      revision: 1,
      schema: 'assistant.hosted_webapp.v1',
      site_ref: siteRef,
      thread_key: threadKey,
      title,
      state: 'active',
      iframe_sandbox: 'allow-scripts',
      allow_same_origin: false,
      csp: STRICT_WEBAPP_CSP,
      compiled_html: compiled.compiled_html,
      data_feed: compiled.data_feed,
      stripped_elements: compiled.stripped_elements,
      redacted_secrets: compiled.redacted_secrets,
      bundle_digest: compiled.bundle_digest,
      created_at: createdAt,
      updated_at: createdAt,
    };

    store.put('hosted_site', record);
    store.saveIdempotency(scope, digest, siteRef);
    this.emitPaneEvent(owner, threadKey, 'live_webapp_sandbox');
    return { replayed: false, site: this.projectSite(owner, record) };
  }

  updateWebAppFeed(owner: string, siteRef: string, rawFeed: Record<string, unknown>): Record<string, unknown> {
    if (this.control.store.deviceLocked.get(owner)) {
      throw new ControlPlaneApiError(423, 'device_locked', 'Device is locked.');
    }
    const { store } = this.hub();
    const rec = store.get<HostedWebAppRecord>('hosted_site', siteRef, owner);
    if (!rec) throw new ControlPlaneApiError(404, 'not_found', `Hosted webapp ${siteRef} not found.`);
    const scrubbed = scrubObjectSecrets(rawFeed);
    rec.data_feed = (scrubbed.cleaned as Record<string, unknown>) ?? {};
    if (scrubbed.redacted) rec.redacted_secrets = true;
    rec.bundle_digest = sha256Canonical({ compiled_html: rec.compiled_html, data_feed: rec.data_feed });
    rec.revision += 1;
    rec.updated_at = this.now();
    store.put('hosted_site', rec);
    this.emitPaneEvent(owner, rec.thread_key, 'live_webapp_sandbox');
    return this.projectSite(owner, rec);
  }

  archiveWebApp(owner: string, siteRef: string): Record<string, unknown> {
    if (this.control.store.deviceLocked.get(owner)) {
      throw new ControlPlaneApiError(423, 'device_locked', 'Device is locked.');
    }
    const { store } = this.hub();
    const rec = store.get<HostedWebAppRecord>('hosted_site', siteRef, owner);
    if (!rec) throw new ControlPlaneApiError(404, 'not_found', `Hosted webapp ${siteRef} not found.`);
    rec.state = 'archived';
    rec.revision += 1;
    rec.updated_at = this.now();
    store.put('hosted_site', rec);
    return this.projectSite(owner, rec);
  }

  projectSite(owner: string, site: HostedWebAppRecord): Record<string, unknown> {
    const locked = this.control.store.deviceLocked.get(owner) ?? false;
    const { owner_ref: _o, ref: _r, ...clean } = site;
    if (!locked) {
      return {
        ...clean,
        post_message_envelope: {
          channel: 'lares:data-feed',
          payload: site.data_feed,
        },
        snapshot_route: `/v1/panes/webapps/${site.site_ref}`,
      };
    }
    return {
      schema: site.schema,
      site_ref: site.site_ref,
      thread_key: site.thread_key,
      title: '已保护（锁屏）',
      state: site.state,
      iframe_sandbox: 'allow-scripts',
      allow_same_origin: false,
      compiled_html: '',
      data_feed: {},
      bundle_digest: site.bundle_digest,
      redacted_preview: '已保护（锁屏）',
      snapshot_route: `/v1/panes/webapps/${site.site_ref}`,
      created_at: site.created_at,
      updated_at: site.updated_at,
    };
  }

  listSites(owner: string, threadKey?: string): Array<Record<string, unknown>> {
    return this.hub()
      .store.list<HostedWebAppRecord>('hosted_site', owner, (s) => !threadKey || s.thread_key === threadKey)
      .sort((a, b) => b.updated_at.localeCompare(a.updated_at))
      .map((s) => this.projectSite(owner, s));
  }

  getSite(owner: string, siteRef: string): Record<string, unknown> {
    const rec = this.hub().store.get<HostedWebAppRecord>('hosted_site', siteRef, owner);
    if (!rec) throw new ControlPlaneApiError(404, 'not_found', `Hosted webapp ${siteRef} not found.`);
    return this.projectSite(owner, rec);
  }

  private agentStore(): AgentPaneStore {
    return new AgentPaneStore(this.control);
  }

  projectAgentPane(owner: string, p: AgentPaneRecord): Record<string, unknown> {
    const { owner_ref: _o, content, ...rest } = p;
    if (this.control.store.deviceLocked.get(owner)) return { ...rest, title: '已保护（锁屏）', content: {}, redacted_preview: '已保护（锁屏）' };
    const out: Record<string, unknown> = { ...rest, content };
    if (p.kind === 'agent_webapp') {
      const site = this.hub().store.get<HostedWebAppRecord>('hosted_site', String(content.site_ref), owner);
      out.site = site && site.state === 'active' ? this.projectSite(owner, site) : null;
    }
    if (p.kind === 'agent_file_tree' && p.thread_key.startsWith('bot:')) {
      try {
        out.listing = listWorkspace(this.control, owner, p.thread_key.slice(4), String(content.path ?? ''));
      } catch {
        out.listing = { entries: [], error: 'unavailable' };
      }
    }
    return out;
  }

  listAgentPanes(owner: string, threadKind: 'bot' | 'team', threadRef: string, includeArchived = false): Array<Record<string, unknown>> {
    const store = this.agentStore();
    return store.list(owner, store.threadKey(owner, threadKind, threadRef), includeArchived).map((p) => this.projectAgentPane(owner, p));
  }

  setAgentPane(owner: string, idempotencyKey: string | undefined, raw: Record<string, unknown>): { replayed: boolean; pane: Record<string, unknown> } {
    const threadKind = raw.thread_kind === 'team' ? 'team' : 'bot';
    const threadRef = typeof raw.thread_ref === 'string' ? raw.thread_ref.trim() : '';
    if (!threadRef) throw new ControlPlaneApiError(400, 'invalid_argument', 'thread_ref is required.');
    const kind = String(raw.kind ?? '');
    const scope = idempotencyKey ? `${owner}:pane_set:${idempotencyKey}` : undefined;
    const digest = JSON.stringify(raw);
    const prior = scope ? this.control.store.mutationIdempotency.get(scope) : undefined;
    if (prior) {
      if (prior.digest !== digest) throw new ControlPlaneApiError(409, 'idempotency_conflict', 'Conflicting pane payload for Idempotency-Key.');
      return { replayed: true, pane: prior.result as Record<string, unknown> };
    }
    let content = raw.content;
    this.agentStore().assertCapacity(owner, threadKind, threadRef, typeof raw.pane_id === 'string' ? raw.pane_id : undefined);
    if (kind === 'agent_webapp') {
      const c = (content ?? {}) as { html?: unknown; data_feed?: unknown; site_ref?: unknown };
      if (typeof c.html === 'string') {
        const site = this.publishWebApp(owner, idempotencyKey, { title: raw.title, html: c.html, data_feed: c.data_feed, thread_kind: threadKind, thread_ref: threadRef }).site;
        content = { site_ref: site.site_ref };
      } else {
        const existing = typeof c.site_ref === 'string' ? this.hub().store.get<HostedWebAppRecord>('hosted_site', c.site_ref, owner) : undefined;
        if (!existing || existing.thread_key !== `${threadKind}:${threadRef}`) throw new ControlPlaneApiError(400, 'invalid_argument', 'agent_webapp needs content.html or an owned content.site_ref for this thread.');
      }
    }
    const rec = this.agentStore().set(owner, {
      thread_kind: threadKind,
      thread_ref: threadRef,
      kind,
      content,
      ...(typeof raw.pane_id === 'string' ? { pane_id: raw.pane_id } : {}),
      ...(typeof raw.title === 'string' ? { title: raw.title } : {}),
      ...(typeof raw.pinned === 'boolean' ? { pinned: raw.pinned } : {}),
      ...(raw.set_by === 'user' ? { set_by: { kind: 'user' as const } } : { set_by: { kind: 'agent' as const, ...(typeof raw.agent_ref === 'string' ? { ref: raw.agent_ref } : {}) } }),
    });
    const pane = this.projectAgentPane(owner, rec);
    if (scope) this.control.store.mutationIdempotency.set(scope, { digest, result: pane });
    this.emitPaneEvent(owner, rec.thread_key, kind as AdaptivePaneKind);
    return { replayed: false, pane };
  }

  layoutAgentPanes(owner: string, raw: Record<string, unknown>): Array<Record<string, unknown>> {
    const threadKind = raw.thread_kind === 'team' ? 'team' : 'bot';
    const store = this.agentStore();
    const key = store.threadKey(owner, threadKind, String(raw.thread_ref ?? ''));
    const ids = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : undefined);
    const out = store.layout(owner, key, { order: ids(raw.order), pinned: ids(raw.pinned), unpinned: ids(raw.unpinned), archive: ids(raw.archive) });
    return out.map((p) => this.projectAgentPane(owner, p));
  }

  workspaceList(owner: string, botRef: string, path?: string) {
    return listWorkspace(this.control, owner, botRef, path);
  }

  workspaceRead(owner: string, botRef: string, path: string) {
    return readWorkspaceFile(this.control, owner, botRef, path);
  }

  buildAmbientHud(owner: string, spaceRef?: string): AmbientHudTelemetry {
    const locked = this.control.store.deviceLocked.get(owner) ?? false;
    const memories = this.control.office.memory.listMemories(owner, { locked }).memories;
    const shub = socialHub(this.control);
    const spaces = shub.svc.listSpaces(owner);
    const targetSpace = spaceRef ? spaces.find((s) => s.ref === spaceRef) : spaces[0];

    let temporalFactCount = 0;
    let contestedFactCount = 0;
    let spaceRemainingUnits: number | null = null;
    if (targetSpace) {
      const facts = shub.svc.listTemporalFacts(owner, targetSpace.ref, {});
      temporalFactCount = facts.facts.filter((f) => f.status === 'active').length;
      contestedFactCount = facts.facts.filter((f) => f.status === 'contested').length;
      spaceRemainingUnits = targetSpace.token_budget_pool.total_units - targetSpace.token_budget_pool.spent_units;
    }

    const hub = this.hub();
    const ent = resolveExtensionFlagsFromEnv().vertical_commerce ? hub.commerce.getEntitlement(owner) : undefined;
    // Core hosted panes retain their quota tier. A HUD read must not initialize or refresh a disabled credit ledger.
    const quota = ent ?? hub.store.get<CommerceEntitlementRecord>('entitlement', owner, owner);
    const ownerRuns = [...this.control.store.runs.values()].filter((r) => r.owner_ref === owner);
    const activeRuns = ownerRuns.filter((r) => r.status === 'accepted' || r.status === 'running' || r.status === 'waiting_approval');
    const maxDepth = activeRuns.reduce((acc, r) => Math.max(acc, r.depth ?? 0), 0);
    const waitingApprovals = [...this.control.store.approvals.values()].filter(
      (a) => a.owner_ref === owner && a.status === 'pending',
    ).length;
    const unknownRuns = ownerRuns.filter((r) => r.status === 'unknown' || r.status === 'reconcile_required').length;

    const cliReady = (bin: string): 'ready' | 'optional_cli_missing' => (this.hasCli(bin) ? 'ready' : 'optional_cli_missing');
    let eikonaState: 'ready' | 'configured_gateway' | 'optional_cli_missing' = 'optional_cli_missing';
    if (this.hasCli('eikona')) eikonaState = 'ready';
    else if (process.env.PA_CLOUD_IMAGE_URL) eikonaState = 'configured_gateway';
    return {
      grounding: {
        active_memory_count: memories.length,
        temporal_fact_count: temporalFactCount,
        contested_fact_count: contestedFactCount,
        pinax_linked: this.hasCli('pinax'),
      },
      budget_and_credits: {
        billing_mode: quota?.billing_mode ?? 'self_hosted_byok',
        tier: quota?.tier ?? 'free',
        available_credits: ent?.credits.available_total ?? null,
        space_remaining_units: spaceRemainingUnits,
        settled_spend_usd: ent?.credits.settled_spend_usd ?? null,
      },
      agent_team_pulse: {
        active_runs: activeRuns.length,
        max_depth_active: maxDepth,
        waiting_approvals: waitingApprovals,
        unknown_reconcile_runs: unknownRuns,
        auto_turn_cap: 4,
      },
      ecosystem_readiness: {
        eikona: eikonaState,
        aigora_video: 'configured_gateway',
        scaena: cliReady('scaena'),
        sonora: cliReady('sonora'),
        auctra: cliReady('auctra'),
        pinax: cliReady('pinax'),
        drivebridge: cliReady('drivebridge'),
      },
    };
  }

  getThreadPaneDeck(
    owner: string,
    threadKind: 'bot' | 'team',
    threadRef: string,
    opts: { space_ref?: string } = {},
  ): Record<string, unknown> {
    const locked = this.control.store.deviceLocked.get(owner) ?? false;
    const threadKey = `${threadKind}:${threadRef}`;
    const flags = resolveExtensionFlagsFromEnv();
    const crews = flags.vertical_scenarios ? scenarioServiceFor(this.control).listCrewSessions(owner, threadKind, threadRef) : [];
    const activeDrama = crews.find((c) => c.scenario_id === 'lares-scenario-manga-drama' && c.status === 'active');
    const activeScript = crews.find((c) => c.scenario_id === 'lares-scenario-screenplay' && c.status === 'active');

    const mediaJobs = flags.vertical_media ? this.hub()
      .store.list<MediaJobRecord>('media_job', owner, (j) =>
        threadKind === 'bot' ? j.bot_ref === threadRef : j.team_ref === threadRef,
      )
      .sort((a, b) => b.created_at.localeCompare(a.created_at)) : [];

    const activeSites = this.hub()
      .store.list<HostedWebAppRecord>('hosted_site', owner, (s) => s.thread_key === threadKey && s.state === 'active')
      .sort((a, b) => b.updated_at.localeCompare(a.updated_at));

    let recommended: AdaptivePaneKind = 'bot_profile_compact';
    let mountedPayload: Record<string, unknown> = {
      kind: 'bot_profile_compact',
      hint: '轻量对话模式：按需生成漫剧分镜、剧本大纲或动态网页应用时将自动挂载专属面板。',
    };

    if (activeDrama || mediaJobs.length > 0) {
      recommended = 'storyboard_cast';
      mountedPayload = locked
        ? { kind: 'storyboard_cast', redacted_preview: '已保护（锁屏）' }
        : {
            kind: 'storyboard_cast',
            ...(activeDrama
              ? {
                  session_ref: activeDrama.session_ref,
                  title: activeDrama.title,
                  character_anchors: activeDrama.character_anchors,
                  shots: activeDrama.shots,
                  solocut_bundle_ref: activeDrama.solocut_bundle_ref ?? null,
                }
              : { character_anchors: [], shots: [] }),
            recent_media_job_refs: mediaJobs.slice(0, 6).map((j) => j.job_ref),
          };
    } else if (activeScript) {
      recommended = 'script_outline_diff';
      mountedPayload = locked
        ? { kind: 'script_outline_diff', redacted_preview: '已保护（锁屏）' }
        : {
            kind: 'script_outline_diff',
            session_ref: activeScript.session_ref,
            title: activeScript.title,
            beats: activeScript.beats,
            writeback_requires_tier2: true,
          };
    } else if (activeSites.length > 0) {
      recommended = 'live_webapp_sandbox';
      mountedPayload = locked
        ? {
            kind: 'live_webapp_sandbox',
            iframe_sandbox: 'allow-scripts',
            allow_same_origin: false,
            redacted_preview: '已保护（锁屏）',
          }
        : {
            kind: 'live_webapp_sandbox',
            iframe_sandbox: 'allow-scripts',
            allow_same_origin: false,
            post_message_channel: 'lares:data-feed',
            active_site: this.projectSite(owner, activeSites[0]!),
            total_thread_sites: activeSites.length,
          };
    }

    const agentPanes = this.agentStore().list(owner, threadKey).map((p) => this.projectAgentPane(owner, p));
    const lead = agentPanes[0];
    if (lead && recommended === 'bot_profile_compact') {
      recommended = lead.kind as AdaptivePaneKind;
      mountedPayload = { ...lead, kind: lead.kind };
    }

    return {
      schema: 'assistant.pane_deck.v1',
      thread: { kind: threadKind, ref: threadRef, key: threadKey },
      recommended_pane: recommended,
      available_panes: PANE_KINDS.filter(kind => {
        if (kind === 'storyboard_cast') return flags.vertical_scenarios || flags.vertical_media;
        if (kind === 'script_outline_diff') return flags.vertical_scenarios;
        return true;
      }),
      mounted_pane: mountedPayload,
      agent_panes: agentPanes,
      ambient_hud: this.buildAmbientHud(owner, opts.space_ref),
      locked,
    };
  }
}

const paneServices = new WeakMap<ControlPlane, AdaptivePaneService>();

export function paneServiceFor(control: ControlPlane): AdaptivePaneService {
  let s = paneServices.get(control);
  if (!s) {
    s = new AdaptivePaneService(control);
    paneServices.set(control, s);
  }
  return s;
}

const CORS = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'GET, POST, PATCH, DELETE, OPTIONS',
  'access-control-allow-headers': 'content-type, x-user-ref, idempotency-key, if-match, if-none-match',
};
const jsonCors = (data: unknown, status = 200) => Response.json(data, { status, headers: CORS });

export async function dispatchPaneRoutes(
  request: Request,
  url: URL,
  owner: string,
  control: ControlPlane,
): Promise<Response | undefined> {
  const p = url.pathname;
  const isThreadDeck = /^\/v1\/threads\/(bot|team)\/([^/]+)\/pane-deck$/.test(p);
  if (!p.startsWith('/v1/panes/') && !isThreadDeck) return undefined;

  const method = request.method.toUpperCase();
  if (method !== 'GET' && control.store.killSwitches.writer) {
    throw new ControlPlaneApiError(503, 'writer_unavailable', 'Writer kill-switch is active.');
  }
  const idem = request.headers.get('idempotency-key') ?? undefined;
  const svc = paneServiceFor(control);
  const body = async (): Promise<Record<string, unknown>> => {
    const v = await request.json().catch(() => ({}));
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
  };

  const deckMatch = p.match(/^\/v1\/threads\/(bot|team)\/([^/]+)\/pane-deck$/);
  if (deckMatch && method === 'GET') {
    const kind = deckMatch[1] as 'bot' | 'team';
    const ref = decodeURIComponent(deckMatch[2]!);
    return jsonCors(svc.getThreadPaneDeck(owner, kind, ref, { space_ref: url.searchParams.get('space_ref') ?? undefined }));
  }

  if (p === '/v1/panes/hud' && method === 'GET') {
    return jsonCors({
      schema: 'assistant.ambient_hud.v1',
      hud: svc.buildAmbientHud(owner, url.searchParams.get('space_ref') ?? undefined),
    });
  }

  if (p === '/v1/panes/webapps' && method === 'GET') {
    return jsonCors({
      schema: 'assistant.hosted_webapp_list.v1',
      sites: svc.listSites(owner, url.searchParams.get('thread_key') ?? undefined),
    });
  }
  if (p === '/v1/panes/webapps' && method === 'POST') {
    const b = await body();
    const out = svc.publishWebApp(owner, idem ?? (typeof b.idempotency_key === 'string' ? b.idempotency_key : undefined), b);
    await commerceHub(control).store.settle();
    return jsonCors(out, out.replayed ? 200 : 201);
  }

  if (p === '/v1/panes/agent' && method === 'GET') {
    const kind = url.searchParams.get('thread_kind') === 'team' ? 'team' : 'bot';
    return jsonCors({
      schema: 'assistant.agent_pane_list.v1',
      panes: svc.listAgentPanes(owner, kind, url.searchParams.get('thread_ref') ?? '', url.searchParams.get('include_archived') === 'true'),
    });
  }
  if (p === '/v1/panes/agent' && method === 'POST') {
    const out = svc.setAgentPane(owner, idem, await body());
    await commerceHub(control).store.settle();
    return jsonCors(out, out.replayed ? 200 : 201);
  }
  if (p === '/v1/panes/agent/layout' && method === 'POST') {
    const panes = svc.layoutAgentPanes(owner, await body());
    return jsonCors({ schema: 'assistant.agent_pane_list.v1', panes });
  }
  const wsMatch = p.match(/^\/v1\/panes\/workspace\/([^/]+)(\/file)?$/);
  if (wsMatch && method === 'GET') {
    const botRef = decodeURIComponent(wsMatch[1]!);
    const path = url.searchParams.get('path') ?? '';
    return jsonCors(wsMatch[2] ? await svc.workspaceRead(owner, botRef, path) : svc.workspaceList(owner, botRef, path));
  }

  const siteMatch = p.match(/^\/v1\/panes\/webapps\/([^/]+)$/);
  if (siteMatch && method === 'GET') {
    return jsonCors({ site: svc.getSite(owner, decodeURIComponent(siteMatch[1]!)) });
  }
  if (siteMatch && method === 'DELETE') {
    const archived = svc.archiveWebApp(owner, decodeURIComponent(siteMatch[1]!));
    await commerceHub(control).store.settle();
    return jsonCors({ site: archived });
  }

  const feedMatch = p.match(/^\/v1\/panes\/webapps\/([^/]+)\/feed$/);
  if (feedMatch && method === 'POST') {
    const b = await body();
    const feed = b.data_feed && typeof b.data_feed === 'object' && !Array.isArray(b.data_feed)
      ? (b.data_feed as Record<string, unknown>)
      : b;
    const updated = svc.updateWebAppFeed(owner, decodeURIComponent(feedMatch[1]!), feed);
    await commerceHub(control).store.settle();
    return jsonCors({ site: updated });
  }

  return undefined;
}
