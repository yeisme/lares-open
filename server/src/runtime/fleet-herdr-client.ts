/**
 * FleetHerdrCoreClient: unifies HerdrCoreRuntime (`rt_herdr_core`) onto the single
 * FleetHub -> lares-node data plane, supporting both local and remote machines without
 * bypassing lares-node or maintaining duplicate local herdr.sock connections.
 */
import { eq, sql } from 'drizzle-orm';
import type { AssistantDb } from '../db/client.js';
import { assistantHerdrBindings } from '../db/schema.js';
import type { FleetHub } from '../fleet/service.js';
import type { ReconcilePort } from '../run-kernel/ports.js';
import type { FleetThread } from '../fleet/types.js';
import {
  loadControlledHerdrTemplates,
  type HerdrCoreClient,
  type HerdrOscState,
  type HerdrSpawnInput,
  type HerdrTemplateItem,
  type HerdrTerminalRecord,
  type HerdrWaitMode,
} from './herdr-core.js';

function mapRawToOsc(raw: FleetThread['raw_status']): HerdrOscState {
  switch (raw) {
    case 'working':
    case 'blocked':
    case 'done':
    case 'idle':
      return raw;
    default:
      return 'error';
  }
}

export class FleetHerdrCoreClient implements HerdrCoreClient {
  readonly mode = 'cli' as const;
  private readonly templates = loadControlledHerdrTemplates();
  private db?: AssistantDb;
  private bindings = new Map<string, typeof assistantHerdrBindings.$inferSelect>();
  private pendingWrite: Promise<void> = Promise.resolve();

  constructor(
    private readonly getHub: () => FleetHub,
    private readonly defaultOwner = 'owner_default',
  ) {}

  /** Called after migrations and before the control plane starts accepting requests. */
  async attachDb(db: AssistantDb): Promise<void> {
    const rows = await db.select().from(assistantHerdrBindings).where(eq(assistantHerdrBindings.ownerRef, this.defaultOwner));
    this.bindings = new Map(rows.map((row) => [row.terminalId, row]));
    this.db = db;
  }

  private saveBinding(terminalId: string, patch: Record<string, string | null>, spawn?: HerdrSpawnInput) {
    // Serialize cache publication with writes, including a write following a rejected one.
    const write = this.pendingWrite.then(async () => {
      const previous = this.bindings.get(terminalId);
      const labels = { ...previous?.labels };
      for (const [key, value] of Object.entries(patch)) {
        if (value === null) delete labels[key];
        else labels[key] = value;
      }
      let row = {
        ownerRef: this.defaultOwner, terminalId, labels,
        parentTerminalId: spawn?.parent_terminal_id ?? previous?.parentTerminalId ?? null,
        templateName: spawn?.template_name ?? previous?.templateName ?? null,
      };
      if (this.db) {
        const [saved] = await this.db.insert(assistantHerdrBindings).values(row).onConflictDoUpdate({
          target: [assistantHerdrBindings.ownerRef, assistantHerdrBindings.terminalId],
          set: {
            parentTerminalId: spawn?.parent_terminal_id,
            templateName: spawn?.template_name,
            labels: sql`jsonb_strip_nulls(${assistantHerdrBindings.labels} || ${JSON.stringify(patch)}::jsonb)`,
          },
        }).returning();
        if (!saved) throw new Error('Herdr binding write returned no row');
        row = saved;
      }
      this.bindings.set(terminalId, row);
      return { ...row.labels };
    });
    this.pendingWrite = write.then(() => {}, () => {});
    return write;
  }

  isConnected(): boolean {
    try {
      const overview = this.getHub().overview(this.defaultOwner);
      return overview.machines.some((m) => m.state === 'connected');
    } catch {
      return false;
    }
  }

