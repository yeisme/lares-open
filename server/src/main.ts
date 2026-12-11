import { auditJournal } from './audit/journal.js';
import { verticalModulesEnabled } from './commerce/vertical-modules.js';
import { controlPlaneVerifiers } from './run-kernel/verification.js';
import { ExecutionLeaseStore } from './run-kernel/execution-leases.js';
import { HerdrReconcilePort } from './run-kernel/herdr-reconcile.js';
import { ControlPlane, createSeededControlPlane, FakeHermesAdapter, type HermesAdapter, createServer } from './core.js';
import { openDualModeAssistantDb } from './db/client.js';
import { PostgresStore } from './persistence.js';
import { applyWorkspacePreset, ensureRuntimeStarterBots } from './presets.js';
import { seedLiveDemo } from './demo-live.js';
import { agentEventsFor } from './events/routes.js';
import { startScheduler, type SchedulerHandle } from './runtime/scheduler.js';
import { authReadiness } from './http/auth.js';
import { attachSocialDb } from './social/routes.js';
import { attachAuthDb, authStore } from './auth/store.js';
import { attachPushDb, pushStore } from './push/store.js';
import { attachChannelDb, channelStore } from './channels/store.js';
import { attachTelegramDb, telegramBridgeFor } from './channels/telegram.js';
import { attachMemoryDb, memoryFor } from './memory/memory-service.js';
import { attachStewardDb } from './steward/store.js';
import { attachByokDb, byokStore } from './steward/byok-store.js';
import { stagedFor } from './routines/orchestrator.js';
import { attachRoutinesDb, routinesFor } from './routines/service.js';
import { attachBudgetsDb, budgetsFor } from './routines/budgets.js';
import { attachInboxReadDb, inboxReadFor } from './routines/inbox-extra.js';
import { attachHiringDb, hiringFor } from './hiring/index.js';
import { assetHubFor, attachAssetHubDb, attachMcpClientDb, attachAssetBoardsDb, mcpClientFor } from './http/server.js';
import { attachLaresV4Db, commerceHub } from './commerce/index.js';
import { attachOfficeDb } from './office-bridge.js';
import { attachProactiveDb, proactiveStoreFor } from './proactive/http-routes.js';
import { seedDefaultSkillsIfEmpty } from './office-persistence.js';
import { startSteward, stewardFor } from './steward/service.js';
import { attachFleetDb, fleetFor, startFleet } from './fleet/service.js';
import { FleetHerdrCoreClient } from './runtime/fleet-herdr-client.js';
import { AcpHerdrMirror, acpMirrorEnabled } from './runtime/acp-mirror.js';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { ReceiptGate } from './run-kernel/receipt-gate.js';
import { createKernelDbPorts, type KernelDbPorts } from './run-kernel/db-adapter.js';

const port = Number(process.env.PORT ?? process.env.PA_PORT ?? 28878);
const hostname = process.env.HOST ?? process.env.PA_BIND ?? '0.0.0.0';
const retiredAdapter: HermesAdapter = {
  createRun: async () => ({ kind: 'permission_denied' }),
  reconcile: async () => 'reconcile_required',
  stop: async () => 'reconcile_required',
};
const adapter = process.env.HERMES_MODE === 'fake' ? new FakeHermesAdapter() : retiredAdapter;
const persistenceEnv = process.env.PA_PERSISTENCE?.trim();
const useMemory = persistenceEnv === 'memory';
const usePostgres = persistenceEnv === 'postgres' || (!persistenceEnv && Boolean(process.env.DATABASE_URL));
const owner = process.env.PA_OWNER_REF?.trim() || (process.env.PA_AUTH_MODE === 'session' ? 'owner' : 'yeisme');

if (process.env.NODE_ENV === 'production' && useMemory) {
  throw new Error('Production requires durable persistence (PA_PERSISTENCE=pglite or PA_PERSISTENCE=postgres).');
}
if (process.env.NODE_ENV === 'production' && authReadiness().status !== 'ready') {
  throw new Error('Production requires PA_AUTH_MODE=session or a trusted proxy (PA_AUTH_MODE=proxy).');
}

