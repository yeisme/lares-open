import { afterAll, beforeAll, describe, expect, test } from 'bun:test';

const prevDevHost = process.env.LARES_ENABLE_DEV_HOST;
beforeAll(() => { process.env.LARES_ENABLE_DEV_HOST = '1'; });
afterAll(() => {
  if (prevDevHost === undefined) delete process.env.LARES_ENABLE_DEV_HOST;
  else process.env.LARES_ENABLE_DEV_HOST = prevDevHost;
});

import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { executeCliArgs } from '../src/cli.js';
import { PersonalAssistantMcpServer } from '../src/mcp.js';
import { TEAM_PLAYBOOKS } from '../src/team-playbooks.js';
import { briefControlPlane, briefMarkdown, GOAL, OWNER, runningBrief } from './brief-fixture.js';

describe('brief CLI / MCP / handoff surfaces', () => {
  test('pa brief submit <file> → show --explain → list; MCP brief.submit/show return the same projection', async () => {
    const { cp, dispose } = briefControlPlane();
    const dir = mkdtempSync(join(tmpdir(), 'brief-cli-'));
    try {
      const file = join(dir, 'brief.md');
      writeFileSync(file, briefMarkdown());
      const sub = await executeCliArgs(['brief', 'submit', file, '--goal', GOAL, '--json'], cp, OWNER);
      expect(sub.exitCode).toBe(0);
      const ref = (sub.envelope!.data as { brief_ref: string }).brief_ref;
      expect(sub.envelope!.facts).toMatchObject({ state: 'pending_approval', needs_you: true, checks: 1 });
      expect(sub.envelope!.actions![0]!.command).toContain('--digest sha256:');

      const show = await executeCliArgs(['brief', 'show', ref, '--explain'], cp, OWNER);
      expect(show.stdout).toContain(ref);
      expect(show.stdout).toContain('pending_approval');
      expect(show.stdout).toContain('pa approval decide');

      const bad = await executeCliArgs(['brief', 'submit', file.replace('brief.md', 'nope.md'), '--json'], cp, OWNER);
      expect(bad.exitCode).not.toBe(0);

      const list = await executeCliArgs(['brief', 'list', '--json'], cp, OWNER);
      expect(list.envelope!.list_rows!.map((r) => r.id)).toEqual([ref]);

      const mcp = new PersonalAssistantMcpServer(cp, OWNER);
      const shown = await mcp.execute(OWNER, { action: 'brief.show', params: { brief_ref: ref } }) as { data?: { brief: { brief_ref: string; state: string } } };
      expect(shown.data!.brief).toMatchObject({ brief_ref: ref, state: 'pending_approval' });
      await expect(mcp.execute(OWNER, { action: 'brief.submit', params: { markdown: briefMarkdown({ drop: ['禁止清单'] }), goal_ref: GOAL }, idempotency_key: 'idem_brief_bad' }))
        .rejects.toMatchObject({ status: 400, code: 'brief_section_missing', details: { missing: ['禁止清单'] } });
    } finally {
      rmSync(dir, { recursive: true, force: true });
      dispose();
    }
  });

  test('handoff from a brief Run carries brief_ref; implementer Playbook stages produce briefs', async () => {
    const { cp, dispose } = briefControlPlane();
    try {
      const { brief } = await runningBrief(cp);
      const res = await cp.handoffSubagent(OWNER, brief.run_ref!, { to_role: 'reviewer', summary: 'ready for review' }, 'idem_handoff_brief');
      expect(res.handoff.brief_ref).toBe(brief.brief_ref);
      expect(() => cp.briefs.get(OWNER, 'brf_missing')).toThrow();
      const stages = TEAM_PLAYBOOKS.flatMap((p) => p.stages).filter((s) => s.produces_brief);
      expect(stages.length).toBeGreaterThanOrEqual(2);
      expect(stages.every((s) => s.role === 'implementer' && s.worktree_mode === 'isolated_worktree')).toBe(true);
    } finally {
      dispose();
    }
  });
});