  /** ReceiptGate needs a fresh node snapshot. Fleet retains stopped and offline threads for history. */
  async inspect(input: Parameters<ReconcilePort['inspect']>[0]): ReturnType<ReconcilePort['inspect']> {
    const insufficient = { ...input, outcome: 'insufficient' as const, reason: 'authoritative_fleet_snapshot_unavailable' };
    if (input.owner_ref !== this.defaultOwner) return insufficient;
    for (const ref of input.opaque_refs) {
      const thread = this.findThread(ref.replace(/^herdr:(?:terminal:)?/, ''));
      if (!thread) continue;
      const binding = this.bindings.get(thread.terminal_id);
      if (!binding || !(binding.labels.pa_run === input.run_ref || binding.labels.run_ref === input.run_ref || binding.labels.command_ref === input.command_ref)) continue;
      const hub = this.getHub();
      const machine = hub.testRt(thread.machine_ref);
      if (!machine || (machine.owner !== input.owner_ref && machine.owner !== '*')) continue;
      try {
        await hub.refreshAgents(machine);
      } catch {
        continue;
      }
      if (!machine.liveTerminals?.has(thread.terminal_id) || machine.observability !== 'connected') continue;
      const current = this.findThread(thread.thread_ref);
      if (current?.observability === 'connected' && current.raw_status === 'done') {
        return { ...input, outcome: 'effect_confirmed', reason: 'fleet_node_reports_bound_terminal_done' };
      }
    }
    return insufficient;
  }

  listTemplates(): HerdrTemplateItem[] {
    return this.templates.map((t) => ({ ...t }));
  }

  private toRecord(t: FleetThread): HerdrTerminalRecord {
    const binding = this.bindings.get(t.terminal_id);
    const state: HerdrTerminalRecord['state'] =
      t.status === 'stopped' || t.status === 'moved'
        ? 'finished'
        : t.observability === 'observability_disconnected'
          ? 'lost'
          : 'live';
    return {
      terminal_id: t.terminal_id,
      name: t.title,
      parent_terminal_id: binding?.parentTerminalId ?? undefined,
      template_name: binding?.templateName ?? undefined,
      cwd: t.cwd,
      machine_ref: t.machine_ref,
      state,
      osc_state: state === 'lost' ? 'error' : mapRawToOsc(t.raw_status),
      turn_seq: t.revision ?? 0,
      labels: { ...binding?.labels },
      completion_seq: t.completion_seq,
      agent_status: t.raw_status,
      updated_at: t.updated_at,
    };
  }

  private findThread(terminalId: string): FleetThread | undefined {
    try {
      const overview = this.getHub().overview(this.defaultOwner);
      const exact = overview.threads.find((t) => t.thread_ref === terminalId);
      if (exact) return exact;
      const matches = overview.threads.filter((t) => t.terminal_id === terminalId);
      return matches.length === 1 ? matches[0] : undefined;
    } catch {
      return undefined;
    }
  }

  async spawnTerminal(
    input: HerdrSpawnInput,
  ): Promise<
    | { ok: true; terminal: HerdrTerminalRecord }
    | { ok: false; reason: 'observability_disconnected' | 'spawn_failed'; detail: string }
  > {
    if (!this.isConnected()) {
      return { ok: false, reason: 'observability_disconnected', detail: 'No connected Fleet machine available.' };
    }
    const template = this.templates.find((t) => t.name === input.template_name);
    if (!template) return { ok: false, reason: 'spawn_failed', detail: 'Unknown Herdr template.' };
    if (input.labels?.pa_owner && input.labels.pa_owner !== this.defaultOwner) {
      return { ok: false, reason: 'spawn_failed', detail: 'Terminal owner does not match Fleet owner.' };
    }
    const runtime = template.command;
    try {
      const { thread } = await this.getHub().dispatch(
        this.defaultOwner,
        {
          machine_ref: input.machine_ref && input.machine_ref !== 'local' ? input.machine_ref : 'auto',
          cwd: input.cwd || '~/',
          runtime,
          prompt: input.task_brief,
          ...(input.name ? { title: input.name } : {}),
        },
        'bot',
      );
      try {
        await this.saveBinding(thread.terminal_id, input.labels ?? {}, input);
      } catch {
        return { ok: false, reason: 'observability_disconnected', detail: `Fleet dispatched ${thread.thread_ref} but its binding could not be saved. Reconcile before retrying.` };
      }
      return { ok: true, terminal: this.toRecord(thread) };
    } catch (err) {
      return { ok: false, reason: 'spawn_failed', detail: err instanceof Error ? err.message : String(err) };
    }
  }