let control: ControlPlane;
let closeDb: (() => Promise<void>) | undefined;
let runKernelGate: ReceiptGate | undefined;
const herdrClient = new FleetHerdrCoreClient(() => fleetFor(control), owner);
if (useMemory) {
  control = process.env.SEED_MODE === 'empty' ? new ControlPlane(undefined, adapter, herdrClient) : createSeededControlPlane(adapter, owner, herdrClient);
  seedDefaultSkillsIfEmpty(control.office);
  control.usage.ensureDefaultPolicies(owner);
} else {
  const opened = await openDualModeAssistantDb({
    mode: usePostgres ? 'postgres' : 'pglite',
  });
  const store = await PostgresStore.open(opened.db, owner);
  await herdrClient.attachDb(opened.db);
  const kernelPorts: KernelDbPorts = createKernelDbPorts(opened.db);
  const herdrReconcile = new HerdrReconcilePort({ db: opened.db, hub: () => fleetFor(control) });
  control = new ControlPlane(store, adapter, herdrClient, store.runtimeRepository, store.runtimeRepository.runCheckpoints, herdrReconcile);
  runKernelGate = new ReceiptGate({
    runs: kernelPorts.runs,
    receipts: kernelPorts.receipts,
    leases: kernelPorts.worktrees,
    evidence: kernelPorts.evidence,
    audit: kernelPorts.audit,
    executionLeases: new ExecutionLeaseStore(opened.db),
    verifiers: controlPlaneVerifiers(kernelPorts.outbox, channelStore, ownerRef => proactiveStoreFor(control, ownerRef)),
    reconcile: herdrReconcile,
  });
  control.runtime.persistence = opened.mode;
  await attachSocialDb(control, opened.db);
  await attachAuthDb(opened.db);
  await attachPushDb(opened.db);
  await attachChannelDb(opened.db);
  await attachTelegramDb(control, opened.db);
  await attachMemoryDb(control, opened.db);
  await attachStewardDb(opened.db);
  await attachByokDb(opened.db);
  await attachRoutinesDb(control, opened.db);
  await stagedFor(control).attachDb(opened.db);
  await attachBudgetsDb(control, opened.db);
  await attachInboxReadDb(control, opened.db);
  await attachHiringDb(control, opened.db);
  await attachAssetHubDb(control, opened.db);
  await attachAssetBoardsDb(control, opened.db);
  await control.plans.attach(opened.db);
  await attachMcpClientDb(control, opened.db);
  await attachFleetDb(control, opened.db);
  if (verticalModulesEnabled()) await attachLaresV4Db(control, opened.db);
  else await commerceHub(control).store.attachPaneDb(opened.db);
  await attachOfficeDb(control.office, opened.db, owner);
  await attachProactiveDb(control, opened.db);
  await control.usage.attach(opened.db, owner);
  await control.runEvents.attach(opened.db, owner);
  control.runEvents.rehydrateHerdrGaps(owner, control.store.herdrPanes.values(), control.store.runs.values());
  await control.gateway.attach(opened.db, owner);
  seedDefaultSkillsIfEmpty(control.office);
  control.usage.ensureDefaultPolicies(owner);
  const presetEnv = (process.env.LARES_SEED_PRESET ?? process.env.PA_SEED_PRESET)?.trim().toLowerCase();
  if ((presetEnv === 'herdr' || presetEnv === 'demo') && control.store.todoProjects.size === 0 && control.store.todos.size === 0) {
    applyWorkspacePreset(control, owner, presetEnv === 'demo' ? 'demo_starter' : 'herdr_workspace');
    await store.flushPersistence();
  } else if (presetEnv === 'live_demo') {
    await seedLiveDemo(control, owner);
    await store.flushPersistence();
  }
  if (presetEnv && ensureRuntimeStarterBots(control, owner).length > 0) await store.flushPersistence();
  await control.office.persistence.settle();
  await control.office.pairing.settle();
  await control.usage.settle();
  await control.runEvents.settle();
  await routinesFor(control).settle();
  await stagedFor(control).settle();
  await budgetsFor(control).settle();
  await inboxReadFor(control).settle();
  await hiringFor(control).persistence.settle();
  await assetHubFor(control).persistence.settle();
  await mcpClientFor(control).settle();
  await memoryFor(control).settle();
  await telegramBridgeFor(control).settle();
  closeDb = opened.close;
}

