import { describe, expect, test } from 'bun:test';
import { ControlPlaneApiError } from '../src/errors.js';
import {
  ToolingAndKnowledgeHub,
  computeSuccessRate,
  handleOfficeToolingAndConnectorRoutes,
  type StatsRunRecord,
} from '../src/tooling/index.js';

const owner = 'alice';
const iso = (daysAgo: number, hour = 10) => {
  const d = new Date();
  d.setDate(d.getDate() - daysAgo);
  d.setHours(hour, 0, 0, 0);
  return d.toISOString();
};

const errOf = (fn: () => unknown) => {
  try {
    fn();
  } catch (error) {
    const e = error as ControlPlaneApiError;
    return `${e.status}:${e.code}`;
  }
  return 'no_error';
};

const run = (overrides: Partial<StatsRunRecord> & { status: string }): StatsRunRecord => ({
  run_ref: `run_${Math.random().toString(36).slice(2, 8)}`,
  started_at: iso(0),
  ...overrides,
});

describe('assistant.tooling.v1 stats rollup', () => {
  test('unknown and reconcile_required runs are counted as unknown and excluded from the success rate', () => {
    const hub = new ToolingAndKnowledgeHub();
    const rollup = hub.statsRollup(owner, {
      runs: [
        run({ status: 'completed', bot_ref: 'bot_a', runtime_kind: 'pa_native', team_ref: 'team_a', started_at: iso(0), finished_at: iso(0) }),
        run({ status: 'failed', bot_ref: 'bot_a', runtime_kind: 'pa_native', started_at: iso(0), finished_at: iso(0) }),
        run({ status: 'reconcile_required', bot_ref: 'bot_b', runtime_kind: 'pa_native', started_at: iso(0) }),
        run({ status: 'weird_state', bot_ref: 'bot_b', runtime_kind: 'codex', started_at: iso(1) }),
        run({ status: 'cancelled', bot_ref: 'bot_a', runtime_kind: 'pa_native', started_at: iso(1) }),
      ],
    }, [{ connector_ref: 'cn_feishu', display_name: '飞书', messages_in: 7, last_active_at: iso(0) }], 7);

    const today = rollup.days[rollup.days.length - 1]!;
    expect(today.completed).toBe(1);
    expect(today.failed).toBe(1);
    expect(today.unknown).toBe(1); // reconcile_required 只算 unknown
    expect(today.cancelled).toBe(0); // 昨天的 cancelled 不在今天

    const rate = computeSuccessRate(rollup.days);
    expect(rate.completed).toBe(1);
    expect(rate.failed).toBe(1);
    expect(rate.unknown).toBe(2);
    // 分母严格不含 unknown / cancelled
    expect(rate.denominator).toBe(2);
    expect(rate.rate).toBe(0.5);

    const dimensions = [...new Set(rollup.breakdown.map((row) => row.dimension))].sort();
    // 只有真的出现过该维度才出行（不凭空造 team 行）
    expect(dimensions).toEqual(['bot', 'connector', 'runtime', 'team']);
    const connectorRow = rollup.breakdown.find((row) => row.key === 'cn_feishu')!;
    expect(connectorRow).toMatchObject({ dimension: 'connector', messages_in: 7 });
    expect(rollup.heatmap).toHaveLength(7);
    expect(rollup.heatmap!.every((row) => row.length === 24)).toBe(true);
  });

  test('heatmap covers local weekday x hour and tool ranking sorts by calls', () => {
    const hub = new ToolingAndKnowledgeHub();
    const rollup = hub.statsRollup(owner, {
      runs: [
        run({
          status: 'completed',
          bot_ref: 'bot_a',
          started_at: iso(0, 9),
          tools: [
            { kind: 'builtin', name: 'web_search', at: iso(0, 9), bot_ref: 'bot_a' },
            { kind: 'builtin', name: 'web_search', at: iso(0, 9), bot_ref: 'bot_b', failed: true },
            { kind: 'mcp', name: 'drivebridge/files_list', at: iso(0, 9) },
          ],
        }),
      ],
    }, [], 7);

    expect(rollup.tools?.[0]).toMatchObject({ name: 'web_search', calls: 2, failed: 1, bots: 2 });
    expect(rollup.tools?.[1]).toMatchObject({ kind: 'mcp', name: 'drivebridge/files_list', calls: 1 });
    const total = rollup.heatmap!.flat().reduce((sum, n) => sum + n, 0);
    expect(total).toBe(1);
    // 本地小时 9 落在固定列上
    const weekday = (new Date(iso(0, 9)).getDay() + 6) % 7;
    expect(rollup.heatmap![weekday]![9]).toBe(1);
  });

  test('runs older than the window are excluded and empty windows report no success rate', () => {
    const hub = new ToolingAndKnowledgeHub();
    const rollup = hub.statsRollup(owner, { runs: [run({ status: 'completed', started_at: iso(40) })] }, [], 7);
    expect(rollup.days).toHaveLength(7);
    expect(rollup.days.every((day) => day.completed === 0)).toBe(true);
    expect(computeSuccessRate(rollup.days).rate).toBeUndefined();
    expect(hub.audit.list().some((entry) => entry.event_type === 'stats.rollup.read')).toBe(true);
  });
});

