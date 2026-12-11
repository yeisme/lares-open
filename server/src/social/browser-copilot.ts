import {
  ChromeRelayHub,
  classifyChromeUrl,
  type ChromeAction,
  type ChromeDemoStep,
  type ChromeSensitivity,
  type ChromeTakeoverReason,
} from '../connectors-office/chrome-relay.js';
import type { SocialRecord } from './repository.js';
import type { Group, SocialService } from './service.js';
import { conflict, hasSecret, invalid, isObj, locked423, notFound, oneOf, REDACTED, rid, sha256, str, stripSecrets } from './util.js';

const REASONS: readonly ChromeTakeoverReason[] = ['captcha', 'login_wall', 'mfa', 'ambiguous_element', 'user_requested'];
const ACTIONS: readonly ChromeAction[] = ['navigate', 'click', 'type', 'readMarkdown', 'readDom', 'screenshot'];

export interface CopilotTakeoverRecord extends SocialRecord {
  record_kind: 'takeover';
  takeover_ref: string;
  group_ref?: string;
  reason: ChromeTakeoverReason;
  domain?: string;
  note?: string;
  status: 'pending' | 'resumed';
  requested_at: string;
  resumed_at?: string;
}

export interface CopilotPlaybookRecord extends SocialRecord {
  record_kind: 'playbook';
  playbook_ref: string;
  title: string;
  executable_code: false;
  manifest_digest: string;
  params: Array<{ name: string; label: string }>;
  steps: ChromeDemoStep[];
  created_at: string;
}

export class BrowserCopilotBook {
  constructor(private readonly svc: SocialService) {}

  list(owner: string, spaceRef?: string) {
    const locked = this.svc.isLocked(owner);
    const all = this.svc.repo.list<CopilotTakeoverRecord | CopilotPlaybookRecord>(
      'copilot',
      owner,
      (r) => !spaceRef || r.space_ref === spaceRef,
    );
    const takeovers = all
      .filter((r): r is CopilotTakeoverRecord => r.record_kind === 'takeover')
      .map(({ ref: _r, owner_ref: _o, ...t }) => {
        void _r;
        void _o;
        return locked ? { ...t, note: undefined, redacted_preview: REDACTED } : t;
      });
    const playbooks = all
      .filter((r): r is CopilotPlaybookRecord => r.record_kind === 'playbook')
      .map(({ ref: _r, owner_ref: _o, ...p }) => {
        void _r;
        void _o;
        return locked ? { ...p, title: REDACTED, redacted_preview: REDACTED } : p;
      });
    return { schema: 'assistant.browser_copilot.v1', takeovers, playbooks, locked };
  }

  requestTakeover(owner: string, raw: Record<string, unknown>) {
    if (this.svc.isLocked(owner)) throw locked423('Device is locked; unlock before requesting browser takeover.');
    if (hasSecret(raw)) throw invalid('Takeover payload contains secret-like strings.', { reason: 'secret_detected' });

    const spaceRef = str(raw.space_ref, 'space_ref', 80).trim();
    this.svc.space(owner, spaceRef);
    const reason = oneOf(raw.reason ?? 'login_wall', REASONS, 'reason');

    let domain: string | undefined;
    if (typeof raw.url === 'string' && raw.url.trim()) {
      const classified = classifyChromeUrl(raw.url, []);
      if (!classified.allowed) {
        throw invalid(`URL blocked (${classified.blocked_reason ?? 'invalid_url'}).`, { blocked_reason: classified.blocked_reason });
      }
      domain = classified.domain;
    }

    const groupRef = typeof raw.group_ref === 'string' && raw.group_ref.trim() ? raw.group_ref.trim() : undefined;
    const group = groupRef ? this.svc.repo.get<Group>('group', groupRef, owner) : undefined;
    if (groupRef && !group) throw notFound('group', groupRef);

    const takeoverRef = rid('btko');
    const note = typeof raw.note === 'string' && raw.note.trim() ? stripSecrets(raw.note.trim().slice(0, 200)) : undefined;
    const rec: CopilotTakeoverRecord = {
      ref: takeoverRef,
      takeover_ref: takeoverRef,
      record_kind: 'takeover',
      owner_ref: owner,
      space_ref: spaceRef,
      ...(groupRef ? { group_ref: groupRef } : {}),
      revision: 1,
      reason,
      ...(domain ? { domain } : {}),
      ...(note ? { note } : {}),
      status: 'pending',
      requested_at: this.svc.iso(),
    };
    this.svc.repo.put('copilot', rec);

    if (group) {
      group.messages.push({
        message_ref: rid('msg'),
        author_kind: 'system',
        author_ref: 'system',
        text: `[浏览器接管请求 · ${reason}]${domain ? ` 域名 ${domain}` : ''} 需人工手动完成验证后交还控制权。`,
        channel: 'group',
        kind: 'turn',
        blocks: [{ type: 'status_note', takeover_ref: takeoverRef, reason, ...(domain ? { domain } : {}), status: 'pending' }],
        at: rec.requested_at,
      });
      group.revision++;
      this.svc.repo.put('group', group);
    }

    const { ref: _r, owner_ref: _o, ...view } = rec;
    void _r;
    void _o;
    return { schema: 'assistant.chrome_takeover.v1', ...view };
  }

