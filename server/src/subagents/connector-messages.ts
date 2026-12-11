import { ControlPlaneApiError } from '../errors.js';
import { computeDigest, now } from '../shared/primitives.js';
import type { LegacyMigrationOptions, LegacyMigrationReport } from '../migrate-legacy.js';
import type { OfficePlatformServices } from '../office-bridge.js';
import type { TodoService } from '../todos.js';
import type { TodoItem } from '../todo-types.js';
import { FAKE_CONNECTOR_REF, fakeConnector, probeOpenClaw, todoFromInbound, type ConnectorItem } from '../channels/legacy-connectors.js';
import type { Event } from '../runs/types.js';
import { type BotProfile, type BotJob, type ChatMessage, chatPreview } from './types.js';
import type { Store } from '../goals/store.js';

export interface ConnectorMessagesPorts extends Pick<ConnectorMessages, 'seedFakeConnector'> {
  readonly assertWritable: () => void;
  readonly fakeConnectors: boolean;
  readonly office: OfficePlatformServices;
  readonly store: Store;
  readonly todos: TodoService;
}

interface ConnectorMessagesHooks {
  readonly normalizeMessageBody: (raw: unknown) => string;
  readonly migrate: (owner: string, options: LegacyMigrationOptions) => LegacyMigrationReport;
  readonly forwardInbound: (owner: string, ref: string, message: ChatMessage) => void;
}

export class ConnectorMessages {
  private connectorStates = new Map<string, string>();
  constructor(private readonly ports: ConnectorMessagesPorts, private readonly hooks: ConnectorMessagesHooks) {}

  // ---- assistant.connector.v1：连接器状态投影（只读）与 fake 演示 ----

  upsertMigratedConnector(owner: string, connector: ConnectorItem) {
    this.ports.store.customConnectors.set(`${owner}/${connector.connector_ref}`, connector);
    this.ports.store.onMutation();
  }

  upsertMigratedBot(owner: string, input: { bot_ref: string; display_name: string; role_summary: string; job: BotJob; runtime_ref: string }) {
    const existing = this.ports.store.bots.get(input.bot_ref);
    const updatedAt = now();
    const bot: BotProfile = {
      bot_ref: input.bot_ref,
      owner_ref: owner,
      display_name: input.display_name,
      role_summary: input.role_summary,
      authority: 'product_run_facade',
      canonical_chat_ref: `chat_${input.bot_ref}`,
      live_owner_state: 'idle',
      delivery_state: 'completed',
      status_note: '已迁移至 Personal Assistant 原生 Pi 内核。',
      updated_at: updatedAt,
      job: input.job,
      avatar_hue: existing?.avatar_hue ?? 196,
      revision: (existing?.revision ?? 0) + 1,
      editable: true,
      runtime_ref: input.runtime_ref,
    };
    this.ports.store.bots.set(bot.bot_ref, bot);
    this.ports.store.onMutation();
    return bot;
  }

  migrateLegacy(owner: string, options: LegacyMigrationOptions): LegacyMigrationReport {
    this.ports.assertWritable();
    return this.hooks.migrate(owner, options);
  }

  private connectorItems(owner: string): ConnectorItem[] {
    const custom = [...this.ports.store.customConnectors.entries()]
      .filter(([k]) => k.startsWith(`${owner}/`))
      .map(([, v]) => v);
    const managed = this.ports.office.tooling.listConnectors(owner).connectors as unknown as ConnectorItem[];
    const items = [...managed, ...custom, ...this.ports.office.connectors.connectorItems(), probeOpenClaw()];
    if (this.ports.fakeConnectors) {
      const msgs = this.ports.store.chatMessages.get(`connector:${owner}/${FAKE_CONNECTOR_REF}`) ?? [];
      items.unshift(fakeConnector(msgs.at(-1)?.created_at));
    }
    return items;
  }

  listConnectors(owner: string) {
    this.ports.seedFakeConnector(owner);
    const items = this.connectorItems(owner);
    for (const c of items) this.noteConnectorState(owner, c);
    return items;
  }

