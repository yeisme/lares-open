import { and, eq } from 'drizzle-orm';
import type { AssistantDb } from '../db/client.js';
import { assistantHerdrCommands as bindings, assistantHerdrBindings as terminals, assistantKernelRuns } from '../db/schema.js';
import { digestOf } from '../contracts/lares-bot.js';
import type { FleetHub } from '../fleet/service.js';
import type { HerdrCoreClient } from '../runtime/herdr-core.js';
import type { ReconcilePort } from './ports.js';

export class HerdrReconcilePort implements ReconcilePort {
  // The legacy single-client constructor lacks a durable binding and cannot prove settlement.
  constructor(private readonly source: HerdrCoreClient | { db: AssistantDb; hub: () => FleetHub }) {}

  async dispatchCommand(owner: string, run: string, fallback: string) {
    if (!('db' in this.source)) return { command: fallback };
    const [admission] = await this.source.db.select({ command: assistantKernelRuns.commandRef, digest: assistantKernelRuns.payloadDigest }).from(assistantKernelRuns)
      .where(and(eq(assistantKernelRuns.ownerRef, owner), eq(assistantKernelRuns.runRef, run)));
    return { command: admission?.command ?? fallback, payloadDigest: admission?.digest };
  }

  async bind(owner: string, run: string, command: string, machine: string, terminal: string, prompt: string, dispatchedAt: Date) {
    if (!('db' in this.source)) return;
    await this.source.db.insert(bindings).values({ ownerRef: owner, runRef: run, commandRef: command,
      machineRef: machine, terminalId: terminal, promptDigest: digestOf(prompt.trim()), dispatchedAt });
  }

  async inspect(input: Parameters<ReconcilePort['inspect']>[0]) {
    const insufficient = { ...input, outcome: 'insufficient' as const, reason: 'authoritative_herdr_snapshot_unavailable' };
    if (!('hub' in this.source)) return insufficient;
    try {
      const rows = await this.source.db.select({ machineRef: bindings.machineRef, terminalId: bindings.terminalId,
        promptDigest: bindings.promptDigest, dispatchedAt: bindings.dispatchedAt }).from(bindings).innerJoin(terminals,
        and(eq(bindings.ownerRef, terminals.ownerRef), eq(bindings.terminalId, terminals.terminalId))).where(and(eq(bindings.ownerRef, input.owner_ref),
        eq(bindings.runRef, input.run_ref), eq(bindings.commandRef, input.command_ref))).limit(2);
      const bound = rows[0];
      if (rows.length !== 1 || !bound?.machineRef) return insufficient;
      const hub = this.source.hub();
      const machine = hub.testRt(bound.machineRef);
      if (!machine || machine.fixture || machine.link?.state !== 'connected' || (machine.owner !== input.owner_ref && machine.owner !== '*')) return insufficient;
      // agents.list is the node's normalized session snapshot. readTranscript uses transcript.read (sessionlog).
      await hub.refreshAgents(machine);
      const visible = () => machine.link?.state === 'connected' && machine.observability === 'connected' && machine.liveTerminals?.has(bound.terminalId);
      if (!visible()) return insufficient;
      const getThread = () => hub.threadList(input.owner_ref, { machine: bound.machineRef! }).find(t => t.terminal_id === bound.terminalId);
      const thread = getThread();
      if (!thread || thread.observability !== 'connected' || thread.raw_status !== 'done') return insufficient;
      const log = await hub.readTranscript(input.owner_ref, thread.thread_ref, 400);
      const last = log.items.at(-1);
      const start = log.items.map(item => item.kind).lastIndexOf('user');
      const prompt = log.items[start];
      // Restrict the log to this dispatch: the final user turn must match its persisted payload
      // and be newer than dispatch. Ignore earlier turns and reject incomplete tool exchanges.
      if (!last || !prompt?.timestamp || !(Date.parse(prompt.timestamp) >= bound.dispatchedAt.getTime())
        || digestOf(prompt.text) !== bound.promptDigest || last.kind !== 'assistant' || !last.text?.trim() || last.seq <= prompt.seq) return insufficient;
      const pending = new Set<string>();
      let seq = prompt.seq;
      for (const item of log.items.slice(start + 1)) {
        if (item.seq !== ++seq || item.is_error) return insufficient;
        if (item.kind === 'tool_call') {
          if (!item.tool_call_id || pending.has(item.tool_call_id)) return insufficient;
          pending.add(item.tool_call_id);
        } else if (item.kind === 'tool_result' && (!item.tool_call_id || !pending.delete(item.tool_call_id))) return insufficient;
      }
      const current = getThread();
      if (pending.size || !visible() || current?.raw_status !== 'done' || current.observability !== 'connected'
        || current.revision !== thread.revision || !(log.cursor > 0)) return insufficient;
      return { ...input, opaque_refs: [thread.thread_ref, last.id], outcome: 'effect_confirmed' as const, reason: 'bound_turn_completed_in_sessionlog' };
    } catch { return insufficient; }
  }
}