// Crash recovery: uncertain in-flight effects must be retired before accepting new work.
// This is deliberately a one-way transition to unknown; no external effect is replayed.
control.outbox.retireInterruptedEffects((effect) => {
  if (!effect.run_ref) return;
  const run = control.store.runs.get(effect.run_ref);
  if (!run || run.status === 'completed' || run.status === 'failed' || run.status === 'cancelled') return;
  run.status = 'unknown';
  run.queue_state = 'unknown';
  run.summary = 'Outbox Effect was interrupted during process restart; reconcile required.';
  run.revision += 1;
  run.updated_at = new Date().toISOString();
  control.store.emit(
    'run.status_changed',
    run.ref,
    { goal_ref: run.goal_ref, run_ref: run.ref, owner_ref: run.owner_ref },
    { status: run.status, queue_state: run.queue_state, summary: run.summary },
    run.revision,
  );
});

if (authReadiness().mode === 'session') {
  const setupCode = authStore.ensureSetupCode();
  if (setupCode) console.log(`PA setup code: ${setupCode}`);
}

// 模型凭证网关：127.0.0.1 随机端口；$STATE/gateway.json 只含 {port,pid,started_at}（0600）。
control.gateway.start(process.env.LARES_STATE_DIR ?? join(process.env.PA_DATA_DIR ? dirname(process.env.PA_DATA_DIR) : tmpdir(), 'lares-state'));
const server = createServer(control, port, hostname, runKernelGate);
const scheduler: SchedulerHandle | undefined = process.env.PA_SCHEDULER_ENABLED === 'false'
  ? undefined
  : startScheduler(control, owner);
// 管家：每分钟看一次晨报与提醒；LARES_STEWARD_ENABLED=false 可整体关闭
const steward = process.env.LARES_STEWARD_ENABLED === 'false' ? undefined : startSteward(control, owner);
// Telegram 远程董事会：事件自动推送 + 本地桌面端 getUpdates 长轮询（LARES_TELEGRAM_POLLING=false 可关闭轮询）
telegramBridgeFor(control).startRuntime(owner, {
  enablePolling: process.env.LARES_TELEGRAM_POLLING !== 'false',
});
// Lares Fleet：注册本机节点（或 LARES_FLEET_FIXTURE=1 的演示数据）；LARES_FLEET_ENABLED=false 整体关闭
const fleet = startFleet(control, owner);
if (acpMirrorEnabled()) {
  control.acpMirror = AcpHerdrMirror.fromFleet(fleetFor(control), owner, {
    dir: join(process.env.PA_DATA_DIR ? dirname(process.env.PA_DATA_DIR) : tmpdir(), 'acp-mirror'),
    cwd: process.env.PA_ACP_CWD ?? process.cwd(),
    // 可交互镜像：标签页里输入的一行回写到同一 Bot；PA_ACP_HERDR_MIRROR_INPUT=0 退回只读
    ...(process.env.PA_ACP_HERDR_MIRROR_INPUT === '0' ? {} : { inputUrl: `http://127.0.0.1:${server.port}/v1/acp-mirror/input` }),
  });
}
console.log(`personal-assistant (${control.runtime.persistence}) listening on http://${hostname}:${server.port}`);

const shutdown = async () => {
  await scheduler?.stop();
  const events = agentEventsFor(control);
  events.stop();
  await events.settle();
  steward?.stop();
  control.acpMirror?.disconnectFleet();
  await fleet.stop();
  await authStore.settle();
  await pushStore.settle();
  await channelStore.settle();
  await stewardFor(control).store.settle();
  await byokStore.settle();
  if (closeDb || verticalModulesEnabled()) await commerceHub(control).store.settle();
  await control.office.persistence.settle();
  await control.office.pairing.settle();
  await control.usage.settle();
  await control.runEvents.settle();
  await budgetsFor(control).settle();
  await inboxReadFor(control).settle();
  await hiringFor(control).persistence.settle();
  await assetHubFor(control).persistence.settle();
  await mcpClientFor(control).settle();
  await memoryFor(control).settle();
  await telegramBridgeFor(control).stopRuntime();
  await telegramBridgeFor(control).settle();
  control.dispose();
  const store = control.store as Partial<PostgresStore>;
  await store.flushPersistence?.();
  server.stop();
  await control.flushRunCheckpoints();
  await control.gateway.settle();
  await auditJournal(control).flush();
  await closeDb?.();
};
process.once('SIGINT', () => void shutdown());
process.once('SIGTERM', () => void shutdown());
