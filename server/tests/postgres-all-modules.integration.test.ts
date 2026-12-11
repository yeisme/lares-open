import { expect, test } from 'bun:test';
import { ControlPlane, FakeHermesAdapter, seedWorkbenchStore } from '../src/core.js';
import { createAssistantDb } from '../src/db/client.js';
import { attachOfficeDb } from '../src/office-bridge.js';
import { seedDefaultSkillsIfEmpty } from '../src/office-persistence.js';
import { PostgresStore } from '../src/persistence.js';
import { UsageRoutingService } from '../src/usage/index.js';
import { fleetFor, attachFleetDb } from '../src/fleet/service.js';

// Explicit disposable test database only; ordinary test runs never use DATABASE_URL.
const databaseUrl = process.env.PA_TEST_DATABASE_URL;
const pgTest = databaseUrl ? test : test.skip;

pgTest('PostgreSQL persists and reloads usage, route policies, office tooling, task-management v2 projects, and fleet machines', async () => {
  const owner = `pg-all-${crypto.randomUUID().slice(0, 8)}`;
  const { client: c1, db: db1 } = createAssistantDb(databaseUrl);
  try {
    const store1 = await PostgresStore.open(db1, owner);
    seedWorkbenchStore(store1, owner);
    const cp1 = new ControlPlane(store1, new FakeHermesAdapter(), undefined, store1.runtimeRepository);

    await attachOfficeDb(cp1.office, db1, owner);
    await cp1.usage.attach(db1, owner);
    await attachFleetDb(cp1, db1);
    seedDefaultSkillsIfEmpty(cp1.office);
    cp1.usage.ensureDefaultPolicies(owner);

    // Mutate usage & route policy
    cp1.usage.recordUsage(owner, {
      runtime_kind: 'pa_native',
      model_ref: 'pg-test-model',
      input_tokens: 100,
      output_tokens: 40,
      cost_state: 'actual',
      cost_minor: 15,
      currency: 'CNY',
      outcome: 'ok',
    });
    const policy0 = cp1.usage.listPolicies(owner).policies[0]!;
    cp1.usage.updatePolicy(owner, policy0.ref, { state: 'paused' }, String(policy0.revision));

    // Mutate office skill & MCP server & bot tool policy
    const skill0 = cp1.office.tooling.listSkills().skills[0]!;
    cp1.office.tooling.patchSkill(owner, skill0.skill_ref, { state: 'disabled' }, skill0.revision);
    const { server: mcp } = cp1.office.tooling.createMcpServer(owner, {
      display_name: 'PG MCP',
      transport: 'http',
      endpoint: 'http://127.0.0.1:18787/mcp',
    }, `pg_mcp_${owner}`);
    expect(mcp.server_ref).toBeTruthy();
    cp1.office.tooling.patchBotToolPolicy(owner, 'bot_pg_1', { builtin: ['web_search', 'todos'], approval: 'always' }, 'user', 1);

    // Mutate task-management v2 project + parent/subtask todo
    const { project: proj } = cp1.todos.createProject(owner, {
      name: 'PG 持久项目',
      color: 'blue',
      sections: [{ name: '阶段一' }],
      prop_defs: [{ key: 'points', label: '点数', type: 'number' }],
    }, `pg_prj_${owner}`);
    const { todo: parentTodo } = cp1.todos.create(owner, {
      title: 'PG 父任务',
      project_ref: proj.project_ref,
      section_ref: proj.sections[0]!.section_ref,
      start_at: '2026-11-10T01:00:00Z',
      due_at: '2026-11-12T01:00:00Z',
      props: { points: 5 },
    }, `pg_todo_p_${owner}`);
    cp1.todos.create(owner, {
      title: 'PG 子任务',
      parent_ref: parentTodo.todo_ref,
      project_ref: proj.project_ref,
    }, `pg_todo_c_${owner}`);

    // Mutate fleet store directly
    fleetFor(cp1).store.put('machine', `mach_pg_${owner}`, owner, {
      machine_ref: `mach_pg_${owner}`,
      label: 'pg-node',
      hostname: 'pg-host',
      kind: 'server',
      is_local: false,
      is_hub: false,
      executor: 'native',
      runtimes: ['codex'],
      state: 'offline',
    });

    await cp1.office.persistence.settle();
    await cp1.usage.settle();
    await fleetFor(cp1).store.settle();
    await store1.flushPersistence();
  } finally {
    await c1.end({ timeout: 1 });
  }

  // Reopen against the same PostgreSQL DB
  const { client: c2, db: db2 } = createAssistantDb(databaseUrl);
  try {
    const store2 = await PostgresStore.open(db2, owner);
    const cp2 = new ControlPlane(store2, new FakeHermesAdapter(), undefined, store2.runtimeRepository);
    await attachOfficeDb(cp2.office, db2, owner);
    const usage2 = new UsageRoutingService();
    await usage2.attach(db2, owner);
    await attachFleetDb(cp2, db2);

    expect(usage2.listUsage(owner).entries.some((e) => e.model_ref === 'pg-test-model' && e.cost_minor === 15)).toBe(true);
    expect(usage2.listPolicies(owner).policies.some((p) => p.state === 'paused')).toBe(true);
    expect(cp2.office.tooling.listMcpServers().servers.some((s) => s.display_name === 'PG MCP')).toBe(true);
    expect(cp2.office.tooling.getBotToolPolicy(owner, 'bot_pg_1').policy.approval).toBe('always');

    const reloadedProj = cp2.todos.listProjects(owner).find((p) => p.name === 'PG 持久项目');
    expect(reloadedProj).toBeDefined();
    const reloadedTodos = cp2.todos.list(owner);
    const reloadedParent = reloadedTodos.find((t) => t.title === 'PG 父任务')!;
    const reloadedChild = reloadedTodos.find((t) => t.title === 'PG 子任务')!;
    expect(reloadedParent.props).toEqual({ points: 5 });
    expect(reloadedChild.parent_ref).toBe(reloadedParent.todo_ref);

    expect(fleetFor(cp2).store.get('machine', `mach_pg_${owner}`)).toBeDefined();
  } finally {
    await c2.end({ timeout: 1 });
  }
});
