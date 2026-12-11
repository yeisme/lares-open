import { dispatchResearchRoutes } from '../research/routes.js';
import { dispatchWatcherRoutes } from '../watchers/routes.js';
import { dispatchVentureRoutes } from '../ventures/routes.js';
import { auditJournal } from '../audit/journal.js';
import { procurementKit } from '../audit/procurement-kit.js';
import { dispatchGrowthRoutes, polarWebhookRoute } from '../commerce/growth-routes.js';
import { dispatchShareRoutes, publicShare } from '../share/routes.js';
import { verifyChain, dispatchAuditExportRoutes } from '../audit/index.js';
import { projectQuotaWindows } from '../fleet/quota.js';
import { EXECUTION_LEASE_KINDS, VERIFICATION_STRATEGIES } from '../run-kernel/types.js';
import { listSkillCatalog } from '../skills/catalog.js';
import { deletePromptTemplate, getPromptTemplate, listPromptTemplates, writePromptTemplate } from '../prompts/templates.js';
import { compileBotPrompt, parseBotPromptConfig } from '../persona/prompt.js';
import { parseAssetResolveRequest } from '../../../packages/contracts/src/asset-uri.js';
import { MAX_ARTIFACT_BYTES } from '../artifacts.js';
import { dispatchAssetLibraryRoutes, governedAssetRoute, governedRegistry, resolveGovernedAsset, resolveGovernedBatch } from './asset-library-routes.js';
import { setAssetHubRegistryResolver } from '../assets-hub/uri-resolver.js';
import { listAssetPreviewSlots } from '../plugins/routes.js';
import { agentEventsFor, attachAgentEventsDb, hasAgentEventsDb, handleTriggerWebhook, dispatchAgentEventRoutes } from '../events/routes.js';
import { dispatchAuthRoutes } from '../auth/routes.js';
import { dispatchBotRoutes } from '../bots/routes.js';
import { dispatchTriageRoutes, isTriageRoute } from '../triage/routes.js';
import { dispatchTeamRoutes } from '../teams/routes.js';
import { dispatchCommerceRoutes } from '../commerce/index.js';
import {
  chatPreview,
  ControlPlane,
  ControlPlaneApiError,
  id,
  type Event,
  type KillSwitchState,
  type ReconcileOutcome,
} from '../core.js';
import { handlePreviewOriginRequest } from '../fleet/forwards.js';
import { dispatchFleetRoutes, FLEET_UPGRADED } from '../fleet/routes.js';
import { fleetEnabled, fleetFor } from '../fleet/service.js';
import { fleetWebSocketHandler } from '../fleet/terminal-ws.js';
import { dispatchImportRoutes } from '../import/routes.js';
import { dispatchLaresRoutes } from '../lares/index.js';
import { PersonalAssistantMcpServer, projectCapabilities, type JsonRpcRequest } from '../mcp.js';
import { dispatchDecisionRoutes } from '../decisions/routes.js';
import { dispatchMediaRoutes } from '../media/index.js';
import { dispatchEcosystemJobRoutes } from '../ecosystem-jobs/index.js';
import { systemMetrics } from '../observability/metrics.js';
import { dispatchOfficePlatformRoutes } from '../office-bridge.js';
import { dispatchPaneRoutes } from '../panes/index.js';
import { applyWorkspacePreset, createTodosFromHerdrThreads, PRESET_CATALOG, type WorkspacePresetId } from '../presets.js';
import { dispatchPushRoutes } from '../push/routes.js';
import { attachPushSender } from '../push/sender.js';
import { connectorInboxRoutes } from '../channels/connector-routes.js';
import { dispatchChannelRoutes } from '../channels/routes.js';
import { attachChannels } from '../channels/service.js';
import { dispatchTelegramRoutes, handleTelegramWebhookRoute } from '../channels/telegram.js';
import { dispatchMemoryRoutes } from '../memory/routes.js';
import { dispatchScenarioCrewRoutes } from '../scenarios/index.js';
import { dispatchSocialRoutes } from '../social/routes.js';
import { dispatchByokRoutes, dispatchStewardRoutes } from '../steward/routes.js';
import { runStewardFormAssist } from '../steward/form-assist.js';
import { dispatchOnboardingRoutes } from '../onboarding/routes.js';
import { stewardFor } from '../steward/service.js';
import { dispatchAcpRoutes } from '../runtime/acp-routes.js';
import { dispatchAcpAuthRoutes } from '../runtime/acp-auth-routes.js';
import { attachPiJevConfigDb, dispatchPiJevRoutes } from '../runtime/pi-jev-config.js';
import type { AcpStepEvent, AcpStepMeta } from '../runtime/event-map.js';
import { AcpRuntime } from '../runtime/acp.js';
import { McpClientManager, MCP_CLIENT_PRESETS, type McpClientUpsertInput } from '../runtime/mcp-client.js';
import { dispatchHiringRoutes } from '../hiring/index.js';
import { dispatchPackRoutes } from '../packs/routes.js';
import {
  AssetCollectorManager,
  AssetHubPersistenceStore,
  assetHubEnabled,
  dispatchAssetHubRoutes,
  FleetComputeCollector,
  StewardPatrolService,
  SubscriptionCollector,
  SubscriptionStore,
  UsageQuotaCollector,
  WorkspaceArtifactCollector,
  type AssetHubRuntime,
  type UsageQuotaSnapshot,
} from '../assets-hub/index.js';
import type { AssistantDb } from '../db/client.js';
import { dispatchResidentRoutes } from '../resident/routes.js';
import { dispatchRoutineRoutes, handleRoutineFire } from '../routines/routes.js';
import { dispatchStagedRoutes } from '../routines/staged-routes.js';
import { dispatchBudgetRoutes } from '../routines/budget-routes.js';
import { budgetsFor } from '../routines/budgets.js';
import { dispatchSetupRoutes } from '../routines/setup-routes.js';
import { dispatchQueueRoutes } from '../queue/routes.js';
import { queueFor } from '../queue/service.js';
import { dispatchStatsRoutes } from '../stats/routes.js';
import { dispatchGatewayRoutes } from '../gateway/routes.js';
import { dispatchBriefRoutes } from '../brief/routes.js';
import { dispatchExtensionRoutes } from '../extensions/routes.js';
import { dispatchProactiveRoutes } from '../proactive/http-routes.js';
import { RunCheckpointStore, recoveryCursor, parseCheckpointInput } from '../run-kernel/checkpoint.js';
import { dispatchCheckpointRoutes } from '../run-kernel/checkpoint-routes.js';
import { LoopAndBudgetGuard } from '../runtime/loop-guard.js';
import { RunKernelError } from '../run-kernel/errors.js';
import type { ReceiptGate } from '../run-kernel/receipt-gate.js';
import type { TodoAction, TodoInput, TodoProjectInput } from '../todo-types.js';
import type { TriageTargetKind } from '../triage.js';
import { dispatchUsageRoutingRoutes } from '../usage/index.js';
import { dispatchPlanRoutes } from '../plans/routes.js';
import { dispatchWorkbenchRoutes } from '../workbench/routes.js';
import { attachMobileCompanionHub } from '../mobile/companion-hub.js';
import { dispatchMobileRoutes } from '../mobile/routes.js';
import { attachWorkspaceDb, needsWorkspaceLedger, workspaceLedger } from '../workspaces/host.js';
import { standingGrantLedgers } from '../approvals/grants.js';
import { authorizeWorkspaceRequest, memoryWorkspace } from '../auth/workspace-policy.js';
import { dispatchWorkspaceRoutes, isGovernanceRoute, workspaceBody } from '../workspaces/routes.js';
import { dispatchMiraRoutes } from '../routes/mira-v7-routes.js';
import { authReadiness, resolveActorContext, resolveOwner } from './auth.js';
import {
  asyncAdmissionResponse,
  CORS_HEADERS,
  errorResponse,
  httpPerfMetrics,
  instrumentRequest,
  jsonWithCors,
  jsonWithWeakEtag,
  projectionResponse,
  projectionVersion,
  refreshRuntimeGauges,
  resolveCorsHeaders,
  resolveDefaultWebDistDir,
  tryServeStaticWeb,
  withWeakEtag,
} from './responses.js';

export function isStaticServingEnabled(): boolean {
  const raw = process.env.LARES_SERVE_STATIC?.trim().toLowerCase();
  return raw !== 'false' && raw !== '0';
}

export type ControlPlaneAssetHubRuntime = AssetHubRuntime & {
  persistence: AssetHubPersistenceStore;
};

const assetHubRuntimes = new WeakMap<ControlPlane, ControlPlaneAssetHubRuntime>();
setAssetHubRegistryResolver((control) => assetHubRuntimes.get(control)?.registry);
const mcpClientRuntimes = new WeakMap<ControlPlane, McpClientManager>();

export function mcpClientFor(control: ControlPlane): McpClientManager {
  let mgr = mcpClientRuntimes.get(control);
  if (!mgr) {
    mgr = new McpClientManager();
    mcpClientRuntimes.set(control, mgr);
  }
  return mgr;
}

export async function attachMcpClientDb(control: ControlPlane, db: AssistantDb): Promise<void> {
  await mcpClientFor(control).attach(db);
}

export function assetBoardsFor(control: ControlPlane) {
  return control.assetBoards;
}

export async function attachAssetBoardsDb(control: ControlPlane, db: AssistantDb): Promise<void> {
  await attachWorkspaceDb(control, db);
  auditJournal(control, db);
  await control.assetBoards.attach(db);
  await attachPiJevConfigDb(control, db);
  // This boot attachment receives the shared Drizzle handle before HTTP starts.
  await attachAgentEventsDb(control, db);
  if (!control.runCheckpoints.durable) control.runCheckpoints = new RunCheckpointStore(db);
}

