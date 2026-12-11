/**
 * 本机 Chrome 浏览器中继服务端（`chrome_relay`）：
 * - 本地 token 鉴权（常量时间比较），会话带 TTL；
 * - 标签页快照只暴露域名，不回传路径/查询串（可能含一次性 token）；
 * - 明确拦截 `chrome://`、`chrome-extension://`、`file://`、`about:` 等本地方案、
 *   密码库域名，以及启用白名单时不在白名单的域名；
 * - `navigate` / `click` / `type` / `readMarkdown` / `readDom` / `screenshot` 返回 Alma 风格
 *   结构化回执（`matchedElement` / `triggeredNavigation` / `openedTabs`）；
 * - 敏感点击（提交 / 支付）是 Tier 2：必须带与命令摘要一致的
 *   `(expected_revision, payload_digest)` 确认，否则拒绝且不执行。
 */
import { createHash, timingSafeEqual } from 'node:crypto';
import { ControlPlaneApiError } from '../errors.js';

const id = (prefix: string) => `${prefix}_${crypto.randomUUID().replaceAll('-', '').slice(0, 16)}`;
const now = () => new Date().toISOString();
const sha256 = (value: string) => `sha256:${createHash('sha256').update(value).digest('hex')}`;

const BLOCKED_SCHEMES = ['chrome:', 'chrome-extension:', 'chrome-untrusted:', 'devtools:', 'about:', 'file:', 'view-source:', 'edge:', 'brave:'];
const CREDENTIAL_VAULT_TOKENS = ['passwords.google', 'password.google', '1password', 'lastpass', 'bitwarden', 'keychain', 'keeper', 'dashlane'];

export type ChromeAction = 'navigate' | 'click' | 'type' | 'readMarkdown' | 'readDom' | 'screenshot';
export type ChromeSensitivity = 'none' | 'submit' | 'payment';

export interface ChromeCommand {
  action: ChromeAction;
  url?: string;
  selector?: string;
  text?: string;
  /** 点击按钮的语义；submit / payment 属于 Tier 2 */
  sensitivity?: ChromeSensitivity;
  full_page?: boolean;
  tab_id?: string;
}

export interface ChromeTabSnapshot {
  tab_id: string;
  title: string;
  /** 只有域名（host[:port]），不含路径与查询串 */
  domain: string;
  allowed: boolean;
  blocked_reason?: ChromeBlockReason;
}

export type ChromeBlockReason = 'scheme_blocked' | 'domain_not_allowlisted' | 'credential_vault' | 'invalid_url';

export type ChromeEffect = {
  matched_element?: { selector: string; tag: string; text?: string; confidence?: number };
  triggered_navigation?: { domain: string; same_tab?: boolean };
  opened_tabs?: Array<{ tab_id: string; domain: string }>;
  excerpt?: string;
  artifact_ref?: string;
};

export interface ChromeRelaySession {
  schema: 'assistant.chrome_relay_session.v1';
  session_ref: string;
  owner: string;
  attached_at: string;
  expires_at: string;
  allowlist_active: boolean;
  allowlist: string[];
}

export interface ChromeRelayReceipt {
  schema: 'assistant.chrome_relay_receipt.v1';
  receipt_ref: string;
  action: ChromeAction;
  status: 'succeeded' | 'denied' | 'unknown';
  tier: 1 | 2;
  matchedElement?: { selector: string; tag: string; text?: string; confidence: number };
  triggeredNavigation?: { domain: string; same_tab: boolean };
  openedTabs: Array<{ tab_id: string; domain: string }>;
  blocked?: { reason: ChromeBlockReason | 'tier2_approval_required' | 'tier2_approval_mismatch'; detail: string };
  redacted_excerpt?: string;
  artifact_ref?: string;
  payload_digest: string;
  expected_revision: number;
  recorded_at: string;
  reconcile_required: boolean;
}

export interface ChromeActionPreview {
  action: ChromeAction;
  tier: 1 | 2;
  payload_digest: string;
  expected_revision: number;
  preview_line: string;
  requires_confirmation: boolean;
}

export type ChromeConfirmation = { expected_revision: number; payload_digest: string; confirmed?: boolean };

export type ChromeTakeoverReason = 'captcha' | 'login_wall' | 'mfa' | 'ambiguous_element' | 'user_requested';

export interface ChromeTakeoverState {
  schema: 'assistant.chrome_takeover.v1';
  takeover_ref: string;
  session_ref: string;
  reason: ChromeTakeoverReason;
  domain?: string;
  status: 'pending' | 'resumed';
  requested_at: string;
  resumed_at?: string;
}

