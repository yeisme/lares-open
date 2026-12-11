import { memoryWorkspace } from '../auth/workspace-policy.js';
import { createHash, randomBytes } from 'node:crypto';
import { chmodSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { sql } from 'drizzle-orm';
import type { AssistantDb } from '../db/client.js';
import { ControlPlaneApiError } from '../errors.js';
import { CredentialRefProxy, type HostResolver } from '../plugins/credential-proxy.js';
import type { RunEventInput } from '../spine/run-events.js';
import type { UsageCostState, UsageOutcome, UsageRecordInput } from '../usage/index.js';
import { ReservationStore } from '../usage/reservations.js';
import { GatewayBudgetLedger, type BudgetReservation, type BudgetLimit } from './budget.js';
import { parseRateLimitHeaders, quotaProvider, type QuotaWindow } from './rate-limit-headers.js';
import { parseUpstreamUsage } from './usage-parse.js';

/**
 * lares.gateway_token.v1 model credential gateway (design §2).
 * In-process, 127.0.0.1 random port only. Runtimes get a short-lived `lgw_` token; the real key stays in the
 * CredentialRefProxy vault. Tokens are indexed in memory by sha256 only, so every token dies with the process.
 */
export const GATEWAY_TOKEN_SCHEMA = 'lares.gateway_token.v1';
export const GATEWAY_WIRES = ['openai-responses', 'anthropic-messages', 'openai-chat'] as const;
export type GatewayWire = (typeof GATEWAY_WIRES)[number];
export const GATEWAY_TTL_DEFAULT_S = 900;
export const GATEWAY_TTL_MAX_S = 3600;
const DEFAULT_LAUNCH_RESERVE_MINOR = 200;
const DEFAULT_CALL_RESERVE_MINOR = 20;
const FORWARD_HEADERS = ['accept', 'content-type', 'anthropic-version', 'anthropic-beta', 'openai-beta', 'user-agent'];
const WIRE_PATHS: Record<GatewayWire, string[]> = {
  'openai-chat': ['/chat/completions'],
  'openai-responses': ['/responses'],
  'anthropic-messages': ['/v1/messages', '/messages'],
};

export type GatewayDenyCode =
  | 'non_loopback_origin' | 'gateway_token_invalid' | 'token_expired' | 'bot_not_authorized'
  | 'kill_switch_engaged' | 'budget_exhausted' | 'route_not_configured';
// Messages are fixed strings: never a key fragment, upstream URL or upstream error text.
const DENY: Record<GatewayDenyCode, { status: number; message: string; retryable: boolean }> = {
  non_loopback_origin: { status: 403, message: 'Gateway only accepts loopback requests.', retryable: false },
  gateway_token_invalid: { status: 401, message: 'Gateway token is missing or invalid.', retryable: false },
  token_expired: { status: 401, message: 'Gateway token expired or was revoked.', retryable: false },
  bot_not_authorized: { status: 403, message: 'Bot is not authorized for this route or model.', retryable: false },
  kill_switch_engaged: { status: 503, message: 'Model calls are paused by a kill switch.', retryable: true },
  budget_exhausted: { status: 402, message: 'Budget exhausted; ask the owner to raise it.', retryable: false },
  route_not_configured: { status: 503, message: 'Model route is not configured.', retryable: false },
};

export function gatewayError(code: string, status: number, message: string, retryable = false, recovery = 'none'): Response {
  return Response.json({ error: { code, message, retryable, recovery } }, { status, headers: { 'cache-control': 'no-store' } });
}
const deny = (code: GatewayDenyCode) => gatewayError(code, DENY[code].status, DENY[code].message, DENY[code].retryable, code === 'budget_exhausted' ? 'ask_owner' : 'none');

export type GatewayRoute = {
  route_ref: string;
  upstream_base_url: string;
  wires: GatewayWire[];
  models: string[];
  bots?: string[];
  credential_ref?: string;
  price?: { input_per_mtok_minor: number; output_per_mtok_minor: number };
  currency?: string;
  call_reserve_minor?: number;
};

export type GatewayQuotaObservation = {
  route_ref: string;
  model_ref?: string;
  observed_at: string;
  windows: QuotaWindow[];
};

export type GatewayTokenScope = { run_ref: string; bot_ref: string; route_ref: string; models: string[]; runtime_kind: string; wire: GatewayWire };
export type GatewayTokenRecord = {
  token_ref: string;
  owner_ref: string;
  scope: GatewayTokenScope;
  expires_at: string;
  revoked_at?: string;
  reservation_ref?: string;
  created_at: string;
};

export interface GatewayHost {
  runActive(owner: string, runRef: string): boolean;
  runAttribution?(owner: string, runRef: string): { team_ref?: string; bot_ref?: string } | undefined;
  killSwitchEngaged(): boolean;
  budgetLimit(owner: string, botRef: string): BudgetLimit;
  recordUsage(owner: string, input: UsageRecordInput): void;
  recordRunEvent(owner: string, input: RunEventInput): void;
  audit(owner: string, event: string, detail: Record<string, unknown>): void;
}

export type GatewayOptions = {
  host: GatewayHost;
  credentials?: CredentialRefProxy;
  now?: () => number;
  /** Test seams: route the pinned upstream connection to a local fake. */
  fetchImpl?: (input: string | URL | Request, init?: RequestInit) => Promise<Response>;
  resolver?: HostResolver;
  allowPrivateUpstream?: boolean;
};

export type LaunchInput = { run_ref: string; bot_ref: string; runtime_kind: string; route_ref: string; wire: string; ttl_s?: number; reserve_minor?: number };
export type RuntimeGatewayLaunchInput = { run_ref: string; bot_ref: string; runtime_kind: string; wires: readonly string[]; ttl_s?: number; reserve_minor?: number };

const sha256 = (v: string) => createHash('sha256').update(v).digest('hex');
const isLoopbackAddr = (a: string) => a === '127.0.0.1' || a === '::1' || a === '::ffff:127.0.0.1';
const isLoopbackHost = (h: string) => ['127.0.0.1', 'localhost', '[::1]', '::1'].includes(h.toLowerCase());

export class ModelGateway {
  readonly credentials: CredentialRefProxy;
  readonly budget: GatewayBudgetLedger;
  reservations: ReservationStore;
  private readonly host: GatewayHost;
  private readonly now: () => number;
  private readonly byHash = new Map<string, string>();
  private readonly tokens = new Map<string, GatewayTokenRecord>();
  private readonly routes = new Map<string, GatewayRoute>();
  private readonly headerQuota = new Map<string, Map<string, GatewayQuotaObservation>>();
  private server?: ReturnType<typeof Bun.serve>;
  private statePath?: string;
  private db?: AssistantDb;
  private pending: Promise<unknown>[] = [];
  private callSeq = 0;

  constructor(private readonly opts: GatewayOptions) {
    this.host = opts.host;
    this.credentials = opts.credentials ?? new CredentialRefProxy();
    this.now = opts.now ?? Date.now;
    this.budget = new GatewayBudgetLedger(this.now);
    this.reservations = new ReservationStore(this.budget, this.now);
  }

  /** Test/dev seam: route pinned upstream connections to a local fake upstream. */
  useTransport(t: Pick<GatewayOptions, 'fetchImpl' | 'resolver' | 'allowPrivateUpstream'>): void {
    Object.assign(this.opts, t);
  }

  get port(): number | undefined {
    return this.server?.port;
  }

  /** Listen on 127.0.0.1:0 and write `$STATE/gateway.json` ({port,pid,started_at}, 0600, no token or key). */
  start(stateDir?: string): number {
    if (this.server) return this.server.port!;
    this.server = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: (req, srv) => this.handle(req, srv.requestIP(req)?.address ?? '') });
    if (stateDir) {
      mkdirSync(stateDir, { recursive: true, mode: 0o700 });
      this.statePath = join(stateDir, 'gateway.json');
      writeFileSync(this.statePath, JSON.stringify({ port: this.server.port, pid: process.pid, started_at: new Date(this.now()).toISOString() }), { mode: 0o600 });
      chmodSync(this.statePath, 0o600);
    }
    return this.server.port!;
  }

  /** Control-plane exit: every token dies (memory-only index) and the port is released. */
  stop(): void {
    this.server?.stop(true);
    this.server = undefined;
    if (this.statePath) rmSync(this.statePath, { force: true });
    for (const t of this.tokens.values()) if (!t.revoked_at) this.revoke(t.owner_ref, t.token_ref, 'gateway_stopped');
    this.byHash.clear();
    this.headerQuota.clear();
  }

  async attach(db: AssistantDb, owner: string): Promise<void> {
    await db.execute(sql`
      CREATE TABLE IF NOT EXISTS assistant_gateway_tokens (
        token_ref text PRIMARY KEY,
        owner_ref text NOT NULL,
        scope_json jsonb NOT NULL DEFAULT '{}'::jsonb,
        expires_at timestamptz NOT NULL,
        revoked_at timestamptz,
        created_at timestamptz NOT NULL DEFAULT now()
      )
    `);
    // Hashes never survive a restart, so every token issued by a previous process is revoked.
    await db.execute(sql`UPDATE assistant_gateway_tokens SET revoked_at = now() WHERE revoked_at IS NULL AND owner_ref = ${owner}`);
    this.db = db;
    // A standalone token-only database can still be used without control-plane migrations.
    const [schema] = await db.execute(sql`SELECT to_regclass('assistant_budget_reservations') IS NOT NULL AS migrated`);
    if (schema?.migrated) {
      this.attachBudgetDb(db);
      // Recover all linked holds, including a crash after revocation but before release.
      const open = await db.execute(sql`SELECT r.reservation_ref FROM assistant_budget_reservations r
        JOIN assistant_gateway_tokens t ON t.owner_ref = r.owner_ref AND t.scope_json->>'reservation_ref' = r.reservation_ref
        WHERE t.owner_ref = ${owner} AND t.revoked_at IS NOT NULL AND r.state = 'open'`);
      for (const row of open) {
        const ref = String(row.reservation_ref);
        await this.reservations.update(owner, ref, ledger => ledger.release(ref));
      }
    }
    const rows = (await db.execute(sql`SELECT token_ref, owner_ref, scope_json, expires_at, revoked_at, created_at FROM assistant_gateway_tokens WHERE owner_ref = ${owner} ORDER BY created_at DESC LIMIT 200`)) as unknown as Array<Record<string, unknown>>;
    for (const r of rows) {
      const ref = String(r.token_ref);
      if (this.tokens.has(ref)) continue;
      const { reservation_ref, ...scope } = r.scope_json as GatewayTokenScope & { reservation_ref?: string };
      this.tokens.set(ref, {
        token_ref: ref, owner_ref: String(r.owner_ref), scope, reservation_ref,
        expires_at: new Date(r.expires_at as string).toISOString(), revoked_at: new Date((r.revoked_at as string) ?? Date.now()).toISOString(),
        created_at: new Date(r.created_at as string).toISOString(),
      });
    }

  }

  attachBudgetDb(db: AssistantDb) { this.reservations = new ReservationStore(this.budget, this.now, db); }

  reserveBudget(owner: string, run: string, bot: string, amount: number, team?: string) {
    const refs = this.host.runAttribution?.(owner, run);
    if (refs?.bot_ref && refs.bot_ref !== bot) throw new ControlPlaneApiError(403, 'bot_not_authorized', 'Run belongs to another bot.');
    return this.reservations.reserve(owner, run, bot, amount, this.host.budgetLimit(owner, bot), refs?.team_ref ?? team);
  }

  /** Apply configured monetary policy to DAG dispatches that execute outside the model proxy. */
  reserveDispatch(owner: string, run: string, bot: string, team?: string) {
    const limit = this.host.budgetLimit(owner, bot);
    if (!limit.caps && process.env.LARES_GATEWAY_BOT_DAILY_MINOR === undefined) return undefined;
    return this.reservations.reserve(owner, run, bot, DEFAULT_LAUNCH_RESERVE_MINOR, limit, team);
  }

  async beginDispatch(owner: string, ref: string, run: string) {
    const bot = this.host.runAttribution?.(owner, run)?.bot_ref ?? 'unassigned';
    await this.reservations.draw(owner, ref, this.host.budgetLimit(owner, bot), run);
  }

  releaseBudget(owner: string, ref: string) {
    const release = this.reservations.update(owner, ref, ledger => ledger.release(ref));
    this.pending.push(release);
    void release.catch(() => {}); // settle() reports failures to the lifecycle owner
  }

  async settle(): Promise<void> {
    const p = this.pending;
    this.pending = [];
    await Promise.all(p);
  }

  configureRoute(route: GatewayRoute): void {
    const u = new URL(route.upstream_base_url);
    if (u.protocol !== 'https:') throw new ControlPlaneApiError(400, 'route_upstream_invalid', 'Route upstream must be an https URL.');
    for (const observations of this.headerQuota.values()) observations.delete(route.route_ref);
    this.routes.set(route.route_ref, { ...route, upstream_base_url: route.upstream_base_url.replace(/\/+$/, '') });
  }

  bindCredential(routeRef: string, credentialRef: string | undefined): void {
    const r = this.routes.get(routeRef);
    if (r && r.credential_ref !== credentialRef) {
      for (const observations of this.headerQuota.values()) observations.delete(routeRef);
      this.routes.set(routeRef, { ...r, credential_ref: credentialRef });
    }
  }

  /** Latest observed header snapshot per owner and route, including upstream 429s. */
  listHeaderQuota(owner: string): GatewayQuotaObservation[] {
    return structuredClone([...(this.headerQuota.get(owner)?.values() ?? [])]);
  }

  listRoutes(): Array<Omit<GatewayRoute, 'credential_ref'> & { credential: 'bound' | 'missing' }> {
    return [...this.routes.values()].map(({ credential_ref, ...r }) => ({ ...r, credential: credential_ref && this.credentials.has(credential_ref) ? 'bound' : 'missing' }));
  }

  /** POST /v1/gateway/launch — the only place a raw token exists, returned once. */
  private validateLaunch(owner: string, input: LaunchInput) {
    if (!(GATEWAY_WIRES as readonly string[]).includes(input.wire)) throw new ControlPlaneApiError(400, 'gateway_wire_invalid', `wire must be one of ${GATEWAY_WIRES.join(', ')}.`);
    if (!input.run_ref || !input.bot_ref || !input.route_ref) throw new ControlPlaneApiError(400, 'gateway_launch_invalid', 'run_ref, bot_ref and route_ref are required.');
    if (!this.host.runActive(owner, input.run_ref)) throw new ControlPlaneApiError(409, 'run_not_active', 'Gateway tokens are only issued for active Runs.');
    if (!this.server) throw new ControlPlaneApiError(503, 'gateway_unavailable', 'Model gateway is not running.', true);
  }

  /** Synchronous compatibility entry point for an in-memory host. */
  launch(owner: string, input: LaunchInput) {
    this.validateLaunch(owner, input);
    if (this.reservations.db) throw new ControlPlaneApiError(503, 'durable_reservation_required', 'Use the transactional gateway launch.');
    const r = this.budget.preflight(owner, input.run_ref, input.bot_ref, input.reserve_minor ?? DEFAULT_LAUNCH_RESERVE_MINOR,
      this.host.budgetLimit(owner, input.bot_ref), memoryWorkspace(owner),
      this.host.runAttribution?.(owner, input.run_ref)?.team_ref);
    return this.issue(owner, input, r);
  }

  async launchReserved(owner: string, input: LaunchInput) {
    this.validateLaunch(owner, input);
    const r = await this.reserveBudget(owner, input.run_ref, input.bot_ref, input.reserve_minor ?? DEFAULT_LAUNCH_RESERVE_MINOR);
    try {
      this.validateLaunch(owner, input);
      return this.issue(owner, input, r);
    } catch (error) {
      await this.reservations.update(owner, r.reservation_ref, ledger => ledger.release(r.reservation_ref));
      throw error;
    }
  }

  private issue(owner: string, input: LaunchInput, rsv: BudgetReservation) {
    const ttl = Math.min(GATEWAY_TTL_MAX_S, Math.max(60, Math.floor(input.ttl_s ?? GATEWAY_TTL_DEFAULT_S)));
    const token = `lgw_${randomBytes(32).toString('base64url')}`;
    const route = this.routes.get(input.route_ref);
    const record: GatewayTokenRecord = {
      token_ref: `gwt_${randomBytes(8).toString('hex')}`,
      owner_ref: owner,
      scope: { run_ref: input.run_ref, bot_ref: input.bot_ref, route_ref: input.route_ref, models: [...(route?.models ?? [])], runtime_kind: input.runtime_kind, wire: input.wire as GatewayWire },
      expires_at: new Date(this.now() + ttl * 1000).toISOString(),
      reservation_ref: rsv.reservation_ref,
      created_at: new Date(this.now()).toISOString(),
    };
    this.tokens.set(record.token_ref, record);
    this.byHash.set(sha256(token), record.token_ref);
    this.persist(record);
    this.host.audit(owner, 'gateway.token_issued', { token_ref: record.token_ref, run_ref: input.run_ref, bot_ref: input.bot_ref, route_ref: input.route_ref, expires_at: record.expires_at });
    return {
      schema: GATEWAY_TOKEN_SCHEMA,
      token_ref: record.token_ref,
      token,
      base_url: `http://127.0.0.1:${this.server!.port}/v1/gateway/${input.wire}`,
      expires_at: record.expires_at,
      scope: { run_ref: input.run_ref, bot_ref: input.bot_ref, route_ref: input.route_ref, models: record.scope.models },
      budget: { reservation_ref: rsv.reservation_ref, reserved_minor: rsv.reserved_minor, currency: rsv.currency },
    };
  }

  /** Select the first configured wire/route pair for a production runtime.
   * Returning undefined is an explicit fail-closed signal for runtimes that
   * have no gateway-capable route, rather than a raw credential fallback. */
  async launchForRuntime(owner: string, input: RuntimeGatewayLaunchInput) {
    for (const wire of input.wires) {
      if (!(GATEWAY_WIRES as readonly string[]).includes(wire)) continue;
      const route = [...this.routes.values()].find((candidate) =>
        candidate.wires.includes(wire as GatewayWire) && (!candidate.bots || candidate.bots.includes(input.bot_ref)),
      );
      if (!route) continue;
      return { ...await this.launchReserved(owner, {
        run_ref: input.run_ref,
        bot_ref: input.bot_ref,
        runtime_kind: input.runtime_kind,
        route_ref: route.route_ref,
        wire,
        ...(input.ttl_s !== undefined ? { ttl_s: input.ttl_s } : {}),
        ...(input.reserve_minor !== undefined ? { reserve_minor: input.reserve_minor } : {}),
      }), wire: wire as GatewayWire };
    }
    return undefined;
  }

  revoke(owner: string, tokenRef: string, reason = 'revoked'): ReturnType<ModelGateway['view']> | undefined {
    const t = this.tokens.get(tokenRef);
    if (!t || t.owner_ref !== owner) return undefined;
    if (!t.revoked_at) {
      t.revoked_at = new Date(this.now()).toISOString();
      if (t.reservation_ref) this.releaseBudget(owner, t.reservation_ref);
      this.persist(t);
      this.host.audit(owner, 'gateway.token_revoked', { token_ref: tokenRef, run_ref: t.scope.run_ref, reason });
    }
    return this.view(t);
  }

  /** Run terminal / cancelled: revoke every token for the Run and release its reservation. */
  revokeRun(owner: string, runRef: string, reason = 'run_terminal'): number {
    let n = 0;
    for (const t of this.tokens.values()) {
      if (t.owner_ref === owner && t.scope.run_ref === runRef && !t.revoked_at) {
        this.revoke(owner, t.token_ref, reason);
        n++;
      }
    }
    return n;
  }

  hasLiveTokens(runRef: string): boolean {
    for (const t of this.tokens.values()) if (t.scope.run_ref === runRef && !t.revoked_at) return true;
    return false;
  }

  listTokens(owner: string) {
    return [...this.tokens.values()].filter((t) => t.owner_ref === owner).sort((a, b) => b.created_at.localeCompare(a.created_at)).map((t) => this.view(t));
  }

  view(t: GatewayTokenRecord) {
    const expired = Date.parse(t.expires_at) <= this.now();
    return {
      schema: GATEWAY_TOKEN_SCHEMA,
      token_ref: t.token_ref,
      scope: { ...t.scope, models: [...t.scope.models] },
      expires_at: t.expires_at,
      ...(t.revoked_at ? { revoked_at: t.revoked_at } : {}),
      state: t.revoked_at ? 'revoked' : expired ? 'expired' : 'active',
      ...(t.reservation_ref ? { budget: this.budget.get(t.reservation_ref) } : {}),
      created_at: t.created_at,
    };
  }

  private persist(t: GatewayTokenRecord): void {
    if (!this.db) return;
    const db = this.db;
    this.pending.push(
      db.execute(sql`
        INSERT INTO assistant_gateway_tokens (token_ref, owner_ref, scope_json, expires_at, revoked_at, created_at)
        VALUES (${t.token_ref}, ${t.owner_ref}, ${JSON.stringify({ ...t.scope, reservation_ref: t.reservation_ref })}::jsonb, ${t.expires_at}, ${t.revoked_at ?? null}, ${t.created_at})
        ON CONFLICT (token_ref) DO UPDATE SET revoked_at = EXCLUDED.revoked_at
      `),
    );
  }

  /** The gateway HTTP handler. Checks run strictly in design §2.3 order; the first failure decides the code. */
  async handle(req: Request, remoteAddr: string): Promise<Response> {
    const url = new URL(req.url);
    const hostHeader = (req.headers.get('host') ?? '').replace(/:\d+$/, '');
    // 1. loopback only
    if (!isLoopbackAddr(remoteAddr) || !isLoopbackHost(hostHeader)) {
      this.host.audit('system', 'gateway.denied', { code: 'non_loopback_origin' });
      return deny('non_loopback_origin');
    }
    // 2. token issued by this gateway
    const auth = req.headers.get('authorization') ?? '';
    const raw = auth.toLowerCase().startsWith('bearer ') ? auth.slice(7).trim() : (req.headers.get('x-api-key') ?? '').trim();
    const tokenRef = raw.startsWith('lgw_') ? this.byHash.get(sha256(raw)) : undefined;
    const t = tokenRef ? this.tokens.get(tokenRef) : undefined;
    if (!t) {
      this.host.audit('system', 'gateway.denied', { code: 'gateway_token_invalid' });
      return deny('gateway_token_invalid');
    }
    const owner = t.owner_ref;
    // 3. expiry, revocation, Run terminal
    if (t.revoked_at || Date.parse(t.expires_at) <= this.now() || !this.host.runActive(owner, t.scope.run_ref)) {
      this.host.audit(owner, 'gateway.denied', { code: 'token_expired', token_ref: t.token_ref });
      if (!t.revoked_at) this.revoke(owner, t.token_ref, Date.parse(t.expires_at) <= this.now() ? 'expired' : 'run_terminal');
      return deny('token_expired');
    }
    const match = url.pathname.match(/^\/v1\/gateway\/([^/]+)(\/.*)$/);
    const wire = match?.[1] as GatewayWire | undefined;
    const suffix = match?.[2] ?? '';
    if (req.method !== 'POST' || !wire || wire !== t.scope.wire || !WIRE_PATHS[wire].includes(suffix)) {
      return gatewayError('gateway_path_unknown', 404, 'Unknown gateway path for this token.');
    }
    const bodyText = await req.text();
    let model: string | undefined;
    let stream = false;
    try {
      const parsed = JSON.parse(bodyText) as { model?: unknown; stream?: unknown };
      model = typeof parsed.model === 'string' ? parsed.model : undefined;
      stream = parsed.stream === true;
    } catch {
      return gatewayError('gateway_body_invalid', 400, 'Request body must be JSON.');
    }
    const callRef = `gwc_${(++this.callSeq).toString(36)}_${randomBytes(4).toString('hex')}`;
    const route = this.routes.get(t.scope.route_ref);
    const spine = (status: 'denied' | 'error' | 'ok' | 'unknown', tokens?: RunEventInput['tokens']) =>
      this.host.recordRunEvent(owner, {
        run_id: t.scope.run_ref, kind: 'usage.reported', source: 'native', turn_id: callRef, status,
        tokens: tokens ?? { state: 'unknown' }, tool: model ? `model:${model}` : 'model', actor: { kind: 'runtime', ref: t.scope.runtime_kind },
      });
    // 4. bot/route/model authorization
    const modelAllowed = !model || t.scope.models.length === 0 || t.scope.models.includes(model);
    if (!modelAllowed || (route?.bots && !route.bots.includes(t.scope.bot_ref))) {
      spine('denied');
      this.host.audit(owner, 'gateway.denied', { code: 'bot_not_authorized', run_ref: t.scope.run_ref, bot_ref: t.scope.bot_ref });
      return deny('bot_not_authorized');
    }
    // 5. kill switch
    if (this.host.killSwitchEngaged()) {
      spine('denied');
      this.host.audit(owner, 'gateway.denied', { code: 'kill_switch_engaged', run_ref: t.scope.run_ref, bot_ref: t.scope.bot_ref });
      return deny('kill_switch_engaged');
    }
    // 6. per-call budget reserve
    const estimate = route?.call_reserve_minor ?? DEFAULT_CALL_RESERVE_MINOR;
    const limit = this.host.budgetLimit(owner, t.scope.bot_ref);
    const ref = t.reservation_ref;
    if (!ref) return deny('budget_exhausted');
    try {
      await this.reservations.draw(owner, ref, limit, callRef, estimate);
    } catch (error) {
      if (error instanceof ControlPlaneApiError && error.code === 'reservation_closed') return deny('token_expired');
      if (!(error instanceof ControlPlaneApiError) || error.status !== 402) throw error;
      spine('denied');
      this.host.audit(owner, 'gateway.budget_exhausted', { run_ref: t.scope.run_ref, bot_ref: t.scope.bot_ref });
      // Preserve the pre-W17 gateway denial code for the original bot-only policy.
      if (!limit.caps && !this.reservations.db) return deny('budget_exhausted');
      return Response.json({ error: { code: error.code, message: error.message, details: error.details, retryable: false, recovery: error.recovery } }, { status: 402 });
    }
    if (t.revoked_at || !this.host.runActive(owner, t.scope.run_ref) || this.host.killSwitchEngaged()) {
      await this.reservations.update(owner, ref, ledger => ledger.cancelCall(ref, estimate, callRef));
      spine('denied');
      return deny(this.host.killSwitchEngaged() ? 'kill_switch_engaged' : 'token_expired');
    }
    // 7. route + real key present
    if (!route || !route.wires.includes(wire) || !route.credential_ref || !this.credentials.has(route.credential_ref)) {
      await this.reservations.update(owner, ref, ledger => ledger.cancelCall(ref, estimate, callRef));
      spine('error');
      return deny('route_not_configured');
    }
    return this.forward({ owner, t, route, wire, suffix, bodyText, model, stream, callRef, estimate, headers: req.headers });
  }

  private async forward(c: {
    owner: string; t: GatewayTokenRecord; route: GatewayRoute; wire: GatewayWire; suffix: string; bodyText: string;
    model?: string; stream: boolean; callRef: string; estimate: number; headers: Headers;
  }): Promise<Response> {
    const started = this.now();
    const upstream = new URL(c.route.upstream_base_url);
    const headers: Record<string, string> = {};
    for (const name of FORWARD_HEADERS) {
      const v = c.headers.get(name);
      if (v !== null) headers[name] = v;
    }
    const proxy = this.credentials.create({
      pluginId: 'model_gateway',
      permissions: ['secrets.ref', 'network.allowlist'],
      networkAllowlist: [upstream.hostname],
      allowPrivateTestHosts: this.opts.allowPrivateUpstream,
      ...(this.opts.fetchImpl ? { fetchImpl: this.opts.fetchImpl } : {}),
      ...(this.opts.resolver ? { resolver: this.opts.resolver } : {}),
    });
    let res: Response;
    try {
      res = await proxy.fetch({
        url: `${c.route.upstream_base_url}${c.suffix}`, method: 'POST', headers, body: c.bodyText,
        credentialRef: c.route.credential_ref, credentialHeader: c.wire === 'anthropic-messages' ? 'x-api-key' : 'authorization',
      });
    } catch (error) {
      // A proxy deny never reached the upstream; a transport failure may have, so it stays unknown.
      const reached = !(error instanceof ControlPlaneApiError);
      await this.settleCall(c, undefined, reached ? 'unknown' : 'error', this.now() - started, reached);
      return gatewayError('upstream_unavailable', 502, 'Upstream model endpoint is unavailable.', !reached, reached ? 'reconcile_required' : 'none');
    }
    const observed = this.now();
    const windows = parseRateLimitHeaders(quotaProvider(upstream.hostname), res.headers, observed);
    if (windows.length && this.routes.get(c.route.route_ref) === c.route) {
      const observations = this.headerQuota.get(c.owner) ?? new Map<string, GatewayQuotaObservation>();
      observations.set(c.route.route_ref, {
        route_ref: c.route.route_ref, ...(c.model && { model_ref: c.model }),
        observed_at: new Date(observed).toISOString(), windows,
      });
      this.headerQuota.set(c.owner, observations);
    }
    let text: string;
    try { text = await res.text(); }
    catch {
      await this.settleCall(c, undefined, 'unknown', this.now() - started, true);
      return gatewayError('upstream_unavailable', 502, 'Upstream response was interrupted.', false, 'reconcile_required');
    }
    const latency = this.now() - started;
    const contentType = res.headers.get('content-type') ?? 'application/json';
    if (res.status >= 400) {
      // Upstream error text is never echoed back (it may carry key fragments or upstream URLs).
      const uncertain = res.status >= 500 || res.status === 408 || res.status === 504;
      await this.settleCall(c, undefined, uncertain ? 'unknown' : 'error', latency, uncertain);
      return gatewayError('upstream_error', res.status === 429 ? 429 : 502, `Upstream returned HTTP ${res.status}.`, res.status === 429, uncertain ? 'reconcile_required' : 'none');
    }
    const usage = parseUpstreamUsage(text, contentType);
    await this.settleCall(c, usage, usage ? 'ok' : 'unknown', latency, true);
    return new Response(text, { status: res.status, headers: { 'content-type': contentType, 'cache-control': 'no-store' } });
  }

  private async settleCall(
    c: { owner: string; t: GatewayTokenRecord; route: GatewayRoute; model?: string; stream: boolean; callRef: string; estimate: number },
    usage: { input?: number; output?: number; cache_read?: number; reasoning?: number } | undefined,
    outcome: UsageOutcome,
    latency_ms: number,
    reached: boolean,
  ): Promise<void> {
    const rsv = c.t.reservation_ref!;
    let cost: number | undefined;
    let cost_state: UsageCostState = 'unknown';
    if (usage && c.route.price &&
      (usage.input !== undefined || c.route.price.input_per_mtok_minor === 0) &&
      (usage.output !== undefined || c.route.price.output_per_mtok_minor === 0)) {
      cost = Math.ceil(((usage.input ?? 0) * c.route.price.input_per_mtok_minor + (usage.output ?? 0) * c.route.price.output_per_mtok_minor) / 1_000_000);
      cost_state = 'estimated';
    }
    await this.reservations.update(c.owner, rsv, ledger => ledger.settleCall(rsv, c.estimate, reached ? cost : 0, c.callRef));
    const currency = this.budget.get(rsv)?.currency ?? c.route.currency;
    this.host.recordUsage(c.owner, {
      ref: c.callRef, run_ref: c.t.scope.run_ref, bot_ref: c.t.scope.bot_ref, runtime_kind: c.t.scope.runtime_kind,
      route_ref: c.route.route_ref, ...(c.model ? { model_ref: c.model } : {}),
      ...(c.t.reservation_ref ? { reservation_ref: c.t.reservation_ref } : {}),
      ...(usage?.input !== undefined ? { input_tokens: usage.input } : {}), ...(usage?.output !== undefined ? { output_tokens: usage.output } : {}),
      ...(usage?.cache_read !== undefined ? { cache_read_tokens: usage.cache_read } : {}), ...(usage?.reasoning !== undefined ? { reasoning_tokens: usage.reasoning } : {}),
      ...(cost !== undefined ? { cost_minor: cost } : {}), ...(currency ? { currency } : {}),
      cost_state, latency_ms, outcome, stream: c.stream,
    });
    this.host.recordRunEvent(c.owner, {
      run_id: c.t.scope.run_ref, kind: 'usage.reported', source: 'native', turn_id: c.callRef,
      status: outcome === 'ok' ? 'ok' : outcome === 'error' ? 'error' : 'unknown',
      tokens: usage ? { ...usage, state: 'actual' } : { state: 'unknown' },
      tool: c.model ? `model:${c.model}` : 'model', actor: { kind: 'runtime', ref: c.t.scope.runtime_kind },
    });
  }
}
