import { createHash } from 'node:crypto';
import { eq, sql } from 'drizzle-orm';
import type { AssistantDb } from '../db/client.js';
import { assistantRunEventBlobs, assistantRunEvents } from '../db/schema.js';
import { stripSecretText } from '../import/secrets.js';

/**
 * assistant.run_event.v1：Observation 的 `run_event` 子类型。
 * 事件行只存元数据；正文、diff、命令全文进本机 blob（evidence_ref）。
 */
export const RUN_EVENT_SCHEMA = 'assistant.run_event.v1';

export const RUN_EVENT_KINDS = [
  'session.started', 'turn.started', 'tool.started', 'tool.finished', 'file.changed', 'command.exec',
  'approval.requested', 'approval.resolved', 'usage.reported', 'turn.finished', 'session.ended', 'observability.gap',
] as const;
export type RunEventKind = (typeof RUN_EVENT_KINDS)[number];
export type RunEventSource = 'native' | 'hook' | 'transcript';
export type RunEventStatus = 'ok' | 'error' | 'denied' | 'cancelled' | 'unknown';
export type RunEventTokens = {
  input?: number; output?: number; cache_read?: number; cache_write?: number; reasoning?: number;
  state: 'actual' | 'estimated' | 'unknown';
};
export type RunEventActor = { kind: 'bot' | 'user' | 'runtime' | 'schedule'; ref: string };

export type RunEvent = {
  schema: typeof RUN_EVENT_SCHEMA;
  observation_kind: 'run_event';
  event_ref: string;
  owner_ref: string;
  dedupe_key: string;
  run_id: string;
  parent_run_id?: string;
  actor?: RunEventActor;
  kind: RunEventKind;
  tool?: string;
  target?: string;
  cwd?: string;
  started_at: string;
  ended_at?: string;
  tokens?: RunEventTokens;
  status?: RunEventStatus;
  evidence_ref?: string;
  source: RunEventSource;
  source_call_id?: string;
  turn_id?: string;
  /** observability.gap 的区间与原因；回填事件带 backfill:true */
  gap?: { reason: string; from: string; to?: string };
  backfill?: boolean;
  out_of_scope?: boolean;
  /** 投影出来的视图（不落库），例如 herdr.state_changed → turn.* */
  projected_from?: string;
  seq: number;
};

/** 原生/hook/transcript 适配器交给脊柱的原始输入：可以带正文，slim() 负责剥离 */
export type RunEventInput = {
  run_id: string;
  parent_run_id?: string;
  actor?: RunEventActor;
  kind: RunEventKind;
  source: RunEventSource;
  tool?: string;
  target?: string;
  cwd?: string;
  /** 租约 worktree 的绝对路径；target/cwd 里出现即改写成 $WT */
  worktree_path?: string;
  started_at?: string;
  ended_at?: string;
  tokens?: Partial<RunEventTokens>;
  status?: RunEventStatus;
  source_call_id?: string;
  turn_id?: string;
  /** 只进 blob 的正文：content/oldString/newString/patch/prompt/command/result 等 */
  body?: Record<string, unknown>;
  gap?: { reason: string; from: string; to?: string };
  backfill?: boolean;
  out_of_scope?: boolean;
};

export type RunEventBlob = { artifact_ref: string; owner_ref: string; run_id: string; body: Record<string, unknown>; created_at: string };

const SOURCE_RANK: Record<RunEventSource, number> = { native: 3, hook: 2, transcript: 1 };
const SECRETISH = /\bsk-|\bghp_|\bgh[ousr]_|\bBearer\s|\bpat_|\bxox|PRIVATE KEY/i;
/** 永不保存：Authorization、env 值、原始 payload、思维链 */
const NEVER_KEEP = new Set(['authorization', 'env', 'raw', 'raw_payload', 'system_prompt', 'reasoning_content', 'thinking']);
export const BACKFILL_WINDOW_MS = 15 * 60_000;

