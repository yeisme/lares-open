import { sanitizeExportText, sanitizePackValue } from '../../../packages/contracts/src/pack-redaction.js';
export { sanitizeExportText } from '../../../packages/contracts/src/pack-redaction.js';
import { randomUUID } from 'node:crypto';
import type { BotProfile, ControlPlane } from '../core.js';
import { MAX_BOTS } from '../core.js';
import { ControlPlaneApiError } from '../errors.js';
import { hiringFor, type HiredEmployeeRecord } from '../hiring/service.js';
import { getRoleTemplate } from '../hiring/roles.js';
import { memoryFor } from '../memory/memory-service.js';
import { budgetsEnabled, budgetsFor } from '../routines/budgets.js';
import { routinesFor } from '../routines/service.js';
import { telegramBridgeFor } from '../channels/telegram.js';
import { BYOK_PRESET_IDS, byokStore } from '../steward/byok-store.js';
import type { RoleTemplate } from '../../../packages/contracts/src/hiring.js';
import {
  LARES_PACK_IMPORT_RESULT_SCHEMA,
  LARES_PACK_SCHEMA,
  LaresPackSchema,
  PackImportResultSchema,
  PackListResponseSchema,
  isValidPackCronExpression,
  type LaresPack,
  type PackAssetRules,
  type PackImportResult,
  type PackListResponse,
  type PackRoutine,
  type PackSkill,
} from '../../../packages/contracts/src/packs.js';

function requireBuiltinRole(roleId: string): RoleTemplate {
  const tpl = getRoleTemplate(roleId);
  if (!tpl) {
    throw new Error(`Missing built-in role template: ${roleId}`);
  }
  return structuredClone(tpl);
}

