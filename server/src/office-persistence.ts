import { eq, lt, sql } from 'drizzle-orm';
import type { AssistantDb } from './db/client.js';
import {
  assistantBotToolPolicies,
  assistantConnectors,
  assistantMcpServers,
  assistantMemories,
  assistantPlugins,
  assistantPromptApps,
  assistantSkills,
} from './db/schema.js';
import type { PluginItem, PluginState, PluginStorageMetadata, PluginTier } from './plugins/index.js';
import type {
  BotToolPolicy,
  ManagedConnectorItem,
  McpServerItem,
  MemoryItem,
  PromptAppItem,
  SkillItem,
} from './tooling/index.js';
import type { OfficePlatformServices } from './office-bridge.js';

export class OfficePersistenceBridge {
  private pending: Array<{ promise: Promise<unknown>; onError?: () => void }> = [];

  private enqueue(op: Promise<unknown>, onError?: () => void): void {
    const promise = Promise.resolve(op);
    // Attach a no-op rejection handler so failures occurring before settle()
    // is awaited do not trigger unhandledRejection; settle() still rethrows.
    promise.catch(() => undefined);
    this.pending.push({ promise, onError });
  }

  async settle(): Promise<void> {
    const ops = this.pending;
    this.pending = [];
    if (ops.length === 0) return;
    const results = await Promise.allSettled(ops.map((entry) => entry.promise));
    let firstError: unknown;
    let hasError = false;
    for (let i = results.length - 1; i >= 0; i--) {
      const res = results[i]!;
      if (res.status === 'rejected') {
        ops[i]!.onError?.();
        firstError = res.reason;
        hasError = true;
      }
    }
    if (hasError) throw firstError;
  }

