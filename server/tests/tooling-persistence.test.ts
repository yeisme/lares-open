import { describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ControlPlane, createServer, FakeHermesAdapter } from '../src/core.js';
import { createPgliteAssistantDb } from '../src/db/client.js';
import { attachOfficeDb } from '../src/office-bridge.js';
import { seedDefaultSkillsIfEmpty } from '../src/office-persistence.js';
import { PostgresStore } from '../src/persistence.js';

const owner = 'yeisme';

describe('tooling & office PGlite persistence + enriched stats_rollup', () => {
  test('skills, MCP servers, bot tool policies, memories, and prompt apps persist across PGlite restart', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'pa-office-persist-'));
    const pgDir = join(dir, 'pgdata');
    try {
      // Session 1: create & mutate
      const db1 = await createPgliteAssistantDb(pgDir);
      const store1 = await PostgresStore.open(db1.db, owner);
      const cp1 = new ControlPlane(store1, new FakeHermesAdapter(), undefined, store1.runtimeRepository);
      await attachOfficeDb(cp1.office, db1.db, owner);
      seedDefaultSkillsIfEmpty(cp1.office);

      const skillsBefore = cp1.office.tooling.listSkills().skills;
      expect(skillsBefore.length).toBeGreaterThanOrEqual(3);
      const firstSkill = skillsBefore[0]!;
      cp1.office.tooling.patchSkill(owner, firstSkill.skill_ref, { state: 'disabled' }, firstSkill.revision);

      const { server: mcp } = cp1.office.tooling.createMcpServer(owner, {
        display_name: '本地网关',
        transport: 'http',
        endpoint: 'http://127.0.0.1:18787/mcp',
      }, 'mcp_persist_1');

      cp1.office.tooling.patchBotToolPolicy(owner, 'bot_custom_1', { builtin: ['web_search', 'todos'], approval: 'always' }, 'user', 1);
      const { memory } = cp1.office.memory.createMemory(owner, { content: '内网测试持久记忆' }, 'mem_persist_1');
      const { app } = cp1.office.promptApps.createPromptApp(owner, {
        name: '持久微应用',
        template: '你好 {{who}}',
        fields: [{ name: 'who', label: '称呼', kind: 'text', required: true }],
      }, 'app_persist_1');

      const installedPlg = await cp1.office.plugins.installPlugin(owner, {
        id: 'plg-persist-card',
        name: '持久卡片插件',
        version: '1.2.0',
        tier: 'ui_sandbox',
        permissions: ['read:todos'],
        ui_slots: [{ slot_id: 'inspector.card', title: '持久槽位' }],
        content: '{"declarative":true}',
      });
      expect(installedPlg.revision).toBe(1);
      const enabledPlg = cp1.office.plugins.enablePlugin(owner, 'plg-persist-card', 1);
      expect(enabledPlg.state).toBe('enabled');
      expect(enabledPlg.revision).toBe(2);

      await cp1.office.persistence.settle();
      await store1.flushPersistence();
      await db1.close();

      // Session 2: reopen and verify everything survived (including PluginHost state & revision CAS)
      const db2 = await createPgliteAssistantDb(pgDir);
      const store2 = await PostgresStore.open(db2.db, owner);
      const cp2 = new ControlPlane(store2, new FakeHermesAdapter(), undefined, store2.runtimeRepository);
      await attachOfficeDb(cp2.office, db2.db, owner);

      const reloadedSkill = cp2.office.tooling.listSkills().skills.find((s) => s.skill_ref === firstSkill.skill_ref)!;
      expect(reloadedSkill.state).toBe('disabled');
      expect(reloadedSkill.revision).toBe(firstSkill.revision + 1);

      const reloadedMcp = cp2.office.tooling.listMcpServers().servers.find((s) => s.server_ref === mcp.server_ref)!;
      expect(reloadedMcp.display_name).toBe('本地网关');
      expect(cp2.office.tooling.getMcpEndpoint(mcp.server_ref)).toBe('http://127.0.0.1:18787/mcp');

      const reloadedPolicy = cp2.office.tooling.getBotToolPolicy(owner, 'bot_custom_1').policy;
      expect(reloadedPolicy.approval).toBe('always');
      expect(reloadedPolicy.builtin).toEqual(['web_search', 'todos']);

      expect(cp2.office.memory.getMemory(owner, memory.memory_ref).content).toBe('内网测试持久记忆');
      expect(cp2.office.promptApps.getPromptApp(owner, app.app_ref).name).toBe('持久微应用');

      const reloadedPlg = cp2.office.plugins.get(owner, 'plg-persist-card');
      expect(reloadedPlg.state).toBe('enabled');
      expect(reloadedPlg.revision).toBe(2);
      expect(reloadedPlg.content).toBeUndefined();
      expect(reloadedPlg.ui_slots).toEqual([{ slot_id: 'inspector.card', title: '持久槽位' }]);
      expect(() => cp2.office.plugins.disablePlugin(owner, 'plg-persist-card', 1)).toThrow('revision_conflict');
      const disabledPlg = cp2.office.plugins.disablePlugin(owner, 'plg-persist-card', 2);
      expect(disabledPlg.revision).toBe(3);

      // Concurrent installPlugin calls with the same expectedRevision: exactly one wins, the other fails with revision_conflict
      const [c1, c2] = await Promise.allSettled([
        cp2.office.plugins.installPlugin(owner, { id: 'plg-persist-card', tier: 'ui_sandbox', version: '1.3.0', content: '{"a":1}' }, 3),
        cp2.office.plugins.installPlugin(owner, { id: 'plg-persist-card', tier: 'ui_sandbox', version: '1.4.0', content: '{"b":2}' }, 3),
      ]);
      const statuses = [c1.status, c2.status].sort();
      expect(statuses).toEqual(['fulfilled', 'rejected']);
      const rejected = c1.status === 'rejected' ? c1 : (c2 as PromiseRejectedResult);
      expect(String(rejected.reason)).toContain('revision_conflict');
      expect(cp2.office.plugins.get(owner, 'plg-persist-card').revision).toBe(4);

      await cp2.office.persistence.settle();
      await db2.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('stats_rollup over HTTP includes tool calls, approval_wait_p50_ms, and proposal decisions', async () => {
    const cp = new ControlPlane(undefined, new FakeHermesAdapter());
    const goal = cp.createGoal(owner, { title: '统计指标测试', success_criteria: '完成' }, 'st_g1');
    const run = await cp.startRun(owner, goal, 'lead', 'user', 'st_r1', { runtime_ref: 'rt_pa_native' });
    const step = cp.artifacts.startStep(run, { kind: 'tool_call', title: '查询笔记', tool_name: 'pinax_search', source: 'pa_native' });
    cp.artifacts.finishStep(run, step, 'done');
    const apr = cp.requestApproval(owner, run.ref, 'verify')!;
    cp.decideApproval(owner, apr.ref, 'approved');
    run.status = 'completed';

    const srv = createServer(cp, 0);
    try {
      const res = await fetch(`http://127.0.0.1:${srv.port}/v1/stats/rollup?days=7`, { headers: { 'x-user-ref': owner } });
      expect(res.status).toBe(200);
      const rollup = (await res.json()) as {
        days: Array<{ completed: number; decisions: number; tool_calls?: number; approvals?: number; approval_wait_p50_ms?: number }>;
        tools?: Array<{ name: string; calls: number }>;
      };
      const today = rollup.days[rollup.days.length - 1]!;
      expect(today.completed).toBe(1);
      expect(today.decisions).toBeGreaterThanOrEqual(1);
      expect(today.tool_calls).toBeGreaterThanOrEqual(1);
      expect(today.approvals).toBe(1);
      expect(typeof today.approval_wait_p50_ms).toBe('number');
      expect(rollup.tools?.some((t) => t.name === 'pinax_search')).toBe(true);
    } finally {
      srv.stop(true);
    }
  });
});
