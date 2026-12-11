/**
 * 邮件 / 日历第一方适配器（`pa_native_mail_calendar`）：
 * - IMAP / CalDAV 摘要：未读邮件、即将到来的日程与时间冲突检测（纯函数，便于离线测试）。
 * - 草稿创建是 Tier 1：只在本地生成草稿与 `payload_digest`，不碰网络。
 * - 外发（SMTP / 日历邀请）是 Tier 2：必须由用户带着 `(expected_revision, payload_digest)` 确认；
 *   摘要不符 409 且不发送，网络超时映射为 `unknown` 交给 reconcile，绝不盲目重试。
 */
import { createHash } from 'node:crypto';
import { ControlPlaneApiError } from '../errors.js';

const id = (prefix: string) => `${prefix}_${crypto.randomUUID().replaceAll('-', '').slice(0, 16)}`;
const now = () => new Date().toISOString();
const sha256 = (value: string) => `sha256:${createHash('sha256').update(value).digest('hex')}`;

export const MAIL_CALENDAR_DRIVER = 'pa_native_mail_calendar' as const;

export interface MailDigestItem {
  message_ref: string;
  subject: string;
  /** 只保留发件人显示名或域名，不回传完整地址 */
  from_label: string;
  received_at: string;
  unread: boolean;
  snippet?: string;
}

export interface CalendarDigestItem {
  event_ref: string;
  summary: string;
  starts_at: string;
  ends_at: string;
  attendee_count: number;
  location_label?: string;
}

export interface CalendarConflict {
  event_refs: [string, string];
  at: string;
  detail: string;
}

export interface MailCalendarDigest {
  schema: 'assistant.mail_calendar_digest.v1';
  account_ref: string;
  generated_at: string;
  unread_count: number;
  unread_messages: MailDigestItem[];
  upcoming_events: CalendarDigestItem[];
  conflicts: CalendarConflict[];
}

export interface MailboxSnapshot {
  messages: Array<{ message_ref: string; subject?: string; from?: string; received_at?: string; unread?: boolean; snippet?: string }>;
}

export interface CalendarSnapshot {
  events: Array<{ event_ref: string; summary?: string; starts_at: string; ends_at: string; attendee_refs?: string[]; location?: string }>;
}

export type MailDraftKind = 'mail' | 'calendar_invite';

export interface MailDraftInput {
  kind: MailDraftKind;
  subject: string;
  body: string;
  to_refs?: string[];
  starts_at?: string;
  ends_at?: string;
  location?: string;
}

export interface MailDraft {
  schema: 'assistant.mail_draft.v1';
  draft_ref: string;
  kind: MailDraftKind;
  tier: 1;
  requires_approval: false;
  summary_line: string;
  to_refs: string[];
  payload_digest: string;
  revision: number;
  created_at: string;
}

export type MailSendOutcome = { kind: 'ok'; provider_ref?: string } | { kind: 'timeout' };

export type MailSendResult =
  | {
      schema: 'assistant.mail_calendar_receipt.v1';
      status: 'sent';
      draft_ref: string;
      payload_digest: string;
      receipt_ref: string;
    }
  | {
      schema: 'assistant.mail_calendar_receipt.v1';
      status: 'unknown';
      draft_ref: string;
      payload_digest: string;
      reconcile_required: true;
      reconcile_reason: string;
    };

export interface MailCalendarAdapterOptions {
  account_ref?: string;
  now?: () => string;
  /** IMAP 读取（只读回调，凭据留在凭据存储） */
  readMailbox?: () => Promise<MailboxSnapshot>;
  /** CalDAV 读取 */
  readCalendar?: () => Promise<CalendarSnapshot>;
  /** SMTP / 邀请发送；只在 Tier 2 确认后调用 */
  send?: (input: { draft: MailDraft; to_refs: string[] }) => Promise<MailSendOutcome>;
}

const label = (raw: string | undefined): string => {
  const value = (raw ?? '').trim();
  if (!value) return 'unknown_sender';
  const angle = value.match(/<([^>]+)>/);
  const address = (angle?.[1] ?? value).trim();
  const at = address.indexOf('@');
  return at > 0 ? address.slice(at + 1) : address.slice(0, 60);
};

