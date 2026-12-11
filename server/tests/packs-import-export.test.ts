import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import {
  LARES_PACK_IMPORT_RESULT_SCHEMA,
  LARES_PACK_SCHEMA,
  LaresPackSchema,
  PackImportResultSchema,
  PackListResponseSchema,
  type LaresPack,
} from '../../packages/contracts/src/packs.js';
import { telegramBridgeFor } from '../src/channels/telegram.js';
import { ControlPlane } from '../src/core.js';
import { hiringFor } from '../src/hiring/service.js';
import { createHttpHandler } from '../src/http/server.js';
import { memoryFor } from '../src/memory/memory-service.js';
import { OFFICIAL_LARES_PACKS, exportSanitizedPack, importPack, listPacks } from '../src/packs/service.js';
import { routinesFor } from '../src/routines/service.js';
import { byokStore } from '../src/steward/byok-store.js';

async function send(
  handler: ReturnType<typeof createHttpHandler>,
  method: string,
  path: string,
  opts: { owner?: string; body?: unknown; rawBody?: string; headers?: Record<string, string> } = {},
): Promise<Response> {
  const body =
    opts.rawBody !== undefined
      ? opts.rawBody
      : opts.body !== undefined
        ? JSON.stringify(opts.body)
        : undefined;
  const res = await handler(
    new Request(`http://127.0.0.1${path}`, {
      method,
      headers: {
        'X-User-Ref': opts.owner ?? 'owner_alpha',
        ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
        ...opts.headers,
      },
      ...(body !== undefined ? { body } : {}),
    }),
  );
  expect(res).toBeDefined();
  return res!;
}

beforeEach(() => {
  byokStore.reset();
});

afterEach(() => {
  byokStore.reset();
});