const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');

/** 绝对路径改写成 $WT/…；租约外的绝对路径只留文件名，主机路径不出现 */
export function rewritePath(value: string, worktreePath?: string): string {
  let out = value;
  if (worktreePath) {
    const root = worktreePath.replace(/\/+$/, '');
    out = out.split(root).join('$WT');
  }
  return out.replace(/(^|[\s'"=(:])((?:\/[^\s'"/)]+)+\/?)/g, (_m, lead: string, abs: string) => {
    const last = abs.replace(/\/$/, '').split('/').pop() ?? '';
    return `${lead}$HOST/…/${last}`;
  });
}

/** target/cwd 只要含 key 模式就整段替换；否则截断并逐段脱敏 */
export function slimText(value: string | undefined, max: number, worktreePath?: string): string | undefined {
  if (value === undefined || value === '') return undefined;
  if (SECRETISH.test(value)) return '[redacted]';
  const flat = rewritePath(stripSecretText(value.replace(/\s+/g, ' ').trim()).text, worktreePath);
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

function slimCwd(cwd: string | undefined, worktreePath?: string): string | undefined {
  if (!cwd) return undefined;
  if (worktreePath) {
    const root = worktreePath.replace(/\/+$/, '');
    if (cwd === root) return '$WT';
    if (cwd.startsWith(`${root}/`)) return `$WT/${cwd.slice(root.length + 1)}`;
  }
  return cwd.startsWith('$WT') ? cwd : '$WT';
}

function cleanBody(body: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(body)) {
    if (NEVER_KEEP.has(k.toLowerCase())) continue;
    out[k] = typeof v === 'string' ? stripSecretText(v).text : v === undefined ? undefined : JSON.parse(stripSecretText(JSON.stringify(v)).text);
  }
  return out;
}

function normTokens(t: Partial<RunEventTokens> | undefined): RunEventTokens | undefined {
  if (!t) return undefined;
  const nums = ['input', 'output', 'cache_read', 'cache_write', 'reasoning'] as const;
  const out: RunEventTokens = { state: t.state ?? 'unknown' };
  for (const n of nums) {
    const v = t[n];
    if (typeof v === 'number' && Number.isFinite(v) && v >= 0) out[n] = Math.floor(v);
  }
  // 缺数据就是 unknown，不能写 0
  if (out.state !== 'unknown' && nums.every((n) => out[n] === undefined)) out.state = 'unknown';
  return out;
}

/**
 * slim()：把原始输入切成「事件行（只元数据）」和「blob（正文）」。
 * 事件行不含 content/oldString/newString/patch/prompt/命令全文、key 片段与主机绝对路径。
 */
export function slim(input: RunEventInput): { row: Omit<RunEvent, 'schema' | 'observation_kind' | 'event_ref' | 'owner_ref' | 'dedupe_key' | 'seq'>; body?: Record<string, unknown> } {
  const tool = input.tool ? input.tool.slice(0, 64) : undefined;
  const target = slimText(input.target, 120, input.worktree_path);
  const body = input.body ? cleanBody(input.body) : undefined;
  // hook 层永不报 tokens
  const tokens = input.source === 'hook' ? undefined : normTokens(input.tokens);
  return {
    row: {
      run_id: input.run_id,
      ...(input.parent_run_id ? { parent_run_id: input.parent_run_id } : {}),
      ...(input.actor ? { actor: input.actor } : {}),
      kind: input.kind,
      ...(tool ? { tool } : {}),
      ...(target ? { target } : {}),
      ...(input.cwd ? { cwd: slimCwd(input.cwd, input.worktree_path) } : {}),
      started_at: input.started_at ?? new Date().toISOString(),
      ...(input.ended_at ? { ended_at: input.ended_at } : {}),
      ...(tokens ? { tokens } : {}),
      ...(input.status ? { status: input.status } : {}),
      source: input.source,
      ...(input.source_call_id ? { source_call_id: input.source_call_id.slice(0, 128) } : {}),
      ...(input.turn_id ? { turn_id: input.turn_id } : {}),
      ...(input.gap ? { gap: input.gap } : {}),
      ...(input.backfill ? { backfill: true } : {}),
      ...(input.out_of_scope ? { out_of_scope: true } : {}),
    },
    ...(body && Object.keys(body).length ? { body } : {}),
  };
}

/** sha256(run_id | kind | (source_call_id ?? tool|target|floor(started_at,1s)|ordinal)) */
export function dedupeKey(row: { run_id: string; kind: RunEventKind; source_call_id?: string; tool?: string; target?: string; started_at: string; turn_id?: string }, ordinal = 0): string {
  if (row.kind === 'usage.reported') return sha256(`${row.run_id}|usage|${row.turn_id ?? 'run'}`);
  const second = Math.floor(Date.parse(row.started_at) / 1000);
  const tail = row.source_call_id ?? `${row.tool ?? ''}|${row.target ?? ''}|${second}|${ordinal}`;
  return sha256(`${row.run_id}|${row.kind}|${tail}`);
}

export type RecordResult = { event: RunEvent; replayed: boolean; upgraded: boolean };

export type RunEventPersistError = {
  kind: 'event' | 'blob';
  ref: string;
  owner_ref: string;
  run_id: string;
  error: Error;
  failed_at: string;
};

export type RunEventSpineHooks = {
  /** 每条新事件/升级写进 owner 事件序列（/v1/ui/events 投影） */
  onRecorded?: (owner: string, event: RunEvent, upgraded: boolean) => void;
  /** Run 终态时间：用于 15 分钟回填窗口 */
  runEndedAt?: (owner: string, runRef: string) => string | undefined;
  now?: () => number;
};

/** 每个 Run 的事件脊柱：去重、层级覆盖、usage 单条、缺口回填 */
export class RunEventSpine {
  /** `${owner}|${dedupe_key}` → event */
  readonly events = new Map<string, RunEvent>();
  readonly blobs = new Map<string, RunEventBlob>();
  private seqByOwner = new Map<string, number>();
  private db?: AssistantDb;
  private pending: Promise<RunEventPersistError | undefined>[] = [];
  private persistErrors: RunEventPersistError[] = [];
  private persistedEvents = new Set<string>();
  private persistedBlobs = new Set<string>();

  constructor(private readonly hooks: RunEventSpineHooks = {}) {}

  private now(): number {
    return this.hooks.now?.() ?? Date.now();
  }

  get lastPersistenceError(): RunEventPersistError | undefined {
    return this.persistErrors[this.persistErrors.length - 1];
  }

  persistenceErrors(): RunEventPersistError[] {
    return [...this.persistErrors];
  }

  isEventPersisted(owner: string, key: string): boolean {
    return this.persistedEvents.has(`${owner}|${key}`);
  }

  isBlobPersisted(artifactRef: string): boolean {
    return this.persistedBlobs.has(artifactRef);
  }

  async attach(db: AssistantDb, owner?: string): Promise<void> {
    await ensureRunEventTable(db);
    this.db = db;
    this.persistErrors = [];
    const rows = owner
      ? await db.select().from(assistantRunEvents).where(eq(assistantRunEvents.ownerRef, owner))
      : await db.select().from(assistantRunEvents);
    for (const r of rows) {
      const data = (typeof r.dataJson === 'string' ? JSON.parse(r.dataJson) : r.dataJson) as RunEvent;
      const mapKey = `${r.ownerRef}|${r.dedupeKey}`;
      this.events.set(mapKey, data);
      this.persistedEvents.add(mapKey);
      this.seqByOwner.set(r.ownerRef, Math.max(this.seqByOwner.get(r.ownerRef) ?? 0, data.seq));
    }
    const blobs = owner
      ? await db.select().from(assistantRunEventBlobs).where(eq(assistantRunEventBlobs.ownerRef, owner))
      : await db.select().from(assistantRunEventBlobs);
    for (const b of blobs) {
      const data = (typeof b.dataJson === 'string' ? JSON.parse(b.dataJson) : b.dataJson) as RunEventBlob;
      this.blobs.set(b.artifactRef, data);
      this.persistedBlobs.add(b.artifactRef);
    }
  }

  async settle(): Promise<void> {
    const p = this.pending;
    this.pending = [];
    const results = await Promise.all(p);
    const failures = results.filter((r): r is RunEventPersistError => r !== undefined);
    if (failures.length > 0) {
      const first = failures[0]!;
      const message = failures.length === 1
        ? `RunEventSpine persistence failed for ${first.kind} ${first.ref}: ${first.error.message}`
        : `RunEventSpine persistence failed for ${failures.length} write(s); first (${first.kind} ${first.ref}): ${first.error.message}`;
      throw new Error(message, { cause: first.error });
    }
  }

  private trackWrite(
    meta: { kind: 'event' | 'blob'; ref: string; owner_ref: string; run_id: string },
    runWrite: () => PromiseLike<unknown>,
    onSuccess: () => void,
  ): void {
    let op: Promise<unknown>;
    try {
      op = Promise.resolve(runWrite());
    } catch (err) {
      op = Promise.reject(err);
    }
    const tracked = op.then(
      () => {
        onSuccess();
        return undefined;
      },
      (err: unknown) => {
        const error = err instanceof Error ? err : new Error(String(err));
        const entry: RunEventPersistError = {
          ...meta,
          error,
          failed_at: new Date(this.now()).toISOString(),
        };
        this.persistErrors.push(entry);
        return entry;
      },
    );
    this.pending.push(tracked);
  }

  private persist(event: RunEvent): void {
    if (!this.db) return;
    const db = this.db;
    const mapKey = `${event.owner_ref}|${event.dedupe_key}`;
    this.persistedEvents.delete(mapKey);
    const values = {
      ownerRef: event.owner_ref, dedupeKey: event.dedupe_key, eventRef: event.event_ref, runRef: event.run_id,
      kind: event.kind, seq: event.seq, source: event.source, dataJson: event,
    };
    this.trackWrite(
      { kind: 'event', ref: event.event_ref, owner_ref: event.owner_ref, run_id: event.run_id },
      () => db.insert(assistantRunEvents).values(values)
        .onConflictDoUpdate({ target: [assistantRunEvents.ownerRef, assistantRunEvents.dedupeKey], set: { source: values.source, dataJson: values.dataJson } }),
      () => this.persistedEvents.add(mapKey),
    );
  }

  private nextSeq(owner: string): number {
    const n = (this.seqByOwner.get(owner) ?? 0) + 1;
    this.seqByOwner.set(owner, n);
    return n;
  }

  /** transcript 回填只允许在 Run 终态后 15 分钟内 */
  backfillAllowed(owner: string, runRef: string): boolean {
    const ended = this.hooks.runEndedAt?.(owner, runRef);
    if (!ended) return true;
    return this.now() - Date.parse(ended) <= BACKFILL_WINDOW_MS;
  }

  record(owner: string, input: RunEventInput, ordinal = 0): RecordResult | { rejected: 'backfill_window_closed' } {
    if (input.source === 'transcript' && !this.backfillAllowed(owner, input.run_id)) return { rejected: 'backfill_window_closed' };
    const { row, body } = slim(input);
    const key = dedupeKey(row, ordinal);
    const mapKey = `${owner}|${key}`;
    const existing = this.events.get(mapKey);
    if (existing) {
      const merged = mergeLayer(existing, row);
      if (!merged) return { event: existing, replayed: true, upgraded: false };
      if (body && !merged.evidence_ref) merged.evidence_ref = this.putBlob(owner, row.run_id, body);
      this.events.set(mapKey, merged);
      this.persist(merged);
      this.hooks.onRecorded?.(owner, merged, true);
      return { event: merged, replayed: true, upgraded: true };
    }
    const event: RunEvent = {
      schema: RUN_EVENT_SCHEMA,
      observation_kind: 'run_event',
      event_ref: `evt_${key.slice(0, 16)}`,
      owner_ref: owner,
      dedupe_key: key,
      ...row,
      ...(body ? { evidence_ref: this.putBlob(owner, row.run_id, body) } : {}),
      seq: this.nextSeq(owner),
    };
    this.events.set(mapKey, event);
    this.persist(event);
    this.hooks.onRecorded?.(owner, event, false);
    return { event, replayed: false, upgraded: false };
  }

  /** Herdr socket 断开：一条 observability.gap，Run 状态不动 */
  gap(owner: string, runRef: string, reason: string, from = new Date(this.now()).toISOString()): RunEvent {
    const existing = this.openGaps(owner, runRef);
    if (existing.length > 0) return existing[0]!;
    const res = this.record(owner, { run_id: runRef, kind: 'observability.gap', source: 'native', status: 'unknown', started_at: from, source_call_id: `gap:${from}`, gap: { reason, from } });
    return (res as RecordResult).event;
  }

  /**
   * Reconcile persisted Herdr pane `events_lost` / `disconnected` state with durable `observability.gap` rows after restart.
   * Never creates duplicate open gaps, and does not re-open gaps durably closed at or after the pane's `last_seen_at`.
   */
  rehydrateHerdrGaps(
    owner: string,
    panes: Iterable<{ owner_ref: string; terminal_id?: string; labels?: Record<string, string>; events_lost?: boolean; state?: string; observability_state?: string; last_seen_at?: string }>,
    runs: Iterable<{ ref: string; owner_ref: string; herdr_terminal_id?: string }>,
  ): RunEvent[] {
    const runList = [...runs].filter((r) => r.owner_ref === owner);
    const created: RunEvent[] = [];
    for (const pane of panes) {
      if (pane.owner_ref !== owner) continue;
      const isEventsLost = pane.events_lost === true || pane.state === 'events_lost' || pane.observability_state === 'events_lost';
      const isDisconnected = pane.state === 'disconnected' || pane.observability_state === 'observability_disconnected' || pane.observability_state === 'disconnected';
      if (!isEventsLost && !isDisconnected) continue;
      const reason = isEventsLost ? 'herdr.events_lost' : 'herdr.observability_disconnected';
      const from = pane.last_seen_at ?? new Date(this.now()).toISOString();
      const fromMs = Date.parse(from);
      for (const run of runList) {
        const linked = (pane.terminal_id && run.herdr_terminal_id === pane.terminal_id) || pane.labels?.pa_run === run.ref;
        if (!linked) continue;
        if (this.openGaps(owner, run.ref).length > 0) continue;
        const alreadyClosedAfter = this.list(owner, new Set([run.ref])).some(
          (e) => e.kind === 'observability.gap' && e.gap?.to && (!Number.isFinite(fromMs) || Date.parse(e.gap.to) >= fromMs),
        );
        if (alreadyClosedAfter) continue;
        created.push(this.gap(owner, run.ref, reason, from));
      }
    }
    return created;
  }

  /** 关闭缺口区间（重连时间） */
  closeGap(owner: string, runRef: string, to = new Date(this.now()).toISOString()): void {
    for (const [k, e] of this.events) {
      if (e.owner_ref === owner && e.run_id === runRef && e.kind === 'observability.gap' && e.gap && !e.gap.to) {
        const next = { ...e, gap: { ...e.gap, to }, ended_at: to };
        this.events.set(k, next);
        this.persist(next);
      }
    }
  }

  openGaps(owner: string, runRef: string): RunEvent[] {
    return this.list(owner, new Set([runRef])).filter((e) => e.kind === 'observability.gap' && !e.gap?.to);
  }

  /** transcript 回填缺口区间：带 source:'transcript' 与 backfill:true */
  backfill(owner: string, runRef: string, inputs: Omit<RunEventInput, 'source' | 'run_id'>[]): { recorded: number; replayed: number; rejected?: 'backfill_window_closed' } {
    if (!this.backfillAllowed(owner, runRef)) return { recorded: 0, replayed: 0, rejected: 'backfill_window_closed' };
    let recorded = 0;
    let replayed = 0;
    const perSecond = new Map<string, number>();
    for (const input of inputs) {
      const sec = `${input.kind}|${Math.floor(Date.parse(input.started_at ?? new Date(this.now()).toISOString()) / 1000)}`;
      const ord = perSecond.get(sec) ?? 0;
      perSecond.set(sec, ord + 1);
      const res = this.record(owner, { ...input, run_id: runRef, source: 'transcript', backfill: true }, ord);
      if ('rejected' in res) continue;
      if (res.replayed) replayed += 1;
      else recorded += 1;
    }
    return { recorded, replayed };
  }

  list(owner: string, runRefs: Set<string>): RunEvent[] {
    return [...this.events.values()]
      .filter((e) => e.owner_ref === owner && runRefs.has(e.run_id))
      .sort((a, b) => a.seq - b.seq);
  }

  blob(owner: string, ref: string): RunEventBlob | undefined {
    const b = this.blobs.get(ref);
    return b && b.owner_ref === owner ? b : undefined;
  }

  /** Store a body as a local evidence blob (content-addressed per owner+run); returns its art_ ref. */
  putBlob(owner: string, runRef: string, body: Record<string, unknown>): string {
    const ref = `art_${sha256(`${owner}|${runRef}|${JSON.stringify(body)}`).slice(0, 20)}`;
    let blob = this.blobs.get(ref);
    if (!blob) {
      blob = { artifact_ref: ref, owner_ref: owner, run_id: runRef, body, created_at: new Date(this.now()).toISOString() };
      this.blobs.set(ref, blob);
    }
    if (this.db && !this.persistedBlobs.has(ref)) {
      const db = this.db;
      const toPersist = blob;
      this.trackWrite(
        { kind: 'blob', ref, owner_ref: owner, run_id: runRef },
        () => db.insert(assistantRunEventBlobs).values({ artifactRef: ref, ownerRef: owner, runRef, dataJson: toPersist }).onConflictDoNothing(),
        () => this.persistedBlobs.add(ref),
      );
    }
    return ref;
  }
}

/**
 * 层级覆盖：高层覆盖低层；低层只补高层缺的字段（如 tokens unknown → actual）。
 * 返回 undefined 表示没有任何变化（纯重放）。
 */
export function mergeLayer(existing: RunEvent, incoming: Omit<RunEvent, 'schema' | 'observation_kind' | 'event_ref' | 'owner_ref' | 'dedupe_key' | 'seq'>): RunEvent | undefined {
  const higher = SOURCE_RANK[incoming.source] > SOURCE_RANK[existing.source];
  const next: RunEvent = { ...existing };
  let changed = false;
  const fields = ['status', 'ended_at', 'tool', 'target', 'cwd', 'actor', 'parent_run_id', 'source_call_id', 'out_of_scope'] as const;
  for (const f of fields) {
    const v = incoming[f];
    if (v === undefined) continue;
    if (next[f] === undefined || (higher && next[f] !== v)) {
      (next as Record<string, unknown>)[f] = v;
      changed = true;
    }
  }
  const tokRank = (t?: RunEventTokens) => (!t || t.state === 'unknown' ? 0 : t.state === 'estimated' ? 1 : 2);
  if (incoming.tokens && tokRank(incoming.tokens) > tokRank(next.tokens)) {
    next.tokens = incoming.tokens;
    changed = true;
  } else if (incoming.tokens && higher && tokRank(incoming.tokens) === tokRank(next.tokens) && tokRank(incoming.tokens) > 0
    && JSON.stringify(incoming.tokens) !== JSON.stringify(next.tokens)) {
    next.tokens = incoming.tokens;
    changed = true;
  }
  if (higher) {
    next.source = incoming.source;
    if (next.backfill && !incoming.backfill) delete next.backfill;
    changed = true;
  }
  return changed ? next : undefined;
}

export async function ensureRunEventTable(db: AssistantDb): Promise<void> {
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS assistant_run_events (
      owner_ref text NOT NULL,
      dedupe_key text NOT NULL,
      event_ref text NOT NULL,
      run_ref text NOT NULL,
      kind text NOT NULL,
      seq integer NOT NULL,
      source text NOT NULL,
      data_json jsonb NOT NULL DEFAULT '{}'::jsonb,
      created_at timestamptz NOT NULL DEFAULT now()
    )
  `);
  await db.execute(sql`CREATE UNIQUE INDEX IF NOT EXISTS assistant_run_events_owner_dedupe_uq ON assistant_run_events (owner_ref, dedupe_key)`);
  await db.execute(sql`CREATE INDEX IF NOT EXISTS assistant_run_events_owner_run_idx ON assistant_run_events (owner_ref, run_ref, seq)`);
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS assistant_run_event_blobs (
      artifact_ref text PRIMARY KEY,
      owner_ref text NOT NULL,
      run_ref text NOT NULL,
      data_json jsonb NOT NULL DEFAULT '{}'::jsonb,
      created_at timestamptz NOT NULL DEFAULT now()
    )
  `);
}