  async attach(db: AssistantDb, services: OfficePlatformServices, owner?: string): Promise<void> {
    await db.execute(sql`CREATE TABLE IF NOT EXISTS assistant_skills (skill_ref text PRIMARY KEY, owner_ref text NOT NULL, state text NOT NULL DEFAULT 'enabled', revision integer NOT NULL DEFAULT 1, data_json jsonb NOT NULL DEFAULT '{}'::jsonb, updated_at timestamptz NOT NULL DEFAULT now())`);
    await db.execute(sql`CREATE TABLE IF NOT EXISTS assistant_mcp_servers (server_ref text PRIMARY KEY, owner_ref text NOT NULL, state text NOT NULL DEFAULT 'disconnected', revision integer NOT NULL DEFAULT 1, data_json jsonb NOT NULL DEFAULT '{}'::jsonb, updated_at timestamptz NOT NULL DEFAULT now())`);
    await db.execute(sql`CREATE TABLE IF NOT EXISTS assistant_bot_tool_policies (bot_ref text NOT NULL, owner_ref text NOT NULL, revision integer NOT NULL DEFAULT 1, data_json jsonb NOT NULL DEFAULT '{}'::jsonb, updated_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY (owner_ref, bot_ref))`);
    // Older S0 databases used bot_ref alone as the primary key. Replace it so
    // persisted policies have the same owner isolation as the in-memory store.
    await db.execute(sql`ALTER TABLE assistant_bot_tool_policies DROP CONSTRAINT IF EXISTS assistant_bot_tool_policies_pkey`);
    await db.execute(sql`ALTER TABLE assistant_bot_tool_policies ADD CONSTRAINT assistant_bot_tool_policies_pkey PRIMARY KEY (owner_ref, bot_ref)`);

    const parseJson = <T>(raw: unknown): T => (typeof raw === 'string' ? JSON.parse(raw) : raw) as T;

    const skillRows = await db.select().from(assistantSkills);
    const skills = skillRows.map((r) => parseJson<SkillItem>(r.dataJson));

    const mcpRows = owner
      ? await db.select().from(assistantMcpServers).where(eq(assistantMcpServers.ownerRef, owner))
      : await db.select().from(assistantMcpServers);
    const mcpServers = mcpRows.map((r) => parseJson<{ server: McpServerItem; endpoint?: string }>(r.dataJson));

    const policyRows = owner
      ? await db.select().from(assistantBotToolPolicies).where(eq(assistantBotToolPolicies.ownerRef, owner))
      : await db.select().from(assistantBotToolPolicies);
    const policies = policyRows.map((r) => ({ ...parseJson<BotToolPolicy>(r.dataJson), owner_ref: r.ownerRef }));

    const connectorRows = owner
      ? await db.select().from(assistantConnectors).where(eq(assistantConnectors.ownerRef, owner))
      : await db.select().from(assistantConnectors);
    const connectors: ManagedConnectorItem[] = connectorRows.map((r) => ({
      schema: 'assistant.connector.v1',
      connector_ref: r.connectorRef,
      framework_ref: r.frameworkRef,
      platform: r.platform,
      display_name: r.displayName,
      config: parseJson<Record<string, string>>(r.configJson),
      state: r.state as ManagedConnectorItem['state'],
      removable: true,
      revision: r.revision,
      created_at: r.createdAt.toISOString(),
      updated_at: r.updatedAt.toISOString(),
    }));

    services.tooling.hydrateFromStorage({ skills, mcpServers, policies, connectors });

    const memoryRows = owner
      ? await db.select().from(assistantMemories).where(eq(assistantMemories.ownerRef, owner))
      : await db.select().from(assistantMemories);
    const memories: MemoryItem[] = memoryRows.map((r) => ({
      schema: 'assistant.memory.v1',
      memory_ref: r.memoryRef,
      content: r.content,
      content_redacted: false,
      redacted_preview: r.redactedPreview,
      importance: r.importance / 1000,
      durability: r.durability as MemoryItem['durability'],
      source: r.source as MemoryItem['source'],
      state: r.state as MemoryItem['state'],
      tags: parseJson<string[]>(r.tagsJson),
      sensitivity: r.sensitivity as MemoryItem['sensitivity'],
      ...(r.threadRef ? { thread_ref: r.threadRef } : {}),
      revision: r.revision,
      created_at: r.createdAt.toISOString(),
      updated_at: r.updatedAt.toISOString(),
    }));
    services.memory.hydrateFromStorage(memories);

    const appRows = owner
      ? await db.select().from(assistantPromptApps).where(eq(assistantPromptApps.ownerRef, owner))
      : await db.select().from(assistantPromptApps);
    const apps: PromptAppItem[] = appRows.map((r) => {
      const cfg = parseJson<Record<string, unknown>>(r.configJson);
      return {
        schema: 'assistant.prompt_app.v1',
        app_ref: r.appRef,
        name: r.name,
        ...(r.category ? { category: r.category } : {}),
        description: r.description,
        template: r.template,
        fields: parseJson<PromptAppItem['fields']>(r.fieldsJson),
        ...(typeof cfg.model_ref === 'string' ? { model_ref: cfg.model_ref } : {}),
        tool_mode: (cfg.tool_mode as PromptAppItem['tool_mode']) ?? 'none',
        allowed_tools: Array.isArray(cfg.allowed_tools) ? (cfg.allowed_tools as string[]) : [],
        reasoning_level: (cfg.reasoning_level as PromptAppItem['reasoning_level']) ?? 'off',
        incognito: cfg.incognito === true,
        ...(typeof cfg.hotkey === 'string' ? { hotkey: cfg.hotkey } : {}),
        pinned: cfg.pinned === true,
        state: r.state as PromptAppItem['state'],
        revision: r.revision,
        updated_at: r.updatedAt.toISOString(),
      };
    });
    services.promptApps.hydrateFromStorage(apps);

    services.tooling.setPersistHook({
      onSkillPut: (targetOwner, item) => {
        const updatedAt = new Date(item.updated_at);
        this.enqueue(
          db
            .insert(assistantSkills)
            .values({
              skillRef: item.skill_ref,
              ownerRef: targetOwner,
              state: item.state,
              revision: item.revision,
              dataJson: item,
              updatedAt,
            })
            .onConflictDoUpdate({
              target: [assistantSkills.skillRef],
              set: { state: item.state, revision: item.revision, dataJson: item, updatedAt },
            }),
        );
      },
      onMcpPut: (targetOwner, server, endpoint) => {
        const updatedAt = new Date();
        const payload = { server, ...(endpoint ? { endpoint } : {}) };
        this.enqueue(
          db
            .insert(assistantMcpServers)
            .values({
              serverRef: server.server_ref,
              ownerRef: targetOwner,
              state: server.state,
              revision: server.revision,
              dataJson: payload,
              updatedAt,
            })
            .onConflictDoUpdate({
              target: [assistantMcpServers.serverRef],
              set: { state: server.state, revision: server.revision, dataJson: payload, updatedAt },
            }),
        );
      },
      onPolicyPut: (targetOwner, policy) => {
        const updatedAt = new Date(policy.updated_at);
        this.enqueue(
          db
            .insert(assistantBotToolPolicies)
            .values({
              botRef: policy.bot_ref,
              ownerRef: targetOwner,
              revision: policy.revision,
              dataJson: policy,
              updatedAt,
            })
            .onConflictDoUpdate({
              target: [assistantBotToolPolicies.ownerRef, assistantBotToolPolicies.botRef],
              set: { revision: policy.revision, dataJson: policy, updatedAt },
            }),
        );
      },
      onConnectorPut: (targetOwner, item) => {
        const createdAt = new Date(item.created_at);
        const updatedAt = new Date(item.updated_at);
        this.enqueue(
          db
            .insert(assistantConnectors)
            .values({
              connectorRef: item.connector_ref,
              ownerRef: targetOwner,
              frameworkRef: item.framework_ref,
              platform: item.platform,
              displayName: item.display_name,
              driver: item.framework_ref,
              state: item.state,
              configJson: item.config,
              revision: item.revision,
              createdAt,
              updatedAt,
            })
            .onConflictDoUpdate({
              target: [assistantConnectors.connectorRef],
              set: {
                state: item.state,
                configJson: item.config,
                revision: item.revision,
                updatedAt,
              },
            }),
        );
      },
      onConnectorDelete: (_targetOwner, ref) => {
        this.enqueue(db.delete(assistantConnectors).where(eq(assistantConnectors.connectorRef, ref)));
      },
    });

    services.memory.setPersistHook((targetOwner, item) => {
      const createdAt = new Date(item.created_at);
      const updatedAt = new Date(item.updated_at);
      this.enqueue(
        db
          .insert(assistantMemories)
          .values({
            memoryRef: item.memory_ref,
            ownerRef: targetOwner,
            content: item.content,
            redactedPreview: item.redacted_preview,
            importance: Math.round(item.importance * 1000),
            durability: item.durability,
            source: item.source,
            state: item.state,
            tagsJson: item.tags,
            sensitivity: item.sensitivity,
            threadRef: item.thread_ref ?? null,
            revision: item.revision,
            createdAt,
            updatedAt,
          })
          .onConflictDoUpdate({
            target: [assistantMemories.memoryRef],
            set: {
              content: item.content,
              redactedPreview: item.redacted_preview,
              importance: Math.round(item.importance * 1000),
              durability: item.durability,
              state: item.state,
              tagsJson: item.tags,
              sensitivity: item.sensitivity,
              revision: item.revision,
              updatedAt,
            },
          }),
      );
    });

    services.promptApps.setPersistHook(
      (targetOwner, item) => {
        const updatedAt = new Date(item.updated_at);
        const configJson = {
          ...(item.model_ref ? { model_ref: item.model_ref } : {}),
          tool_mode: item.tool_mode,
          allowed_tools: item.allowed_tools,
          reasoning_level: item.reasoning_level,
          incognito: item.incognito,
          ...(item.hotkey ? { hotkey: item.hotkey } : {}),
          pinned: item.pinned,
        };
        this.enqueue(
          db
            .insert(assistantPromptApps)
            .values({
              appRef: item.app_ref,
              ownerRef: targetOwner,
              name: item.name,
              category: item.category ?? null,
              description: item.description,
              template: item.template,
              fieldsJson: item.fields,
              configJson,
              state: item.state,
              revision: item.revision,
              updatedAt,
            })
            .onConflictDoUpdate({
              target: [assistantPromptApps.appRef],
              set: {
                name: item.name,
                category: item.category ?? null,
                description: item.description,
                template: item.template,
                fieldsJson: item.fields,
                configJson,
                state: item.state,
                revision: item.revision,
                updatedAt,
              },
            }),
        );
      },
      (_targetOwner, ref) => {
        this.enqueue(db.delete(assistantPromptApps).where(eq(assistantPromptApps.appRef, ref)));
      },
    );

    const pluginRows = owner
      ? await db.select().from(assistantPlugins).where(eq(assistantPlugins.ownerRef, owner))
      : await db.select().from(assistantPlugins);
    const hydratedPlugins: PluginItem[] = pluginRows.map((r) => {
      const manifest = parseJson<Record<string, unknown>>(r.manifestJson);
      const storageRaw = parseJson<Record<string, unknown>>(r.storageJson ?? {});
      const storage: PluginStorageMetadata | undefined =
        storageRaw && typeof storageRaw === 'object' && Object.keys(storageRaw).length > 0
          ? {
              ...(typeof storageRaw.storage_ref === 'string' ? { storage_ref: storageRaw.storage_ref } : {}),
              ...(typeof storageRaw.content_digest_sha256 === 'string' ? { content_digest_sha256: storageRaw.content_digest_sha256 } : {}),
              ...(typeof storageRaw.content_bytes === 'number' ? { content_bytes: storageRaw.content_bytes } : {}),
              ...(storageRaw.content_encoding === 'utf-8' || storageRaw.content_encoding === 'binary' ? { content_encoding: storageRaw.content_encoding } : {}),
              ...(typeof storageRaw.content_verified === 'boolean' ? { content_verified: storageRaw.content_verified } : {}),
              ...(Array.isArray(storageRaw.slot_refs) ? { slot_refs: storageRaw.slot_refs.filter((s): s is string => typeof s === 'string') } : {}),
              ...(typeof storageRaw.updated_at === 'string' ? { updated_at: storageRaw.updated_at } : {}),
            }
          : undefined;
      const digest = r.digestSha256 || storage?.content_digest_sha256;
      return {
        id: r.pluginId,
        owner: r.ownerRef,
        ...(typeof manifest.name === 'string' ? { name: manifest.name } : {}),
        version: r.version,
        tier: r.tier as PluginTier,
        state: r.state as PluginState,
        revision: r.revision,
        ...(digest ? { digest_sha256: digest } : {}),
        ...(typeof manifest.signature_status === 'string' ? { signature_status: manifest.signature_status } : {}),
        ...(Array.isArray(manifest.network_allowlist) ? { network_allowlist: manifest.network_allowlist as string[] } : {}),
        ...(Array.isArray(manifest.permissions) ? { permissions: manifest.permissions as string[] } : {}),
        ...(Array.isArray(manifest.ui_slots) ? { ui_slots: manifest.ui_slots as Array<Record<string, unknown>> } : {}),
        ...(typeof manifest.entry === 'string' ? { entry: manifest.entry } : {}),
        ...(typeof manifest.fault_detail === 'string' ? { fault_detail: manifest.fault_detail } : {}),
        ...(storage ? { storage } : {}),
        installed_at: typeof manifest.installed_at === 'string' ? manifest.installed_at : r.createdAt.toISOString(),
      };
    });
    services.plugins.hydrateFromStorage(hydratedPlugins);

    services.plugins.setPersistHook((targetOwner, item, rollback) => {
      const pluginRef = `plg:${targetOwner}:${item.id}`;
      const createdAt = new Date(item.installed_at || Date.now());
      const updatedAt = new Date();
      const manifestJson = {
        ...(item.name ? { name: item.name } : {}),
        ...(item.signature_status ? { signature_status: item.signature_status } : {}),
        ...(item.network_allowlist ? { network_allowlist: item.network_allowlist } : {}),
        ...(item.permissions ? { permissions: item.permissions } : {}),
        ...(item.ui_slots ? { ui_slots: item.ui_slots } : {}),
        ...(item.entry ? { entry: item.entry } : {}),
        ...(item.fault_detail ? { fault_detail: item.fault_detail } : {}),
        installed_at: item.installed_at,
      };
      const storageJson: Record<string, unknown> = {
        ...(item.storage?.storage_ref ? { storage_ref: item.storage.storage_ref } : {}),
        ...(item.storage?.content_digest_sha256
          ? { content_digest_sha256: item.storage.content_digest_sha256 }
          : item.digest_sha256
            ? { content_digest_sha256: item.digest_sha256 }
            : {}),
        ...(typeof item.storage?.content_bytes === 'number' ? { content_bytes: item.storage.content_bytes } : {}),
        ...(item.storage?.content_encoding ? { content_encoding: item.storage.content_encoding } : {}),
        ...(typeof item.storage?.content_verified === 'boolean' ? { content_verified: item.storage.content_verified } : {}),
        ...(item.storage?.slot_refs ? { slot_refs: item.storage.slot_refs } : {}),
        updated_at: item.storage?.updated_at ?? updatedAt.toISOString(),
      };
      this.enqueue(
        Promise.resolve().then(() =>
          db
            .insert(assistantPlugins)
            .values({
              pluginRef,
              ownerRef: targetOwner,
              pluginId: item.id,
              version: item.version ?? '0.1.0',
              tier: item.tier,
              state: item.state,
              digestSha256: item.digest_sha256 ?? '',
              manifestJson,
              storageJson,
              revision: item.revision,
              createdAt,
              updatedAt,
            })
            .onConflictDoUpdate({
              target: [assistantPlugins.pluginRef],
              set: {
                version: item.version ?? '0.1.0',
                tier: item.tier,
                state: item.state,
                digestSha256: item.digest_sha256 ?? '',
                manifestJson,
                storageJson,
                revision: item.revision,
                updatedAt,
              },
              setWhere: lt(assistantPlugins.revision, item.revision),
            }),
        ),
        rollback,
      );
    });
    services.plugins.setUninstallPersistHook((targetOwner, plugin, rollback) => {
      const pluginRef = `plg:${targetOwner}:${plugin.id}`;
      this.enqueue(db.delete(assistantPlugins).where(eq(assistantPlugins.pluginRef, pluginRef)), rollback);
    });
  }
}