export interface ChromeDemoStep {
  step: number;
  action: ChromeAction;
  tier: 1 | 2;
  domain?: string;
  selector?: string;
  param_placeholder?: string;
}

export interface ChromeDemoPlaybook {
  schema: 'assistant.browser_playbook.v1';
  playbook_ref: string;
  title: string;
  executable_code: false;
  manifest_digest: string;
  params: Array<{ name: string; label: string }>;
  steps: ChromeDemoStep[];
  created_at: string;
}

export interface ChromeRelayHubOptions {
  /** 必须由宿主注入的本地中继 token（只在此进程内比较，不落盘） */
  token: string;
  /** 为空数组 = 不启用白名单 */
  allowlist?: string[];
  session_ttl_ms?: number;
  now?: () => string;
  /** 可选的真实执行器；缺省用确定性模拟回执，便于离线测试 */
  executor?: (command: ChromeCommand) => Promise<ChromeEffect>;
}

function safeEqual(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  if (left.length !== right.length) return false;
  return timingSafeEqual(left, right);
}

function normalizeDomain(raw: string): string {
  const value = raw.trim().toLowerCase();
  if (!value) return '';
  try {
    const url = new URL(value.includes('://') ? value : `https://${value}`);
    return url.host.toLowerCase();
  } catch {
    return value.replace(/^[a-z-]+:\/\//, '').split('/')[0] ?? '';
  }
}

/** 把任意 URL 收敛为「域名」，并判断是否被拦截。 */
export function classifyChromeUrl(raw: string, allowlist: string[]): { domain: string; allowed: boolean; blocked_reason?: ChromeBlockReason } {
  const value = String(raw ?? '').trim();
  if (!value) return { domain: '', allowed: false, blocked_reason: 'invalid_url' };
  const lower = value.toLowerCase();
  if (BLOCKED_SCHEMES.some((scheme) => lower.startsWith(scheme))) {
    return { domain: lower.split('/')[0] ?? lower, allowed: false, blocked_reason: 'scheme_blocked' };
  }
  let domain: string;
  try {
    domain = normalizeDomain(value);
  } catch {
    return { domain: '', allowed: false, blocked_reason: 'invalid_url' };
  }
  if (!domain) return { domain, allowed: false, blocked_reason: 'invalid_url' };
  if (CREDENTIAL_VAULT_TOKENS.some((token) => domain.includes(token))) {
    return { domain, allowed: false, blocked_reason: 'credential_vault' };
  }
  if (allowlist.length > 0 && !allowlist.some((allowed) => domain === allowed || domain.endsWith(`.${allowed}`))) {
    return { domain, allowed: false, blocked_reason: 'domain_not_allowlisted' };
  }
  return { domain, allowed: true };
}

const TAG_GUESS: Record<string, string> = {
  button: 'button',
  a: 'a',
  input: 'input',
  textarea: 'textarea',
  select: 'select',
};

function guessTag(selector: string): string {
  const lower = selector.toLowerCase();
  for (const [key, tag] of Object.entries(TAG_GUESS)) {
    if (lower.includes(key)) return tag;
  }
  return 'div';
}

export class ChromeRelayHub {
  private readonly token: string;
  private readonly allowlist: string[];
  private readonly ttlMs: number;
  private readonly now: () => string;
  private readonly executor?: ChromeRelayHubOptions['executor'];
  private readonly sessions = new Map<
    string,
    { session: ChromeRelaySession; tabs: ChromeTabSnapshot[]; takeover?: ChromeTakeoverState; trace: ChromeDemoStep[] }
  >();
  private readonly pending = new Map<string, number>();

  constructor(options: ChromeRelayHubOptions) {
    this.token = options.token;
    this.allowlist = (options.allowlist ?? []).map(normalizeDomain).filter(Boolean);
    this.ttlMs = options.session_ttl_ms ?? 15 * 60 * 1000;
    this.now = options.now ?? now;
    this.executor = options.executor;
  }

  get allowlist_active(): boolean {
    return this.allowlist.length > 0;
  }

  attachSession(input: { owner: string; token: string; tabs?: Array<{ tab_id?: string; title?: string; url?: string }> }): ChromeRelaySession {
    if (!input.owner) throw new ControlPlaneApiError(400, 'invalid_argument', 'Chrome Relay sessions require an owner.');
    if (!safeEqual(String(input.token ?? ''), this.token)) {
      throw new ControlPlaneApiError(401, 'unauthorized', 'Chrome Relay token rejected.', false, 'reconnect_chrome_relay');
    }
    const attachedAt = this.now();
    const session: ChromeRelaySession = {
      schema: 'assistant.chrome_relay_session.v1',
      session_ref: id('crls'),
      owner: input.owner,
      attached_at: attachedAt,
      expires_at: new Date(Date.parse(attachedAt) + this.ttlMs).toISOString(),
      allowlist_active: this.allowlist_active,
      allowlist: [...this.allowlist],
    };
    this.sessions.set(session.session_ref, { session, tabs: this.snapshotTabs(input.tabs ?? []), trace: [] });
    return { ...session };
  }

  requestTakeover(
    sessionRef: string,
    owner: string,
    input: { reason: ChromeTakeoverReason; url?: string },
  ): ChromeTakeoverState {
    const entry = this.require(sessionRef, owner);
    const domain = input.url ? classifyChromeUrl(input.url, this.allowlist).domain : undefined;
    const state: ChromeTakeoverState = {
      schema: 'assistant.chrome_takeover.v1',
      takeover_ref: id('crtko'),
      session_ref: sessionRef,
      reason: input.reason,
      ...(domain ? { domain } : {}),
      status: 'pending',
      requested_at: this.now(),
    };
    entry.takeover = state;
    return { ...state };
  }

  resumeAfterTakeover(sessionRef: string, owner: string, takeoverRef: string): ChromeTakeoverState {
    const entry = this.require(sessionRef, owner);
    if (!entry.takeover || entry.takeover.status !== 'pending' || entry.takeover.takeover_ref !== takeoverRef) {
      throw new ControlPlaneApiError(409, 'no_pending_takeover', 'No matching pending human takeover on this session.');
    }
    entry.takeover.status = 'resumed';
    entry.takeover.resumed_at = this.now();
    return { ...entry.takeover };
  }

  synthesizeDemoPlaybook(sessionRef: string, owner: string, input: { title?: string } = {}): ChromeDemoPlaybook {
    const entry = this.require(sessionRef, owner);
    if (entry.trace.length === 0) {
      throw new ControlPlaneApiError(409, 'empty_trace', 'Session has no recorded browser steps to synthesize.');
    }
    const steps = entry.trace.map((s, idx) => ({ ...s, step: idx + 1 }));
    const params = steps
      .filter((s) => s.param_placeholder)
      .map((s) => {
        const name = s.param_placeholder!.replace(/[{}]/g, '');
        return { name, label: `Input for ${s.selector ?? 'field'}` };
      });
    const title = redact(String(input.title ?? 'Browser Demo Playbook')).trim().slice(0, 80) || 'Browser Demo Playbook';
    const digest = sha256(JSON.stringify({ title, steps, params }));
    return {
      schema: 'assistant.browser_playbook.v1',
      playbook_ref: id('crpb'),
      title,
      executable_code: false,
      manifest_digest: digest,
      params,
      steps,
      created_at: this.now(),
    };
  }

  private recordDemoStep(trace: ChromeDemoStep[], command: ChromeCommand, tier: 1 | 2): void {
    if (trace.length >= 50) return;
    const domain = command.url ? classifyChromeUrl(command.url, this.allowlist).domain : undefined;
    const inputIdx = trace.filter((t) => t.action === 'type').length + 1;
    trace.push({
      step: trace.length + 1,
      action: command.action,
      tier,
      ...(domain ? { domain } : {}),
      ...(command.selector ? { selector: String(command.selector).slice(0, 120) } : {}),
      ...(command.action === 'type' ? { param_placeholder: `{{input_${inputIdx}}}` } : {}),
    });
  }

  detachSession(sessionRef: string, owner: string): void {
    this.require(sessionRef, owner);
    this.sessions.delete(sessionRef);
  }

  /** 标签页快照：只给域名，路径与查询串一律不进投影。 */
  listTabs(sessionRef: string, owner: string): { schema: 'assistant.chrome_tabs.v1'; session_ref: string; tabs: ChromeTabSnapshot[] } {
    const entry = this.require(sessionRef, owner);
    return { schema: 'assistant.chrome_tabs.v1', session_ref: sessionRef, tabs: entry.tabs.map((t) => ({ ...t })) };
  }

  private snapshotTabs(raw: Array<{ tab_id?: string; title?: string; url?: string }>): ChromeTabSnapshot[] {
    return raw.slice(0, 200).map((tab) => {
      const classified = classifyChromeUrl(tab.url ?? '', this.allowlist);
      return {
        tab_id: String(tab.tab_id ?? id('crtab')).slice(0, 80),
        title: String(tab.title ?? '').slice(0, 120),
        domain: classified.domain,
        allowed: classified.allowed,
        ...(classified.blocked_reason ? { blocked_reason: classified.blocked_reason } : {}),
      };
    });
  }

  private require(sessionRef: string, owner: string) {
    const entry = this.sessions.get(sessionRef);
    if (!entry || entry.session.owner !== owner) {
      throw new ControlPlaneApiError(404, 'invalid_argument', 'Chrome Relay session not found.', false, 'reconnect_chrome_relay');
    }
    if (Date.parse(entry.session.expires_at) <= Date.parse(this.now())) {
      this.sessions.delete(sessionRef);
      throw new ControlPlaneApiError(401, 'unauthorized', 'Chrome Relay session expired.', true, 'reconnect_chrome_relay');
    }
    return entry;
  }

  static commandDigest(command: ChromeCommand): string {
    return sha256(
      JSON.stringify({
        action: command.action,
        url: command.url ?? '',
        selector: command.selector ?? '',
        text: command.text ?? '',
        sensitivity: command.sensitivity ?? 'none',
        full_page: command.full_page === true,
        tab_id: command.tab_id ?? '',
      }),
    );
  }

  static tierOf(command: ChromeCommand): 1 | 2 {
    if (command.action === 'click' && (command.sensitivity === 'submit' || command.sensitivity === 'payment')) return 2;
    if (command.action === 'type' && (command.sensitivity === 'submit' || command.sensitivity === 'payment')) return 2;
    return 1;
  }

  /** 预览：给出摘要与当前版本，供 Tier 2 确认；不执行任何浏览器动作。 */
  previewAction(sessionRef: string, owner: string, command: ChromeCommand): ChromeActionPreview {
    this.require(sessionRef, owner);
    const digest = ChromeRelayHub.commandDigest(command);
    const revision = this.pending.get(digest) ?? 1;
    this.pending.set(digest, revision);
    const tier = ChromeRelayHub.tierOf(command);
    return {
      action: command.action,
      tier,
      payload_digest: digest,
      expected_revision: revision,
      preview_line: `Chrome ${command.action}${command.selector ? ` ${command.selector}` : ''}${command.url ? ` → ${classifyChromeUrl(command.url, this.allowlist).domain}` : ''}`,
      requires_confirmation: tier === 2,
    };
  }

  async executeAction(
    sessionRef: string,
    owner: string,
    command: ChromeCommand,
    confirmation?: ChromeConfirmation,
  ): Promise<ChromeRelayReceipt> {
    const entry = this.require(sessionRef, owner);
    if (entry.takeover?.status === 'pending') {
      throw new ControlPlaneApiError(
        409,
        'human_takeover_active',
        'Session is paused for human takeover; call resumeAfterTakeover before automated actions.',
        false,
        'resume_takeover',
        undefined,
        { takeover_ref: entry.takeover.takeover_ref, reason: entry.takeover.reason },
      );
    }
    const digest = ChromeRelayHub.commandDigest(command);
    const revision = this.pending.get(digest) ?? 1;
    const tier = ChromeRelayHub.tierOf(command);

    const base = {
      schema: 'assistant.chrome_relay_receipt.v1' as const,
      receipt_ref: id('crrcpt'),
      action: command.action,
      tier,
      payload_digest: digest,
      expected_revision: revision,
      recorded_at: this.now(),
      openedTabs: [],
    };

    if (command.action === 'navigate') {
      const classified = classifyChromeUrl(command.url ?? '', this.allowlist);
      if (!classified.allowed) {
        return {
          ...base,
          status: 'denied',
          blocked: { reason: classified.blocked_reason ?? 'invalid_url', detail: `Navigation to ${classified.domain || '(empty)'} is blocked.` },
          reconcile_required: false,
        };
      }
      const { ok, effect } = await this.run(command);
      if (!ok) return { ...base, status: 'unknown', reconcile_required: true };
      this.recordDemoStep(entry.trace, command, tier);
      return {
        ...base,
        status: 'succeeded',
        triggeredNavigation: { domain: effect.triggered_navigation?.domain ?? classified.domain, same_tab: effect.triggered_navigation?.same_tab !== false },
        openedTabs: (effect.opened_tabs ?? []).map((t) => ({ tab_id: t.tab_id, domain: t.domain })),
        reconcile_required: false,
      };
    }

    if (tier === 2) {
      if (!confirmation || confirmation.confirmed !== true) {
        throw new ControlPlaneApiError(
          428,
          'precondition_required',
          'Sensitive submit/payment clicks require Tier 2 confirmation.',
          false,
          'preview_then_confirm',
          undefined,
          { payload_digest: digest, expected_revision: revision, tier: 2 },
        );
      }
      if (confirmation.payload_digest !== digest) {
        throw new ControlPlaneApiError(
          409,
          'approval_digest_mismatch',
          'Approval payload_digest does not match the current Chrome action.',
          false,
          'refresh_preview',
          undefined,
          { expected_digest: digest },
        );
      }
      if (confirmation.expected_revision !== revision) {
        throw new ControlPlaneApiError(409, 'revision_conflict', 'Chrome action revision changed; re-preview before confirming.', true, 'fetch_latest_and_repreview');
      }
    }

    if ((command.action === 'click' || command.action === 'type') && !command.selector?.trim()) {
      throw new ControlPlaneApiError(400, 'invalid_argument', `Chrome ${command.action} requires a selector.`);
    }

    if (command.action === 'readMarkdown' || command.action === 'readDom') {
      const { ok, effect } = await this.run(command);
      if (!ok) return { ...base, status: 'unknown', reconcile_required: true };
      this.recordDemoStep(entry.trace, command, tier);
      return {
        ...base,
        status: 'succeeded',
        redacted_excerpt: redact(String(effect.excerpt ?? '')).slice(0, 4000),
        reconcile_required: false,
      };
    }

    if (command.action === 'screenshot') {
      const { ok, effect } = await this.run(command);
      if (!ok) return { ...base, status: 'unknown', reconcile_required: true };
      this.recordDemoStep(entry.trace, command, tier);
      return {
        ...base,
        status: 'succeeded',
        artifact_ref: effect.artifact_ref ?? id('crs'),
        reconcile_required: false,
      };
    }

    const { ok, effect } = await this.run(command);
    if (!ok) return { ...base, status: 'unknown', reconcile_required: true };
    this.recordDemoStep(entry.trace, command, tier);
    const selector = String(command.selector ?? '').slice(0, 200);
    const elementText = effect.matched_element?.text;
    return {
      ...base,
      status: 'succeeded',
      matchedElement: {
        selector,
        tag: effect.matched_element?.tag ?? guessTag(selector),
        ...(elementText ? { text: elementText.slice(0, 120) } : {}),
        confidence: typeof effect.matched_element?.confidence === 'number' ? effect.matched_element.confidence : 0.8,
      },
      openedTabs: (effect.opened_tabs ?? []).map((t) => ({ tab_id: t.tab_id, domain: t.domain })),
      ...(effect.triggered_navigation
        ? { triggeredNavigation: { domain: effect.triggered_navigation.domain, same_tab: effect.triggered_navigation.same_tab !== false } }
        : {}),
      reconcile_required: false,
    };
  }

  private async run(command: ChromeCommand): Promise<{ ok: boolean; effect: ChromeEffect }> {
    if (!this.executor) {
      const selector = String(command.selector ?? '');
      return {
        ok: true,
        effect: {
          matched_element: command.selector ? { selector, tag: guessTag(selector), confidence: 0.8 } : undefined,
          triggered_navigation: command.action === 'navigate' ? { domain: classifyChromeUrl(command.url ?? '', this.allowlist).domain, same_tab: true } : undefined,
          opened_tabs: [],
          excerpt: command.action === 'readMarkdown' || command.action === 'readDom' ? `# ${command.selector ?? '页面内容'}` : undefined,
          artifact_ref: command.action === 'screenshot' ? id('crs') : undefined,
        },
      };
    }
    try {
      return { ok: true, effect: await this.executor(command) };
    } catch {
      // 执行器异常：回执只能是 unknown，交给上层对账
      return { ok: false, effect: {} };
    }
  }
}

function redact(value: string): string {
  return value
    .replace(/(?:^|[^A-Za-z0-9])sk-[A-Za-z0-9_-]{12,}/g, '[redacted]')
    .replace(/\bBearer\s+[A-Za-z0-9._-]{12,}/gi, '[redacted]')
    .replace(/(?:^|[^A-Za-z0-9])gh[pousr]_[A-Za-z0-9]{16,}/g, '[redacted]')
    .replace(/(?:^|[^A-Za-z0-9])xox[baprs]-[A-Za-z0-9-]{12,}/g, '[redacted]');
}