/** 旧事件（herdr.state_changed 等）在投影时生成 run_event 视图，不重写历史 */
export function projectLegacyEvent(e: { event_type: string; aggregate_ref: string; created_at?: string; occurred_at?: string; cursor?: string | number; correlation: Record<string, string>; data: Record<string, unknown> }, owner: string): RunEvent | undefined {
  const runRef = e.correlation.run_ref ?? e.aggregate_ref;
  const at = e.occurred_at ?? e.created_at ?? new Date().toISOString();
  const map: Record<string, { kind: RunEventKind; status?: RunEventStatus } | undefined> = {
    'run.step_started': { kind: 'tool.started' },
    'run.step_finished': { kind: 'tool.finished', status: e.data.status === 'failed' ? 'error' : 'ok' },
    'run.subagent_spawned': { kind: 'session.started' },
    'run.steered': { kind: 'approval.resolved', status: 'ok' },
    'herdr.state_changed': e.data.state === 'working' || e.data.state === 'running'
      ? { kind: 'turn.started' }
      : e.data.state === 'done' || e.data.state === 'idle'
        ? { kind: 'turn.finished', status: 'ok' }
        : undefined,
    'herdr.observability_disconnected': { kind: 'observability.gap', status: 'unknown' },
  };
  const m = map[e.event_type];
  if (!m) return undefined;
  const tool = typeof e.data.tool_name === 'string' ? e.data.tool_name.slice(0, 64) : undefined;
  const title = typeof e.data.title === 'string' ? slimText(e.data.title, 120) : undefined;
  const key = sha256(`${runRef}|${m.kind}|legacy:${e.event_type}:${e.cursor ?? at}`);
  return {
    schema: RUN_EVENT_SCHEMA,
    observation_kind: 'run_event',
    event_ref: `evt_${key.slice(0, 16)}`,
    owner_ref: owner,
    dedupe_key: key,
    run_id: runRef,
    ...(e.correlation.parent_run_ref ? { parent_run_id: e.correlation.parent_run_ref } : {}),
    kind: m.kind,
    ...(tool ? { tool } : {}),
    ...(title ? { target: title } : {}),
    started_at: at,
    ...(m.status ? { status: m.status } : {}),
    source: 'native',
    projected_from: e.event_type,
    seq: 0,
  };
}

