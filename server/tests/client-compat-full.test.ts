// @ts-nocheck -- imports client TS sources (bundler resolution); executed by bun test only.
/**
 * Full-slice cross-stack wire compatibility test:
 * Drives the REAL client HttpPersonalAssistantTransport (@pa/api-client + @pa/contracts)
 * against the real ControlPlane HTTP server backed by PGlite.
 */
import { afterAll, describe, expect, test } from 'bun:test';
import { HttpPersonalAssistantTransport } from '@pa/api-client';
import { createSeededControlPlane, createServer, FakeHermesAdapter } from '../src/core.js';
import { createPgliteAssistantDb } from '../src/db/client.js';
import { attachOfficeDb } from '../src/office-bridge.js';
import { seedDefaultSkillsIfEmpty } from '../src/office-persistence.js';
import { PostgresStore } from '../src/persistence.js';

const owner = 'yeisme';
const opened = await createPgliteAssistantDb('memory://');
const pgStore = await PostgresStore.open(opened.db, owner);
const cp = createSeededControlPlane(new FakeHermesAdapter(), owner);
// Transfer seeded data into PostgresStore-backed ControlPlane
cp.store.onMutation = pgStore.onMutation;
cp.fakeReplyDelayMs = null;
cp.artifacts.stepDelayMs = null;
await attachOfficeDb(cp.office, opened.db, owner);
await cp.usage.attach(opened.db, owner);
seedDefaultSkillsIfEmpty(cp.office);
cp.usage.ensureDefaultPolicies(owner);
await cp.office.persistence.settle();
await cp.usage.settle();

const server = createServer(cp, 0, '127.0.0.1');
const baseUrl = `http://127.0.0.1:${server.port}`;

afterAll(async () => {
  await cp.office.persistence.settle();
  await cp.usage.settle();
  server.stop(true);
  await opened.close();
});

const transport = new HttpPersonalAssistantTransport(baseUrl);