export function detectCalendarConflicts(events: CalendarDigestItem[]): CalendarConflict[] {
  const conflicts: CalendarConflict[] = [];
  const sorted = [...events].sort((a, b) => Date.parse(a.starts_at) - Date.parse(b.starts_at));
  for (let i = 0; i < sorted.length; i += 1) {
    for (let j = i + 1; j < sorted.length; j += 1) {
      const left = sorted[i]!;
      const right = sorted[j]!;
      const leftEnd = Date.parse(left.ends_at);
      const rightStart = Date.parse(right.starts_at);
      if (!Number.isFinite(leftEnd) || !Number.isFinite(rightStart)) continue;
      if (rightStart >= leftEnd) break;
      conflicts.push({
        event_refs: [left.event_ref, right.event_ref],
        at: right.starts_at,
        detail: `${left.summary} 与 ${right.summary} 时间重叠`,
      });
    }
  }
  return conflicts;
}

export class MailCalendarAdapter {
  readonly connector_ref: string;
  readonly driver = MAIL_CALENDAR_DRIVER;
  /** 只报告「是否已配置」，不持有密码 */
  credentials: { imap_configured: boolean; smtp_configured: boolean; caldav_configured: boolean };
  private readonly accountRef: string;
  private readonly now: () => string;
  private readonly readMailbox?: () => Promise<MailboxSnapshot>;
  private readonly readCalendar?: () => Promise<CalendarSnapshot>;
  private readonly send?: MailCalendarAdapterOptions['send'];
  private readonly drafts = new Map<string, { draft: MailDraft; sent: boolean }>();

  constructor(options: MailCalendarAdapterOptions = {}) {
    this.connector_ref = 'cn_mail_calendar_native';
    this.accountRef = options.account_ref ?? 'primary';
    this.now = options.now ?? now;
    this.readMailbox = options.readMailbox;
    this.readCalendar = options.readCalendar;
    this.send = options.send;
    this.credentials = {
      imap_configured: Boolean(options.readMailbox),
      smtp_configured: Boolean(options.send),
      caldav_configured: Boolean(options.readCalendar),
    };
  }

  /** IMAP/CalDAV 摘要 + 冲突检测；读不到就给空数组，不猜。 */
  async digest(windowMs = 12 * 60 * 60 * 1000): Promise<MailCalendarDigest> {
    const generatedAt = this.now();
    const since = Date.parse(generatedAt) - windowMs;
    let messages: MailboxSnapshot['messages'] = [];
    let events: CalendarSnapshot['events'] = [];
    if (this.readMailbox) {
      try {
        messages = (await this.readMailbox()).messages ?? [];
      } catch {
        messages = [];
      }
    }
    if (this.readCalendar) {
      try {
        events = (await this.readCalendar()).events ?? [];
      } catch {
        events = [];
      }
    }
    const unread = messages
      .filter((m) => m.unread !== false)
      .filter((m) => {
        const at = Date.parse(m.received_at ?? '');
        return !Number.isFinite(at) || at >= since;
      })
      .slice(0, 20)
      .map<MailDigestItem>((m) => ({
        message_ref: String(m.message_ref).slice(0, 80),
        subject: (m.subject ?? '(无主题)').slice(0, 160),
        from_label: label(m.from),
        received_at: m.received_at ?? generatedAt,
        unread: true,
        ...(m.snippet ? { snippet: m.snippet.slice(0, 160) } : {}),
      }));
    const upcoming = events
      .filter((e) => Number.isFinite(Date.parse(e.starts_at)))
      .slice(0, 40)
      .map<CalendarDigestItem>((e) => ({
        event_ref: String(e.event_ref).slice(0, 80),
        summary: (e.summary ?? '(无标题)').slice(0, 160),
        starts_at: e.starts_at,
        ends_at: e.ends_at,
        attendee_count: (e.attendee_refs ?? []).length,
        ...(e.location ? { location_label: e.location.slice(0, 80) } : {}),
      }));
    return {
      schema: 'assistant.mail_calendar_digest.v1',
      account_ref: this.accountRef,
      generated_at: generatedAt,
      unread_count: unread.length,
      unread_messages: unread,
      upcoming_events: upcoming,
      conflicts: detectCalendarConflicts(upcoming),
    };
  }