export const DEFAULT_OFFICE_SKILLS = [
  {
    skill_ref: 'sk_office_triage',
    name: 'office-triage',
    display_name: '待办与审批分拣',
    description: '汇总逾期任务、待确认审批与晨报要点，只读不外发。',
    source: 'yeisme',
    version: '1.0.0',
    state: 'enabled',
    used_by: ['bot_hermes_steward'],
  },
  {
    skill_ref: 'sk_pinax_notes',
    name: 'pinax-notes',
    display_name: 'Pinax 笔记检索与摘要',
    description: '从工作区 Markdown 笔记抽取有引用来源的结论。',
    source: 'yeisme',
    version: '1.0.0',
    state: 'enabled',
    used_by: ['bot_pinax_archivist', 'bot_research_lead'],
  },
  {
    skill_ref: 'sk_web_research',
    name: 'web-research',
    display_name: '联网资料核对',
    description: '检索公开网页与文档并附带原始来源链接。',
    source: 'imported',
    version: '0.9.2',
    state: 'enabled',
    used_by: ['bot_research_lead'],
  },
] satisfies Array<Partial<SkillItem> & { skill_ref: string; name: string }>;

export function seedDefaultSkillsIfEmpty(services: OfficePlatformServices): void {
  if (services.tooling.listSkills().skills.length > 0) return;
  services.tooling.seedSkills(DEFAULT_OFFICE_SKILLS);
}
