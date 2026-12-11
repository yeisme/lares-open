import { isPrivateEgressAllowed, pinnedOutboundRequest, resolveSafeOutboundUrl, type DnsLookupFn } from '../channels/egress.js';
import { encryptPayload, fromB64u, vapidAuthorization } from './webpush.js';
import { pushStore, type PushSub, type PushStore } from './store.js';

export type PushPayload = { title: string; body: string; url: string; tag: string };
export type PushOutcome = { sent: number; removed: number; failed: number; skipped?: number; skipReason?: string };
export type PushUrgency = 'high' | 'normal' | 'low';

export type PushEvent = {
  event_id?: string;
  event_type: string;
  aggregate_ref: string;
  correlation: Record<string, string>;
  data: Record<string, unknown>;
};

/**
 * Per-ControlPlane 推送策略（quiet hours / 事件开关 / 熔断 / 通道开关）。
 * 通过 `registerPushPolicy(store, policy)` 注册到具体 store 实例，由 `attachPushSender`
 * 读取；绝不改写 pushSender 上的全局回调字段（禁止全局单例回调覆盖）。
 */
export interface PushPolicy {
  shouldSend(ctx: { owner: string; event: PushEvent; payload: PushPayload; urgency: PushUrgency }): { ok: true } | { ok: false; reason: string };
  onDelivery(ctx: {
    owner: string;
    event: PushEvent;
    payload: PushPayload;
    outcome: PushOutcome | { skipped: true; reason: string };
  }): void;
}

export const RATE_WINDOW_MS = 30_000;
export const DEDUPE_WINDOW_MS = 5 * 60_000;
/** 去重/限流表的 LRU 硬上限（TTL 清理之外）。 */
const DEDUPE_LRU_CAP = 500;
export const pushEnabled = (store: PushStore = pushStore): boolean => process.env.PA_PUSH_ENABLED === '1' || store.hasAny();

/**
 * Privacy-safe mapping: titles are generic and the body never carries message content, because push services relay
 * the payload (encrypted) and the server cannot know whether the phone is locked.
 */
export function payloadForEvent(e: PushEvent): (PushPayload & { owner: string }) | null {
  const owner = e.correlation.owner_ref;
  if (!owner) return null;
  const d = e.data;
  switch (e.event_type) {
    case 'chat.message_posted': {
      if (d.author_kind !== 'bot' && d.author_kind !== 'agent') return null;
      // silent_push：晨报/提醒走专用通道，不再随 chat.message_posted 重复推
      if (d.silent === true || d.silent_push === true) return null;
      const kind = d.thread_kind === 'team' ? 'team' : d.thread_kind === 'connector' ? 'connector' : 'bot';
      return { owner, title: 'Bot 回复了你', body: '打开查看', url: `#/bots/${kind}/${encodeURIComponent(e.aggregate_ref)}`, tag: `chat:${e.aggregate_ref}` };
    }
    case 'approval.created':
      // tag 必须按审批聚合区分：固定 'approval' 会被 30s 窗口吞掉第二条真实审批
      return { owner, title: '有一项等你批准', body: '打开查看', url: '#/quests?tab=decide', tag: `approval:${e.aggregate_ref}` };
    case 'run.status_changed': {
      const run = e.correlation.run_ref || e.aggregate_ref;
      const url = `#/runs/${encodeURIComponent(run)}`;
      // 常驻 Bot 的结果由 resident.run_completed 单独推，避免同一次运行推两条
      if (d.trigger === 'resident') return null;
      if (d.status === 'completed') return { owner, title: '一次运行已结束', body: '打开查看', url, tag: `run:${run}` };
      if (d.status === 'failed' || d.status === 'permission_denied') return { owner, title: '一次运行出错了', body: '打开查看', url, tag: `run:${run}` };
      if (d.status === 'unknown' || d.status === 'reconcile_required') return { owner, title: '有运行需要你核对', body: '打开查看', url, tag: `run:${run}` };
      return null;
    }
    case 'resident.run_completed': {
      const run = e.correlation.run_ref || e.aggregate_ref;
      const bot = e.correlation.bot_ref;
      const url = bot ? `#/bots/bot/${encodeURIComponent(bot)}?inbox=1` : `#/runs/${encodeURIComponent(run)}`;
      return d.status === 'failed'
        ? { owner, title: '常驻任务出错了', body: '打开查看', url, tag: `resident:${run}` }
        : { owner, title: '常驻 Bot 有新结果', body: '打开查看', url, tag: `resident:${run}` };
    }
    case 'fleet.thread.needs_you': {
      const threadRef = typeof d.thread_ref === 'string' ? d.thread_ref : e.aggregate_ref;
      return { owner, title: '有线程在等你确认', body: '打开终端查看', url: `#/fleet?thread=${encodeURIComponent(threadRef)}`, tag: `thread:${threadRef}` };
    }
    case 'todo.review_needed': {
      const todoRef = typeof d.todo_ref === 'string' ? d.todo_ref : e.aggregate_ref;
      return { owner, title: '有一条待办等你确认完成', body: '打开查看', url: `#/tasks?side=todo:${encodeURIComponent(todoRef)}`, tag: `todo:${todoRef}` };
    }
    case 'steward.brief_delivered': {
      const bot = typeof d.bot_ref === 'string' && d.bot_ref ? d.bot_ref : e.correlation.bot_ref;
      const day = typeof d.day === 'string' && d.day ? d.day : e.aggregate_ref;
      return {
        owner,
        title: '今日晨报已送达',
        body: '打开查看',
        url: bot ? `#/bots/bot/${encodeURIComponent(bot)}` : '#/',
        tag: `steward:brief:${day}`,
      };
    }
    case 'steward.nudge_sent': {
      const bot = typeof d.bot_ref === 'string' && d.bot_ref ? d.bot_ref : e.correlation.bot_ref;
      const key = typeof d.dedupe_key === 'string' && d.dedupe_key ? d.dedupe_key : e.aggregate_ref;
      return {
        owner,
        title: '管家提醒',
        body: '打开查看',
        url: bot ? `#/bots/bot/${encodeURIComponent(bot)}` : '#/',
        tag: `steward:nudge:${key}`,
      };
    }
    default: return null;
  }
}