const RAW_OFFICIAL_LARES_PACKS: readonly LaresPack[] = [
  {
    schema: LARES_PACK_SCHEMA,
    pack_id: 'pack_indie_saas_opc',
    name: 'Indie SaaS 全栈一人公司包',
    version: '1.0.0',
    author: 'Lares Official',
    description:
      '面向独立开发者的全栈一人公司配置包：涵盖总管参谋、全栈工程师、QA 回归验收员与个人资产管家，内置发版前门禁检查与线上故障分诊技能及每周发版巡检任务。',
    tags: ['indie-saas', 'opc', 'fullstack', 'release'],
    roles: [
      requireBuiltinRole('role_chief_of_staff'),
      requireBuiltinRole('role_fullstack_engineer'),
      requireBuiltinRole('role_qa_verifier'),
      requireBuiltinRole('role_personal_asset_steward'),
    ],
    skills: [
      {
        name: 'release-preflight-gate',
        description: '发版前全仓类型检查、单测与构建门禁清单',
        markdown: [
          '---',
          'name: release-preflight-gate',
          'description: 发版前全仓类型检查、单测与构建门禁清单',
          '---',
          '',
          '1. 执行全仓类型检查与 lint 门禁，确认零阻塞错误。',
          '2. 运行关键端到端与回归测试套件，留存脱敏证据。',
          '3. 核对版本变更说明与回滚预案，经 Owner 审批后发版。',
        ].join('\n'),
      },
      {
        name: 'saas-incident-triage',
        description: '线上故障只读初诊、状态对账与影响面分级指南',
        markdown: [
          '---',
          'name: saas-incident-triage',
          'description: 线上故障只读初诊、状态对账与影响面分级指南',
          '---',
          '',
          '1. 优先以只读方式收集最近变更、错误日志与队列状态。',
          '2. 遇到状态未知的任务坚持对账优先，严禁盲目重试有副作用请求。',
          '3. 输出影响面分级（P0-P3）、根因假设与最小恢复建议。',
        ].join('\n'),
      },
    ],
    routines: [
      {
        title: '每周发版巡检',
        cron: '0 9 * * 1',
        prompt:
          '汇总本周待发布 PR、回归测试门禁状态、异常 Run 对账情况与下周交付优先级，生成待 Owner 审阅的周度发版巡检简报。',
        role_id: 'role_qa_verifier',
        timezone: 'UTC',
      },
    ],
    asset_rules: {
      stale_workspace_days: 30,
      subscription_warn_days: 7,
      budget_warn_ratio: 0.8,
    },
    source: 'official',
  },
  {
    schema: LARES_PACK_SCHEMA,
    pack_id: 'pack_ai_research_studio',
    name: 'AI 竞品调研与内容工作室包',
    version: '1.0.0',
    author: 'Lares Official',
    description:
      '面向 AI 研究与内容创作一人工作室的配置包：配置行业技术研究员、内容编辑与每日简报策展人，内置证据矩阵调研与发布文案规范技能及每周一竞品情报例行任务。',
    tags: ['ai-research', 'content', 'digest', 'opc'],
    roles: [
      requireBuiltinRole('role_research_analyst'),
      requireBuiltinRole('role_content_editor'),
      requireBuiltinRole('role_daily_brief_curator'),
    ],
    skills: [
      {
        name: 'competitor-evidence-matrix',
        description: '竞品调研一手证据核验与对比矩阵模板',
        markdown: [
          '---',
          'name: competitor-evidence-matrix',
          'description: 竞品调研一手证据核验与对比矩阵模板',
          '---',
          '',
          '1. 明确调研目标与对比维度（定价、协议能力、延迟、安全边界）。',
          '2. 每项结论必须标注一手来源与置信度，未核实信息明确标记未知。',
          '3. 提炼 3 条可执行差异化洞察，交由编辑整理分发。',
        ].join('\n'),
      },
      {
        name: 'editorial-release-notes',
        description: '技术文章与产品更新日志核实与润色清单',
        markdown: [
          '---',
          'name: editorial-release-notes',
          'description: 技术文章与产品更新日志核实与润色清单',
          '---',
          '',
          '1. 先核对技术术语、版本号与真实指标，杜绝夸大或虚构数据。',
          '2. 采用「核心结论 -> 场景价值 -> 操作指引」结构提升可读性。',
          '3. 外部发布前一律提交 Owner 终审。',
        ].join('\n'),
      },
    ],
    routines: [
      {
        title: '每周一竞品情报汇总',
        cron: '0 8 * * 1',
        prompt:
          '检索并交叉核验本周重点 AI 竞品动态、发布日志与定价变化，输出带引用置信度的《周一竞品情报简报》并附上选题建议。',
        role_id: 'role_research_analyst',
        timezone: 'UTC',
      },
    ],
    asset_rules: {
      brief_retention_days: 90,
      citation_required: true,
    },
    source: 'official',
  },
  {
    schema: LARES_PACK_SCHEMA,
    pack_id: 'pack_homelab_steward',
    name: '多机家庭实验室与订阅财务管家包',
    version: '1.0.0',
    author: 'Lares Official',
    description:
      '面向多机 Homelab 运维与个人财务自律的配置包：配备运维值守巡检员与个人数字资产管家，内置磁盘健康审计与订阅续费账本技能及每日磁盘与订阅巡检任务。',
    tags: ['homelab', 'ops', 'steward', 'finance'],
    roles: [
      requireBuiltinRole('role_ops_oncall'),
      requireBuiltinRole('role_personal_asset_steward'),
    ],
    skills: [
      {
        name: 'node-disk-health-audit',
        description: '多机节点磁盘水位、端口转发与心跳健康只读审计',
        markdown: [
          '---',
          'name: node-disk-health-audit',
          'description: 多机节点磁盘水位、端口转发与心跳健康只读审计',
          '---',
          '',
          '1. 只读检查各在线节点的磁盘占用、内存余量与最近心跳延迟。',
          '2. 超过 85% 水位或出现连续断连时生成清理/扩容建议，不擅自删除宿主机文件。',
          '3. 输出脱敏后的节点健康摘要供 Owner 确认。',
        ].join('\n'),
      },
      {
        name: 'subscription-renewal-ledger',
        description: '云服务与 SaaS 订阅续费窗口与预算水位核对',
        markdown: [
          '---',
          'name: subscription-renewal-ledger',
          'description: 云服务与 SaaS 订阅续费窗口与预算水位核对',
          '---',
          '',
          '1. 汇总未来 14 天内即将续费的域名、VPS、API 额度与 SaaS 订阅。',
          '2. 标注闲置率高或超过预算警戒线的项目并给出降级/取消建议。',
          '3. 账本输出严格剥离任何 API Key、Token 与明文路径。',
        ].join('\n'),
      },
    ],
    routines: [
      {
        title: '每日磁盘与订阅巡检',
        cron: '0 7 * * *',
        prompt:
          '只读巡检多机节点磁盘与服务心跳状态，同时核对未来 14 天即将到期的订阅与 API 预算水位，生成每日管家晨报。',
        role_id: 'role_ops_oncall',
        timezone: 'UTC',
      },
    ],
    asset_rules: {
      disk_warn_percent: 85,
      subscription_warn_days: 14,
      monthly_budget_warn_ratio: 0.8,
    },
    source: 'official',
  },
  ...([
    ['pack_side_hustle_scout', 'AI 副业与开源掘金调研团', '比较开源许可、维护活跃度和付费需求，输出附一手来源的试点计划。', 'side-hustle'],
    ['pack_price_deal_sentinel', '选品与价格异动哨兵包', '核验授权商品源并监测价格阈值，记录币种、时间和异常报价。', 'price-watch'],
    ['pack_remote_job_radar', '全球远程高薪机会雷达', '订阅公开招聘源，核对地域限制、薪资区间与职位有效期。', 'remote-jobs'],
    ['pack_quant_data_brief', '公开数据集与量化情报简报官', '复核公开数据集的覆盖率、许可、更新频率与缺失值后生成简报。', 'public-data'],
  ] as const).map(([pack_id, name, description, tag]): LaresPack => ({
    schema: LARES_PACK_SCHEMA, pack_id, name, description, version: '1.0.0',
    author: 'Lares Official', source: 'official', tags: [tag],
    roles: [requireBuiltinRole('role_research_analyst'), requireBuiltinRole('role_daily_brief_curator')],
    skills: [{ name: tag + '-review', description, markdown: '# ' + name + '\n\n' + description + '\n\n附来源、采集时间和待验证项。' }],
    routines: [{ title: name + '周报', cron: '0 9 * * 1', timezone: 'UTC', role_id: 'role_research_analyst', prompt: description }],
    asset_rules: { citation_required: true },
  })),
];