describe('Wave 12.2: Lares Packs Service & HTTP Routes', () => {
  test('lists all 7 official One-Person Company packs with expected roles, skills, and routines', async () => {
    const control = new ControlPlane();
    const handler = createHttpHandler(control);

    const res = await send(handler, 'GET', '/v1/packs', { owner: 'owner_alpha' });
    expect(res.status).toBe(200);
    const body = PackListResponseSchema.parse(await res.json());

    expect(body.total).toBe(7);
    expect(body.items).toHaveLength(7);
    expect(OFFICIAL_LARES_PACKS).toHaveLength(7);

    const byId = new Map(body.items.map((p) => [p.pack_id, p]));
    const indie = byId.get('pack_indie_saas_opc')!;
    expect(indie).toBeDefined();
    expect(indie.source).toBe('official');
    expect(indie.installed).toBe(false);
    expect(indie.roles.map((r) => r.role_id)).toEqual([
      'role_chief_of_staff',
      'role_fullstack_engineer',
      'role_qa_verifier',
      'role_personal_asset_steward',
    ]);
    expect(indie.skills).toHaveLength(2);
    expect(indie.routines).toHaveLength(1);

    const research = byId.get('pack_ai_research_studio')!;
    expect(research).toBeDefined();
    expect(research.roles.map((r) => r.role_id)).toEqual([
      'role_research_analyst',
      'role_content_editor',
      'role_daily_brief_curator',
    ]);
    expect(research.skills).toHaveLength(2);
    expect(research.routines).toHaveLength(1);

    const homelab = byId.get('pack_homelab_steward')!;
    expect(homelab).toBeDefined();
    expect(homelab.roles.map((r) => r.role_id)).toEqual([
      'role_ops_oncall',
      'role_personal_asset_steward',
    ]);
    expect(homelab.skills).toHaveLength(2);
    expect(homelab.routines).toHaveLength(1);

    for (const packId of [
      'pack_side_hustle_scout',
      'pack_price_deal_sentinel',
      'pack_remote_job_radar',
      'pack_quant_data_brief',
    ]) {
      const pack = byId.get(packId)!;
      expect(pack).toBeDefined();
      expect(pack.source).toBe('official');
      expect(pack.roles.length).toBeGreaterThanOrEqual(2);
      expect(pack.skills.length).toBeGreaterThanOrEqual(1);
      expect(pack.routines.length).toBeGreaterThanOrEqual(1);
    }
  });

  test('idempotently imports a pack without duplicating roles, bots, skills, or routines on repeat', async () => {
    const control = new ControlPlane();
    const handler = createHttpHandler(control);
    const owner = 'owner_idempotent';

    const indiePack = OFFICIAL_LARES_PACKS.find((p) => p.pack_id === 'pack_indie_saas_opc')!;

    // First import -> creates 4 roles/bots, 2 skills, 1 routine
    const firstRes = await send(handler, 'POST', '/v1/packs/import', {
      owner,
      body: indiePack,
    });
    expect(firstRes.status).toBe(201);
    const first = PackImportResultSchema.parse(await firstRes.json());
    expect(first.schema).toBe(LARES_PACK_IMPORT_RESULT_SCHEMA);
    expect(first.pack_id).toBe('pack_indie_saas_opc');
    expect(first.roles_imported).toBe(4);
    expect(first.roles_skipped).toBe(0);
    expect(first.skills_imported).toBe(2);
    expect(first.skills_skipped).toBe(0);
    expect(first.routines_imported).toBe(1);
    expect(first.routines_skipped).toBe(0);

    const botsAfterFirst = [...control.store.bots.values()].filter((b) => b.owner_ref === owner);
    const employeesAfterFirst = [...hiringFor(control).store.employees.values()].filter((e) => e.owner_ref === owner);
    const skillsAfterFirst = memoryFor(control).listSkills(owner);
    const routinesAfterFirst = routinesFor(control).list(owner).items;

    expect(botsAfterFirst).toHaveLength(4);
    expect(employeesAfterFirst).toHaveLength(4);
    expect(skillsAfterFirst).toHaveLength(2);
    expect(routinesAfterFirst).toHaveLength(1);

    // Second import -> completely idempotent, skips all existing refs
    const secondRes = await send(handler, 'POST', '/v1/packs/import', {
      owner,
      body: { pack: indiePack },
    });
    expect(secondRes.status).toBe(200);
    const second = PackImportResultSchema.parse(await secondRes.json());
    expect(second.roles_imported).toBe(0);
    expect(second.roles_skipped).toBe(4);
    expect(second.skills_imported).toBe(0);
    expect(second.skills_skipped).toBe(2);
    expect(second.routines_imported).toBe(0);
    expect(second.routines_skipped).toBe(1);

    expect([...control.store.bots.values()].filter((b) => b.owner_ref === owner)).toHaveLength(4);
    expect([...hiringFor(control).store.employees.values()].filter((e) => e.owner_ref === owner)).toHaveLength(4);
    expect(memoryFor(control).listSkills(owner)).toHaveLength(2);
    expect(routinesFor(control).list(owner).items).toHaveLength(1);
    expect(routinesFor(control).list(owner).items[0]?.routine_ref).toBe(routinesAfterFirst[0]?.routine_ref);
    expect(memoryFor(control).listSkills(owner).map((s) => s.skill_ref).sort()).toEqual(
      skillsAfterFirst.map((s) => s.skill_ref).sort(),
    );

    // List reflects installed=true for pack_indie_saas_opc
    const listAfter = listPacks(owner, control);
    expect(listAfter.items.find((p) => p.pack_id === 'pack_indie_saas_opc')?.installed).toBe(true);
    expect(listAfter.items.find((p) => p.pack_id === 'pack_homelab_steward')?.installed).toBe(false);

    // Importing pack_homelab_steward reuses existing role_personal_asset_steward without duplication
    const homelabPack = OFFICIAL_LARES_PACKS.find((p) => p.pack_id === 'pack_homelab_steward')!;
    const third = importPack(owner, homelabPack, control);
    expect(third.roles_imported).toBe(1); // role_ops_oncall only
    expect(third.roles_skipped).toBe(1); // role_personal_asset_steward skipped
    expect(third.skills_imported).toBe(2);
    expect(third.routines_imported).toBe(1);
    expect([...control.store.bots.values()].filter((b) => b.owner_ref === owner)).toHaveLength(5);
  });

  test('rejects invalid pack payloads with 400 and unsupported methods with 405', async () => {
    const control = new ControlPlane();
    const handler = createHttpHandler(control);

    // Invalid JSON
    const badJson = await send(handler, 'POST', '/v1/packs/import', { rawBody: '{broken-json' });
    expect(badJson.status).toBe(400);

    // Empty object
    const emptyBody = await send(handler, 'POST', '/v1/packs/import', { body: {} });
    expect(emptyBody.status).toBe(400);

    // Wrong schema version
    const base = OFFICIAL_LARES_PACKS[0]!;
    const wrongSchema = await send(handler, 'POST', '/v1/packs/import', {
      body: { ...base, schema: 'lares.pack.v2' },
    });
    expect(wrongSchema.status).toBe(400);

    // Invalid cron expression
    const badCron = await send(handler, 'POST', '/v1/packs/import', {
      body: {
        ...base,
        routines: [{ title: 'Bad', cron: '65 * * * *', prompt: 'fail', role_id: 'role_qa_verifier' }],
      },
    });
    expect(badCron.status).toBe(400);

    // Missing required fields
    const { name: _omitName, ...missingName } = base;
    const missingRes = await send(handler, 'POST', '/v1/packs/import', { body: missingName });
    expect(missingRes.status).toBe(400);

    // Method not allowed
    expect((await send(handler, 'DELETE', '/v1/packs')).status).toBe(405);
    expect((await send(handler, 'GET', '/v1/packs/import')).status).toBe(405);
    expect((await send(handler, 'POST', '/v1/packs/export', { body: {} })).status).toBe(405);
  });

  test('sanitized export strips all API keys, bot tokens, Telegram chat IDs, webhook secrets, and host file paths', async () => {
    const control = new ControlPlane();
    const handler = createHttpHandler(control);
    const owner = 'owner_export_sec';

    // Seed BYOK secret, Telegram bridge credentials & chat ID, and pack with embedded sensitive strings
    byokStore.upsert(owner, 'openai', {
      api_key: 'sk-proj-ownerSecretKey9876543210',
      model: 'gpt-4o-mini',
      enabled: true,
    });
    byokStore.upsert(owner, 'custom', {
      base_url: 'https://llm.example.com/v1',
      api_key: 'custom_token_without_prefix_998877',
      model: 'custom-model',
      enabled: true,
    });
    telegramBridgeFor(control).updateSettings(owner, {
      enabled: true,
      bot_token: '123456789:AAH_super_secret_telegram_token_xyz',
      allowed_chat_ids: ['-1001987654321', '7788990011'],
      webhook_secret: 'whsec_telegram_webhook_secret_abc',
    });

    const dirtyCustomPack: LaresPack = {
      schema: LARES_PACK_SCHEMA,
      pack_id: 'pack_dirty_custom',
      name: 'Custom Sensitive Pack',
      version: '1.0.0',
      author: owner,
      description: 'Contains secrets that must never be exported.',
      tags: ['custom'],
      roles: [
        {
          role_id: 'role_custom_sec',
          display_name: 'SecOps',
          title: 'SecOps Engineer',
          summary: 'Inspect logs at /Users/alice/.ssh/id_rsa using key sk-ant-api03-abcdef123456',
          job_description: 'Run checks from /home/bob/workspace/.env with token custom_token_without_prefix_998877',
          source: 'community',
        },
      ],
      skills: [
        {
          name: 'secret-bearing-skill',
          description: 'Notify chat_id=-1001987654321 and 7788990011',
          markdown: [
            '# Secret Bearing Skill',
            'OPENAI_API_KEY=sk-proj-ownerSecretKey9876543210',
            'Authorization: Bearer my_bearer_secret_token_42',
            'TG_BOT=123456789:AAH_super_secret_telegram_token_xyz',
            'WEBHOOK=whsec_telegram_webhook_secret_abc',
            'ROUTINE_KEY=rtk_live_routine_secret_12345',
            'LOCAL_FILE=/Users/alice/Documents/prod.pem',
            'WIN_FILE=C:\\Users\\admin\\secrets\\keys.txt',
            'HOME_FILE=~/private/token.json',
          ].join('\n'),
        },
      ],
      routines: [
        {
          title: 'Patrol With Secrets',
          cron: '0 6 * * *',
          prompt:
            'Send alert to chat_id: -1001987654321 using bot_token=987654321:AAH_another_tg_token_value and read /var/log/private/app.log with api_key=sk-live-secret1234567890',
          role_id: 'role_custom_sec',
          timezone: 'UTC',
        },
      ],
      asset_rules: {
        disk_warn_percent: 80,
        api_key: 'sk-should-drop-key',
        bot_token: '123456:should-drop',
        webhook_secret: 'whsec_drop_me',
        host_path: '/Users/alice/secret',
        allowed_chat_id: '-1001987654321',
        nested: {
          note: 'Check /tmp/safe_report_name and ghp_1234567890abcdef1234567890',
          secret_token: 'drop-nested-secret',
        },
      },
    };

    importPack(owner, dirtyCustomPack, control);

    const exportRes = await send(handler, 'GET', '/v1/packs/export', { owner });
    expect(exportRes.status).toBe(200);
    const exportedJson = await exportRes.json();
    const exported = LaresPackSchema.parse(exportedJson);
    expect(exported.schema).toBe(LARES_PACK_SCHEMA);
    expect(exported.roles).toHaveLength(1);
    expect(exported.skills).toHaveLength(1);
    expect(exported.routines).toHaveLength(1);

    const serialized = JSON.stringify(exported);
    const forbiddenSubstrings = [
      'sk-proj-ownerSecretKey9876543210',
      'sk-ant-api03-abcdef123456',
      'sk-live-secret1234567890',
      'sk-should-drop-key',
      'custom_token_without_prefix_998877',
      'my_bearer_secret_token_42',
      '123456789:AAH_super_secret_telegram_token_xyz',
      '987654321:AAH_another_tg_token_value',
      '-1001987654321',
      '7788990011',
      'whsec_telegram_webhook_secret_abc',
      'whsec_drop_me',
      'rtk_live_routine_secret_12345',
      'ghp_1234567890abcdef1234567890',
      'drop-nested-secret',
      '/Users/alice',
      '/home/bob',
      '/var/log/private',
      '/tmp/safe_report_name',
      'C:\\Users\\admin',
      '~/private',
    ];
    for (const secret of forbiddenSubstrings) {
      expect(serialized).not.toContain(secret);
    }
    expect(exported.asset_rules).toEqual({
      disk_warn_percent: 80,
      nested: { note: 'Check [REDACTED_PATH] and [REDACTED_API_KEY]' },
    });

    // Direct helper exportSanitizedPack matches HTTP response contract
    const viaHelper = exportSanitizedPack(owner, control);
    expect(viaHelper.pack_id).toBe(exported.pack_id);
  });

  test('enforces strict cross-owner isolation for list, import, and export', async () => {
    const control = new ControlPlane();
    const handler = createHttpHandler(control);

    const customPack: LaresPack = {
      schema: LARES_PACK_SCHEMA,
      pack_id: 'pack_owner_a_private',
      name: 'Owner A Private Pack',
      version: '1.0.0',
      author: 'owner_a',
      description: 'Private custom team pack for owner_a',
      tags: ['private'],
      roles: [
        {
          role_id: 'role_private_a',
          display_name: 'Private Analyst',
          title: 'Private Analyst',
          summary: 'Owner A private analyst',
          job_description: 'Analyze owner A tasks only',
          source: 'community',
        },
      ],
      skills: [
        {
          name: 'owner-a-skill',
          description: 'Private workflow',
          markdown: '# Owner A Skill\n\nPrivate steps.',
        },
      ],
      routines: [
        {
          title: 'Owner A Daily Check',
          cron: '15 9 * * *',
          prompt: 'Check owner A backlog.',
          role_id: 'role_private_a',
        },
      ],
    };

    const importA = await send(handler, 'POST', '/v1/packs/import', {
      owner: 'owner_a',
      body: customPack,
    });
    expect(importA.status).toBe(201);

    const officialResA = await send(handler, 'POST', '/v1/packs/import', {
      owner: 'owner_a',
      body: OFFICIAL_LARES_PACKS[0],
    });
    expect(officialResA.status).toBe(201);

    // Owner A sees 7 official + 1 custom imported pack
    const listA = PackListResponseSchema.parse(
      await (await send(handler, 'GET', '/v1/packs', { owner: 'owner_a' })).json(),
    );
    expect(listA.total).toBe(8);
    expect(listA.items.some((p) => p.pack_id === 'pack_owner_a_private')).toBe(true);
    expect(listA.items.find((p) => p.pack_id === 'pack_indie_saas_opc')?.installed).toBe(true);

    // Owner B sees only the 7 official packs, none installed
    const listB = PackListResponseSchema.parse(
      await (await send(handler, 'GET', '/v1/packs', { owner: 'owner_b' })).json(),
    );
    expect(listB.total).toBe(7);
    expect(listB.items.some((p) => p.pack_id === 'pack_owner_a_private')).toBe(false);
    expect(listB.items.every((p) => p.installed === false)).toBe(true);

    // Owner B export is completely clean (zero roles/skills/routines leaked from Owner A)
    const exportB = LaresPackSchema.parse(
      await (await send(handler, 'GET', '/v1/packs/export', { owner: 'owner_b' })).json(),
    );
    expect(exportB.roles).toHaveLength(0);
    expect(exportB.skills).toHaveLength(0);
    expect(exportB.routines).toHaveLength(0);
  });
});