export function assetHubFor(control: ControlPlane): ControlPlaneAssetHubRuntime {
  let runtime = assetHubRuntimes.get(control);
  if (!runtime) {
    const persistence = new AssetHubPersistenceStore();
    const registry = governedRegistry(control, persistence);
    const subscriptions = new SubscriptionStore(persistence);
    const fleetCollector = new FleetComputeCollector({
      provider: (ownerRef) => {
        const hub = fleetFor(control);
        return hub.machines(ownerRef).map((machine) => {
          const forwards = hub.forwardsList(ownerRef, { machine: machine.machine_ref });
          const listeningPorts = forwards
            .map((f) => f.remote_port)
            .filter((p) => Number.isInteger(p) && p > 0);
          return {
            node_id: machine.machine_ref,
            display_name: machine.label || machine.hostname || machine.machine_ref,
            online: machine.state === 'connected',
            ...(machine.last_sample?.disk_pct !== undefined
              ? { disk_usage_percent: machine.last_sample.disk_pct }
              : {}),
            ...(machine.last_sample?.mem_pct !== undefined
              ? { memory_usage_percent: machine.last_sample.mem_pct }
              : {}),
            ...(listeningPorts.length > 0 ? { listening_ports: listeningPorts } : {}),
            opaque_ref: `grt_fleet_${machine.machine_ref}`,
          };
        });
      },
    });
    const artifactCollector = new WorkspaceArtifactCollector({
      provider: (ownerRef) => {
        const out = [];
        for (const artifact of control.store.artifacts.values()) {
          if (artifact.owner_ref !== ownerRef) continue;
          const relativePath = artifact.collection
            ? `${artifact.collection}/${artifact.title}`
            : artifact.title;
          out.push({
            relative_path: relativePath,
            opaque_ref: `art_grant_${artifact.artifact_ref}`,
            display_name: artifact.title,
            domain: 'artifact_knowledge' as const,
            external_key: `artifact:${artifact.artifact_ref}`,
            size_bytes: artifact.size_bytes,
            ...(artifact.tags?.length ? { tags: [...artifact.tags] } : {}),
            summary: `${artifact.kind} (${artifact.mime})`,
            health_state: 'healthy' as const,
            metadata: {
              artifact_ref: artifact.artifact_ref,
              kind: artifact.kind,
              mime: artifact.mime,
              ...(artifact.bot_ref ? { bot_ref: artifact.bot_ref } : {}),
              ...(artifact.run_ref ? { run_ref: artifact.run_ref } : {}),
            },
          });
        }
        return out;
      },
    });
    const usageCollector = new UsageQuotaCollector({
      provider: (ownerRef) => {
        const snapshots: UsageQuotaSnapshot[] = [];
        const budgetSvc = budgetsFor(control);
        for (const rec of budgetSvc.list(ownerRef)) {
          const status = budgetSvc.statusOf(rec);
          const ratios: number[] = [];
          if (rec.runs_per_hour && rec.runs_per_hour > 0) {
            ratios.push(status.usage.runs_hour / rec.runs_per_hour);
          }
          if (rec.runs_per_day && rec.runs_per_day > 0) {
            ratios.push(status.usage.runs_day / rec.runs_per_day);
          }
          if (rec.tokens_per_day && rec.tokens_per_day > 0) {
            ratios.push(status.usage.tokens_known_day / rec.tokens_per_day);
          }
          const utilization = ratios.length > 0 ? Math.max(...ratios) * 100 : undefined;
          const displayName =
            rec.scope.kind === 'bot'
              ? control.store.bots.get(rec.scope.ref)?.display_name ?? rec.scope.ref
              : control.store.agentTeams.get(rec.scope.ref)?.display_name ?? rec.scope.ref;
          snapshots.push({
            quota_id: `${rec.scope.kind}:${rec.scope.ref}`,
            display_name: displayName,
            ...(rec.scope.kind === 'bot' ? { bot_ref: rec.scope.ref } : {}),
            ...(utilization !== undefined ? { budget_utilization_percent: utilization } : {}),
            total_tokens: status.usage.tokens_known_day,
          });
        }

        const usageByGroup = new Map<string, { tokens: number; hasTokens: boolean; costUsd: number; hasCost: boolean }>();
        for (const entry of control.usage.listUsage(ownerRef).entries) {
          const key = entry.provider_ref ?? entry.runtime_kind;
          const acc = usageByGroup.get(key) ?? { tokens: 0, hasTokens: false, costUsd: 0, hasCost: false };
          if (entry.input_tokens !== undefined || entry.output_tokens !== undefined) {
            acc.tokens += (entry.input_tokens ?? 0) + (entry.output_tokens ?? 0);
            acc.hasTokens = true;
          }
          if (entry.cost_minor !== undefined && (!entry.currency || entry.currency.toUpperCase() === 'USD')) {
            acc.costUsd += entry.cost_minor / 100;
            acc.hasCost = true;
          }
          usageByGroup.set(key, acc);
        }
        for (const [groupKey, acc] of usageByGroup.entries()) {
          snapshots.push({
            quota_id: `usage:${groupKey}`,
            display_name: groupKey,
            provider: groupKey,
            ...(acc.hasCost ? { spent_usd: acc.costUsd } : {}),
            ...(acc.hasTokens ? { total_tokens: acc.tokens } : {}),
          });
        }
        return snapshots;
      },
    });
    const collectors = new AssetCollectorManager(registry, [
      fleetCollector,
      artifactCollector,
      usageCollector,
      new SubscriptionCollector({ store: subscriptions }),
    ]);
    const steward = new StewardPatrolService({
      registry,
      subscriptions,
      persistence,
      executor: {
        executeCleanup: async (proposal) => {
          if (proposal.action_kind !== 'archive_artifact') return { outcome: 'unknown' as const, reason: 'executor_unsupported_action_kind' };
          if (control.store.deviceLocked.get(proposal.owner_ref) ?? false) return { outcome: 'unknown' as const, reason: 'device_locked' };
          try {
            const result = control.assetLibrary.batch(
              proposal.owner_ref,
              {
                schema: 'lares.asset_batch.v1',
                intent: 'trash',
                atomic: true,
                ops: proposal.affected_assets.map((asset) => ({
                  artifact_ref: asset.asset_ref,
                  expect: { trashed: false },
                  set: { trashed: true },
                })),
              },
              `steward_exec_${proposal.proposal_ref}`,
              false,
              () => control.assertWritable(),
            );
            if (result.failed > 0 || result.conflicts > 0 || result.applied !== proposal.affected_assets.length) return { outcome: 'unknown' as const, reason: 'batch_not_fully_applied' };
            return { outcome: 'executed' as const, run_ref: `run_${proposal.proposal_ref}`, receipt_ref: result.batch_ref };
          } catch {
            return { outcome: 'unknown' as const, reason: 'batch_failed' };
          }
        },
      },
    });
    runtime = { registry, subscriptions, collectors, steward, persistence, isDeviceLocked: (owner) => control.store.deviceLocked.get(owner) ?? false };
    assetHubRuntimes.set(control, runtime);
  }
  return runtime;
}

export async function attachAssetHubDb(control: ControlPlane, db: AssistantDb): Promise<void> {
  const runtime = assetHubFor(control);
  await runtime.persistence.attach(db, {
    hydrateAssetRecord: (record) => runtime.registry.hydrateRecord(record),
    hydrateSubscription: (item) => runtime.subscriptions.hydrate(item),
    hydrateBrief: (brief) => runtime.steward.hydrateBrief(brief),
    hydrateProposal: (proposal) => runtime.steward.hydrateProposal(proposal),
  });
}

export function checkpointsFor(control: ControlPlane): RunCheckpointStore { return control.checkpointStore(); }

const projectedControls = new WeakSet<ControlPlane>();
function attachAcpStepProjection(control: ControlPlane) {
  if (projectedControls.has(control)) return;
  projectedControls.add(control);
  // Scope enrichment to the synchronous serializer. Synthetic steps can be emitted for the
  // same run earlier in the driver's callback, during turn.started recording.
  let active: { run: string; meta: AcpStepMeta } | undefined;
  const record = control.artifacts.recordRuntimeStep.bind(control.artifacts);
  control.artifacts.recordRuntimeStep = (run, tracker, step) => {
    const meta = (step as Partial<AcpStepEvent>).acp_meta;
    const previous = active;
    active = meta && { run: run.ref, meta };
    try { record(run, tracker, step); } finally { active = previous; }
  };
  control.store.subscribers.add(event => {
    if (!['run.step_started', 'run.step_updated', 'run.step_finished'].includes(event.event_type)) return;
    const run = control.store.runs.get(event.aggregate_ref);
    if (!run || run.owner_ref !== event.correlation.owner_ref) return;
    const step = control.store.runSteps.get(run.ref)?.find(s => s.step_ref === event.data.step_ref);
    if (!step) return;
    const meta = active?.run === run.ref ? active.meta : (step as typeof step & { acp_meta?: AcpStepMeta }).acp_meta;
    if (meta) {
      const projection = { acp_meta: meta, ...meta };
      Object.assign(step, projection);
      Object.assign(event.data, projection);
    }
  });
}

async function checkpointAlias(request: Request, owner: string, run: string, encoded: string, action: string, control: ControlPlane) {
  if (request.method !== 'POST') throw new ControlPlaneApiError(405, 'method_not_allowed', 'Unsupported checkpoint method.');
  let ref: string;
  try { run = decodeURIComponent(run); ref = decodeURIComponent(encoded); }
  catch { throw new ControlPlaneApiError(400, 'invalid_argument', 'Invalid checkpoint identifier.'); }
  if (request.body) {
    const body = await request.json().catch(() => null);
    if (!body || typeof body !== 'object' || Array.isArray(body) || (body.checkpoint_ref !== undefined && body.checkpoint_ref !== ref)) {
      throw new ControlPlaneApiError(400, 'invalid_argument', 'Expected a JSON object matching the checkpoint in the URL.');
    }
  }
  const store = checkpointsFor(control);
  const headers = { 'cache-control': 'no-store' };
  if (action === 'resume') {
    const checkpoint = await store.get(owner, run, ref);
    if (!checkpoint) throw new ControlPlaneApiError(404, 'not_found', 'Run checkpoint not found.');
    const cursor = recoveryCursor(checkpoint);
    return jsonWithCors({ ok: !cursor.reconcile_required, ...(cursor.reconcile_required && { error: 'reconcile_required' }), run_id: run, checkpoint_id: ref, ...cursor,
      guard_status: checkpoint.guard_state ? LoopAndBudgetGuard.restore(checkpoint.guard_state).status() : { status: 'unknown' } }, { status: cursor.reconcile_required ? 409 : 200, headers });
  }
  control.assertWritable();
  const url = new URL(request.url);
  url.pathname = '/v1/runs/' + encodeURIComponent(run) + '/fork';
  // The browser submits a bodyless POST. Repeated clicks on the same checkpoint recover the same child.
  const forkHeaders = new Headers(request.headers);
  if (!forkHeaders.has('idempotency-key')) forkHeaders.set('idempotency-key', 'checkpoint-alias:' + ref);
  const canonical = new Request(url, { method: 'POST', headers: forkHeaders, body: JSON.stringify({ checkpoint_ref: ref }) });
  const response = await dispatchCheckpointRoutes(canonical, url, owner, { store, control });
  if (!response) throw new Error('Checkpoint fork route unavailable');
  const result = await response.json();
  return jsonWithCors({ ...result, ok: true, forked_run_id: result.run_ref, source_checkpoint_id: ref }, { status: response.status, headers });
}