/**
 * Official Lares One-Person Company packs, eagerly validated against `LaresPackSchema`.
 */
export const OFFICIAL_LARES_PACKS: readonly LaresPack[] = Object.freeze(
  RAW_OFFICIAL_LARES_PACKS.map((pack) => Object.freeze(LaresPackSchema.parse(pack))),
);

const OFFICIAL_PACK_IDS = new Set(OFFICIAL_LARES_PACKS.map((p) => p.pack_id));

function slugifySkillName(title: string): string {
  const ascii = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  return ascii || 'custom-skill';
}

function normalizeCronExpr(expr: string): string {
  return expr.trim().split(/\s+/).join(' ');
}

function avatarHueFor(botRef: string): number {
  let hash = 0;
  for (const ch of botRef) hash = (hash * 31 + ch.charCodeAt(0)) >>> 0;
  return hash % 360;
}

function sanitizeAssetRules(
  rules: PackAssetRules | undefined,
  knownSecrets: ReadonlySet<string>,
): PackAssetRules | undefined {
  if (!rules) return undefined;
  const cleaned = sanitizePackValue(rules, knownSecrets);
  if (Array.isArray(cleaned)) {
    const objs = cleaned.filter(
      (item): item is Record<string, unknown> => Boolean(item) && typeof item === 'object' && !Array.isArray(item),
    );
    return objs.length > 0 ? objs : undefined;
  }
  if (cleaned && typeof cleaned === 'object') {
    return Object.keys(cleaned as Record<string, unknown>).length > 0
      ? (cleaned as Record<string, unknown>)
      : undefined;
  }
  return undefined;
}

export class PackService {
  private readonly installedPackIdsByOwner = new Map<string, Set<string>>();
  private readonly importedCustomPacksByOwner = new Map<string, Map<string, LaresPack>>();
  private readonly roleTemplatesByOwner = new Map<string, Map<string, RoleTemplate>>();
  private readonly roleBotByOwner = new Map<string, Map<string, string>>();
  private readonly assetRulesByOwner = new Map<string, Record<string, unknown>>();

  constructor(private readonly control: ControlPlane) {}

  private installedSet(owner: string): Set<string> {
    let set = this.installedPackIdsByOwner.get(owner);
    if (!set) {
      set = new Set();
      this.installedPackIdsByOwner.set(owner, set);
    }
    return set;
  }

  private customPackMap(owner: string): Map<string, LaresPack> {
    let map = this.importedCustomPacksByOwner.get(owner);
    if (!map) {
      map = new Map();
      this.importedCustomPacksByOwner.set(owner, map);
    }
    return map;
  }

