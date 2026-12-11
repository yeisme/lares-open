import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { createServer } from '../src/core.js';
import { ACTIVE_BOT, ACTIVE_RUN, chat, gatewayControlPlane } from './gateway-fixture.js';

const SECRET = 'sk-imported-owner-secret-abcdef123456';
const owner = 'yeisme';

describe('explicit credential import (Tier 2, revocable, no scanning)', () => {
  test('import needs source + scope + revoke confirmation, waits on a Tier 2 approval, then powers the gateway; DELETE revokes it', async () => {
    const g = gatewayControlPlane(owner);
    const srv = createServer(g.cp, 0, '127.0.0.1');
    const api = (path: string, init: RequestInit = {}) =>
      fetch(`http://127.0.0.1:${srv.port}${path}`, { ...init, headers: { 'x-user-ref': owner, 'content-type': 'application/json', ...(init.headers ?? {}) } });
    const texts: string[] = [];
    const read = async (res: Response) => { const t = await res.text(); texts.push(t); return JSON.parse(t) as Record<string, any>; };
    try {
      const missing = await api('/v1/credentials/import', { method: 'POST', body: JSON.stringify({ secret: SECRET }) });
      expect(missing.status).toBe(400);
      const mBody = await read(missing);
      expect(mBody.error.code).toBe('import_confirmation_missing');

      const input = {
        source: { kind: 'file', label: '~/.codex/auth.json (owner confirmed)' },
        scope: { route_refs: ['route_imported'], bot_refs: [ACTIVE_BOT] },
        revoke_via: 'DELETE /v1/credentials/{ref} or lares credentials revoke',
        secret: SECRET,
        route: { upstream_base_url: 'https://fake-upstream.test/v1', wires: ['openai-chat'], models: ['deepseek-chat'] },
      };
      const created = await api('/v1/credentials/import', { method: 'POST', body: JSON.stringify(input) });
      expect(created.status).toBe(202);
      const c = await read(created);
      expect(c.import.status).toBe('pending_approval');
      expect(c.approval.risk_tier).toBe(2);
      expect(c.approval.status).toBe('pending');
      expect(c.approval.payload_digest).toMatch(/^sha256:/);
      const importRef = c.import.ref as string;
      const approvalRef = c.approval.approval_ref as string;

      // Not usable before approval.
      const early = g.cp.gateway.launch(owner, { run_ref: ACTIVE_RUN, bot_ref: ACTIVE_BOT, runtime_kind: 'codex', route_ref: 'route_imported', wire: 'openai-chat' });
      expect((await chat(early.base_url, early.token)).status).toBe(503);

      // Tier 2 guard: digest required.
      const noDigest = await api(`/v1/approvals/${approvalRef}`, { method: 'POST', body: JSON.stringify({ decision: 'approved' }) });
      expect(noDigest.status).toBe(409);
      expect((await read(noDigest)).error.code).toBe('approval_digest_mismatch');
      const ok = await api(`/v1/approvals/${approvalRef}`, { method: 'POST', body: JSON.stringify({ decision: 'approved', payload_digest: c.approval.payload_digest }) });
      expect(ok.status).toBe(200);
      await read(ok);

      const listed = await read(await api('/v1/credentials'));
      expect(listed.credentials.find((x: { ref: string }) => x.ref === importRef).status).toBe('active');
      const t = g.cp.gateway.launch(owner, { run_ref: ACTIVE_RUN, bot_ref: ACTIVE_BOT, runtime_kind: 'codex', route_ref: 'route_imported', wire: 'openai-chat' });
      expect((await chat(t.base_url, t.token)).status).toBe(200);
      expect(g.upstream.seen.at(-1)!.headers.authorization).toBe(`Bearer ${SECRET}`);
      texts.push(await (await api('/v1/gateway/tokens')).text());

      const del = await api(`/v1/credentials/${importRef}`, { method: 'DELETE' });
      expect(del.status).toBe(200);
      expect((await read(del)).status).toBe('revoked');
      const after = await chat(t.base_url, t.token);
      expect(after.status).toBe(503);
      expect(((await after.json()) as { error: { code: string } }).error.code).toBe('route_not_configured');

      const audit = g.cp.store.events.map((e) => e.event_type);
      expect(audit).toEqual(expect.arrayContaining(['credential.import_requested', 'credential.imported', 'credential.revoked', 'approval.created']));
      // The secret never comes back out of any API response or audit payload.
      const auditText = JSON.stringify(g.cp.store.events.filter((e) => e.event_type.startsWith('credential.')));
      for (const text of [...texts, auditText]) expect(text).not.toContain(SECRET);
    } finally {
      srv.stop(true);
      g.dispose();
    }
  });

  test('denied import drops the secret; revoking a pending import denies its approval', () => {
    const g = gatewayControlPlane(owner);
    try {
      const base = { source: { kind: 'paste', label: 'pasted by owner' }, scope: { route_refs: ['route_default'] }, revoke_via: 'DELETE /v1/credentials/{ref}', secret: SECRET };
      const a = g.cp.requestCredentialImport(owner, base);
      g.cp.decideApproval(owner, a.approval.approval_ref, 'denied');
      expect(g.cp.credentialImports.get(owner, a.import.ref)!.status).toBe('denied');
      const b = g.cp.requestCredentialImport(owner, base);
      g.cp.revokeCredentialImport(owner, b.import.ref);
      expect(g.cp.store.approvals.get(b.approval.approval_ref)!.status).toBe('denied');
      // Other owners cannot see or revoke it.
      expect(g.cp.credentialImports.get('other', b.import.ref)).toBeUndefined();
      expect(g.cp.revokeCredentialImport('other', b.import.ref)).toBeUndefined();
    } finally {
      g.dispose();
    }
  });

  test('the import path never scans: no fs/os/keychain access in the import module', () => {
    const src = readFileSync(new URL('../src/gateway/credential-import.ts', import.meta.url), 'utf8');
    for (const banned of ["from 'node:fs'", "from 'node:os'", 'homedir', 'readdir', 'security find-generic-password', 'child_process']) {
      expect(src).not.toContain(banned);
    }
  });
});
