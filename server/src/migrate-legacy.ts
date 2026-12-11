import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, join } from 'node:path';
import type { ControlPlane, BotJob, TranscriptArchive } from './core.js';

export type LegacyMigrationSource = 'hermes' | 'openclaw';

export interface LegacyMigrationOptions {
  from: LegacyMigrationSource;
  sourceDir?: string;
  dryRun?: boolean;
  idempotencyKey?: string;
}

export interface LegacyMigrationReport {
  schema: 'assistant.migration_report.v1';
  from: LegacyMigrationSource;
  source_dir_label: string;
  dry_run: boolean;
  replayed: boolean;
  imported_bots: string[];
  imported_connectors: string[];
  imported_transcripts: string[];
  redacted_secret_fields: number;
  warnings: string[];
}

const SECRET_KEY_RE = /(?:api[_-]?key|token|secret|password|authorization|cookie|private[_-]?key|signing[_-]?key)/i;
const SECRET_VALUE_RE = /(?:^|[^A-Za-z0-9])(?:sk-[A-Za-z0-9_-]{12,}|gh[pousr]_[A-Za-z0-9]{16,}|xox[baprs]-[A-Za-z0-9-]{12,})|\bBearer\s+[A-Za-z0-9._-]{12,}/i;

function scrubSecrets(raw: unknown): { sanitized: unknown; redactedCount: number } {
  let redactedCount = 0;
  const walk = (val: unknown): unknown => {
    if (typeof val === 'string') {
      if (SECRET_VALUE_RE.test(val)) {
        redactedCount += 1;
        return '[REDACTED_SECRET]';
      }
      return val;
    }
    if (Array.isArray(val)) return val.map(walk);
    if (val && typeof val === 'object') {
      const out: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(val as Record<string, unknown>)) {
        if (SECRET_KEY_RE.test(k)) {
          if (v !== undefined && v !== null && v !== '') redactedCount += 1;
          continue;
        }
        out[k] = walk(v);
      }
      return out;
    }
    return val;
  };
  return { sanitized: walk(raw), redactedCount };
}

function safeReadJson(filePath: string): { ok: true; data: Record<string, unknown> } | { ok: false; warning: string } {
  try {
    const parsed = JSON.parse(readFileSync(filePath, 'utf8')) as unknown;
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return { ok: true, data: parsed as Record<string, unknown> };
    }
    return { ok: false, warning: `跳过非对象 JSON 文件：${filePath.split('/').pop()}` };
  } catch {
    return { ok: false, warning: `无法解析 JSON 文件：${filePath.split('/').pop()}` };
  }
}

function mapJob(raw: unknown): BotJob {
  const s = String(raw ?? '').toLowerCase();
  if (s === 'chief_of_staff' || s === 'inbox' || s === 'research' || s === 'archivist' || s === 'expenses' || s === 'scheduler') {
    return s;
  }
  return 'custom';
}

function nativeDriverForPlatform(platform: string): string {
  switch (platform.toLowerCase()) {
    case 'feishu':
    case 'lark':
      return 'pa_native_feishu';
    case 'wecom':
      return 'pa_native_wecom';
    case 'dingtalk':
      return 'pa_native_dingtalk';
    case 'slack':
      return 'pa_native_slack';
    default:
      return 'webhook';
  }
}

/**
 * 幂等导入 Hermes (~/.hermes) 或 OpenClaw (~/.openclaw) 配置与历史归档：
 * 1. 所有导入的 Bot 自动切换为第一方 `rt_pa_native` 运行时；
 * 2. 外部平台渠道转为无密钥占位连接器（提示在控制面凭据入口绑定引用）；
 * 3. 明文密钥 / Token 100% 剥离，绝不落入 Store、数据库或返回载荷。
 */