describe('skills registry', () => {
  test('toggles need If-Match, reject stale revisions and never enable invalid skills', () => {
    const hub = new ToolingAndKnowledgeHub();
    hub.seedSkills([
      { skill_ref: 'sk_ok', name: 'writer' },
      { skill_ref: 'sk_broken', name: 'broken', state: 'invalid', detail: 'SKILL.md 缺 frontmatter' },
    ]);

    expect(errOf(() => hub.patchSkill(owner, 'sk_ok', { state: 'disabled' }))).toBe('428:precondition_required');
    expect(errOf(() => hub.patchSkill(owner, 'sk_ok', { state: 'disabled' }, 99))).toBe('409:revision_conflict');
    expect(errOf(() => hub.patchSkill(owner, 'sk_broken', { state: 'enabled' }, 1))).toBe('409:invalid_state');

    const patched = hub.patchSkill(owner, 'sk_ok', { state: 'disabled' }, 1);
    expect(patched.skill).toMatchObject({ state: 'disabled', revision: 2 });
    expect(hub.listSkills().skills.find((s) => s.skill_ref === 'sk_ok')!.state).toBe('disabled');
    const audit = hub.audit.list().find((entry) => entry.event_type === 'skill.updated')!;
    expect(audit).toMatchObject({ aggregate_ref: 'sk_ok', outcome: 'ok', actor: { kind: 'user', ref: owner } });
  });
});

describe('mcp servers', () => {
  test('creation requires an Idempotency-Key and only exposes the host label', () => {
    const hub = new ToolingAndKnowledgeHub();
    expect(errOf(() => hub.createMcpServer(owner, { display_name: 'DriveBridge', transport: 'http', endpoint: 'https://user:pw@bridge.example.com:8443/mcp?token=abc' }))).toBe(
      '400:idempotency_key_required',
    );
    const created = hub.createMcpServer(
      owner,
      { display_name: 'DriveBridge', transport: 'http', endpoint: 'https://user:pw@bridge.example.com:8443/mcp?token=abc' },
      'idem_mcp',
    );
    expect(created.server.endpoint_label).toBe('bridge.example.com:8443');
    expect(created.server.auth).toBe('missing');
    const serialized = JSON.stringify(created.server);
    expect(serialized).not.toContain('token=abc');
    expect(serialized).not.toContain('user:pw');
    expect(serialized).not.toContain('/mcp');

    const stdio = hub.createMcpServer(owner, { display_name: 'Local', transport: 'stdio', endpoint: '/usr/local/bin/mcp-drivebridge --root /tmp' }, 'idem_mcp2');
    expect(stdio.server.endpoint_label).toBe('mcp-drivebridge');

    // 幂等重放返回同一台服务
    const replay = hub.createMcpServer(owner, { display_name: 'DriveBridge', transport: 'http', endpoint: 'https://user:pw@bridge.example.com:8443/mcp?token=abc' }, 'idem_mcp');
    expect(replay.server.server_ref).toBe(created.server.server_ref);

    expect(errOf(() => hub.createMcpServer(owner, { display_name: 'Bad', transport: 'http', endpoint: 'https://x.test/mcp?api_key=sk-abcdef0123456789' }, 'idem_mcp3'))).toBe(
      '400:invalid_argument',
    );
  });

  test('patch and probe require revisions and refresh state, tools and audit', () => {
    const hub = new ToolingAndKnowledgeHub();
    const created = hub.createMcpServer(owner, { display_name: 'Local', transport: 'stdio', endpoint: 'mcp-drivebridge' }, 'idem_1');
    const ref = created.server.server_ref;

    expect(errOf(() => hub.patchMcpServer(owner, ref, { enabled: false }))).toBe('428:precondition_required');
    expect(errOf(() => hub.patchMcpServer(owner, ref, { enabled: false }, 42))).toBe('409:revision_conflict');

    const probed = hub.probeMcpServer(owner, ref, () => ({ ok: true, tools: [{ name: 'files_list', risk: 'read' }], auth: 'set' }));
    expect(probed.server).toMatchObject({ state: 'connected', auth: 'set' });
    expect(probed.server.tools[0]).toMatchObject({ name: 'files_list', risk: 'read' });

    const disabled = hub.patchMcpServer(owner, ref, { enabled: false }, probed.server.revision);
    expect(disabled.server.state).toBe('disabled');
    expect(errOf(() => hub.probeMcpServer(owner, ref))).toBe('409:invalid_state');
    expect(hub.audit.list().filter((entry) => entry.aggregate_ref === ref).length).toBeGreaterThanOrEqual(3);
  });
});