  resumeTakeover(owner: string, takeoverRef: string) {
    if (this.svc.isLocked(owner)) throw locked423('Device is locked; unlock before resuming browser control.');
    const rec = this.svc.repo.get<CopilotTakeoverRecord>('copilot', takeoverRef, owner);
    if (!rec || rec.record_kind !== 'takeover') throw notFound('takeover', takeoverRef);
    if (rec.status !== 'pending') throw conflict('takeover_already_resumed', 'This browser takeover has already resumed.');
    rec.status = 'resumed';
    rec.resumed_at = this.svc.iso();
    rec.revision++;
    this.svc.repo.put('copilot', rec);
    const { ref: _r, owner_ref: _o, ...view } = rec;
    void _r;
    void _o;
    return { schema: 'assistant.chrome_takeover.v1', ...view };
  }

  synthesizePlaybook(owner: string, raw: Record<string, unknown>) {
    if (this.svc.isLocked(owner)) throw locked423('Device is locked; unlock before synthesizing a browser playbook.');
    if (hasSecret(raw)) throw invalid('Trace contains secret-like strings.', { reason: 'secret_detected' });
    if ('script' in raw || 'code' in raw || 'eval' in raw) {
      throw invalid('Executable scripts are forbidden in browser playbooks.', { field: 'script' });
    }

    const spaceRef = str(raw.space_ref, 'space_ref', 80).trim();
    this.svc.space(owner, spaceRef);
    const title = typeof raw.title === 'string' && raw.title.trim()
      ? stripSecrets(raw.title.trim().slice(0, 80))
      : '示范浏览器 SOP';

    const rawSteps = Array.isArray(raw.trace) ? raw.trace : [];
    if (rawSteps.length === 0 || rawSteps.length > 40) {
      throw invalid('trace must contain 1..40 browser demonstration steps.', { field: 'trace' });
    }

    const steps: ChromeDemoStep[] = [];
    const params: Array<{ name: string; label: string }> = [];
    let inputCounter = 0;

    for (let i = 0; i < rawSteps.length; i++) {
      const item = rawSteps[i];
      if (!isObj(item) || ('script' in item) || ('eval' in item)) {
        throw invalid(`Invalid or unsafe trace step at index ${i}.`, { field: 'trace' });
      }
      const action = oneOf(item.action, ACTIONS, 'trace.action');
      const sensitivity = item.sensitivity === undefined
        ? 'none'
        : oneOf(item.sensitivity, ['none', 'submit', 'payment'] as const, 'trace.sensitivity');
      const tier = ChromeRelayHub.tierOf({ action, sensitivity: sensitivity as ChromeSensitivity });

      let domain: string | undefined;
      if (typeof item.url === 'string' && item.url.trim()) {
        const classified = classifyChromeUrl(item.url, []);
        if (!classified.allowed) {
          throw invalid(`Blocked URL in trace step ${i + 1}: ${classified.blocked_reason}`, { field: 'trace.url' });
        }
        domain = classified.domain;
      }

      const selector = typeof item.selector === 'string' && item.selector.trim()
        ? stripSecrets(item.selector.trim().slice(0, 120))
        : undefined;
      if ((action === 'click' || action === 'type') && !selector) {
        throw invalid(`Step ${i + 1} (${action}) requires a selector.`, { field: 'trace.selector' });
      }

      let placeholder: string | undefined;
      if (action === 'type') {
        inputCounter += 1;
        const paramName = `input_${inputCounter}`;
        placeholder = `{{${paramName}}}`;
        params.push({ name: paramName, label: `参数 ${inputCounter} (${selector})` });
      }

      steps.push({
        step: i + 1,
        action,
        tier,
        ...(domain ? { domain } : {}),
        ...(selector ? { selector } : {}),
        ...(placeholder ? { param_placeholder: placeholder } : {}),
      });
    }

    const playbookRef = rid('bpb');
    const digest = sha256({ title, steps, params });
    const rec: CopilotPlaybookRecord = {
      ref: playbookRef,
      playbook_ref: playbookRef,
      record_kind: 'playbook',
      owner_ref: owner,
      space_ref: spaceRef,
      revision: 1,
      title,
      executable_code: false,
      manifest_digest: digest,
      params,
      steps,
      created_at: this.svc.iso(),
    };
    this.svc.repo.put('copilot', rec);

    const { ref: _r, owner_ref: _o, ...view } = rec;
    void _r;
    void _o;
    return { schema: 'assistant.browser_playbook.v1', ...view };
  }
}
