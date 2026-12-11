import { describe, expect, test } from 'bun:test';
import { ChromeRelayHub, classifyChromeUrl } from '../src/connectors-office/chrome-relay.js';
import { ControlPlaneApiError } from '../src/errors.js';

const TOKEN = 'relay-token-abc';

const err = async (fn: () => unknown) => {
  try {
    await fn();
  } catch (error) {
    const e = error as ControlPlaneApiError;
    return `${e.status}:${e.code}`;
  }
  return 'no_error';
};

describe('chrome relay hub', () => {
  test('token auth is required and sessions are owner-scoped', () => {
    const hub = new ChromeRelayHub({ token: TOKEN });
    expect(() => hub.attachSession({ owner: 'alice', token: 'wrong' })).toThrow();
    const session = hub.attachSession({ owner: 'alice', token: TOKEN });
    expect(session.allowlist_active).toBe(false);
    expect(() => hub.listTabs(session.session_ref, 'bob')).toThrow();
    expect(hub.listTabs(session.session_ref, 'alice').tabs).toEqual([]);
    hub.detachSession(session.session_ref, 'alice');
    expect(() => hub.listTabs(session.session_ref, 'alice')).toThrow();
  });

  test('tab snapshots expose only domains and block local schemes and credential vaults', () => {
    const hub = new ChromeRelayHub({ token: TOKEN, allowlist: ['example.com'] });
    const session = hub.attachSession({
      owner: 'alice',
      token: TOKEN,
      tabs: [
        { tab_id: 't1', title: 'Docs', url: 'https://docs.example.com/path?token=secret#frag' },
        { tab_id: 't2', title: 'Settings', url: 'chrome://settings/passwords' },
        { tab_id: 't3', title: 'Vault', url: 'https://passwords.google.com/' },
        { tab_id: 't4', title: 'Other', url: 'https://evil.test/x' },
        { tab_id: 't5', title: 'Local', url: 'file:///etc/passwd' },
      ],
    });
    const tabs = hub.listTabs(session.session_ref, 'alice').tabs;
    expect(tabs.find((t) => t.tab_id === 't1')).toMatchObject({ domain: 'docs.example.com', allowed: true });
    // 路径与查询串（可能含一次性 token）绝不进入投影
    expect(JSON.stringify(tabs)).not.toContain('/path');
    expect(JSON.stringify(tabs)).not.toContain('token=secret');
    expect(tabs.find((t) => t.tab_id === 't2')!.blocked_reason).toBe('scheme_blocked');
    expect(tabs.find((t) => t.tab_id === 't3')!.blocked_reason).toBe('credential_vault');
    expect(tabs.find((t) => t.tab_id === 't4')!.blocked_reason).toBe('domain_not_allowlisted');
    expect(tabs.find((t) => t.tab_id === 't5')!.blocked_reason).toBe('scheme_blocked');
  });

  test('url classifier blocks local schemes, vaults and off-allowlist hosts', () => {
    expect(classifyChromeUrl('chrome-extension://abc/page.html', []).blocked_reason).toBe('scheme_blocked');
    expect(classifyChromeUrl('about:blank', []).blocked_reason).toBe('scheme_blocked');
    expect(classifyChromeUrl('https://my.1password.com/signin', []).blocked_reason).toBe('credential_vault');
    expect(classifyChromeUrl('https://ok.example.com/a', ['example.com']).allowed).toBe(true);
    expect(classifyChromeUrl('https://not-example.com/a', ['example.com']).blocked_reason).toBe('domain_not_allowlisted');
    expect(classifyChromeUrl('', []).blocked_reason).toBe('invalid_url');
  });

  test('navigate receipts carry the triggered navigation and deny blocked targets', async () => {
    const hub = new ChromeRelayHub({ token: TOKEN, allowlist: ['example.com'] });
    const session = hub.attachSession({ owner: 'alice', token: TOKEN });

    const ok = await hub.executeAction(session.session_ref, 'alice', { action: 'navigate', url: 'https://docs.example.com/start' });
    expect(ok).toMatchObject({ status: 'succeeded', tier: 1, reconcile_required: false });
    expect(ok.triggeredNavigation).toEqual({ domain: 'docs.example.com', same_tab: true });

    const blocked = await hub.executeAction(session.session_ref, 'alice', { action: 'navigate', url: 'chrome://settings' });
    expect(blocked.status).toBe('denied');
    expect(blocked.blocked).toMatchObject({ reason: 'scheme_blocked' });
  });

  test('sensitive submit/payment clicks are Tier 2 and require a matching digest', async () => {
    const executed: string[] = [];
    const hub = new ChromeRelayHub({
      token: TOKEN,
      executor: async (command) => {
        executed.push(command.action);
        return { matched_element: { selector: command.selector ?? '', tag: 'button', text: '提交订单', confidence: 0.93 } };
      },
    });
    const session = hub.attachSession({ owner: 'alice', token: TOKEN });
    const command = { action: 'click' as const, selector: 'button#submit-order', sensitivity: 'payment' as const };

    const preview = hub.previewAction(session.session_ref, 'alice', command);
    expect(preview).toMatchObject({ tier: 2, requires_confirmation: true });

    expect(await err(() => hub.executeAction(session.session_ref, 'alice', command))).toBe('428:precondition_required');
    expect(
      await err(() =>
        hub.executeAction(session.session_ref, 'alice', command, {
          expected_revision: preview.expected_revision,
          payload_digest: 'sha256:wrong',
          confirmed: true,
        }),
      ),
    ).toBe('409:approval_digest_mismatch');
    expect(executed).toEqual([]);

    const done = await hub.executeAction(session.session_ref, 'alice', command, {
      expected_revision: preview.expected_revision,
      payload_digest: preview.payload_digest,
      confirmed: true,
    });
    expect(done).toMatchObject({ status: 'succeeded', tier: 2 });
    expect(done.matchedElement).toMatchObject({ selector: 'button#submit-order', tag: 'button' });
    expect(executed).toEqual(['click']);
  });

  test('read actions redact plaintext secrets and screenshots return an artifact ref', async () => {
    const hub = new ChromeRelayHub({
      token: TOKEN,
      executor: async (command) => ({
        excerpt: command.action === 'screenshot' ? undefined : 'token sk-abcdef0123456789ABCDEF and Bearer abcdefghijklmnop leaked here',
      }),
    });
    const session = hub.attachSession({ owner: 'alice', token: TOKEN });
    const read = await hub.executeAction(session.session_ref, 'alice', { action: 'readMarkdown', selector: '#main' });
    expect(read.status).toBe('succeeded');
    expect(read.redacted_excerpt).not.toContain('sk-abcdef');
    expect(read.redacted_excerpt).toContain('[redacted]');

    const shot = await hub.executeAction(session.session_ref, 'alice', { action: 'screenshot', full_page: true });
    expect(shot.status).toBe('succeeded');
    expect(shot.artifact_ref).toMatch(/^crs_/);
  });

  test('executor failure yields an unknown receipt instead of a fake success', async () => {
    const hub = new ChromeRelayHub({ token: TOKEN, executor: async () => { throw new Error('cdp_disconnected'); } });
    const session = hub.attachSession({ owner: 'alice', token: TOKEN });
    const receipt = await hub.executeAction(session.session_ref, 'alice', { action: 'click', selector: 'a.link' });
    expect(receipt).toMatchObject({ status: 'unknown', reconcile_required: true });
  });

  test('expired sessions cannot be reused', async () => {
    const hub = new ChromeRelayHub({ token: TOKEN, session_ttl_ms: -1 });
    const session = hub.attachSession({ owner: 'alice', token: TOKEN });
    expect(await err(() => hub.executeAction(session.session_ref, 'alice', { action: 'readDom' }))).toBe('401:unauthorized');
  });
});