describe('bot tool policy', () => {
  test('defaults are explicit and suggestions never mutate state', () => {
    const hub = new ToolingAndKnowledgeHub();
    hub.seedSkills([{ skill_ref: 'sk_enabled', name: 'writer' }]);
    const initial = hub.getBotToolPolicy(owner, 'bot_a').policy;
    expect(initial.configured_by).toBe('default');
    expect(initial.approval).toBe('write');

    const suggestion = hub.suggestBotToolPolicy(owner, 'bot_a').suggestion;
    const after = hub.getBotToolPolicy(owner, 'bot_a').policy;
    // 只读建议：revision 与 updated_at 都不变
    expect(after.revision).toBe(initial.revision);
    expect(after.updated_at).toBe(initial.updated_at);
    expect(suggestion.skills).toContain('sk_enabled');

    expect(errOf(() => hub.patchBotToolPolicy(owner, 'bot_a', { approval: 'always' }, 'user'))).toBe('428:precondition_required');
    const patched = hub.patchBotToolPolicy(owner, 'bot_a', { approval: 'always', builtin: ['todos', 'memory_save'] }, 'agent', 1);
    expect(patched.policy).toMatchObject({ approval: 'always', configured_by: 'agent', revision: 2 });
    expect(patched.policy.builtin).toEqual(['todos', 'memory_save']);
    expect(errOf(() => hub.patchBotToolPolicy(owner, 'bot_a', { builtin: ['not_a_tool' as never] }, 'user', 2))).toBe('400:invalid_argument');

    // S0.5: ecosystem_delegate has no executor wired; enabling it is refused (409 not_implemented),
    // but turning it OFF stays possible so stale policies can be cleaned up.
    expect(
      errOf(() => hub.patchBotToolPolicy(owner, 'bot_a', { builtin: ['todos', 'ecosystem_delegate'] }, 'user', 2)),
    ).toBe('409:not_implemented');
    const cleaned = hub.patchBotToolPolicy(owner, 'bot_a', { builtin: ['todos'] }, 'user', 2);
    expect(cleaned.policy.builtin).toEqual(['todos']);
    expect(
      errOf(() => hub.patchBotToolPolicy(owner, 'bot_a', { builtin: [...cleaned.policy.builtin, 'ecosystem_delegate'] }, 'user', 3)),
    ).toBe('409:not_implemented');
  });

  test('bot tool policies are isolated by owner', () => {
    const hub = new ToolingAndKnowledgeHub();
    const a = hub.getBotToolPolicy('alice', 'shared_bot').policy;
    const patched = hub.patchBotToolPolicy('alice', 'shared_bot', { approval: 'always' }, 'user', a.revision);
    expect(patched.policy.approval).toBe('always');
    expect(errOf(() => hub.getBotToolPolicy('bob', 'shared_bot'))).toBe('404:not_found');
    expect(errOf(() => hub.patchBotToolPolicy('bob', 'shared_bot', { approval: 'never' }, 'user', 1))).toBe('404:not_found');
    expect(hub.getBotToolPolicy('alice', 'shared_bot').policy.approval).toBe('always');
  });
});