export class PushSender {
  private last = new Map<string, number>();
  private seenEventIds = new Map<string, number>();
  private seenDedupeKeys = new Map<string, number>();
  private inflight = new Set<Promise<unknown>>();
  now: () => number = () => Date.now();
  dnsLookup?: DnsLookupFn;
  testFetch?: (input: URL | RequestInfo, init?: RequestInit) => Promise<Response>;
  constructor(private readonly store: PushStore = pushStore) {}

  clearDedupe(): void {
    this.last.clear();
    this.seenEventIds.clear();
    this.seenDedupeKeys.clear();
  }

  /** TTL 过期清理 + LRU 硬上限（防止去重/限流表无限增长）。 */
  private prune(map: Map<string, number>, t: number, ttlMs: number): void {
    if (map.size <= DEDUPE_LRU_CAP) return;
    for (const [k, v] of map) {
      if (t - v >= ttlMs) map.delete(k);
    }
    while (map.size > DEDUPE_LRU_CAP) {
      const first = map.keys().next().value;
      if (first === undefined) break;
      map.delete(first);
    }
  }

  /**
   * 核心投递判定。顺序契约（review P1）：
   * 1) 只读检查去重/限流（命中即丢弃，不写表）；
   * 2) policy.shouldSend（免打扰/事件开关/熔断/通道开关）——命中时**不写任何去重/限流表**，
   *    只通过 policy.onDelivery 留审计（含 kill switch），否则被拦下的通知在窗口内重放会被永久吞掉；
   * 3) 判定通过后才写入去重/限流表并发送。
   */
  handleEvent(event: PushEvent, policy?: PushPolicy): void {
    if (!pushEnabled(this.store)) return;
    const p = payloadForEvent(event);
    if (!p) return;
    const t = this.now();

    // ---- 只读去重检查（不写表）----
    if (event.event_id) {
      const seenAt = this.seenEventIds.get(event.event_id);
      if (seenAt !== undefined && t - seenAt < DEDUPE_WINDOW_MS) return;
    }
    const dedupeRaw = typeof event.data.dedupe_key === 'string' ? event.data.dedupe_key.trim() : '';
    const dKey = dedupeRaw ? `${p.owner}|${dedupeRaw}` : undefined;
    if (dKey) {
      const seenAt = this.seenDedupeKeys.get(dKey);
      if (seenAt !== undefined && t - seenAt < DEDUPE_WINDOW_MS) return;
    }
    const key = `${p.owner}|${p.tag}`;
    const prev = this.last.get(key);
    if (prev !== undefined && t - prev < RATE_WINDOW_MS) return;

    // ---- 策略门控（拒绝时不写去重/限流表，只留审计）----
    const { owner, ...payload } = p;
    const urgency: PushUrgency =
      event.event_type === 'approval.created' || event.event_type === 'fleet.thread.needs_you' ? 'high' : 'normal';
    if (policy) {
      const verdict = policy.shouldSend({ owner, event, payload, urgency });
      if (!verdict.ok) {
        try {
          policy.onDelivery({ owner, event, payload, outcome: { skipped: true, reason: verdict.reason } });
        } catch {
          // 审计失败不影响主流程
        }
        return;
      }
    }

    // ---- 判定通过，写入去重/限流表 ----
    if (event.event_id) {
      this.seenEventIds.set(event.event_id, t);
      this.prune(this.seenEventIds, t, DEDUPE_WINDOW_MS);
    }
    if (dKey) {
      this.seenDedupeKeys.set(dKey, t);
      this.prune(this.seenDedupeKeys, t, DEDUPE_WINDOW_MS);
    }
    this.last.set(key, t);
    this.prune(this.last, t, RATE_WINDOW_MS);

    const job = this.sendToOwner(owner, payload, urgency)
      .then((outcome) => {
        try {
          policy?.onDelivery({ owner, event, payload, outcome });
        } catch {
          // isolate observer errors
        }
      })
      .catch(() => undefined)
      .finally(() => this.inflight.delete(job));
    this.inflight.add(job);
  }