  private noteConnectorState(owner: string, c: ConnectorItem) {
    const key = `${owner}/${c.connector_ref}`;
    const before = this.connectorStates.get(key);
    if (before === c.state) return;
    this.connectorStates.set(key, c.state);
    if (before !== undefined) {
      this.ports.store.emit('connector.state_changed', c.connector_ref, { connector_ref: c.connector_ref, owner_ref: owner }, { state: c.state, from: before });
    }
  }

  private requireConnector(owner: string, ref: string) {
    const c = this.connectorItems(owner).find((x) => x.connector_ref === ref);
    if (!c) throw new ControlPlaneApiError(404, 'not_found', 'Connector not found.');
    return c;
  }

  probeConnector(owner: string, ref: string) {
    const c = this.requireConnector(owner, ref);
    this.noteConnectorState(owner, c);
    return c;
  }

  private postConnector(owner: string, ref: string, input: Parameters<Store['addChatMessage']>[2]) {
    const message = this.ports.store.addChatMessage('connector', `${owner}/${ref}`, input);
    message.thread = { kind: 'connector', ref };
    this.ports.store.emit('chat.message_posted', ref, { connector_ref: ref, owner_ref: owner }, {
      message_ref: message.message_ref,
      seq: message.seq,
      thread_kind: 'connector',
      author_kind: message.author.kind,
      kind: message.kind,
      preview: chatPreview(message.body),
    });
    return message;
  }

  listConnectorMessages(owner: string, ref: string, afterSeq?: number) {
    this.requireConnector(owner, ref);
    const all = this.ports.store.chatMessages.get(`connector:${owner}/${ref}`) ?? [];
    const after = Number.isFinite(afterSeq) && (afterSeq as number) > 0 ? Math.floor(afterSeq as number) : 0;
    const messages = all.filter((m) => m.seq > after).slice(0, 100);
    return { messages, next_after_seq: messages.at(-1)?.seq ?? after, has_more: false };
  }

  /** 只有 fake 驱动能发测试消息；真实平台不代发 */
  connectorTestMessage(owner: string, ref: string, input: { body?: unknown }, idempotencyKey?: string) {
    this.ports.assertWritable();
    const c = this.requireConnector(owner, ref);
    if (c.driver !== 'fake') {
      throw new ControlPlaneApiError(403, 'permission_denied', 'Sending through a real platform requires the owner to act on that platform.', false, 'owner_authorization_required');
    }
    if (!idempotencyKey) throw new ControlPlaneApiError(400, 'idempotency_key_required', 'Test message requires an Idempotency-Key.');
    const body = this.hooks.normalizeMessageBody(input.body ?? '测试消息：控制面连通。');
    const scope = `${owner}:connector:${ref}:test:${idempotencyKey}`;
    const existing = this.ports.store.mutationIdempotency.get(scope);
    if (existing) return { replayed: true, message: existing.result as ChatMessage };
    const message = this.postConnector(owner, ref, { author: { kind: 'user' }, kind: 'text', body, delivery_state: 'delivered' });
    this.ports.store.mutationIdempotency.set(scope, { digest: computeDigest(body), result: message });
    return { replayed: false, message };
  }

  /** fake 驱动的入站演示：「待办：…」会生成 source=connector 的待办 */
  simulateConnectorInbound(owner: string, ref: string, input: { body?: unknown; author?: unknown }, idempotencyKey?: string) {
    this.ports.assertWritable();
    const c = this.requireConnector(owner, ref);
    if (c.driver !== 'fake') throw new ControlPlaneApiError(403, 'permission_denied', 'Only the fake connector accepts simulated inbound messages.', false, 'owner_authorization_required');
    if (!idempotencyKey) throw new ControlPlaneApiError(400, 'idempotency_key_required', 'Simulated inbound requires an Idempotency-Key.');
    const scope = `${owner}:connector:${ref}:inbound:${idempotencyKey}`;
    const existing = this.ports.store.mutationIdempotency.get(scope);
    if (existing) return { replayed: true, ...(existing.result as { message: ChatMessage; todo?: TodoItem }) };
    const body = this.hooks.normalizeMessageBody(input.body);
    const author = typeof input.author === 'string' && input.author.trim() ? input.author.trim().slice(0, 40) : '群友';
    const message = this.postConnector(owner, ref, { author: { kind: 'external', ref: author }, kind: 'text', body });
    this.hooks.forwardInbound(owner, ref, message);
    const title = c.capabilities.todo_sync ? todoFromInbound(body) : undefined;
    const todo = title
      ? this.ports.todos.create(owner, { title, source: 'connector', connector_ref: ref }, `connector:${ref}:${idempotencyKey}`).todo
      : undefined;
    const result = { message, ...(todo ? { todo } : {}) };
    this.ports.store.mutationIdempotency.set(scope, { digest: computeDigest(body), result });
    return { replayed: false, ...result };
  }