describe('client HttpPersonalAssistantTransport vs real backend slices', () => {
  test('capabilities, snapshot, proposals, audit, todo tags, usage, route policies and tooling round-trip cleanly', async () => {
    const [capabilities, snapshot] = await Promise.all([transport.getCapabilities(), transport.getSnapshot()]);
    expect(capabilities.features.run_attribution).toBe(true);
    expect(capabilities.features.proposals).toBe(true);
    expect(capabilities.features.audit_log).toBe(true);
    expect(capabilities.features.todo_tags).toBe(true);
    expect(capabilities.features.todo_projects).toBe(true);
    expect(capabilities.features.todo_subtasks).toBe(true);
    expect(capabilities.features.todo_schedule).toBe(true);
    expect(capabilities.features.todo_props).toBe(true);
    expect(capabilities.features.todo_breakdown).toBe(true);
    expect(capabilities.features.todo_view_describe).toBe(true);
    expect(capabilities.features.usage_ledger).toBe(true);
    expect(capabilities.features.route_policies).toBe(true);
    expect(capabilities.features.stats_rollup).toBe(true);
    expect(capabilities.features.skills_registry).toBe(true);
    expect(capabilities.features.mcp_servers).toBe(true);
    expect(capabilities.features.bot_tools).toBe(true);
    expect(capabilities.features.connector_setup).toBe(true);

    // Snapshot includes proposals, approvals, attributed runs, and tagged todos
    expect(snapshot.proposals.length).toBeGreaterThanOrEqual(4);
    expect(snapshot.runs.some((r) => r.dispatched_by?.kind === 'team')).toBe(true);
    expect(snapshot.todos.some((t) => t.tags.includes('周报'))).toBe(true);

    // Todos with tags + filter
    const createdTodo = await transport.createTodo({
      draft: { title: '联调标签待办', tags: ['#联调', '内网'], assignee: { kind: 'bot', ref: 'bot_pinax_archivist' } },
      idempotencyKey: 'compat_todo_1',
    });
    expect(createdTodo.tags).toEqual(['联调', '内网']);
    const taggedList = await transport.listTodos({ tag: '联调' });
    expect(taggedList.some((t) => t.todo_ref === createdTodo.todo_ref)).toBe(true);

    // Dispatch todo -> generates Run with dispatched_by=todo + records usage entry
    const dispatched = await transport.dispatchTodo({ todoRef: createdTodo.todo_ref, idempotencyKey: 'compat_disp_1' });
    expect(dispatched.runRef).toBeTruthy();

    // Proposals list + decide
    const proposals = await transport.listProposals({ status: 'pending' });
    expect(proposals.length).toBeGreaterThanOrEqual(1);
    const targetProp = proposals[0]!;
    const decided = await transport.decideProposal({
      proposalRef: targetProp.proposal_ref,
      kind: 'accept',
      optionId: targetProp.options[0]!.option_id,
      expectedRevision: targetProp.revision,
      idempotencyKey: 'compat_prop_dec_1',
    });
    expect(decided.proposal.status).toBe('accepted');

    // Audit log
    const auditPage = await transport.listAudit({ type: 'proposal', limit: 10 });
    expect(auditPage.entries.some((e) => e.event_type === 'proposal.decided')).toBe(true);

    // Usage & Route policies
    const usage = await transport.listUsage();
    expect(usage.entries.some((e) => e.run_ref === dispatched.runRef)).toBe(true);

    const policies = await transport.listRoutePolicies();
    expect(policies.policies.length).toBeGreaterThanOrEqual(3);
    const p0 = policies.policies[0]!;
    const updatedPolicy = await transport.updateRoutePolicy(p0.ref, { state: 'paused' }, { expectedRevision: p0.revision });
    expect(updatedPolicy.state).toBe('paused');

    const reordered = await transport.reorderRoutePolicies([
      { ref: policies.policies[1]!.ref, expectedRevision: policies.policies[1]!.revision },
      { ref: updatedPolicy.ref, expectedRevision: updatedPolicy.revision },
    ]);
    expect(reordered.policies[0]!.ref).toBe(policies.policies[1]!.ref);

    // Tooling: stats rollup, skills, mcp, bot tools, connectors
    const stats = await transport.getStatsRollup();
    expect(stats.schema).toBe('assistant.stats_rollup.v1');
    expect(stats.days.length).toBe(30);

    const skills = await transport.listSkills();
    expect(skills.skills.length).toBeGreaterThanOrEqual(3);
    const sk0 = skills.skills[0]!;
    const skUpdated = await transport.setSkillState(sk0.skill_ref, sk0.state === 'enabled' ? 'disabled' : 'enabled', { expectedRevision: sk0.revision });
    expect(skUpdated.revision).toBe(sk0.revision + 1);

    const mcp = await transport.addMcpServer({ display_name: '内网测试 MCP', transport: 'http', endpoint: 'http://127.0.0.1:1/mcp' }, { idempotencyKey: 'compat_mcp_1' });
    expect(mcp.endpoint_label).toBe('127.0.0.1:1');
    const probed = await transport.probeMcpServer(mcp.server_ref);
    expect(probed.last_checked_at).toBeDefined();

    const botPolicy = await transport.getBotToolPolicy('bot_pinax_archivist');
    expect(botPolicy.builtin.length).toBeGreaterThan(0);
    const suggestion = await transport.suggestBotToolPolicy('bot_pinax_archivist');
    expect(Array.isArray(suggestion.skills)).toBe(true);
    const updatedBotPolicy = await transport.updateBotToolPolicy('bot_pinax_archivist', { approval: 'always' }, { expectedRevision: botPolicy.revision, by: 'user' });
    expect(updatedBotPolicy.approval).toBe('always');

    const frameworks = await transport.listConnectorFrameworks();
    expect(frameworks.frameworks.length).toBeGreaterThan(0);
    const usableFw = frameworks.frameworks.find((f) => f.state === 'ready' || f.state === 'needs_setup')!;
    const conn = await transport.createConnector({ framework_ref: usableFw.framework_ref, platform: usableFw.platforms[0] ?? 'feishu', display_name: '测试连接器', config: {} }, { idempotencyKey: 'compat_conn_1' });
    expect(conn.removable).toBe(true);
    await transport.removeConnector(conn.connector_ref);

    // Task Management v2: projects, subtasks, breakdown, describeTaskView
    const proj = await transport.createTodoProject({
      draft: { name: '联调项目', color: 'blue', sections: [{ name: '待办' }], prop_defs: [{ key: 'points', label: '点数', type: 'number' }] },
      idempotencyKey: 'compat_prj_1',
    });
    expect(proj.project_ref).toBeTruthy();
    const updatedProj = await transport.updateTodoProject({
      projectRef: proj.project_ref,
      expectedRevision: proj.revision,
      patch: { name: '联调项目v2' },
    });
    expect(updatedProj.name).toBe('联调项目v2');
    expect((await transport.listTodoProjects()).some((p) => p.project_ref === proj.project_ref)).toBe(true);

    const v2Todo = await transport.createTodo({
      draft: {
        title: '带项目和属性的父任务',
        project_ref: proj.project_ref,
        section_ref: proj.sections[0]!.section_ref,
        start_at: '2026-11-10T01:00:00Z',
        due_at: '2026-11-12T01:00:00Z',
        props: { points: 8 },
      },
      idempotencyKey: 'compat_todo_v2_1',
    });
    expect(v2Todo.project_ref).toBe(proj.project_ref);
    expect(v2Todo.props).toEqual({ points: 8 });

    const sub = await transport.createTodo({
      draft: { title: '子任务 1', parent_ref: v2Todo.todo_ref, project_ref: proj.project_ref },
      idempotencyKey: 'compat_todo_v2_sub',
    });
    expect(sub.parent_ref).toBe(v2Todo.todo_ref);

    const breakdown = await transport.breakdownTodo({ todoRef: v2Todo.todo_ref, hint: '拆分两步' });
    expect(breakdown.steps.length).toBeGreaterThanOrEqual(3);

    const viewDesc = await transport.describeTaskView({ text: '高优先级今天到期用表格' });
    expect(viewDesc.layout).toBe('table');
    expect(viewDesc.query).toContain('today');

    await transport.deleteTodoProject({ projectRef: proj.project_ref, expectedRevision: updatedProj.revision });
  });
});