  private roleTemplateMap(owner: string): Map<string, RoleTemplate> {
    let map = this.roleTemplatesByOwner.get(owner);
    if (!map) {
      map = new Map();
      this.roleTemplatesByOwner.set(owner, map);
    }
    return map;
  }

  private roleBotMap(owner: string): Map<string, string> {
    let map = this.roleBotByOwner.get(owner);
    if (!map) {
      map = new Map();
      this.roleBotByOwner.set(owner, map);
    }
    return map;
  }

  private findActiveBotForRole(owner: string, roleId: string): string | undefined {
    const mapped = this.roleBotMap(owner).get(roleId);
    if (mapped) {
      const bot = this.control.store.bots.get(mapped);
      if (bot && bot.owner_ref === owner && !bot.archived_at) return mapped;
    }

    const hiringCtx = hiringFor(this.control);
    for (const emp of hiringCtx.store.employees.values()) {
      if (emp.owner_ref !== owner || emp.role_id !== roleId || emp.employee_status === 'archived') continue;
      const bot = this.control.store.bots.get(emp.bot_ref);
      if (bot && bot.owner_ref === owner && !bot.archived_at) {
        this.roleBotMap(owner).set(roleId, emp.bot_ref);
        return emp.bot_ref;
      }
    }
    return undefined;
  }

  private materializeRoleBot(owner: string, role: RoleTemplate): string {
    const ownedBots = [...this.control.store.bots.values()].filter((b) => b.owner_ref === owner);
    if (ownedBots.length >= MAX_BOTS) {
      throw new ControlPlaneApiError(409, 'bot_limit_reached', `At most ${MAX_BOTS} bots are allowed.`);
    }

    const botRef = `bot_${randomUUID().replaceAll('-', '').slice(0, 12)}`;
    const nowIso = new Date().toISOString();

    const bot: BotProfile = {
      bot_ref: botRef,
      owner_ref: owner,
      display_name: role.display_name,
      role_summary: role.summary,
      authority: 'product_run_facade',
      canonical_chat_ref: `chat_${botRef}`,
      live_owner_state: 'idle',
      delivery_state: 'completed',
      status_note: `通过扩展包配置的数字员工 (${role.role_id})。`,
      updated_at: nowIso,
      job: 'custom',
      avatar_hue: avatarHueFor(botRef),
      revision: 1,
      editable: true,
    };
    this.control.store.bots.set(botRef, bot);
    this.control.store.emit(
      'bot.created',
      botRef,
      { bot_ref: botRef, owner_ref: owner },
      { display_name: bot.display_name, job: bot.job, role_id: role.role_id },
      1,
    );
    this.control.store.onMutation();

    const hiringCtx = hiringFor(this.control);
    const employee: HiredEmployeeRecord = {
      bot_ref: botRef,
      owner_ref: owner,
      candidate_ref: `cand_pack_${randomUUID().replaceAll('-', '').slice(0, 10)}`,
      role_id: role.role_id,
      display_name: role.display_name,
      role_summary: role.summary,
      employee_status: 'active',
      ...(role.default_budget ? { budget: { ...role.default_budget } } : {}),
      created_at: nowIso,
      updated_at: nowIso,
    };
    hiringCtx.store.employees.set(botRef, employee);
    if (role.default_budget) {
      hiringCtx.store.budgets.set(botRef, { ...role.default_budget });
      if (
        budgetsEnabled() &&
        (role.default_budget.runs_per_hour !== undefined ||
          role.default_budget.runs_per_day !== undefined ||
          role.default_budget.tokens_per_day !== undefined)
      ) {
        budgetsFor(this.control).put(owner, 'bot', botRef, {
          ...(role.default_budget.runs_per_hour !== undefined
            ? { runs_per_hour: role.default_budget.runs_per_hour }
            : {}),
          ...(role.default_budget.runs_per_day !== undefined
            ? { runs_per_day: role.default_budget.runs_per_day }
            : {}),
          ...(role.default_budget.tokens_per_day !== undefined
            ? { tokens_per_day: role.default_budget.tokens_per_day }
            : {}),
          ...(role.default_budget.warn_ratio !== undefined ? { warn_ratio: role.default_budget.warn_ratio } : {}),
        });
      }
    }
    hiringCtx.store.persistence?.persistEmployee(employee);
    this.roleBotMap(owner).set(role.role_id, botRef);
    return botRef;
  }