export function createHttpHandler(control = new ControlPlane(), runKernelGate?: ReceiptGate) {
  auditJournal(control);
  attachAcpStepProjection(control);
  // Durable startup attaches the shared DB first. Partial HTTP hosts can still serve unrelated routes.
  if (control.runtime.persistence === 'memory' || hasAgentEventsDb(control)) agentEventsFor(control);
  return async (request: Request, server?: Bun.Server<unknown>): Promise<Response | undefined> =>
    await instrumentRequest(request, async () => {
        if (request.method === 'OPTIONS') {
          const cors = resolveCorsHeaders(request);
          return new Response(null, { status: cors.allowed ? 204 : 403, headers: cors.headers });
        }
        let url: URL;
        try {
          url = new URL(request.url);
        } catch {
          return errorResponse(new ControlPlaneApiError(400, 'invalid_argument', 'Request URL is invalid.', false, 'inspect_request'));
        }
        if (request.method === 'GET' && url.pathname === '/healthz') {
          return jsonWithCors({ status: 'ok', service: 'personal-assistant' });
        }
        if (request.method === 'GET' && url.pathname === '/metrics') {
          refreshRuntimeGauges(control);
          return new Response(`${systemMetrics.toPrometheus()}${httpPerfMetrics.toPrometheus()}`, {
            status: 200,
            headers: { ...CORS_HEADERS, 'content-type': 'text/plain; version=0.0.4; charset=utf-8', 'cache-control': 'no-store' },
          });
        }
        if (request.method === 'GET' && url.pathname === '/readyz') {
          const auth = authReadiness();
          const persistenceReady =
            control.runtime.persistence === 'memory' ||
            control.runtime.persistence === 'pglite' ||
            Boolean(process.env.DATABASE_URL);
          const nativeReady = control.paNative.probe().state === 'ready' && !control.store.killSwitches.runtime;
          const schedulerReady = !control.store.killSwitches.runtime;
          const health = systemMetrics.snapshot();
          const lagP95 = health.process.event_loop_lag_p95_ms;
          const heapRatio = health.process.heap_total_mb > 0 ? health.process.heap_used_mb / health.process.heap_total_mb : null;
          // Degraded is advisory: it never turns a ready service into blocked, but it surfaces
          // a saturated event loop or heap before requests start timing out.
          const degraded =
            (lagP95 !== null && lagP95 > 200) || (heapRatio !== null && heapRatio > 0.92);
          const readyStatus =
            auth.status === 'ready' &&
            nativeReady &&
            persistenceReady &&
            schedulerReady
              ? degraded
                ? 'degraded'
                : 'ready'
              : 'blocked';
          return jsonWithCors(
            {
              status: readyStatus,
              persistence: control.runtime.persistence,
              checks: {
                auth,
                persistence: { mode: control.runtime.persistence, status: persistenceReady ? 'ready' : 'blocked' },
                scheduler: { status: schedulerReady ? control.runtime.scheduler : 'blocked' },
                native_runtime: { status: nativeReady ? 'ready' : 'blocked', runtime_ref: 'rt_pa_native' },
                performance: {
                  status: degraded ? 'degraded' : 'ready',
                  event_loop_lag_p95_ms: lagP95,
                  heap_used_mb: health.process.heap_used_mb,
                  http_latency_p95_ms: health.http.latency_p95_ms,
                },
              },
            },
            { status: readyStatus === 'blocked' ? 503 : 200 },
          );
        }

        const previewDomain = process.env.LARES_PREVIEW_DOMAIN?.trim().toLowerCase();
        if (previewDomain) {
          const reqHost = (request.headers.get('host') ?? '').split(':')[0]!.toLowerCase();
          const suffix = `.${previewDomain}`;
          if (reqHost.endsWith(suffix)) {
            const fwdRef = reqHost.slice(0, -suffix.length);
            if (/^fwd_[A-Za-z0-9_-]+$/.test(fwdRef)) {
              const pRes = await handlePreviewOriginRequest(fleetFor(control).forwardHost(), fwdRef, request, server as never);
              return pRes ?? undefined;
            }
          }
        }

        if (url.pathname.startsWith('/s/')) return publicShare(request.method, url.pathname.slice(3), control);
        if (url.pathname === '/v1/webhooks/polar') return polarWebhookRoute(request, control);
        const isApiRoute = url.pathname.startsWith('/v1/') || url.pathname.startsWith('/api/v1/');
        if (!isApiRoute) {
          if (!isStaticServingEnabled()) {
            return jsonWithCors(
              {
                error: 'not_found',
                code: 'not_found',
                message: 'Static web serving is disabled in headless mode (LARES_SERVE_STATIC=false).',
              },
              { status: 404 },
            );
          }
          if (request.method === 'GET' || request.method === 'HEAD') {
            const staticRes = tryServeStaticWeb(url.pathname, resolveDefaultWebDistDir());
            if (staticRes) return staticRes;
          }
        }

        try {
          const triggerWebhook = await handleTriggerWebhook(request, url, control);
          if (triggerWebhook) return triggerWebhook;
          const boundLedger = standingGrantLedgers.get(control);
          const authRes = await dispatchAuthRoutes(request, url, server, boundLedger
            ? () => resolveActorContext(request, boundLedger.db, ref => control.store.deviceLocked.get(ref) === true) : undefined);
          if (authRes) return authRes;
        } catch (err) {
          if (err instanceof ControlPlaneApiError) return errorResponse(err);
          throw err;
        }

        // 例行任务 webhook：凭路由令牌（Bearer rtk_…）而非 owner 鉴权，必须早于 resolveOwner
        if (url.pathname.endsWith('/fire') && url.pathname.startsWith('/v1/routines/')) {
          const ip = (server as { requestIP?: (r: Request) => { address: string } | null }).requestIP?.(request)?.address;
          const fired = await handleRoutineFire(request, url, ip, control);
          if (fired) return fired;
        }

        // herdr 镜像标签页的回写：只收本机请求，凭每线程令牌定位 owner 与 Bot，按普通 Bot 消息投递
        if (request.method === 'POST' && url.pathname === '/v1/acp-mirror/input') {
          const ip = (server as { requestIP?: (r: Request) => { address: string } | null }).requestIP?.(request)?.address ?? '';
          if (!/^(127\.|::1$|::ffff:127\.)/.test(ip)) return jsonWithCors({ error: 'forbidden', message: 'mirror input is loopback-only' }, { status: 403 });
          const bound = control.acpMirror?.resolveInput(request.headers.get('x-lares-mirror-token'));
          if (!bound) return jsonWithCors({ error: 'mirror_token_invalid', message: '回写令牌无效或已失效' }, { status: 401 });
          try {
            const input = (await request.json().catch(() => undefined)) as { body?: unknown } | undefined;
            if (!input || typeof input.body !== 'string' || new TextEncoder().encode(input.body).byteLength > 64 * 1024) {
              return jsonWithCors({ error: 'invalid_body', message: 'body must be a UTF-8 string no longer than 64KiB' }, { status: 400 });
            }
            const result = control.sendBotMessage(bound.owner, bound.botRef, { body: input.body }, request.headers.get('idempotency-key') ?? undefined);
            return jsonWithCors({ message_ref: result.message.message_ref, bot_ref: bound.botRef }, { status: 202 });
          } catch (err) {
            if (err instanceof ControlPlaneApiError) return errorResponse(err);
            throw err;
          }
        }

        // Telegram Board webhook：凭 X-Telegram-Bot-Api-Secret-Token（timingSafeEqual）与 allowed_chat_ids 鉴权，早于 resolveOwner
        const telegramWebhookRes = await handleTelegramWebhookRoute(request, url, control);
        if (telegramWebhookRes) return telegramWebhookRes;

        let owner: string;
        let actor: Awaited<ReturnType<typeof resolveActorContext>> | undefined;
        try {
          const governance = isGovernanceRoute(url.pathname);
          const triage = isTriageRoute(url.pathname);
          if (needsWorkspaceLedger(control, triage || governance || url.searchParams.has('workspace_ref') || request.headers.has('x-workspace-ref'))) {
            const ledger = await workspaceLedger(control);
            const input = governance ? await workspaceBody(request) : {};
            actor = await resolveActorContext(request, ledger.db, ref => ledger.deviceLocked(ref), input.workspace_ref);
            owner = actor.owner_ref;
            if (triage) return await dispatchTriageRoutes(request, url, actor, ledger.db, () => control.assertWritable());
            if (governance) {
              if (request.method !== 'GET' && request.method !== 'HEAD') control.assertWritable();
              return await dispatchWorkspaceRoutes(request, url, actor, ledger, input);
            }
            if (!governedAssetRoute(url.pathname)) await authorizeWorkspaceRequest(request, url.pathname, actor, ledger.db, control.store);
          } else {
            // Memory-only legacy hosts keep their private owner partitions until a workspace is selected.
            owner = resolveOwner(request);
            if (owner.startsWith('/workspace/')) throw new ControlPlaneApiError(403, 'forbidden', 'A workspace partition requires membership.');
          }
        } catch (err) {
          if (err instanceof ControlPlaneApiError) {
            if (err.status === 403) {
              const principal = actor?.user_ref ?? String(err.details?.principal ?? 'unknown');
              const workspace = actor?.workspace_ref ?? String(err.details?.workspace_ref ?? 'unknown');
              control.store.emit('workspace.access_denied', workspace, { owner_ref: actor?.owner_ref ?? principal },
                { outcome: 'denied', summary: err.message, reason: err.code, workspace_ref: workspace,
                  actor: { kind: actor?.actor_kind === 'bot_actor' ? 'bot' : 'user', ref: actor?.actor_ref, label: principal } });
            }
            return errorResponse(err);
          }
          throw err;
        }

        const body = async () => await request.json().catch(() => ({}));
        const idempotencyKey = request.headers.get('idempotency-key') ?? undefined;
        const ifMatch = request.headers.get('if-match') ?? undefined;

        try {
          if (request.method === 'GET' && url.pathname === '/v1/system/metrics') {
            const wantsPrometheus =
              url.searchParams.get('format') === 'prometheus' ||
              (request.headers.get('accept') ?? '').includes('text/plain');
            // Gauges that only the live control plane can observe are refreshed here so the
            // snapshot is consistent with what the endpoint reports, including on first call.
            refreshRuntimeGauges(control);
            if (wantsPrometheus) {
              return new Response(`${systemMetrics.toPrometheus()}${httpPerfMetrics.toPrometheus()}`, {
                status: 200,
                headers: { ...CORS_HEADERS, 'content-type': 'text/plain; version=0.0.4; charset=utf-8', 'cache-control': 'no-store' },
              });
            }
            return jsonWithCors(systemMetrics.snapshot(), { headers: { 'cache-control': 'no-store' } });
          }
          if (request.method === 'GET' && url.pathname === '/v1/capabilities') {
            const caps = projectCapabilities(control, owner);
            return jsonWithWeakEtag(request, caps, { headers: { 'x-projection-version': caps.projection_version } });
          }
          const eventRes = await dispatchAgentEventRoutes(request, url, owner, control, server);
          if (eventRes) return eventRes;
          // Mira Studio v7: /v1|/api/v1/{quota/agents,git/*,ide/*,mira/*} (real git/ripgrep, owner-scoped).
          const miraRes = await dispatchMiraRoutes(request, url, owner, control, server);
          if (miraRes) return miraRes;
          const workbenchRes = dispatchWorkbenchRoutes(request, url, owner, control, server ?? { timeout() {} });
          if (workbenchRes) return workbenchRes;
          const mobileRes = await dispatchMobileRoutes(request, url, owner, control, server ?? { timeout() {} });
          if (mobileRes) return mobileRes;
          const planRes = await dispatchPlanRoutes(request, url, owner, control);
          if (planRes) return request.method === 'GET' ? await withWeakEtag(request, planRes) : planRes;
          if (request.method === 'GET' && url.pathname === '/v1/queue') {
            const items = [...control.store.runs.values()]
              .filter((run) => run.owner_ref === owner && ['accepted', 'running', 'waiting_approval', 'unknown', 'reconcile_required'].includes(run.status))
              .map((run) => ({
                queue_item_id: run.ref,
                owner_ref: owner,
                lane_ref: run.team_ref ? `team:${run.team_ref}` : run.bot_ref ? `bot:${run.bot_ref}` : 'control-plane',
                item_kind: 'run',
                status: run.status === 'accepted' ? 'queued' : run.status,
                priority: run.role === 'lead' ? 100 : 70,
                available_at: run.created_at,
                created_at: run.created_at,
                updated_at: run.updated_at,
                run_ref: run.ref,
                team_ref: run.team_ref,
                bot_ref: run.bot_ref,
              }));
            return projectionResponse(request, 'queue', projectionVersion(control, owner, 'queue'), {
              items,
              ...queueFor(control).lanes(owner),
              counts: {
                total: items.length,
                queued: items.filter((item) => item.status === 'queued').length,
                running: items.filter((item) => item.status === 'running').length,
                waiting_approval: items.filter((item) => item.status === 'waiting_approval').length,
                unknown: items.filter((item) => item.status === 'unknown' || item.status === 'reconcile_required').length,
              },
            });
          }
          if (request.method === 'POST' && url.pathname === '/v1/goals') {
            return jsonWithCors(control.createGoal(owner, await body(), idempotencyKey), { status: 201 });
          }
          if (request.method === 'GET' && url.pathname === '/v1/goals') {
            return jsonWithCors([...control.store.goals.values()].filter((g) => g.owner_ref === owner));
          }
          const goalMatch = url.pathname.match(/^\/v1\/goals\/([^/]+)$/);
          if (goalMatch && request.method === 'GET') {
            const goal = control.getGoal(owner, goalMatch[1]);
            return goal ? jsonWithCors(goal) : jsonWithCors({ error: 'not_found' }, { status: 404 });
          }
          if (goalMatch && request.method === 'PATCH') {
            return jsonWithCors(control.updateGoal(owner, decodeURIComponent(goalMatch[1]), await body(), ifMatch));
          }
          const observationMatch = url.pathname.match(/^\/v1\/goals\/([^/]+)\/observations$/);
          if (observationMatch && request.method === 'POST') {
            const observation = control.addObservation(owner, observationMatch[1], await body());
            return observation
              ? jsonWithCors(observation, { status: 201 })
              : jsonWithCors({ error: 'not_found' }, { status: 404 });
          }
          const runsMatch = url.pathname.match(/^\/v1\/goals\/([^/]+)\/runs$/);
          if (runsMatch && request.method === 'GET') {
            return control.getGoal(owner, runsMatch[1])
              ? jsonWithCors(control.listRuns(owner, runsMatch[1]))
              : jsonWithCors({ error: 'not_found' }, { status: 404 });
          }
          const completeMatch = url.pathname.match(/^\/v1\/goals\/([^/]+)\/complete$/);
          if (completeMatch && request.method === 'POST') {
            const result = control.completeGoal(owner, completeMatch[1], await body());
            return result ? jsonWithCors(result) : jsonWithCors({ error: 'not_found' }, { status: 404 });
          }
          const commitmentMatch = url.pathname.match(/^\/v1\/goals\/([^/]+)\/commitment$/);
          if (commitmentMatch && request.method === 'GET') {
            const goal = control.getGoal(owner, commitmentMatch[1]);
            const commitment = control.getCommitment(owner, commitmentMatch[1]);
            return goal
              ? jsonWithCors(commitment ?? { status: 'open', goal_ref: goal.ref, next_action: 'inspect_goal' })
              : jsonWithCors({ error: 'not_found' }, { status: 404 });
          }
          if (request.method === 'POST' && url.pathname === '/v1/internal/tick') {
            return jsonWithCors(await control.tick(owner));
          }
          const runMatch = url.pathname.match(/^\/v1\/runs\/([^/]+)$/);
          if (runMatch && request.method === 'GET') {
            const run = control.store.runs.get(runMatch[1]);
            return run?.owner_ref === owner ? jsonWithCors(control.projectRun(run)) : jsonWithCors({ error: 'not_found' }, { status: 404 });
          }
          const runStepsMatch = url.pathname.match(/^\/v1\/runs\/([^/]+)\/steps$/);
          if (runStepsMatch && request.method === 'GET') {
            return jsonWithCors(control.listRunSteps(owner, runStepsMatch[1]));
          }
          const kernelReceiptMatch = url.pathname.match(/^\/v1\/run-kernel\/runs\/([^/]+)\/receipt$/);
          if (kernelReceiptMatch && request.method === 'POST') {
            if (!runKernelGate) return jsonWithCors({ error: 'run_kernel_unavailable' }, { status: 503 });
            const raw = await body();
            if (!raw || typeof raw.command_ref !== 'string' || typeof raw.payload_digest !== 'string') throw new ControlPlaneApiError(400, 'invalid_argument', 'Command identity required.');
            const common = { owner_ref: owner, run_ref: decodeURIComponent(kernelReceiptMatch[1]!),
              claim: { command_ref: raw.command_ref, payload_digest: raw.payload_digest, ...(Number.isInteger(raw.exit_code) && { exit_code: raw.exit_code }),
                ...(typeof raw.receipt_ref === 'string' && { receipt_ref: raw.receipt_ref }) }, ...(Number.isFinite(raw.timeout_ms) && { timeout_ms: raw.timeout_ms }) };
            try {
              let result;
              if (raw.lease_ref !== undefined || raw.verification_strategy !== undefined) {
                if (typeof raw.lease_ref !== 'string' || !VERIFICATION_STRATEGIES.includes(raw.verification_strategy)) throw new ControlPlaneApiError(400, 'invalid_argument', 'Execution lease and verification strategy required.');
                result = await runKernelGate.verify({ ...common, lease_ref: raw.lease_ref, verification_strategy: raw.verification_strategy, ...('output' in raw && { output: raw.output }) });
              } else {
                if (typeof raw.worktree_ref !== 'string' || typeof raw.command !== 'string' || !Array.isArray(raw.argv) || !raw.argv.every((v: unknown) => typeof v === 'string')) throw new ControlPlaneApiError(400, 'invalid_argument', 'Worktree, command and argv required.');
                result = await runKernelGate.verify({ ...common, worktree_ref: raw.worktree_ref, acceptance: { command: raw.command, argv: raw.argv } });
              }
              return jsonWithCors(result, { status: result.decision === 'reconcile_required' ? 409 : 200 });
            } catch (error) { if (error instanceof RunKernelError) return jsonWithCors({ error: error.code, message: error.message }, { status: error.code === 'owner_not_found' ? 404 : 409 }); throw error; }
          }
          const kernelReconcileMatch = url.pathname.match(/^\/v1\/run-kernel\/runs\/([^/]+)\/reconcile$/);
          if (kernelReconcileMatch && request.method === 'POST') {
            if (!runKernelGate) return jsonWithCors({ error: 'run_kernel_unavailable' }, { status: 503 });
            const raw = (await body()) as { opaque_refs?: unknown };
            const opaqueRefs = Array.isArray(raw.opaque_refs) ? raw.opaque_refs.filter((v): v is string => typeof v === 'string').slice(0, 32) : [];
            try {
              const run = decodeURIComponent(kernelReconcileMatch[1]!);
              const result = await runKernelGate.reconcile(owner, run, opaqueRefs);
              if (result.outcome !== 'insufficient') await checkpointsFor(control).settleCommand(owner, run, result.evidence.command_ref,
                result.evidence.evidence_ref, result.outcome === 'effect_confirmed' ? 'acked' : 'failed');
              return jsonWithCors(result);
            }
            catch (error) { if (error instanceof RunKernelError) return jsonWithCors({ error: error.code, message: error.message }, { status: error.code === 'owner_not_found' ? 404 : 409 }); throw error; }
          }
          const assetLibraryRes = await dispatchAssetLibraryRoutes(request, url, owner, control, assetHubFor(control).steward, actor);
          if (assetLibraryRes) return assetLibraryRes;
          if (request.method === 'POST' && url.pathname === '/v1/artifacts') {
            // 先看声明长度，超限直接 413，不读请求体
            const declared = Number(request.headers.get('content-length') ?? NaN);
            if (Number.isFinite(declared) && declared > MAX_ARTIFACT_BYTES) {
              throw new ControlPlaneApiError(413, 'artifact_too_large', 'Artifact exceeds max_artifact_bytes.');
            }
            const bytes = new Uint8Array(await request.arrayBuffer());
            let title = request.headers.get('x-artifact-title') ?? undefined;
            if (title) {
              try {
                title = decodeURIComponent(title);
              } catch {
                throw new ControlPlaneApiError(400, 'invalid_argument', 'X-Artifact-Title must be URI-encoded.');
              }
            }
            const result = control.uploadArtifact(owner, { bytes, mime: request.headers.get('content-type') ?? '', title }, idempotencyKey);
            return jsonWithCors({ artifact: result.artifact, replayed: result.replayed }, { status: result.replayed ? 200 : 201 });
          }
          if (request.method === 'GET' && url.pathname === '/v1/artifacts/spatial-index') {
            const q = Object.fromEntries(url.searchParams.entries());
            return jsonWithCors(
              control.artifacts.spatialIndex(owner, control.store.deviceLocked.get(owner) ?? false, q),
            );
          }
          if (request.method === 'GET' && url.pathname === '/v1/artifacts') {
            const q = Object.fromEntries(url.searchParams.entries());
            return jsonWithCors(control.artifacts.list(owner, control.store.deviceLocked.get(owner) ?? false, q));
          }
          const artifactThumbMatch = url.pathname.match(/^\/v1\/artifacts\/([^/]+)\/thumb$/);
          if (artifactThumbMatch && (request.method === 'GET' || request.method === 'HEAD')) {
            const rawWidth = url.searchParams.get('w') ?? url.searchParams.get('width');
            const parsedWidth = rawWidth !== null && rawWidth !== '' ? Number(rawWidth) : undefined;
            if (rawWidth !== null && rawWidth !== '' && (!Number.isFinite(parsedWidth!) || parsedWidth! <= 0)) {
              throw new ControlPlaneApiError(400, 'invalid_argument', 'w must be a positive number.');
            }
            const res = control.artifacts.thumbnail(
              owner,
              decodeURIComponent(artifactThumbMatch[1]!),
              control.store.deviceLocked.get(owner) ?? false,
              parsedWidth,
            );
            return request.method === 'HEAD' ? new Response(null, { status: res.status, headers: res.headers }) : res;
          }
          const artifactContentMatch = url.pathname.match(/^\/v1\/artifacts\/([^/]+)\/content$/);
          if (artifactContentMatch && (request.method === 'GET' || request.method === 'HEAD')) {
            const res = control.artifacts.content(owner, artifactContentMatch[1], control.store.deviceLocked.get(owner) ?? false, request.headers.get('range'));
            return request.method === 'HEAD' ? new Response(null, { status: res.status, headers: res.headers }) : res;
          }
          if (request.method === 'POST' && url.pathname === '/v1/assets/resolve') {
            const rawBody = await body();
            if (rawBody && typeof rawBody === 'object' && 'uri' in rawBody) return jsonWithCors(await resolveGovernedAsset(request, owner, control, actor, rawBody));
            const parsedReq = parseAssetResolveRequest(rawBody);
            if (!parsedReq.ok) {
              throw new ControlPlaneApiError(400, 'invalid_argument', parsedReq.reason, false, 'fix_input', undefined, {
                issues: parsedReq.issues,
              });
            }
            const resolved = await resolveGovernedBatch(request, owner, control, actor, parsedReq.value.uris, rawBody?.workspace_ref);
            if (parsedReq.value.include_excerpt === false) {
              return jsonWithCors({
                ...resolved,
                items: resolved.items.map(({ excerpt: _e, ...rest }) => rest),
              });
            }
            return jsonWithCors(resolved);
          }
          if (request.method === 'GET' && url.pathname === '/v1/asset-preview-slots') {
            return jsonWithCors(listAssetPreviewSlots(control, owner));
          }
          const artifactMatch = url.pathname.match(/^\/v1\/artifacts\/([^/]+)$/);
          if (artifactMatch && request.method === 'GET') {
            const a = control.artifacts.require(owner, artifactMatch[1]);
            return jsonWithCors(control.artifacts.project(a, control.store.deviceLocked.get(owner) ?? false));
          }
          if (artifactMatch && request.method === 'PATCH') {
            const reqBody = (await body()) as {
              tags?: string[];
              collection?: string | null;
              note?: string | null;
              todo_ref?: string | null;
              thread_ref?: string | null;
              seen?: boolean;
            };
            const parsedIfMatch = ifMatch ? Number(ifMatch.replace(/^W\//i, '').replace(/^"|"$/g, '').trim()) : undefined;
            const artifact = control.artifacts.patch(
              owner,
              decodeURIComponent(artifactMatch[1]),
              reqBody,
              parsedIfMatch,
              control.store.deviceLocked.get(owner) ?? false,
            );
            return jsonWithCors({ artifact });
          }
          const reconcileMatch = url.pathname.match(/^\/v1\/runs\/([^/]+)\/reconcile$/);
          if (reconcileMatch && request.method === 'POST') {
            const run = await control.reconcile(owner, reconcileMatch[1]);
            return run
              ? jsonWithCors({ ...run, outcome: run.reconcile_outcome ?? 'confirmed_succeeded' })
              : jsonWithCors({ error: 'not_found' }, { status: 404 });
          }
          const approvalMatch = url.pathname.match(/^\/v1\/runs\/([^/]+)\/approval$/);
          if (approvalMatch && request.method === 'POST') {
            const reqBody = (await body()) as { subagent_label?: string };
            const approval = control.requestApproval(owner, decodeURIComponent(approvalMatch[1]), reqBody.subagent_label);
            return approval
              ? jsonWithCors(approval, { status: 201 })
              : jsonWithCors({ error: 'not_found' }, { status: 404 });
          }
          const approvalDecisionMatch = url.pathname.match(/^\/v1\/approvals\/([^/]+)$/);
          if (approvalDecisionMatch && request.method === 'POST') {
            const input = (await body()) as { decision?: 'approved'|'denied'; feedback?: string; payload_digest?: string; expected_revision?: number };
            if (input.decision !== 'approved' && input.decision !== 'denied') {
              return jsonWithCors({ error: 'invalid_decision' }, { status: 400 });
            }
            const approval = control.decideApproval(
              owner,
              decodeURIComponent(approvalDecisionMatch[1]),
              input.decision,
              input.feedback,
              { expected_digest: input.payload_digest, expected_revision: input.expected_revision, idempotencyKey },
            );
            if (!approval) return jsonWithCors({ error: 'not_found' }, { status: 404 });
            return jsonWithCors({ ...approval, approval_ref: approval.ref });
          }
          if (request.method === 'GET' && url.pathname === '/v1/proposals') {
            const status = url.searchParams.get('status') ?? undefined;
            return jsonWithCors({ proposals: control.listProposals(owner, status) });
          }
          const proposalDecideMatch = url.pathname.match(/^\/v1\/proposals\/([^/]+)\/decision$/);
          if (proposalDecideMatch && request.method === 'POST') {
            const result = await control.decideProposal(
              owner,
              decodeURIComponent(proposalDecideMatch[1]),
              (await body()) as { kind?: string; option_id?: string; reason?: string },
              idempotencyKey,
              ifMatch,
            );
            return jsonWithCors(result);
          }
          const workspace = actor?.workspace_ref ?? memoryWorkspace(owner);
          if (url.pathname === '/v1/audit/procurement-kit' && request.method === 'GET') return Response.json(await procurementKit(control, owner, workspace));
          if (url.pathname.startsWith('/v1/commercial/')) {
            const growth = await dispatchGrowthRoutes(request, url.pathname, owner, control);
            if (growth) return growth;
          }
          if (url.pathname === '/v1/shares' || url.pathname.startsWith('/v1/shares/')) {
            const shares = await dispatchShareRoutes(request, url.pathname, owner, control);
            if (shares) return shares;
          }
          if (request.method === 'GET' && url.pathname === '/v1/audit/export') {
            if (actor?.device_locked || control.store.deviceLocked.get(owner)) throw new ControlPlaneApiError(423, 'device_locked', 'Unlock to export audit detail.');
            const response = await dispatchAuditExportRoutes(request, url, { owner_ref: owner, workspace_ref: workspace }, scope => auditJournal(control).read(scope));
            if (response) for (const [name, value] of Object.entries(resolveCorsHeaders(request).headers)) response.headers.set(name, value);
            return response;
          }
          if (request.method === 'GET' && url.pathname === '/v1/budgets/reservations') {
            return jsonWithCors({ reservations: await control.gateway.reservations.list(owner, workspace) });
          }
          const reconcile = /^\/v1\/budgets\/reservations\/([^/]+)\/reconcile$/.exec(url.pathname);
          if (request.method === 'POST' && reconcile) {
            control.assertWritable();
            if (actor?.device_locked || control.store.deviceLocked.get(owner)) throw new ControlPlaneApiError(423, 'device_locked', 'Unlock to reconcile.');
            await control.usage.settle();
            const reservation = await control.gateway.reservations.reconcile(owner, workspace, decodeURIComponent(reconcile[1]!),
              control.gateway.reservations.db ? [] : control.usage.listUsage(owner).entries);
            return jsonWithCors({ reservation });
          }
          if (request.method === 'GET' && url.pathname === '/v1/audit') {
            const limitRaw = url.searchParams.get('limit');
            const limit = limitRaw !== null && limitRaw !== '' ? Number(limitRaw) : undefined;
            return jsonWithCors(
              { ...control.queryAudit(owner, {
                cursor: url.searchParams.get('cursor') ?? undefined,
                actor: url.searchParams.get('actor') ?? undefined,
                actor_ref: url.searchParams.get('actor_ref') ?? undefined,
                aggregate: url.searchParams.get('aggregate') ?? undefined,
                type: url.searchParams.get('type') ?? undefined,
                since: url.searchParams.get('since') ?? undefined,
                until: url.searchParams.get('until') ?? undefined,
                ...(limit !== undefined ? { limit } : {}),
              }), verification: verifyChain(await auditJournal(control).read({ owner_ref: owner, workspace_ref: workspace })) },
            );
          }
          if (request.method === 'POST' && url.pathname === '/v1/system/migrate') {
            const input = (await body()) as { from?: unknown; source_dir?: unknown; dry_run?: unknown };
            if (input.from !== 'hermes' && input.from !== 'openclaw') {
              throw new ControlPlaneApiError(400, 'invalid_argument', 'from must be hermes or openclaw.');
            }
            const report = control.migrateLegacy(owner, {
              from: input.from,
              sourceDir: typeof input.source_dir === 'string' ? input.source_dir : undefined,
              dryRun: input.dry_run === true,
              idempotencyKey,
            });
            return jsonWithCors(report, { status: report.replayed ? 200 : 201 });
          }
          const stopMatch = url.pathname.match(/^\/v1\/runs\/([^/]+)\/stop$/);
          if (stopMatch && request.method === 'POST') {
            const run = await control.stopRun(owner, decodeURIComponent(stopMatch[1]));
            return run ? jsonWithCors(run) : jsonWithCors({ error: 'not_found' }, { status: 404 });
          }
          const steerMatch = url.pathname.match(/^\/v1\/runs\/([^/]+)\/steer$/);
          if (steerMatch && request.method === 'POST') {
            const result = await control.steerRun(owner, decodeURIComponent(steerMatch[1]), await body(), idempotencyKey);
            return jsonWithCors(result, { status: 200 });
          }
          const waitMatch = url.pathname.match(/^\/v1\/runs\/([^/]+)\/wait$/);
          if (waitMatch && request.method === 'POST') {
            return jsonWithCors(await control.waitRun(owner, decodeURIComponent(waitMatch[1]), await body()));
          }
          const treeMatch = url.pathname.match(/^\/v1\/runs\/([^/]+)\/tree$/);
          if (treeMatch && request.method === 'GET') {
            return jsonWithCors(control.getRunTree(owner, decodeURIComponent(treeMatch[1])));
          }
          const handoffMatch = url.pathname.match(/^\/v1\/runs\/([^/]+)\/handoff$/);
          if (handoffMatch && request.method === 'POST') {
            const result = await control.handoffSubagent(owner, decodeURIComponent(handoffMatch[1]), await body(), idempotencyKey);
            return jsonWithCors(result, { status: result.replayed ? 200 : 201 });
          }
          // Team 世界（/v1/agent-teams*、/v1/teams/*、/v1/swarm/situational-brief）；先于 MCP 目录
          const teamRes = await dispatchTeamRoutes(request, url, owner, control, actor);
          if (teamRes) return teamRes;
          // MCP Action Catalog discovery routes
          if (request.method === 'GET' && url.pathname === '/v1/mcp/actions') {
            const q = url.searchParams.get('q') ?? undefined;
            const domain = url.searchParams.get('domain') ?? undefined;
            return jsonWithCors({
              schema_version: 'assistant.action_catalog.v1',
              actions: control.listActionCatalog(q, domain),
            });
          }
          if (request.method === 'POST' && url.pathname === '/v1/mcp') {
            const mcp = new PersonalAssistantMcpServer(control, owner);
            const rpcResp = await mcp.handleRpc((await body()) as JsonRpcRequest, owner);
            return rpcResp ? jsonWithCors(rpcResp) : new Response(null, { status: 204, headers: CORS_HEADERS });
          }
          // External MCP Client routes (owner-scoped, secrets redacted)
          if (request.method === 'GET' && url.pathname === '/v1/mcp-client/servers') {
            const servers = mcpClientFor(control).listServers(owner);
            return jsonWithCors({
              servers,
              items: servers,
              presets: Object.values(MCP_CLIENT_PRESETS),
              total: servers.length,
            });
          }
          if (request.method === 'POST' && url.pathname === '/v1/mcp-client/import-json') {
            control.assertWritable();
            const rawText = await request.text();
            let parsedBody: unknown;
            try {
              parsedBody = rawText.trim() ? JSON.parse(rawText) : {};
            } catch {
              throw new ControlPlaneApiError(400, 'invalid_argument', 'Request body must be valid JSON.');
            }
            const payload =
              parsedBody && typeof parsedBody === 'object' && !Array.isArray(parsedBody)
                ? ((parsedBody as Record<string, unknown>).raw_json ??
                  (parsedBody as Record<string, unknown>).json ??
                  parsedBody)
                : parsedBody;
            const mgr = mcpClientFor(control);
            const result = mgr.importMcpJson(owner, payload);
            await mgr.settle();
            return jsonWithCors(result);
          }
          const mcpClientProbeMatch = url.pathname.match(/^\/v1\/mcp-client\/servers\/([^/]+)\/probe$/);
          if (mcpClientProbeMatch && request.method === 'POST') {
            const input = (await body()) as { timeout_ms?: unknown };
            const timeoutMs = typeof input.timeout_ms === 'number' ? input.timeout_ms : undefined;
            const mgr = mcpClientFor(control);
            const result = await mgr.probeAndListTools(owner, decodeURIComponent(mcpClientProbeMatch[1]!), timeoutMs);
            await mgr.settle();
            return jsonWithCors(result);
          }
          const mcpClientServerMatch = url.pathname.match(/^\/v1\/mcp-client\/servers\/([^/]+)$/);
          if (mcpClientServerMatch && request.method === 'PUT') {
            control.assertWritable();
            const rawInput = (await body()) as Record<string, unknown>;
            const mgr = mcpClientFor(control);
            const view = mgr.upsertServer(owner, {
              ...(rawInput as McpClientUpsertInput),
              server_ref: decodeURIComponent(mcpClientServerMatch[1]!),
            });
            await mgr.settle();
            return jsonWithCors(view);
          }
          if (mcpClientServerMatch && request.method === 'DELETE') {
            control.assertWritable();
            const mgr = mcpClientFor(control);
            const result = mgr.deleteServer(owner, decodeURIComponent(mcpClientServerMatch[1]!));
            await mgr.settle();
            return jsonWithCors(result);
          }
          if (request.method === 'POST' && url.pathname === '/v1/application/command') {
            const input = (await body()) as { action?: unknown; params?: unknown; payload_digest?: unknown };
            const mcp = new PersonalAssistantMcpServer(control, owner);
            const payload = await mcp.execute(owner, {
              action: typeof input.action === 'string' ? input.action : '',
              params: input.params && typeof input.params === 'object' && !Array.isArray(input.params) ? input.params as Record<string, unknown> : {},
              idempotency_key: idempotencyKey,
              confirm_digest: request.headers.get('x-confirm-digest') ?? undefined,
              payload_digest: typeof input.payload_digest === 'string' ? input.payload_digest : undefined,
            });
            const canonicalPayload = payload as { status: string; canonical_result?: { status?: string } };
            return jsonWithCors(payload, { status: canonicalPayload.status === 'failed' ? 400 : canonicalPayload.canonical_result?.status === 'replayed' ? 200 : 202 });
          }
          // Herdr Core & Templates routes
          if (request.method === 'GET' && url.pathname === '/v1/herdr/templates') {
            return jsonWithCors({ templates: control.listHerdrTemplates() });
          }
          if (request.method === 'POST' && url.pathname === '/v1/herdr/events') {
            return jsonWithCors(control.ingestHerdrEvent(owner, await body()));
          }
          const herdrControllerMatch = url.pathname.match(/^\/v1\/herdr\/panes\/([^/]+)\/(takeover|handback)$/);
          if (herdrControllerMatch && request.method === 'POST') {
            const input = (await body()) as { expected_controller_owner?: unknown };
            const expected = typeof input.expected_controller_owner === 'string' ? input.expected_controller_owner : '';
            const key = idempotencyKey ?? '';
            const paneId = decodeURIComponent(herdrControllerMatch[1]!);
            const result = herdrControllerMatch[2] === 'takeover'
              ? control.takeoverHerdrPane(owner, paneId, expected, key)
              : control.handbackHerdrPane(owner, paneId, expected, key);
            return jsonWithCors(result);
          }
          // Worktree & Checkpoint routes
          if (request.method === 'GET' && url.pathname === '/v1/worktrees') {
            return jsonWithCors({ worktrees: control.worktrees.listLeases(owner) });
          }
          if (request.method === 'POST' && url.pathname === '/v1/worktrees') {
            const result = control.createWorktree(owner, await body(), idempotencyKey);
            return jsonWithCors(result, { status: result.replayed ? 200 : 201 });
          }
          const wtActionMatch = url.pathname.match(/^\/v1\/worktrees\/([^/]+)\/(release|cleanup)$/);
          if (wtActionMatch && request.method === 'POST') {
            const wtRef = decodeURIComponent(wtActionMatch[1]);
            if (wtActionMatch[2] === 'release') {
              return jsonWithCors(control.releaseWorktree(owner, wtRef, await body()));
            }
            return jsonWithCors(control.cleanupWorktree(owner, wtRef, await body()));
          }
          const alias = /^[/]v1[/]runs[/]([^/]+)[/]checkpoints[/]([^/]+)[/](resume|fork)$/.exec(url.pathname);
          if (alias) return await checkpointAlias(request, owner, alias[1], alias[2], alias[3], control);
          const kernelCheckpoint = /^[/]v1[/]runs[/]([^/]+)[/](checkpoints|resume|fork|guard-status)$/.exec(url.pathname);
          if (kernelCheckpoint) {
            const [, runId, action] = kernelCheckpoint;
            if (action === 'checkpoints' && request.method === 'POST') {
              control.assertWritable();
              const raw = await body();
              let run: string;
              try { run = decodeURIComponent(runId); } catch { throw new ControlPlaneApiError(400, 'invalid_argument', 'Invalid run identifier.'); }
              if (!raw || (raw.lease_kind !== undefined && !EXECUTION_LEASE_KINDS.includes(raw.lease_kind))) throw new ControlPlaneApiError(400, 'invalid_argument', 'Unknown execution lease kind.');
              const productRun = control.store.runs.get(run);
              const hostHook = raw.lease_kind === 'host_worktree';
              const snapshot = hostHook && raw.step === undefined && productRun?.owner_ref === owner
                ? control.runTurnSnapshot(productRun, productRun.summary ? [{ role: 'assistant', content: productRun.summary }] : [])
                : parseCheckpointInput(owner, run, raw);
              const store = checkpointsFor(control);
              if (productRun?.owner_ref !== owner && !(await store.list(owner, run, 1)).length) throw new ControlPlaneApiError(404, 'not_found', 'Run not found.');
              if (hostHook) {
                if (!idempotencyKey) throw new ControlPlaneApiError(400, 'idempotency_key_required', 'Git capture requires an Idempotency-Key.');
                if (!productRun?.worktree_ref || productRun.worktree_mode !== 'isolated_worktree') throw new ControlPlaneApiError(409, 'worktree_lease_required', 'Git capture requires a bound host worktree.');
              }
              // Metadata-only Git captures can reuse the snapshot already written at this revision.
              const current = hostHook && raw.step === undefined ? (await store.list(owner, run, 1))[0] : undefined;
              const checkpoint = current?.step === snapshot.step ? current : await store.saveRecoveredStep(snapshot);
              if (raw.lease_kind === 'host_worktree') {
                const git = control.createRunCheckpoint(owner, run, { label: raw.label }, idempotencyKey);
                return jsonWithCors({ ...git, step_checkpoint: checkpoint }, { status: git.replayed ? 200 : 201 });
              }
              return jsonWithCors({ checkpoint }, { status: 201 });
            }
            if (action === 'fork' && request.method === 'POST') control.assertWritable();
            const response = await dispatchCheckpointRoutes(request, url, owner, { store: checkpointsFor(control), control });
            if (response) return response;
          }
          const chkRestoreMatch = url.pathname.match(/^\/v1\/checkpoints\/([^/]+)\/restore$/);
          if (chkRestoreMatch && request.method === 'POST') {
            return jsonWithCors(control.restoreCheckpoint(owner, decodeURIComponent(chkRestoreMatch[1]), await body(), idempotencyKey));
          }
          // Attention Triage routes
          const triageMatch = url.pathname.match(/^\/v1\/triage\/(run|bot|pane|team)\/([^/]+)\/(settle|snooze)$/);
          if (triageMatch && request.method === 'POST') {
            const tKind = triageMatch[1] as TriageTargetKind;
            const tRef = decodeURIComponent(triageMatch[2]);
            if (triageMatch[3] === 'settle') {
              return jsonWithCors(await control.settleTriageTarget(owner, tKind, tRef, await body()));
            }
            return jsonWithCors(await control.snoozeTriageTarget(owner, tKind, tRef, await body()));
          }
          const subagentMatch = url.pathname.match(/^\/v1\/runs\/([^/]+)\/subagents$/);
          if (subagentMatch && request.method === 'POST') {
            const result = await control.spawnSubagent(
              owner,
              decodeURIComponent(subagentMatch[1]),
              await body(),
              idempotencyKey,
            );
            return asyncAdmissionResponse(request, control, owner, result, { parent: result.parent });
          }
          const runEventsMatch = url.pathname.match(/^\/v1\/runs\/([^/]+)\/events$/);
          if (runEventsMatch && request.method === 'GET') {
            const ref = decodeURIComponent(runEventsMatch[1]);
            const events = control.listRunEvents(owner, ref);
            const views = control.listRunEventViews(owner, ref);
            return events && views
              ? jsonWithCors({ events, schema: 'assistant.run_event.v1', family: views.family, run_events: views.run_events })
              : jsonWithCors({ error: 'not_found' }, { status: 404 });
          }

          if (request.method === 'GET' && url.pathname === '/v1/ui/snapshot') {
            const rawSections = url.searchParams.get('sections');
            const rawInclude = url.searchParams.get('include');
            const includeSet = new Set(
              (rawInclude ?? '')
                .split(',')
                .map((s) => s.trim().toLowerCase())
                .filter(Boolean),
            );
            const payload: Record<string, unknown> =
              rawSections && rawSections.trim()
                ? control.snapshotSlice(
                    owner,
                    rawSections
                      .split(',')
                      .map((s) => s.trim())
                      .filter(Boolean),
                  )
                : { ...control.snapshot(owner) };
            if (includeSet.has('capabilities')) {
              payload.capabilities = projectCapabilities(control, owner);
            }
            return jsonWithWeakEtag(request, payload, {
              gzip: true,
              stripVolatileTimestamps: true,
              headers: { 'x-projection-version': projectionVersion(control, owner, 'ui_snapshot') },
            });
          }
          if (request.method === 'GET' && url.pathname === '/v1/ui/events') {
            const rawCursor = request.headers.get('last-event-id') ?? url.searchParams.get('cursor') ?? '0';
            const cursor = Number(rawCursor);
            if (!Number.isInteger(cursor) || cursor < 0 || cursor > control.store.events.length) {
              return jsonWithCors(
                {
                  error: 'cursor_expired',
                  code: 'cursor_expired',
                  message: 'Event cursor has expired; fetch a fresh ui_snapshot.',
                  retryable: false,
                  recovery: 'fetch_snapshot',
                  correlation_id: id('corr'),
                },
                { status: 410 },
              );
            }
            if (request.headers.get('accept')?.includes('text/event-stream')) {
              // SSE 可能长时间无事件：关掉该连接的空闲超时（Bun 默认 10s），并定时发注释心跳给代理
              server?.timeout(request, 0);
              let listener: ((evt: Event) => void) | undefined;
              let heartbeat: ReturnType<typeof setInterval> | undefined;
              const stream = new ReadableStream({
                start(controller) {
                  const enc = new TextEncoder();
                  // Subscribe before replay. Consumers deduplicate by cursor/id.
                  listener = (evt: Event) => {
                    if (evt.correlation.owner_ref === owner || control.getGoal(owner, evt.correlation.goal_ref ?? '')) {
                      controller.enqueue(enc.encode(`id: ${evt.cursor ?? evt.event_id}\ndata: ${JSON.stringify(evt)}\n\n`));
                    }
                  };
                  control.store.subscribers.add(listener);
                  // Read replay only after subscribing: events emitted before this
                  // synchronous read are either replayed or delivered to listener.
                  const replayed = control.eventsSince(owner, cursor);
                  if (replayed.length === 0) {
                    controller.enqueue(enc.encode(': connected\n\n'));
                  } else {
                    for (const evt of replayed) {
                      controller.enqueue(enc.encode(`id: ${evt.cursor ?? evt.event_id}\ndata: ${JSON.stringify(evt)}\n\n`));
                    }
                  }
                  heartbeat = setInterval(() => controller.enqueue(enc.encode(': ping\n\n')), 15_000);
                },
                cancel() {
                  if (listener) control.store.subscribers.delete(listener);
                  if (heartbeat) clearInterval(heartbeat);
                },
              });
              return new Response(stream, {
                status: 200,
                headers: {
                  ...CORS_HEADERS,
                  'content-type': 'text/event-stream; charset=utf-8',
                  'cache-control': 'no-cache',
                  connection: 'keep-alive',
                },
              });
            }
            return jsonWithCors({
              cursor: String(control.store.events.length),
              events: control.eventsSince(owner, cursor),
            });
          }

          // BFF ActionIntent routes
          if (request.method === 'POST' && url.pathname === '/api/v1/action-intents') {
            return jsonWithCors(control.submitActionIntent(owner, await body(), idempotencyKey), { status: 201 });
          }
          const intentApproveMatch = url.pathname.match(/^\/api\/v1\/action-intents\/([^/]+)\/approve$/);
          if (intentApproveMatch && request.method === 'POST') {
            return jsonWithCors(
              control.approveActionIntent(owner, decodeURIComponent(intentApproveMatch[1]), await body(), ifMatch),
            );
          }

          // BFF Reconcile routes
          const bffReconcileMatch = url.pathname.match(/^\/api\/v1\/reconcile\/(intent|run|commitment)\/([^/]+)$/);
          if (bffReconcileMatch && request.method === 'POST') {
            const kind = bffReconcileMatch[1] as 'intent'|'run'|'commitment';
            const ref = decodeURIComponent(bffReconcileMatch[2]);
            const reqBody = (await body()) as { outcome?: ReconcileOutcome };
            if (kind === 'run') {
              const run = await control.reconcile(owner, ref);
              if (!run) return jsonWithCors({ error: 'not_found' }, { status: 404 });
              return jsonWithCors({
                outcome: run.reconcile_outcome ?? 'confirmed_succeeded',
                snapshot: control.snapshot(owner),
              });
            }
            const result = control.reconcileResource(owner, kind, ref, reqBody.outcome ?? 'confirmed_succeeded');
            return result ? jsonWithCors(result) : jsonWithCors({ error: 'not_found' }, { status: 404 });
          }

          // BFF CommitmentLoop action route
          const commitmentActionMatch = url.pathname.match(/^\/api\/v1\/commitment-loops\/([^/]+)\/actions$/);
          if (commitmentActionMatch && request.method === 'POST') {
            return jsonWithCors(
              control.mutateCommitmentLoop(owner, decodeURIComponent(commitmentActionMatch[1]), await body(), ifMatch),
            );
          }

          // BFF Notification action route
          const notifActionMatch = url.pathname.match(/^\/api\/v1\/notifications\/([^/]+)\/actions$/);
          if (notifActionMatch && request.method === 'POST') {
            return jsonWithCors(
              control.actOnNotification(owner, decodeURIComponent(notifActionMatch[1]), await body(), ifMatch),
            );
          }

          // BFF Transcript delete route
          const transcriptDeleteMatch = url.pathname.match(/^\/api\/v1\/transcripts\/([^/]+)\/delete$/);
          if (transcriptDeleteMatch && request.method === 'POST') {
            return jsonWithCors(
              control.deleteTranscript(owner, decodeURIComponent(transcriptDeleteMatch[1]), await body()),
            );
          }

          // Bot hub routes (assistant.bot_hub.v1)
          const pageParams = () => ({
            after: url.searchParams.has('after_seq') ? Number(url.searchParams.get('after_seq')) : undefined,
            limit: url.searchParams.has('limit') ? Number(url.searchParams.get('limit')) : undefined,
          });
          if (request.method === 'GET' && url.pathname === '/v1/skills/catalog') {
            const items = await listSkillCatalog({ owner, q: url.searchParams.get('q'), source: url.searchParams.get('source') });
            return jsonWithCors({ items });
          }
          if (request.method === 'POST' && url.pathname === '/v1/bots/compile-prompt') {
            const input = await body();
            const config = parseBotPromptConfig(input?.prompt_config ?? input);
            return jsonWithCors(await compileBotPrompt(control, owner, config));
          }
          if (url.pathname === '/v1/prompts/templates') {
            if (request.method === 'GET') return jsonWithCors({ items: listPromptTemplates(control, owner) });
            if (request.method === 'POST') return jsonWithCors({ template: writePromptTemplate(control, owner, await body()) }, { status: 201 });
          }
          const templateMatch = url.pathname.match(/^\/v1\/prompts\/templates\/([a-zA-Z0-9_.:-]+)$/);
          if (templateMatch) {
            const ref = templateMatch[1]!;
            if (request.method === 'GET') return jsonWithCors({ template: getPromptTemplate(control, owner, ref) });
            if (request.method === 'PATCH') return jsonWithCors({ template: writePromptTemplate(control, owner, await body(), ref) });
            if (request.method === 'DELETE') {
              deletePromptTemplate(control, owner, ref);
              return jsonWithCors({ deleted: true });
            }
          }
          const botRes = await dispatchBotRoutes(request, url, owner, control);
          if (botRes) return botRes;
          // assistant.runtime.v1 / todo.v1 / connector.v1
          const acp = await dispatchAcpRoutes(request, url, owner, control);
          if (acp) return acp;
          const acpAuth = await dispatchAcpAuthRoutes(request, url, owner, control);
          if (acpAuth) return acpAuth;
          const piJev = await dispatchPiJevRoutes(request, url, owner, control);
          if (piJev) return piJev;
          if (request.method === 'GET' && url.pathname === '/v1/runtimes') {
            return jsonWithCors({ runtimes: control.listRuntimes() });
          }
          if (request.method === 'GET' && url.pathname === '/v1/runtimes/adapters') {
            return jsonWithCors({ adapters: control.listRuntimeAdapters() });
          }
          const runtimeProbeMatch = url.pathname.match(/^\/v1\/runtimes\/([^/]+)\/probe$/);
          if (runtimeProbeMatch && request.method === 'POST') {
            return jsonWithCors({ runtime: control.probeRuntime(decodeURIComponent(runtimeProbeMatch[1]!)) });
          }
          const runtimeHandshakeMatch = url.pathname.match(/^\/v1\/runtimes\/([^/]+)\/handshake$/);
          if (runtimeHandshakeMatch && request.method === 'POST') {
            const ref = decodeURIComponent(runtimeHandshakeMatch[1]!);
            const driver = control.runtimes.get(ref);
            if (!driver) return jsonWithCors({ error: 'not_found' }, { status: 404 });
            const rawBody = (await body()) as { timeout_ms?: unknown };
            const timeoutMs = typeof rawBody.timeout_ms === 'number' && Number.isFinite(rawBody.timeout_ms) ? rawBody.timeout_ms : 5_000;
            if (driver instanceof AcpRuntime) {
              return jsonWithCors(await driver.handshake(timeoutMs));
            }
            const probed = driver.probe();
            return jsonWithCors({
              ok: false,
              runtime_ref: ref,
              state: probed.state,
              latency_ms: 0,
              error: `Runtime ${ref} (${driver.kind}) does not support ACP initialize handshake.`,
            });
          }
          if (request.method === 'GET' && url.pathname === '/v1/todos') {
            const filter = {
              status: url.searchParams.get('status') ?? undefined,
              assignee: url.searchParams.get('assignee') ?? undefined,
              tag: url.searchParams.get('tag') ?? undefined,
            };
            const locked = control.store.deviceLocked.get(owner) ?? false;
            const todos = control.todos.list(owner, filter).map((t) => (locked && t.body ? { ...t, body: undefined, body_redacted: true } : t));
            return jsonWithCors({ todos });
          }
          if (request.method === 'POST' && url.pathname === '/v1/todos') {
            const result = control.todos.create(owner, (await body()) as TodoInput, idempotencyKey);
            return jsonWithCors({ todo: result.todo }, { status: result.replayed ? 200 : 201 });
          }
          if (request.method === 'POST' && url.pathname === '/v1/todos/draft') {
            const result = control.todos.createDraft(owner, (await body()) as TodoInput, idempotencyKey);
            return jsonWithCors({ todo: result.todo }, { status: result.replayed ? 200 : 201 });
          }
          const todoMatch = url.pathname.match(/^\/v1\/todos\/([^/]+)$/);
          if (todoMatch && request.method === 'GET') {
            const todo = control.todos.get(owner, decodeURIComponent(todoMatch[1]));
            const locked = control.store.deviceLocked.get(owner) ?? false;
            return jsonWithCors({ todo: locked && todo.body ? { ...todo, body: undefined, body_redacted: true } : todo });
          }
          if (todoMatch && request.method === 'PATCH') {
            return jsonWithCors({ todo: control.todos.update(owner, decodeURIComponent(todoMatch[1]), (await body()) as TodoInput, ifMatch) });
          }
          if (todoMatch && request.method === 'DELETE') {
            return jsonWithCors(control.todos.remove(owner, decodeURIComponent(todoMatch[1]), ifMatch));
          }
          const todoDraftMatch = url.pathname.match(/^\/v1\/todos\/([^/]+)\/(confirm-draft|discard-draft)$/);
          if (todoDraftMatch && request.method === 'POST') {
            const ref = decodeURIComponent(todoDraftMatch[1]);
            if (todoDraftMatch[2] === 'confirm-draft') {
              const result = await control.todos.confirmDraft(owner, ref, idempotencyKey);
              if (result.run_ref) {
                return asyncAdmissionResponse(request, control, owner, result, { todo: result.todo, run_ref: result.run_ref }, 202);
              }
              return jsonWithCors({ todo: result.todo });
            }
            return jsonWithCors({ todo: control.todos.discardDraft(owner, ref) });
          }
          const todoCommentsMatch = url.pathname.match(/^\/v1\/todos\/([^/]+)\/comments$/);
          if (todoCommentsMatch && request.method === 'POST') {
            const ref = decodeURIComponent(todoCommentsMatch[1]);
            const reqBody = (await body()) as {
              body?: unknown;
              author_kind?: unknown;
              author_ref?: unknown;
              resume_run?: unknown;
            };
            const result = await control.todos.addComment(owner, ref, {
              body: typeof reqBody.body === 'string' ? reqBody.body : '',
              author_kind:
                reqBody.author_kind === 'bot' || reqBody.author_kind === 'system' || reqBody.author_kind === 'user'
                  ? reqBody.author_kind
                  : undefined,
              author_ref: typeof reqBody.author_ref === 'string' ? reqBody.author_ref : undefined,
              resume_run: typeof reqBody.resume_run === 'boolean' ? reqBody.resume_run : undefined,
            });
            return jsonWithCors(result, { status: 201 });
          }
          const todoObsMatch = url.pathname.match(/^\/v1\/todos\/([^/]+)\/observability$/);
          if (todoObsMatch && request.method === 'GET') {
            const ref = decodeURIComponent(todoObsMatch[1]);
            const locked = control.store.deviceLocked.get(owner) ?? false;
            const obs = control.todos.getObservability(owner, ref, {
              runsForTodo: (t) =>
                [...control.store.runs.values()]
                  .filter(
                    (r) =>
                      r.owner_ref === owner &&
                      (r.ref === t.run_ref || (r.dispatched_by?.kind === 'todo' && r.dispatched_by.ref === t.todo_ref)),
                  )
                  .map((r) => ({ ref: r.ref })),
              usageEntries: () => control.usage.listUsage(owner).entries,
            });
            if (locked && obs.todo.body) {
              obs.todo = { ...obs.todo, body: undefined, body_redacted: true } as typeof obs.todo;
            }
            return jsonWithCors(obs);
          }
          const todoActMatch = url.pathname.match(/^\/v1\/todos\/([^/]+)\/(start|done|reopen|cancel|dispatch)$/);
          if (todoActMatch && request.method === 'POST') {
            const ref = decodeURIComponent(todoActMatch[1]);
            if (todoActMatch[2] === 'dispatch') {
              const result = await control.todos.dispatch(owner, ref, idempotencyKey);
              return asyncAdmissionResponse(request, control, owner, result, { todo: result.todo, run_ref: result.run_ref }, 202);
            }
            return jsonWithCors({ todo: control.todos.act(owner, ref, todoActMatch[2] as TodoAction, ifMatch) });
          }
          const todoBreakdownMatch = url.pathname.match(/^\/v1\/todos\/([^/]+)\/breakdown$/);
          if (todoBreakdownMatch && request.method === 'POST') {
            if (control.store.deviceLocked.get(owner)) {
              throw new ControlPlaneApiError(423, 'device_locked', 'Device is locked; unlock before breaking down tasks.', false, 'unlock_device');
            }
            const reqBody = (await body()) as { hint?: unknown };
            const hint = typeof reqBody.hint === 'string' ? reqBody.hint : undefined;
            return jsonWithCors(control.todos.breakdown(owner, decodeURIComponent(todoBreakdownMatch[1]), hint));
          }
          if (request.method === 'GET' && url.pathname === '/v1/todo-projects') {
            return jsonWithCors({ projects: control.todos.listProjects(owner) });
          }
          if (request.method === 'POST' && url.pathname === '/v1/todo-projects') {
            const result = control.todos.createProject(owner, (await body()) as TodoProjectInput, idempotencyKey);
            return jsonWithCors({ project: result.project }, { status: result.replayed ? 200 : 201 });
          }
          const todoProjectMatch = url.pathname.match(/^\/v1\/todo-projects\/([^/]+)$/);
          if (todoProjectMatch && request.method === 'GET') {
            return jsonWithCors({ project: control.todos.getProject(owner, decodeURIComponent(todoProjectMatch[1])) });
          }
          if (todoProjectMatch && request.method === 'PATCH') {
            return jsonWithCors({ project: control.todos.updateProject(owner, decodeURIComponent(todoProjectMatch[1]), (await body()) as TodoProjectInput, ifMatch) });
          }
          if (todoProjectMatch && request.method === 'DELETE') {
            return jsonWithCors(control.todos.removeProject(owner, decodeURIComponent(todoProjectMatch[1]), ifMatch));
          }
          if (request.method === 'POST' && url.pathname === '/v1/todo-views:describe') {
            const reqBody = (await body()) as { text?: unknown };
            const text = typeof reqBody.text === 'string' ? reqBody.text : '';
            return jsonWithCors(control.describeTodoView(owner, text));
          }
          if (request.method === 'GET' && url.pathname === '/v1/presets') {
            return jsonWithCors({ presets: PRESET_CATALOG });
          }
          if (request.method === 'POST' && url.pathname === '/v1/presets/apply') {
            if (!idempotencyKey) throw new ControlPlaneApiError(400, 'idempotency_key_required', 'This write requires an Idempotency-Key header.');
            const reqBody = (await body()) as { preset?: unknown };
            const preset = reqBody.preset === 'demo_starter' || reqBody.preset === 'herdr_workspace' ? reqBody.preset : undefined;
            if (!preset) throw new ControlPlaneApiError(400, 'invalid_argument', 'preset must be herdr_workspace or demo_starter.');
            const cacheKey = `preset:${owner}:${preset}:${idempotencyKey}`;
            const prev = control.store.mutationIdempotency.get(cacheKey);
            if (prev) return jsonWithCors(prev.result as Record<string, unknown>, { status: 200 });
            const res = applyWorkspacePreset(control, owner, preset as WorkspacePresetId);
            control.store.mutationIdempotency.set(cacheKey, { digest: preset, result: res });
            return jsonWithCors({ ...res, applied: true }, { status: 201 });
          }
          if (request.method === 'POST' && url.pathname === '/v1/todos/from-herdr') {
            if (!idempotencyKey) throw new ControlPlaneApiError(400, 'idempotency_key_required', 'This write requires an Idempotency-Key header.');
            const cacheKey = `herdr_todos:${owner}:${idempotencyKey}`;
            const prev = control.store.mutationIdempotency.get(cacheKey);
            if (prev) return jsonWithCors(prev.result as Record<string, unknown>, { status: 200 });
            const res = createTodosFromHerdrThreads(control, owner, fleetFor(control).threadList(owner));
            control.store.mutationIdempotency.set(cacheKey, { digest: 'from-herdr', result: res });
            return jsonWithCors(res, { status: 201 });
          }
          if (/^\/v1\/(connectors|inbox)(?:\/|$)/.test(url.pathname)) {
            const response = await connectorInboxRoutes(request, url, owner, control);
            if (response) return response;
          }
          const connMatch = url.pathname.match(/^\/v1\/connectors\/([^/]+)\/(probe|test-message|simulate-inbound)$/);
          if (connMatch && request.method === 'POST') {
            const ref = decodeURIComponent(connMatch[1]);
            if (connMatch[2] === 'probe') return jsonWithCors({ connector: control.probeConnector(owner, ref) });
            if (connMatch[2] === 'test-message') return jsonWithCors(control.connectorTestMessage(owner, ref, await body(), idempotencyKey));
            return jsonWithCors(control.simulateConnectorInbound(owner, ref, await body(), idempotencyKey));
          }
          const connMsgMatch = url.pathname.match(/^\/v1\/connectors\/([^/]+)\/messages$/);
          if (connMsgMatch && request.method === 'GET') {
            return jsonWithCors(control.listConnectorMessages(owner, decodeURIComponent(connMsgMatch[1]), pageParams().after));
          }

          // BFF Safety & Debug control routes
          if (request.method === 'POST' && url.pathname === '/api/v1/safety/kill-switches') {
            const patch = (await body()) as Partial<KillSwitchState>;
            control.store.killSwitches = { ...control.store.killSwitches, ...patch };
            control.store.onMutation();
            return jsonWithCors({
              capabilities: projectCapabilities(control, owner),
              snapshot: control.snapshot(owner),
            });
          }
          if (request.method === 'POST' && url.pathname === '/api/v1/safety/device-lock') {
            const input = (await body()) as { locked?: boolean };
            const nextLocked = Boolean(input.locked);
            control.store.deviceLocked.set(owner, nextLocked);
            control.office.realtime.onDeviceLockChanged(owner, nextLocked);
            control.store.onMutation();
            return jsonWithCors({ snapshot: control.snapshot(owner) });
          }
          if (request.method === 'POST' && url.pathname === '/api/v1/debug/simulate-event') {
            const input = (await body()) as {
              kind?: 'digest_drift'|'herdr_events_lost'|'cursor_expired'|'run_completed_goal_active';
            };
            const event = control.simulateControlEvent(owner, input.kind ?? 'run_completed_goal_active');
            return jsonWithCors({ event, snapshot: control.snapshot(owner) });
          }

          const pushRes = await dispatchPushRoutes(request, url, owner, control);
          if (pushRes) return pushRes;
          const channelRes = await dispatchChannelRoutes(request, url, owner, control);
          if (channelRes) return channelRes;
          const telegramRes = await dispatchTelegramRoutes(request, url, owner, control);
          if (telegramRes) return telegramRes;
          const memoryRes = await dispatchMemoryRoutes(request, url, owner, control);
          if (memoryRes) return memoryRes;
          const hiringRes = await dispatchHiringRoutes(request, url, owner, control);
          if (hiringRes) return hiringRes;
          const packRes = await dispatchPackRoutes(request, url, owner, control);
          if (packRes) return packRes;
          if (request.method === 'POST' && url.pathname === '/v1/steward/form-assist') {
            const rawInput = await body();
            const input = rawInput && typeof rawInput === 'object' && !Array.isArray(rawInput) ? (rawInput as Record<string, unknown>) : {};
            return jsonWithCors(await runStewardFormAssist(owner, control, input));
          }
          if (request.method === 'GET' && url.pathname === '/v1/steward/briefs') {
            const legacyRes = await dispatchStewardRoutes(request, url, owner, control);
            if (legacyRes && assetHubEnabled()) {
              const legacyBody = (await legacyRes.json()) as Record<string, unknown>;
              const limitRaw = url.searchParams.get('limit');
              const offsetRaw = url.searchParams.get('offset');
              const patrolBriefs = assetHubFor(control).steward.listBriefs(owner, {
                limit: limitRaw ? Number(limitRaw) : undefined,
                offset: offsetRaw ? Number(offsetRaw) : undefined,
              });
              return jsonWithCors({ ...legacyBody, items: patrolBriefs.items, total: patrolBriefs.total });
            }
            if (legacyRes) return legacyRes;
          }
          const assetHubRes = await dispatchAssetHubRoutes(request, url, owner, assetHubFor(control));
          if (assetHubRes) return assetHubRes;
          const byokRes = await dispatchByokRoutes(request, url, owner, control);
          if (byokRes) return byokRes;
          const onboardingRes = await dispatchOnboardingRoutes(request, url, owner, control);
          if (onboardingRes) return request.method === 'GET' ? await withWeakEtag(request, onboardingRes) : onboardingRes;
          const stewardRes = await dispatchStewardRoutes(request, url, owner, control);
          if (stewardRes) return stewardRes;
          const residentRes = await dispatchResidentRoutes(request, url, owner, control);
          if (residentRes) return residentRes;
          const routineRes = await dispatchRoutineRoutes(request, url, owner, control);
          if (routineRes) return routineRes;
          const stagedRes = await dispatchStagedRoutes(request, url, owner, control);
          if (stagedRes) return stagedRes;
          const budgetRes = await dispatchBudgetRoutes(request, url, owner, control);
          if (budgetRes) return budgetRes;
          const setupRes = await dispatchSetupRoutes(request, url, owner, control);
          if (setupRes) return setupRes;
          const queueRes = await dispatchQueueRoutes(request, url, owner, control);
          if (queueRes) return queueRes;
          const gatewayRes = await dispatchGatewayRoutes(request, url, owner, control);
          if (gatewayRes) return gatewayRes;
          const briefRes = await dispatchBriefRoutes(request, url, owner, control);
          if (briefRes) return briefRes;
          const statsRes = await dispatchStatsRoutes(request, url, owner, control);
          if (statsRes) return request.method === 'GET' ? await withWeakEtag(request, statsRes) : statsRes;
          const extensionRes = await dispatchExtensionRoutes(request, url, owner, control);
          if (extensionRes) return extensionRes;
          const proactiveRes = await dispatchProactiveRoutes(request, url, owner, control);
          if (proactiveRes) return proactiveRes;
          const laresRes = await dispatchLaresRoutes(request, url, owner, control);
          if (laresRes) return laresRes;
          const fleetRes = await dispatchFleetRoutes(request, url, owner, control, server as never);
          if (fleetRes) return fleetRes === FLEET_UPGRADED ? undefined : fleetRes;
          const importRes = await dispatchImportRoutes(request, url, owner, control);
          if (importRes) return importRes;
          const socialRes = await dispatchSocialRoutes(request, url, owner, control);
          if (socialRes) return socialRes;
          const commerceRes = await dispatchCommerceRoutes(request, url, owner, control);
          if (commerceRes) return commerceRes;
          if (url.pathname.startsWith('/v1/research')) {
            const result = await dispatchResearchRoutes(request, url, owner, control);
            if (result) return result;
          }
          if (url.pathname.startsWith('/v1/watchers')) {
            const result = await dispatchWatcherRoutes(request, url, owner, control);
            if (result) return result;
          }
          if (url.pathname.startsWith('/v1/ventures')) {
            const result = await dispatchVentureRoutes(request, url, owner, control);
            if (result) return result;
          }
          const decisionRes = await dispatchDecisionRoutes(request, url, owner, control);
          if (decisionRes) return decisionRes;
          const mediaRes = await dispatchMediaRoutes(request, url, owner, control);
          if (mediaRes) return mediaRes;
          const ecosystemJobRes = await dispatchEcosystemJobRoutes(request, url, owner, control);
          if (ecosystemJobRes) return ecosystemJobRes;
          const scenarioRes = await dispatchScenarioCrewRoutes(request, url, owner, control);
          if (scenarioRes) return scenarioRes;
          const paneRes = await dispatchPaneRoutes(request, url, owner, control);
          if (paneRes) return paneRes;
          const officeRes = await dispatchOfficePlatformRoutes(request, url, owner, control, control.office);
          if (officeRes) return officeRes;
          const usageRes = await dispatchUsageRoutingRoutes(request, url, owner, control.usage, () => control.assertWritable(), jsonWithCors,
            () => ({ quota_windows: projectQuotaWindows(fleetEnabled() ? fleetFor(control).quotaView(owner).accounts : []),
              header_quotas: control.gateway.listHeaderQuota(owner) }));
          if (usageRes) return usageRes;

          return jsonWithCors({ error: 'not_found' }, { status: 404 });
        } catch (err) {
          if (err instanceof ControlPlaneApiError) {
            return errorResponse(err);
          }
          return errorResponse(
            new ControlPlaneApiError(500, 'internal_error', err instanceof Error ? err.message : 'Internal server error'),
          );
        }
      });
}

export function createServer(control = new ControlPlane(), port = 0, hostname = '127.0.0.1', runKernelGate?: ReceiptGate) {
  attachChannels(control);
  attachPushSender(control.store);
  attachMobileCompanionHub(control);
  // Idempotent; unref'd so a plain CLI invocation never hangs on the sampler timer.
  systemMetrics.startEventLoopSampler();
  const handler = createHttpHandler(control, runKernelGate);
  return Bun.serve({
    port,
    hostname,
    websocket: fleetWebSocketHandler as never,
    fetch: (request, server) => handler(request, server),
  });
}