  async sendToTerminal(
    terminalId: string,
    text: string,
    options?: { force?: boolean; onlyIf?: 'idle' | 'working' },
  ): Promise<{ ok: boolean; turn_seq?: number; detail: string }> {
    const thread = this.findThread(terminalId);
    if (!thread) return { ok: false, detail: `Terminal ${terminalId} not found in Fleet.` };
    if (thread.observability !== 'connected' || (options?.onlyIf && options.onlyIf !== thread.raw_status)) {
      return { ok: false, detail: 'Fleet cannot confirm the requested terminal state.' };
    }
    try {
      await this.getHub().prompt(this.defaultOwner, thread.thread_ref, text);
      return { ok: true, turn_seq: (thread.revision ?? 0) + 1, detail: 'Submitted via FleetHub.' };
    } catch (err) {
      return { ok: false, detail: err instanceof Error ? err.message : String(err) };
    }
  }

  async setLabels(
    terminalId: string,
    labels: Record<string, string | null>,
  ): Promise<{ ok: boolean; labels?: Record<string, string> }> {
    const thread = this.findThread(terminalId);
    if (!thread) return { ok: false };
    try {
      return { ok: true, labels: await this.saveBinding(thread.terminal_id, labels) };
    } catch {
      return { ok: false };
    }
  }

  async interruptTerminal(terminalId: string): Promise<{ ok: boolean; status: 'stopped' | 'unknown' }> {
    const thread = this.findThread(terminalId);
    if (!thread) return { ok: false, status: 'unknown' };
    try {
      await this.getHub().stopThread(this.defaultOwner, thread.thread_ref);
      return { ok: true, status: 'stopped' };
    } catch {
      return { ok: false, status: 'unknown' };
    }
  }

  async waitTerminal(
    terminalId: string,
    mode: HerdrWaitMode,
  ): Promise<{
    settled: boolean;
    terminal_id: string;
    osc_state: HerdrOscState;
    turn_seq: number;
    children: { terminal_id: string; osc_state: HerdrOscState; turn_seq: number }[];
    summary: string;
  }> {
    const thread = this.findThread(terminalId);
    const osc = thread && thread.observability === 'connected' ? mapRawToOsc(thread.raw_status) : 'error';
    const all = this.listTerminals();
    const children = all
      .filter((t) => t.parent_terminal_id === terminalId)
      .map((c) => ({ terminal_id: c.terminal_id, osc_state: c.osc_state, turn_seq: c.turn_seq }));
    const settled =
      mode === 'self'
        ? osc === 'done' || osc === 'idle'
        : mode === 'children_any'
          ? children.some((c) => c.osc_state === 'done' || c.osc_state === 'idle')
          : children.length > 0 && children.every((c) => c.osc_state === 'done' || c.osc_state === 'idle');
    return {
      settled,
      terminal_id: terminalId,
      osc_state: osc,
      turn_seq: thread?.revision ?? 0,
      children,
      summary: settled ? `Terminal ${terminalId} settled (${osc}).` : `Terminal ${terminalId} still ${osc}.`,
    };
  }

  getTerminal(terminalId: string): HerdrTerminalRecord | undefined {
    const thread = this.findThread(terminalId);
    return thread ? this.toRecord(thread) : undefined;
  }

  listTerminals(): HerdrTerminalRecord[] {
    try {
      return this.getHub()
        .overview(this.defaultOwner)
        .threads.map((t) => this.toRecord(t));
    } catch {
      return [];
    }
  }
}