  private resolveRoutineTargetBot(owner: string, roleId: string): string {
    const byRole = this.findActiveBotForRole(owner, roleId);
    if (byRole) return byRole;

    const anyActive = [...this.control.store.bots.values()].find(
      (b) => b.owner_ref === owner && !b.archived_at,
    );
    if (anyActive) return anyActive.bot_ref;

    const template =
      this.roleTemplateMap(owner).get(roleId) ??
      getRoleTemplate(roleId) ?? {
        role_id: roleId,
        display_name: roleId,
        title: roleId,
        summary: `Pack role ${roleId}`,
        job_description: `Automated agent role ${roleId}`,
        source: 'community' as const,
      };
    this.roleTemplateMap(owner).set(roleId, structuredClone(template));
    return this.materializeRoleBot(owner, template);
  }

  /**
   * Lists the 3 official packs plus any custom packs imported by `owner`.
   */
  listPacks(owner: string): PackListResponse {
    const installed = this.installedSet(owner);
    const official = OFFICIAL_LARES_PACKS.map((pack) => ({
      ...structuredClone(pack),
      source: 'official' as const,
      installed: installed.has(pack.pack_id),
    }));
    const custom = [...this.customPackMap(owner).values()].map((pack) => ({
      ...structuredClone(pack),
      source: (pack.source && pack.source !== 'official' ? pack.source : 'imported') as LaresPack['source'],
      installed: true,
    }));
    const items = [...official, ...custom];
    return PackListResponseSchema.parse({ items, total: items.length });
  }

  /**
   * Validates a `lares.pack.v1` payload and idempotently installs roles, skills, and routines for `owner`.
   * Repeated imports skip existing refs without creating duplicates.
   */
  importPack(owner: string, rawPack: unknown): PackImportResult {
    this.control.assertWritable();
    const parsed = LaresPackSchema.safeParse(rawPack);
    if (!parsed.success) {
      const first = parsed.error.issues[0];
      const path = first?.path.map(String).join('.');
      const detail = first ? `${path ? `${path}: ` : ''}${first.message}` : 'Invalid LaresPack payload.';
      throw new ControlPlaneApiError(400, 'invalid_argument', detail);
    }

    const pack = parsed.data;
    const roleTemplates = this.roleTemplateMap(owner);

    let rolesImported = 0;
    let rolesSkipped = 0;
    for (const role of pack.roles) {
      roleTemplates.set(role.role_id, structuredClone(role));
      const existingBot = this.findActiveBotForRole(owner, role.role_id);
      if (existingBot) {
        rolesSkipped += 1;
        continue;
      }
      this.materializeRoleBot(owner, role);
      rolesImported += 1;
    }

    const memSvc = memoryFor(this.control);
    const existingSkills = memSvc.listSkills(owner);
    const seenSkillKeys = new Set<string>();
    for (const s of existingSkills) {
      seenSkillKeys.add(s.name.trim().toLowerCase());
      seenSkillKeys.add(s.title.trim().toLowerCase());
    }

    let skillsImported = 0;
    let skillsSkipped = 0;
    for (const skill of pack.skills) {
      const nameKey = skill.name.trim().toLowerCase();
      const slugKey = slugifySkillName(skill.name);
      if (seenSkillKeys.has(nameKey) || seenSkillKeys.has(slugKey)) {
        skillsSkipped += 1;
        continue;
      }
      memSvc.createOrImportSkill(owner, {
        title: skill.name,
        trigger_hint: skill.description,
        skill_markdown: skill.markdown,
        source: 'imported',
      });
      seenSkillKeys.add(nameKey);
      seenSkillKeys.add(slugKey);
      skillsImported += 1;
    }

    const routineSvc = routinesFor(this.control);
    const existingRoutines = routineSvc
      .list(owner)
      .items.filter((r) => r.source === 'routine');
    const seenRoutineKeys = new Set<string>();
    for (const r of existingRoutines) {
      for (const trigger of r.triggers) {
        if (trigger.kind === 'cron') {
          seenRoutineKeys.add(`${r.display_name.trim().toLowerCase()}::${normalizeCronExpr(trigger.expr)}`);
        }
      }
    }

    let routinesImported = 0;
    let routinesSkipped = 0;
    for (const routine of pack.routines) {
      const normalizedCron = normalizeCronExpr(routine.cron);
      const routineKey = `${routine.title.trim().toLowerCase()}::${normalizedCron}`;
      if (seenRoutineKeys.has(routineKey)) {
        routinesSkipped += 1;
        continue;
      }
      const targetBotRef = this.resolveRoutineTargetBot(owner, routine.role_id);
      routineSvc.create(owner, {
        display_name: routine.title,
        prompt: routine.prompt,
        target: { kind: 'bot', ref: targetBotRef },
        triggers: [
          {
            kind: 'cron',
            expr: normalizedCron,
            timezone: routine.timezone ?? 'UTC',
          },
        ],
        state: 'active',
      });
      seenRoutineKeys.add(routineKey);
      routinesImported += 1;
    }

    if (pack.asset_rules) {
      const existingRules = this.assetRulesByOwner.get(owner) ?? {};
      const incoming = Array.isArray(pack.asset_rules)
        ? Object.assign({}, ...pack.asset_rules)
        : pack.asset_rules;
      this.assetRulesByOwner.set(owner, { ...existingRules, ...incoming });
    }

    this.installedSet(owner).add(pack.pack_id);
    if (!OFFICIAL_PACK_IDS.has(pack.pack_id)) {
      this.customPackMap(owner).set(pack.pack_id, {
        ...structuredClone(pack),
        source: pack.source === 'official' ? 'imported' : (pack.source ?? 'imported'),
        installed: true,
      });
    }

    return PackImportResultSchema.parse({
      schema: LARES_PACK_IMPORT_RESULT_SCHEMA,
      pack_id: pack.pack_id,
      name: pack.name,
      version: pack.version,
      roles_imported: rolesImported,
      roles_skipped: rolesSkipped,
      skills_imported: skillsImported,
      skills_skipped: skillsSkipped,
      routines_imported: routinesImported,
      routines_skipped: routinesSkipped,
      idempotent: true,
      imported_at: new Date().toISOString(),
    });
  }