describe('connector frameworks', () => {
  test('catalog is native-first, https-only and never mentions openconnector', () => {
    const hub = new ToolingAndKnowledgeHub();
    const frameworks = hub.listConnectorFrameworks().frameworks;
    const refs = frameworks.map((f) => f.framework_ref);
    for (const required of ['fw_feishu_native', 'fw_wecom_stream', 'fw_dingtalk_stream', 'fw_mail_calendar', 'fw_chrome_relay', 'fw_mcp_gateway', 'fw_webhook']) {
      expect(refs).toContain(required);
    }
    const serialized = JSON.stringify(frameworks).toLowerCase();
    expect(serialized).not.toContain('openconnector');
    expect(serialized).not.toContain('open-connector');
    for (const framework of frameworks) {
      if (framework.homepage) expect(framework.homepage.startsWith('https://')).toBe(true);
    }
    expect(frameworks.find((f) => f.framework_ref === 'fw_feishu_native')!.fields.some((f) => f.kind === 'secret')).toBe(true);
  });

  test('created connectors are removable and secret config is stripped; built-ins cannot be deleted', () => {
    const hub = new ToolingAndKnowledgeHub();
    expect(errOf(() => hub.createConnector(owner, { framework_ref: 'fw_feishu_native' }))).toBe('400:idempotency_key_required');

    const created = hub.createConnector(
      owner,
      {
        framework_ref: 'fw_feishu_native',
        platform: 'feishu',
        display_name: '团队飞书',
        config: { app_id: 'cli_a1b2c3', app_secret: 'super-secret-value', identity: 'bot_identity', token: 'sk-abcdef0123456789' },
      },
      'idem_cn',
    );
    expect(created.connector.removable).toBe(true);
    expect(created.connector.config).toEqual({ app_id: 'cli_a1b2c3', identity: 'bot_identity' });
    expect(created.stripped_fields.sort()).toEqual(['app_secret', 'token']);
    expect(JSON.stringify(created.connector)).not.toContain('super-secret-value');

    expect(errOf(() => hub.deleteConnector(owner, 'cn_builtin_feishu'))).toBe('403:permission_denied');
    expect(hub.deleteConnector(owner, created.connector.connector_ref)).toMatchObject({ deleted: true });
    expect(hub.listConnectors(owner).connectors).toEqual([]);
  });
});

describe('tooling route dispatcher', () => {
  const ctx = () => {
    const tooling = new ToolingAndKnowledgeHub();
    tooling.seedSkills([{ skill_ref: 'sk_1', name: 'writer' }]);
    return { tooling };
  };

  test('GET rollup and skills are served, writes enforce their guards', async () => {
    const services = ctx();
    const statsUrl = new URL('http://localhost/v1/stats/rollup?days=7');
    const stats = await handleOfficeToolingAndConnectorRoutes(new Request(statsUrl), statsUrl, owner, services);
    expect(stats!.status).toBe(200);
    const statsBody = (await stats!.json()) as { schema: string; days: unknown[] };
    expect(statsBody.schema).toBe('assistant.stats_rollup.v1');
    expect(statsBody.days).toHaveLength(7);

    const patchUrl = new URL('http://localhost/v1/skills/sk_1');
    const missingMatch = await handleOfficeToolingAndConnectorRoutes(
      new Request(patchUrl, { method: 'PATCH', body: JSON.stringify({ state: 'disabled' }) }),
      patchUrl,
      owner,
      services,
    );
    expect(missingMatch!.status).toBe(428);
    expect(((await missingMatch!.json()) as { error: string }).error).toBe('precondition_required');

    const okMatch = await handleOfficeToolingAndConnectorRoutes(
      new Request(patchUrl, { method: 'PATCH', body: JSON.stringify({ state: 'disabled' }), headers: { 'If-Match': '1' } }),
      patchUrl,
      owner,
      services,
    );
    expect(okMatch!.status).toBe(200);
    expect(((await okMatch!.json()) as { skill: { state: string } }).skill.state).toBe('disabled');
  });

  test('mcp creation needs an Idempotency-Key and unknown paths fall through', async () => {
    const services = ctx();
    const createUrl = new URL('http://localhost/v1/mcp-servers');
    const noKey = await handleOfficeToolingAndConnectorRoutes(
      new Request(createUrl, { method: 'POST', body: JSON.stringify({ display_name: 'X', transport: 'stdio', endpoint: 'mcp-x' }) }),
      createUrl,
      owner,
      services,
    );
    expect(noKey!.status).toBe(400);

    const created = await handleOfficeToolingAndConnectorRoutes(
      new Request(createUrl, {
        method: 'POST',
        body: JSON.stringify({ display_name: 'X', transport: 'stdio', endpoint: 'mcp-x' }),
        headers: { 'Idempotency-Key': 'idem_route' },
      }),
      createUrl,
      owner,
      services,
    );
    expect(created!.status).toBe(201);

    const unknown = await handleOfficeToolingAndConnectorRoutes(
      new Request(new URL('http://localhost/v1/not-a-route')),
      new URL('http://localhost/v1/not-a-route'),
      owner,
      services,
    );
    expect(unknown).toBeUndefined();

    const frameworksUrl = new URL('http://localhost/v1/connector-frameworks');
    const frameworks = await handleOfficeToolingAndConnectorRoutes(new Request(frameworksUrl), frameworksUrl, owner, services);
    expect(((await frameworks!.json()) as { frameworks: unknown[] }).frameworks.length).toBeGreaterThan(5);
  });
});