  /** Tier 1：只生成草稿与摘要，不发送、不写外部系统。 */
  createDraft(input: MailDraftInput): MailDraft {
    const subject = (input.subject ?? '').trim().slice(0, 200);
    const body = (input.body ?? '').slice(0, 8000);
    if (!subject) throw new ControlPlaneApiError(400, 'invalid_argument', 'Mail draft subject is required.');
    if (input.kind !== 'mail' && input.kind !== 'calendar_invite') {
      throw new ControlPlaneApiError(400, 'invalid_argument', 'Draft kind must be mail or calendar_invite.');
    }
    if (input.kind === 'calendar_invite' && (!input.starts_at || !input.ends_at)) {
      throw new ControlPlaneApiError(400, 'invalid_argument', 'Calendar invites require starts_at and ends_at.');
    }
    const toRefs = (input.to_refs ?? []).slice(0, 20).map((r) => String(r).slice(0, 120));
    const digest = sha256(
      JSON.stringify({
        kind: input.kind,
        subject,
        body,
        to_refs: toRefs,
        starts_at: input.starts_at ?? '',
        ends_at: input.ends_at ?? '',
        location: input.location ?? '',
      }),
    );
    const draft: MailDraft = {
      schema: 'assistant.mail_draft.v1',
      draft_ref: id('draft_mail'),
      kind: input.kind,
      tier: 1,
      requires_approval: false,
      summary_line: `${input.kind === 'mail' ? '邮件草稿' : '日程邀请草稿'}：${subject}`,
      to_refs: toRefs,
      payload_digest: digest,
      revision: 1,
      created_at: this.now(),
    };
    this.drafts.set(draft.draft_ref, { draft, sent: false });
    return { ...draft };
  }

  /**
   * Tier 2：外发必须带确认的 `(expected_revision, payload_digest)`。
   * 版本过期 → 409 revision_conflict；摘要不符或缺失 → 409 approval_digest_mismatch，且不发送。
   */
  async sendDraft(
    draftRef: string,
    confirmation: { expected_revision?: number; payload_digest?: string; confirmed?: boolean },
  ): Promise<MailSendResult> {
    const stored = this.drafts.get(draftRef);
    if (!stored) throw new ControlPlaneApiError(404, 'invalid_argument', 'Mail draft not found.');
    if (confirmation.confirmed !== true) {
      throw new ControlPlaneApiError(428, 'precondition_required', 'Sending mail or invites requires Tier 2 confirmation.');
    }
    if (confirmation.payload_digest !== stored.draft.payload_digest) {
      throw new ControlPlaneApiError(
        409,
        'approval_digest_mismatch',
        'Approval payload_digest does not match the current draft.',
        false,
        'refresh_preview',
      );
    }
    if (confirmation.expected_revision !== undefined && confirmation.expected_revision !== stored.draft.revision) {
      throw new ControlPlaneApiError(409, 'revision_conflict', 'Draft changed since preview; re-preview before sending.', true, 'fetch_latest_and_repreview');
    }
    if (!this.send) {
      throw new ControlPlaneApiError(503, 'writer_unavailable', 'SMTP credentials are not configured.', false, 'configure_credentials');
    }
    let outcome: MailSendOutcome;
    try {
      outcome = await this.send({ draft: stored.draft, to_refs: stored.draft.to_refs });
    } catch {
      outcome = { kind: 'timeout' };
    }
    if (outcome.kind === 'ok') {
      stored.sent = true;
      return {
        schema: 'assistant.mail_calendar_receipt.v1',
        status: 'sent',
        draft_ref: stored.draft.draft_ref,
        payload_digest: stored.draft.payload_digest,
        receipt_ref: id('rcpt_mail'),
      };
    }
    return {
      schema: 'assistant.mail_calendar_receipt.v1',
      status: 'unknown',
      draft_ref: stored.draft.draft_ref,
      payload_digest: stored.draft.payload_digest,
      reconcile_required: true,
      reconcile_reason: 'smtp_transport_timeout',
    };
  }
}