  /** 兼容入口：不带策略（策略经 attachPushSender 的 per-store 闭包注入）。 */
  onEvent = (event: PushEvent): void => this.handleEvent(event);

  async flush(): Promise<void> { while (this.inflight.size) await Promise.all([...this.inflight]); }

  async sendToOwner(owner: string, payload: PushPayload, urgency: 'normal' | 'high' | 'low' = 'normal', beforeSend?: () => boolean | string): Promise<PushOutcome> {
    const out: PushOutcome = { sent: 0, removed: 0, failed: 0 };
    await Promise.all(this.store.list(owner).map(async (s) => {
      const verdict = beforeSend?.();
      if (beforeSend && verdict !== true) {
        out.skipped = (out.skipped ?? 0) + 1;
        out.skipReason ??= typeof verdict === 'string' ? verdict : 'device_locked';
        return;
      }
      const r = await this.sendOne(s, payload, urgency);
      if (r === 'ok') out.sent++; else if (r === 'gone') out.removed++; else out.failed++;
    }));
    await this.store.settle();
    if (!out.skipped) delete out.skipped;
    return out;
  }

  private async sendOne(sub: PushSub, payload: PushPayload, urgency: string): Promise<'ok' | 'gone' | 'failed'> {
    let resolved: Awaited<ReturnType<typeof resolveSafeOutboundUrl>>;
    try {
      const rawUrl = new URL(sub.endpoint);
      const localTestLoopback =
        process.env.NODE_ENV !== 'production' &&
        (process.env.NODE_ENV === 'test' || process.env.PA_PUSH_ALLOW_LOOPBACK_ENDPOINT === '1') &&
        rawUrl.protocol === 'http:' &&
        (rawUrl.hostname === '127.0.0.1' || rawUrl.hostname === 'localhost');
      resolved = await resolveSafeOutboundUrl(sub.endpoint, {
        allowPrivate: isPrivateEgressAllowed() || localTestLoopback,
        lookupFn: this.dnsLookup,
      });
    } catch {
      console.warn('push: blocked unsafe endpoint');
      return 'failed';
    }
    try {
      const body = encryptPayload(Buffer.from(JSON.stringify(payload)), fromB64u(sub.p256dh), fromB64u(sub.auth));
      const res = await pinnedOutboundRequest(resolved.url.toString(), {
        method: 'POST',
        headers: {
          authorization: vapidAuthorization(this.store.vapid(), resolved.url.toString(), this.store.subject()),
          'content-encoding': 'aes128gcm', 'content-type': 'application/octet-stream', ttl: '3600', urgency,
          topic: payload.tag.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 32) || 'pa',
        },
        body: new Uint8Array(body),
        signal: AbortSignal.timeout(10_000),
        redirect: 'error',
        lookupFn: this.dnsLookup,
        ...(this.testFetch ? { testFetch: this.testFetch } : {}),
        resolved,
        allowPrivate: isPrivateEgressAllowed(),
      });
      if (res.status === 404 || res.status === 410) { this.store.remove(sub.endpoint); return 'gone'; }
      if (res.ok) return 'ok';
      console.warn(`push: delivery failed status=${res.status}`);
      return 'failed';
    } catch {
      console.warn('push: delivery failed (network)');
      return 'failed';
    }
  }
}

export const pushSender = new PushSender();

// ---- per-store 策略注册（避免全局单例回调覆盖）----
const storePolicies = new WeakMap<object, PushPolicy>();

/** 把策略注册到某个 store 实例（幂等；后注册者覆盖同 store 的旧策略，但不影响其他 store）。 */
export function registerPushPolicy(store: object, policy: PushPolicy): void {
  storePolicies.set(store, policy);
}

const hooked = new WeakSet<object>();
/**
 * Idempotent per control plane store; the listener itself is a no-op while push is disabled.
 * 每个 store 一个闭包监听器，读取该 store 自己的策略——创建第二个 ControlPlane 绝不覆盖第一个的回调。
 */
export function attachPushSender(store: { subscribers: Set<(e: never) => void> }, policy?: PushPolicy): void {
  if (policy) registerPushPolicy(store, policy);
  if (hooked.has(store)) return;
  hooked.add(store);
  const listener = (event: never) => pushSender.handleEvent(event as unknown as PushEvent, storePolicies.get(store));
  store.subscribers.add(listener as never);
}