  /** fake 模式给模拟飞书群一段开场记录 */
  seedFakeConnector(owner: string) {
    if (!this.ports.fakeConnectors || this.ports.store.chatMessages.has(`connector:${owner}/${FAKE_CONNECTOR_REF}`)) return;
    this.postConnector(owner, FAKE_CONNECTOR_REF, { author: { kind: 'external', ref: '小林' }, kind: 'text', body: '周会纪要我放群文件了，大家看一下。' });
    this.postConnector(owner, FAKE_CONNECTOR_REF, { author: { kind: 'external', ref: '阿哲' }, kind: 'text', body: '待办：周五前把评审意见汇总一下' });
  }

  simulateControlEvent(
    owner: string,
    kind: 'digest_drift'|'herdr_events_lost'|'cursor_expired'|'run_completed_goal_active',
  ): Event {
    const nowIso = now();
    if (kind === 'digest_drift') {
      const target = [...this.ports.store.actionIntents.values()].find(
        (a) => a.owner_ref === owner && a.status === 'awaiting_approval',
      );
      if (target) {
        target.revision += 1;
        target.payload_digest = 'sha256:drifted_998877665544';
        target.preview_summary = `${target.preview_summary} [后台修订：新增 1 位抄送人]`;
        target.updated_at = nowIso;
        return this.ports.store.emit(
          'action_intent.updated',
          target.resource_id,
          { intent_ref: target.resource_id, owner_ref: owner, ...(target.goal_ref ? { goal_ref: target.goal_ref } : {}) },
          {
            status: 'awaiting_approval',
            payload_digest: target.payload_digest,
            preview_summary: target.preview_summary,
          },
          target.revision,
        );
      }
    }
    if (kind === 'herdr_events_lost') {
      const pane = [...this.ports.store.herdrPanes.values()].find((p) => p.owner_ref === owner);
      if (pane) {
        pane.state = 'events_lost';
        pane.events_lost = true;
        pane.state_seq += 1;
        pane.last_seen_at = nowIso;
        this.ports.store.emit(
          'herdr.state_changed',
          pane.pane_ref,
          { pane_ref: pane.pane_ref, owner_ref: owner },
          { state: pane.state, state_seq: pane.state_seq },
          pane.state_seq,
          'herdr',
        );
      }
      return this.ports.store.emit(
        'herdr.events_lost',
        pane?.pane_ref ?? 'pane_pa_lead_01',
        { pane_ref: pane?.pane_ref ?? 'pane_pa_lead_01', owner_ref: owner },
        { events_lost: true, state: 'events_lost' },
        pane?.state_seq ?? 43,
        'herdr',
      );
    }
    if (kind === 'cursor_expired') {
      return this.ports.store.emit(
        'stream.cursor_expired',
        'stream',
        { owner_ref: owner },
        { code: 'cursor_expired' },
        1,
      );
    }
    const run = [...this.ports.store.runs.values()].find((r) => r.owner_ref === owner);
    if (run) {
      run.status = 'completed';
      run.revision += 1;
      run.summary = 'Researcher 子运行已完成，等待下一次 Goal Tick 评估（Goal 状态保持 active）。';
      run.updated_at = nowIso;
    }
    return this.ports.store.emit(
      'run.status_changed',
      run?.ref ?? 'run_lead_01',
      { goal_ref: run?.goal_ref ?? 'goal_weekly_ops_01', run_ref: run?.ref ?? 'run_lead_01', owner_ref: owner },
      { status: 'completed', summary: run?.summary ?? 'Run completed' },
      run?.revision ?? 4,
    );
  }
}
