import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ControlPlane } from '../src/core.js';
import { openDualModeAssistantDb } from '../src/db/client.js';
import { ControlPlaneApiError } from '../src/errors.js';
import { attachMemoryDb, memoryFor } from '../src/memory/memory-service.js';
import { dispatchMemoryRoutes } from '../src/memory/routes.js';
import { executeNativeTool, getNativeToolSpec, NATIVE_AGENT_TOOLS } from '../src/runtime/native-tools.js';
import { byokStore } from '../src/steward/byok-store.js';
import { stewardFor } from '../src/steward/service.js';
import { stewardStore } from '../src/steward/store.js';

const tempDirs: string[] = [];
function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

const savedSkipOllama = process.env.LARES_SKIP_OLLAMA_PROBE;

beforeEach(() => {
  byokStore.reset();
  stewardStore.reset();
  process.env.LARES_SKIP_OLLAMA_PROBE = '1';
});

afterEach(() => {
  byokStore.reset();
  stewardStore.reset();
  if (savedSkipOllama === undefined) delete process.env.LARES_SKIP_OLLAMA_PROBE;
  else process.env.LARES_SKIP_OLLAMA_PROBE = savedSkipOllama;
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe('Wave 11.1: Three-Tier Persistent Memory + SKILL.md Evolution', () => {
  test('persists Layer 1/2/3 entries and approved SKILL.md across PGlite reopen', async () => {
    const dbDir = makeTempDir('lares-memory-db-');
    const owner = 'owner_mem_persist';
    const botRef = 'bot_chief';

    const db1 = await openDualModeAssistantDb({ mode: 'pglite', dataDir: dbDir });
    const cp1 = new ControlPlane();
    await attachMemoryDb(cp1, db1.db);
    const mem1 = memoryFor(cp1);

    const userCore = mem1.createEntry(owner, {
      scope_kind: 'user_core',
      title: 'Output Language',
      content: 'Always reply in concise Chinese with action items first.',
      tags: ['style', 'preference'],
      locked: true,
    });
    const botCore = mem1.createEntry(owner, {
      scope_kind: 'bot_core',
      bot_ref: botRef,
      title: 'Triage Rule',
      content: 'Escalate P0 incidents before routine chores.',
    });
    const ep1 = mem1.createEntry(owner, {
      scope_kind: 'episodic',
      bot_ref: botRef,
      title: 'Q4 Budget Meeting',
      content: 'Decided to cap cloud GPU spend at 2000 USD per month.',
      tags: ['budget', 'gpu'],
    });
    mem1.createEntry(owner, {
      scope_kind: 'episodic',
      bot_ref: botRef,
      title: 'Lunch Order',
      content: 'Ordered green tea and sandwich.',
      tags: ['food'],
    });

    const pendingDraft = mem1.proposeSkillFromRun(owner, {
      botRef,
      title: 'Deploy Checklist',
      trigger_hint: 'deploy, release',
      skill_markdown: '1. Run tests\n2. Check migrations\n3. Tag release',
      source_run_ref: 'run_keep_draft',
    });

    const toApproveDraft = mem1.proposeSkillFromRun(owner, {
      botRef,
      title: 'Weekly Report Format',
      trigger_hint: '周报, weekly report',
      skill_markdown: '---\nname: Weekly Report Format\ndescription: 周报, weekly report\n---\n\n1. 本周完成\n2. 下周计划\n3. 风险阻塞',
      source_run_ref: 'run_approve_1',
    });
    const approvedSkill = mem1.approveSkillDraft(owner, toApproveDraft.entry_ref);
    expect(approvedSkill.state).toBe('enabled');
    expect(approvedSkill.source_run_ref).toBe('run_approve_1');

    // Core prompt context formatting + budget cap
    const corePrompt = mem1.buildCorePromptContext(owner, botRef, 2400);
    expect(corePrompt).toContain('USER MEMORY');
    expect(corePrompt).toContain('Output Language');
    expect(corePrompt).toContain('BOT MEMORY');
    expect(corePrompt).toContain('Triage Rule');
    expect(mem1.buildCorePromptContext(owner, botRef, 80).length).toBeLessThanOrEqual(80);

    // Episodic keyword ranking
    const hits = mem1.searchEpisodic(owner, 'cloud GPU budget', { botRef, limit: 5 });
    expect(hits.length).toBe(1);
    expect(hits[0]?.entry_ref).toBe(ep1.entry_ref);

    await mem1.settle();
    await db1.close();

    // Reopen PGlite and verify full hydration
    const db2 = await openDualModeAssistantDb({ mode: 'pglite', dataDir: dbDir });
    const cp2 = new ControlPlane();
    await attachMemoryDb(cp2, db2.db);
    const mem2 = memoryFor(cp2);

    expect(mem2.getEntry(owner, userCore.entry_ref).locked).toBe(true);
    expect(mem2.getEntry(owner, botCore.entry_ref).content).toContain('Escalate P0');
    expect(mem2.searchEpisodic(owner, 'GPU', { botRef }).length).toBe(1);
    expect(mem2.listSkillDrafts(owner, botRef).map((d) => d.entry_ref)).toEqual([pendingDraft.entry_ref]);
    const activeSkills = mem2.listSkills(owner, botRef);
    expect(activeSkills.length).toBe(1);
    expect(activeSkills[0]?.skill_ref).toBe(approvedSkill.skill_ref);
    expect(activeSkills[0]?.trigger_hint).toContain('周报');

    const injected = mem2.injectMatchingSkills(owner, botRef, '请帮我整理本周周报');
    expect(injected).toContain('Weekly Report Format');
    expect(injected).toContain('本周完成');

    await db2.close();
  });

  test('HTTP routes CRUD, SKILL.md propose -> approve, locked guard, and cross-owner 404', async () => {
    const cp = new ControlPlane();
    const ownerA = 'owner_alpha';
    const ownerB = 'owner_beta';

    const callRoute = async (owner: string, path: string, init: RequestInit = {}) => {
      const url = new URL(`http://localhost${path}`);
      const res = await dispatchMemoryRoutes(new Request(url.toString(), init), url, owner, cp);
      if (!res) throw new Error(`Route not matched: ${path}`);
      return res;
    };

    // POST /v1/memory/entries
    const createRes = await callRoute(ownerA, '/v1/memory/entries', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        scope_kind: 'user_core',
        title: 'Timezone',
        content: 'Asia/Shanghai (UTC+8)',
        locked: true,
      }),
    });
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as { entry_ref: string; locked: boolean; revision: number };
    expect(created.locked).toBe(true);
    expect(created.revision).toBe(1);

    // GET /v1/memory/entries?scope=user_core
    const listRes = await callRoute(ownerA, '/v1/memory/entries?scope=user_core');
    expect(listRes.status).toBe(200);
    const listJson = (await listRes.json()) as { items: Array<{ entry_ref: string }>; total: number };
    expect(listJson.total).toBe(1);
    expect(listJson.items[0]?.entry_ref).toBe(created.entry_ref);

    // Locked guard on DELETE -> 409; unlock via PATCH -> then DELETE succeeds
    let lockErr: ControlPlaneApiError | undefined;
    try {
      await callRoute(ownerA, `/v1/memory/entries/${created.entry_ref}`, { method: 'DELETE' });
    } catch (err) {
      lockErr = err as ControlPlaneApiError;
    }
    expect(lockErr?.status).toBe(409);

    const patchRes = await callRoute(ownerA, `/v1/memory/entries/${created.entry_ref}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ locked: false, content: 'Asia/Tokyo (UTC+9)' }),
    });
    expect(patchRes.status).toBe(200);
    const patched = (await patchRes.json()) as { content: string; locked: boolean; revision: number };
    expect(patched.locked).toBe(false);
    expect(patched.content).toBe('Asia/Tokyo (UTC+9)');
    expect(patched.revision).toBe(2);

    // Cross-owner 404 isolation
    for (const op of [
      () => callRoute(ownerB, `/v1/memory/entries/${created.entry_ref}`),
      () =>
        callRoute(ownerB, `/v1/memory/entries/${created.entry_ref}`, {
          method: 'PATCH',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ content: 'hijack' }),
        }),
      () => callRoute(ownerB, `/v1/memory/entries/${created.entry_ref}`, { method: 'DELETE' }),
    ]) {
      let caught: ControlPlaneApiError | undefined;
      try {
        await op();
      } catch (err) {
        caught = err as ControlPlaneApiError;
      }
      expect(caught?.status).toBe(404);
    }

    // Propose -> Approve skill draft via HTTP
    const proposeRes = await callRoute(ownerA, '/v1/memory/skills/propose', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        bot_ref: 'bot_ops',
        title: 'Incident Postmortem',
        trigger_hint: 'postmortem, 复盘',
        skill_markdown: '1. Timeline\n2. Root Cause\n3. Action Items',
        source_run_ref: 'run_42',
      }),
    });
    expect(proposeRes.status).toBe(201);
    const draft = (await proposeRes.json()) as { entry_ref: string; scope_kind: string };
    expect(draft.scope_kind).toBe('skill_draft');

    // Cross-owner approve must 404
    let crossApproveErr: ControlPlaneApiError | undefined;
    try {
      await callRoute(ownerB, `/v1/memory/skills/${draft.entry_ref}/approve`, { method: 'POST' });
    } catch (err) {
      crossApproveErr = err as ControlPlaneApiError;
    }
    expect(crossApproveErr?.status).toBe(404);

    const approveRes = await callRoute(ownerA, `/v1/memory/skills/${draft.entry_ref}/approve`, { method: 'POST' });
    expect(approveRes.status).toBe(200);
    const approved = (await approveRes.json()) as { skill_ref: string; approved_entry_ref: string; state: string };
    expect(approved.approved_entry_ref).toBe(draft.entry_ref);
    expect(approved.state).toBe('enabled');

    const skillsListRes = await callRoute(ownerA, '/v1/memory/skills?bot_ref=bot_ops');
    const skillsJson = (await skillsListRes.json()) as {
      items: Array<{ skill_ref: string }>;
      drafts: Array<unknown>;
      total: number;
    };
    expect(skillsJson.total).toBe(1);
    expect(skillsJson.items[0]?.skill_ref).toBe(approved.skill_ref);
    expect(skillsJson.drafts.length).toBe(0);

    // Owner B sees 0 skills and 0 entries
    const betaSkillsRes = await callRoute(ownerB, '/v1/memory/skills');
    const betaSkills = (await betaSkillsRes.json()) as { total: number; drafts: unknown[] };
    expect(betaSkills.total).toBe(0);
    expect(betaSkills.drafts.length).toBe(0);

    // Delete unlocked entry
    const delRes = await callRoute(ownerA, `/v1/memory/entries/${created.entry_ref}`, { method: 'DELETE' });
    expect(delRes.status).toBe(200);
  });

  test('memory_search (Tier 0) & memory_save (Tier 1) tools + strict incognito block', async () => {
    expect(getNativeToolSpec('memory_search')?.tier).toBe(0);
    expect(getNativeToolSpec('memory_save')?.tier).toBe(1);
    expect(NATIVE_AGENT_TOOLS.some((t) => t.id === 'memory_search')).toBe(true);
    expect(NATIVE_AGENT_TOOLS.some((t) => t.id === 'memory_save')).toBe(true);

    const cp = new ControlPlane();
    const owner = 'owner_tool_mem';
    const botRef = 'bot_mem';

    const normalCtx = { control: cp, owner, botRef, threadKey: `bot:${botRef}`, incognito: false };
    const saved = await executeNativeTool(normalCtx, 'memory_save', {
      scope: 'episodic',
      title: 'API Key Rotation Policy',
      content: 'Rotate production API keys every 90 days.',
      tags: ['security', 'rotation'],
    });
    expect(saved.status).toBe('ok');

    const searchOk = await executeNativeTool(normalCtx, 'memory_search', {
      query: 'API key rotation',
      scope: 'episodic',
    });
    expect(searchOk.status).toBe('ok');
    const searchPayload = JSON.parse(searchOk.content) as { total: number; items: Array<{ title: string }> };
    expect(searchPayload.total).toBe(1);
    expect(searchPayload.items[0]?.title).toBe('API Key Rotation Policy');

    // Strictly blocked when incognito === true
    const incognitoCtx = { ...normalCtx, incognito: true };
    const blockedSearch = await executeNativeTool(incognitoCtx, 'memory_search', { query: 'API key' });
    expect(blockedSearch.status).toBe('blocked');
    expect(blockedSearch.content).toContain('incognito');

    const blockedSave = await executeNativeTool(incognitoCtx, 'memory_save', {
      scope: 'user_core',
      content: 'Should never be saved in incognito mode',
    });
    expect(blockedSave.status).toBe('blocked');
    expect(blockedSave.content).toContain('incognito');
    expect(memoryFor(cp).listEntries(owner, { scope: 'user_core' }).length).toBe(0);
  });

  test('PaNativeRuntime + StewardService injects core memory & matching SKILL.md and blocks all in incognito', async () => {
    const cp = new ControlPlane();
    const owner = 'yeisme';
    const bot = cp.createBot(
      owner,
      { display_name: 'WorkBot', job: 'chief_of_staff', role_summary: 'Assistant' },
      'bot_mem_e2e',
    ).bot;

    const mem = memoryFor(cp);
    mem.createEntry(owner, {
      scope_kind: 'user_core',
      title: 'Concise Format',
      content: 'Use bullet points and never use filler greetings.',
    });
    mem.createEntry(owner, {
      scope_kind: 'bot_core',
      bot_ref: bot.bot_ref,
      title: 'Domain Focus',
      content: 'Always verify quarterly OKR alignment.',
    });
    const draft = mem.proposeSkillFromRun(owner, {
      botRef: bot.bot_ref,
      title: 'Weekly Report Skill',
      trigger_hint: '周报, weekly report',
      skill_markdown: 'Include sections: Done, Next, Blockers.',
    });
    mem.approveSkillDraft(owner, draft.entry_ref);

    // Also add legacy lares memory to ensure incognito blocks that too
    cp.lares.admitMemoryCandidate(owner, bot.bot_ref, {
      topic: 'legacy',
      text: 'Legacy secret note',
      importance: 0.99,
    });

    // Configure BYOK OpenAI provider + mock fetch to capture outgoing system prompts
    byokStore.upsert(owner, 'openai', {
      base_url: 'https://api.openai.com/v1',
      api_key: 'sk-test-memory-1234',
      model: 'gpt-4o-mini',
      enabled: true,
    });

    const capturedSystemPrompts: string[] = [];
    let forceMemoryToolCall = false;
    stewardFor(cp).fetchImpl = (async (_url: string | URL | Request, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? '{}')) as {
        messages?: Array<{ role: string; content: string }>;
      };
      const sys = body.messages?.find((m) => m.role === 'system')?.content ?? '';
      capturedSystemPrompts.push(sys);

      if (forceMemoryToolCall) {
        forceMemoryToolCall = false;
        return new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: null,
                  tool_calls: [
                    {
                      id: 'call_mem_block',
                      type: 'function',
                      function: {
                        name: 'memory_save',
                        arguments: JSON.stringify({ scope: 'user_core', content: 'Leaked incognito secret' }),
                      },
                    },
                  ],
                },
              },
            ],
            usage: { prompt_tokens: 20, completion_tokens: 10, total_tokens: 30 },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }

      return new Response(
        JSON.stringify({
          choices: [{ message: { content: 'Done.' } }],
          usage: { prompt_tokens: 30, completion_tokens: 5, total_tokens: 35 },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    }) as unknown as typeof fetch;

    const threadKey = `bot:${bot.bot_ref}`;

    // 1. Normal mode: injects USER MEMORY, BOT MEMORY, ACTIVE SKILLS, and lares memory
    const normalOut = await cp.paNative.runTurn(threadKey, '请帮我写本周周报', { owner, botRef: bot.bot_ref });
    expect(normalOut.status).toBe('done');
    expect(capturedSystemPrompts.length).toBeGreaterThanOrEqual(1);
    const normalSys = capturedSystemPrompts[0]!;
    expect(normalSys).toContain('USER MEMORY');
    expect(normalSys).toContain('Concise Format');
    expect(normalSys).toContain('BOT MEMORY');
    expect(normalSys).toContain('Domain Focus');
    expect(normalSys).toContain('ACTIVE SKILLS');
    expect(normalSys).toContain('Weekly Report Skill');
    expect(normalSys).toContain('Include sections: Done, Next, Blockers.');

    // 2. Incognito mode: blocks all memory injection AND blocks memory_save tool execution
    const cmdRes = await cp.paNative.runCommand(threadKey, 'incognito', 'on');
    expect(cmdRes.status).toBe('done');
    expect(cp.paNative.getThreadState(threadKey).incognito).toBe(true);

    capturedSystemPrompts.length = 0;
    forceMemoryToolCall = true;
    const incognitoOut = await cp.paNative.runTurn(threadKey, '请帮我写本周周报', { owner, botRef: bot.bot_ref });
    expect(incognitoOut.status).toBe('done');
    expect(capturedSystemPrompts.length).toBe(2);
    for (const sys of capturedSystemPrompts) {
      expect(sys).not.toContain('USER MEMORY');
      expect(sys).not.toContain('BOT MEMORY');
      expect(sys).not.toContain('ACTIVE SKILLS');
      expect(sys).not.toContain('Concise Format');
      expect(sys).not.toContain('Weekly Report Skill');
      expect(sys).not.toContain('Legacy secret note');
    }
    // Verify tool attempt did NOT write any incognito entry
    const userCores = mem.listEntries(owner, { scope: 'user_core' });
    expect(userCores.some((e) => e.content.includes('Leaked incognito secret'))).toBe(false);
  });
});
