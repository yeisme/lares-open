import { chatPreview, type ControlPlane } from '../core.js';
import { threadKey } from '../shared/threads.js';

/**
 * Bot 世界：单个 Bot 的会话投影。
 * 建 Bot / 改 Bot / 发消息 / 分叉仍是 core.ts 的公开 API（MCP、CLI 共用），这里只持有
 * 从 http/server.ts 挪出来的只读投影，以及延续能力（见 continuity.ts）。
 */
export class BotService {
  constructor(private readonly cp: ControlPlane) {}

  /** 单聊状态投影；Bot 不属于该 owner 时返回 undefined（路由层回 404）。 */
  chatStatus(owner: string, botRef: string) {
    const store = this.cp.store;
    const bot = store.bots.get(botRef);
    if (!bot || bot.owner_ref !== owner) return undefined;
    const messages = store.chatMessages.get(threadKey('bot', botRef)) ?? [];
    const activeRuns = [...store.runs.values()].filter((run) => run.owner_ref === owner && run.bot_ref === botRef && ['accepted', 'running', 'waiting_approval', 'unknown', 'reconcile_required'].includes(run.status));
    const queuedMessages = messages.filter((message) => message.author.kind === 'user' && message.delivery_state === 'queued').length;
    const deliveryStates = messages.filter((message) => message.author.kind === 'user').map((message) => message.delivery_state).filter(Boolean);
    const status = activeRuns[0]?.status ?? (queuedMessages ? 'queued' : 'idle');
    const last = messages[messages.length - 1];
    return {
      bot_ref: botRef,
      status,
      live_owner_state: bot.live_owner_state,
      delivery_state: deliveryStates[deliveryStates.length - 1] ?? bot.delivery_state,
      active_run_refs: activeRuns.map((run) => run.ref),
      queued_message_count: queuedMessages,
      last_message: last ? { author_kind: last.author.kind, preview: chatPreview(last.body), at: last.created_at } : undefined,
    };
  }
}

const services = new WeakMap<ControlPlane, BotService>();
export function botsFor(control: ControlPlane): BotService {
  let svc = services.get(control);
  if (!svc) { svc = new BotService(control); services.set(control, svc); }
  return svc;
}