export function migrateLegacyConfig(
  control: ControlPlane,
  owner: string,
  options: LegacyMigrationOptions,
): LegacyMigrationReport {
  const defaultHome =
    options.from === 'hermes'
      ? process.env.HERMES_HOME ?? join(homedir(), '.hermes')
      : process.env.OPENCLAW_HOME ?? join(homedir(), '.openclaw');
  const dir = options.sourceDir?.trim() || defaultHome;
  const dirLabel = `${options.from}:${basename(dir) || 'profile'}`;
  const dryRun = options.dryRun === true;

  const digest = 'sha256:' + createHash('sha256').update(`${owner}|${options.from}|${dir}|${dryRun}`).digest('hex').slice(0, 24);
  if (options.idempotencyKey && !dryRun) {
    const scope = `${owner}:migrate:${options.idempotencyKey}`;
    const prev = control.store.mutationIdempotency.get(scope);
    if (prev && prev.digest === digest) {
      return { ...(prev.result as LegacyMigrationReport), replayed: true };
    }
  }

  const imported_bots: string[] = [];
  const imported_connectors: string[] = [];
  const imported_transcripts: string[] = [];
  const warnings: string[] = [];
  let redacted_secret_fields = 0;

  if (!existsSync(dir)) {
    warnings.push(`未找到历史目录（${dirLabel}），未导入任何条目。`);
    return {
      schema: 'assistant.migration_report.v1',
      from: options.from,
      source_dir_label: dirLabel,
      dry_run: dryRun,
      replayed: false,
      imported_bots,
      imported_connectors,
      imported_transcripts,
      redacted_secret_fields,
      warnings,
    };
  }

  const stateFile =
    options.from === 'hermes'
      ? join(dir, 'gateway_state.json')
      : existsSync(join(dir, 'openclaw.json'))
        ? join(dir, 'openclaw.json')
        : join(dir, 'channels.json');

  if (existsSync(stateFile)) {
    const loaded = safeReadJson(stateFile);
    if (!loaded.ok) {
      warnings.push(loaded.warning);
    } else {
      const scrubbed = scrubSecrets(loaded.data);
      redacted_secret_fields += scrubbed.redactedCount;
      const clean = scrubbed.sanitized as Record<string, unknown>;

      // 1. 提取平台连接器占位项
      const rawPlatforms = (clean.platforms ?? clean.channels ?? {}) as Record<string, unknown>;
      for (const [platformKey, metaRaw] of Object.entries(rawPlatforms)) {
        if (platformKey === 'api_server') continue;
        const platform = platformKey.toLowerCase();
        const connRef = `cn_migrated_${options.from}_${platform.replace(/[^a-z0-9_]/g, '_')}`;
        const meta = metaRaw && typeof metaRaw === 'object' ? (metaRaw as Record<string, unknown>) : {};
        const label = typeof meta.account_label === 'string' ? meta.account_label.slice(0, 60) : undefined;
        imported_connectors.push(connRef);
        if (!dryRun) {
          control.upsertMigratedConnector(owner, {
            schema: 'assistant.connector.v1',
            connector_ref: connRef,
            platform,
            display_name: `${platform}（自 ${options.from} 迁移）`,
            driver: nativeDriverForPlatform(platform) as never,
            state: 'not_configured',
            detail: '已从旧网关迁移渠道元数据；原明文凭据未复制，请在凭据入口绑定引用后启用',
            ...(label ? { account_label: label } : {}),
            capabilities: { inbound: false, send: false, todo_sync: false },
            setup_hint: 'pa credentials bind',
            updated_at: new Date().toISOString(),
          });
        }
      }

      // 2. 提取 Bot / Agent 列表并切换到 rt_pa_native
      const rawBots = Array.isArray(clean.bots)
        ? clean.bots
        : Array.isArray(clean.agents)
          ? clean.agents
          : [];
      for (const item of rawBots) {
        if (!item || typeof item !== 'object') continue;
        const b = item as Record<string, unknown>;
        const rawName = String(b.display_name ?? b.name ?? b.id ?? '').trim().slice(0, 60);
        if (!rawName) continue;
        const slug = rawName.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '') || 'agent';
        const botRef = `bot_${options.from}_${slug}`.slice(0, 64);
        imported_bots.push(botRef);
        if (!dryRun) {
          control.upsertMigratedBot(owner, {
            bot_ref: botRef,
            display_name: rawName,
            role_summary: String(b.role_summary ?? b.description ?? `自 ${options.from} 迁移至原生 Pi 内核`).slice(0, 200),
            job: mapJob(b.job),
            runtime_ref: 'rt_pa_native',
          });
        }
      }
    }
  }

  // 3. 扫描脱敏历史会话摘要（sessions/*.json）
  const sessionsDir = join(dir, 'sessions');
  if (existsSync(sessionsDir)) {
    for (const entry of readdirSync(sessionsDir).filter((f) => f.endsWith('.json')).slice(0, 50)) {
      const loaded = safeReadJson(join(sessionsDir, entry));
      if (!loaded.ok) {
        warnings.push(loaded.warning);
        continue;
      }
      const scrubbed = scrubSecrets(loaded.data);
      redacted_secret_fields += scrubbed.redactedCount;
      const s = scrubbed.sanitized as Record<string, unknown>;
      const trId = `tr_${options.from}_${entry.replace(/\.json$/i, '').replace(/[^a-zA-Z0-9_-]/g, '_')}`.slice(0, 72);
      const archive: TranscriptArchive = {
        transcript_id: trId,
        owner_ref: owner,
        assistant_session_id: String(s.session_id ?? trId),
        sensitivity: 'personal',
        title: String(s.title ?? `${options.from} 历史会话归档`).slice(0, 120),
        summary: String(s.summary ?? '已从历史会话迁移归档（已自动剥离敏感字段）。').slice(0, 400),
        redacted_preview: '迁移归档会话（锁屏已隐藏正文）',
        grounding_state: 'ungrounded',
        source_refs: [],
        receipt_refs: [],
        status: 'active',
        created_at: typeof s.created_at === 'string' ? s.created_at : new Date().toISOString(),
      };
      imported_transcripts.push(trId);
      if (!dryRun) {
        control.store.transcripts.set(trId, archive);
      }
    }
  }

  if (!dryRun && (imported_bots.length > 0 || imported_connectors.length > 0 || imported_transcripts.length > 0)) {
    control.store.emit(
      'system.legacy_migrated',
      `migration:${options.from}`,
      { owner_ref: owner, source: options.from },
      {
        from: options.from,
        bots: imported_bots.length,
        connectors: imported_connectors.length,
        transcripts: imported_transcripts.length,
        redacted_secret_fields,
      },
    );
  }

  const report: LegacyMigrationReport = {
    schema: 'assistant.migration_report.v1',
    from: options.from,
    source_dir_label: dirLabel,
    dry_run: dryRun,
    replayed: false,
    imported_bots,
    imported_connectors,
    imported_transcripts,
    redacted_secret_fields,
    warnings,
  };

  if (options.idempotencyKey && !dryRun) {
    control.store.mutationIdempotency.set(`${owner}:migrate:${options.idempotencyKey}`, {
      digest,
      result: report,
    });
  }
  return report;
}