  /**
   * Exports `owner`'s active team roles, enabled skills, and cron routines as a portable `lares.pack.v1` JSON,
   * strictly stripping API keys, bot tokens, Telegram chat IDs, webhook secrets, and raw host file paths.
   */
  exportSanitizedPack(owner: string): LaresPack {
    const knownSecrets = new Set<string>();
    for (const providerId of BYOK_PRESET_IDS) {
      const raw = byokStore.getRaw(owner, providerId);
      if (raw?.api_key?.trim()) knownSecrets.add(raw.api_key.trim());
    }
    const tgSettings = telegramBridgeFor(this.control).getSettings(owner);
    for (const chatId of tgSettings.allowed_chat_ids) {
      if (chatId.trim()) knownSecrets.add(chatId.trim());
    }

    const clean = (text: string, fallback = '[REDACTED]'): string => {
      const sanitized = sanitizeExportText(text, knownSecrets).trim();
      return sanitized || fallback;
    };

    const hiringCtx = hiringFor(this.control);
    const customTemplates = this.roleTemplateMap(owner);
    const rolesById = new Map<string, RoleTemplate>();
    const botRefToRoleId = new Map<string, string>();

    const sanitizeRole = (tpl: RoleTemplate): RoleTemplate => ({
      ...structuredClone(tpl),
      display_name: clean(tpl.display_name, tpl.role_id),
      title: clean(tpl.title, tpl.role_id),
      summary: clean(tpl.summary, tpl.display_name),
      job_description: clean(tpl.job_description, tpl.summary),
      ...(tpl.sample_trial_prompt ? { sample_trial_prompt: clean(tpl.sample_trial_prompt) } : {}),
    });

    for (const emp of hiringCtx.store.employees.values()) {
      if (emp.owner_ref !== owner || emp.employee_status === 'archived') continue;
      botRefToRoleId.set(emp.bot_ref, emp.role_id);
      if (rolesById.has(emp.role_id)) continue;

      const tpl = customTemplates.get(emp.role_id) ?? getRoleTemplate(emp.role_id);
      if (tpl) {
        rolesById.set(emp.role_id, sanitizeRole(tpl));
      } else {
        rolesById.set(emp.role_id, {
          role_id: emp.role_id,
          display_name: clean(emp.display_name, emp.role_id),
          title: clean(emp.display_name, emp.role_id),
          summary: clean(emp.role_summary ?? emp.display_name, emp.display_name),
          job_description: clean(emp.role_summary ?? emp.display_name, emp.display_name),
          source: 'community',
          ...(emp.budget ? { default_budget: { ...emp.budget } } : {}),
        });
      }
    }

    for (const bot of this.control.store.bots.values()) {
      if (bot.owner_ref !== owner || bot.archived_at) continue;
      if (botRefToRoleId.has(bot.bot_ref)) continue;
      const roleId = `role_${bot.job || 'custom'}`;
      botRefToRoleId.set(bot.bot_ref, roleId);
      if (!rolesById.has(roleId)) {
        const tpl = customTemplates.get(roleId) ?? getRoleTemplate(roleId);
        if (tpl) {
          rolesById.set(roleId, sanitizeRole(tpl));
        } else {
          rolesById.set(roleId, {
            role_id: roleId,
            display_name: clean(bot.display_name, roleId),
            title: clean(bot.display_name, roleId),
            summary: clean(bot.role_summary || bot.display_name, bot.display_name),
            job_description: clean(bot.role_summary || bot.display_name, bot.display_name),
            source: 'community',
          });
        }
      }
    }

    const skills: PackSkill[] = memoryFor(this.control)
      .listSkills(owner)
      .filter((s) => s.state === 'enabled')
      .map((s) => ({
        name: clean(s.name || s.title, 'custom-skill'),
        description: clean(s.description || s.trigger_hint || s.title, s.name || 'Skill'),
        markdown: clean(s.skill_markdown, `# ${s.name || 'Skill'}`),
      }));

    const routines: PackRoutine[] = [];
    for (const r of routinesFor(this.control).list(owner).items) {
      if (r.source !== 'routine') continue;
      const cronTrigger = r.triggers.find((t) => t.kind === 'cron');
      if (!cronTrigger || cronTrigger.kind !== 'cron') continue;
      const cronExpr = normalizeCronExpr(cronTrigger.expr);
      if (!isValidPackCronExpression(cronExpr)) continue;

      let roleId = 'role_chief_of_staff';
      if (r.target.kind === 'bot') {
        roleId = botRefToRoleId.get(r.target.ref) ?? rolesById.keys().next().value ?? 'role_custom';
      } else if (r.target.kind === 'team') {
        const team = this.control.store.agentTeams.get(r.target.ref);
        if (team?.lead_bot_ref) {
          roleId = botRefToRoleId.get(team.lead_bot_ref) ?? roleId;
        }
      }

      routines.push({
        title: clean(r.display_name, 'routine'),
        cron: cronExpr,
        prompt: clean(r.prompt, r.display_name),
        role_id: roleId,
        timezone: cronTrigger.timezone || 'UTC',
      });
    }

    const rawRules = this.assetRulesByOwner.get(owner);
    const assetRules = sanitizeAssetRules(rawRules, knownSecrets);
    const safeOwnerSlug = owner.toLowerCase().replace(/[^a-z0-9_-]+/g, '_').replace(/^_+|_+$/g, '') || 'owner';

    return LaresPackSchema.parse({
      schema: LARES_PACK_SCHEMA,
      pack_id: `pack_export_${safeOwnerSlug}`,
      name: '我的团队配置包',
      version: '1.0.0',
      author: clean(owner, 'Lares Owner'),
      description:
        '从当前工作台导出的脱敏团队扩展包（已自动移除 API Key、Bot Token、Chat ID、Webhook Secret 与宿主机路径）。',
      tags: ['exported', 'sanitized', 'opc'],
      roles: [...rolesById.values()],
      skills,
      routines,
      ...(assetRules ? { asset_rules: assetRules } : {}),
      source: 'exported',
    });
  }
}

const packServices = new WeakMap<ControlPlane, PackService>();

export function packsFor(control: ControlPlane): PackService {
  let svc = packServices.get(control);
  if (!svc) {
    svc = new PackService(control);
    packServices.set(control, svc);
  }
  return svc;
}

export function listPacks(owner: string, control?: ControlPlane): PackListResponse {
  if (control) return packsFor(control).listPacks(owner);
  const items = OFFICIAL_LARES_PACKS.map((p) => ({
    ...structuredClone(p),
    source: 'official' as const,
    installed: false,
  }));
  return PackListResponseSchema.parse({ items, total: items.length });
}

export function importPack(owner: string, rawPack: unknown, control: ControlPlane): PackImportResult {
  return packsFor(control).importPack(owner, rawPack);
}

export function exportSanitizedPack(owner: string, control: ControlPlane): LaresPack {
  return packsFor(control).exportSanitizedPack(owner);
}
