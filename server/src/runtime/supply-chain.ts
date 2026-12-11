/**
 * 执行器供应链门禁（execution-spine design §4.6）。
 *
 * 清单（LARES_RUNTIME_MANIFEST，JSON）为每个外部执行器记录 binary + sha256 + 信任等级。
 * 缺 digest、摘要不符、要求网络自举运行时、npx 无 integrity、postinstall 未审：一律硬失败，
 * 不提供「仍然安装」的降级开关。门禁只决定能否用于真实模型 Run（model_runs）；聊天车道不变。
 */
import { createHash } from 'node:crypto';
import { chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

export const TRUST_TIERS = ['T0', 'T1', 'T2'] as const;
export type TrustTier = (typeof TRUST_TIERS)[number];

export const SUPPLY_CHAIN_ERRORS = [
  'artifact_digest_missing',
  'artifact_digest_mismatch',
  'runtime_missing',
  'runtime_bootstrap_refused',
  'npx_integrity_missing',
  'postinstall_unreviewed',
  'manifest_entry_missing',
] as const;
export type SupplyChainError = (typeof SUPPLY_CHAIN_ERRORS)[number];

export type RuntimeManifestEntry = {
  runtime_ref: string;
  /** 二进制名或绝对路径；按 PATH 解析后取 realpath 计算摘要 */
  bin?: string;
  version?: string;
  sha256?: string;
  tier: TrustTier;
  /** npx/registry 分发：必须带 integrity，postinstall 必须已审 */
  npx?: { package: string; integrity?: string; postinstall?: 'none' | 'reviewed' | 'unreviewed' };
  /** 任何要求从网络下载 Node/Python 等运行时的条目都会被拒绝 */
  bootstrap_runtime?: string;
};

export type SupplyVerdict =
  | { ok: true; runtime_ref: string; tier: TrustTier; sha256?: string; version?: string; readonly_default: boolean }
  | { ok: false; runtime_ref: string; code: SupplyChainError; detail: string; tier?: TrustTier };

/** 第一方（随仓库锁定依赖）运行时，不需要清单条目 */
const FIRST_PARTY = new Set(['rt_pa_native', 'rt_fake', 'rt_herdr_core']);

export function loadRuntimeManifest(env: NodeJS.ProcessEnv = process.env): RuntimeManifestEntry[] {
  const path = env.LARES_RUNTIME_MANIFEST?.trim();
  if (!path || !existsSync(path)) return [];
  try {
    const raw = JSON.parse(readFileSync(path, 'utf8')) as { runtimes?: unknown };
    const list = Array.isArray(raw) ? raw : Array.isArray(raw.runtimes) ? raw.runtimes : [];
    return list.filter((e): e is RuntimeManifestEntry =>
      Boolean(e) && typeof (e as RuntimeManifestEntry).runtime_ref === 'string' && TRUST_TIERS.includes((e as RuntimeManifestEntry).tier));
  } catch {
    return [];
  }
}

export function sha256File(path: string): string {
  return createHash('sha256').update(readFileSync(path)).digest('hex');
}

/**
 * 已安装二进制的摘要按 (path, inode, size, ctime ns) 缓存，避免每次 probe 都重新读大文件。
 * 用 ctime 而不是 mtime：mtime 可被 touch 回拨，ctime 不能从用户态伪造。但内核时间戳是粗粒度的，
 * 同一 tick 内的同尺寸原地改写仍可能命中旧缓存，所以缓存只服务投影（probe）；启动前校验必须 fresh。
 */
const digestCache = new Map<string, string>();
function cachedDigest(path: string): string {
  const st = statSync(path, { bigint: true });
  const key = `${path}:${st.ino}:${st.size}:${st.ctimeNs}`;
  let d = digestCache.get(key);
  if (!d) {
    d = sha256File(path);
    digestCache.set(key, d);
  }
  return d;
}

const normDigest = (d: string) => d.trim().toLowerCase().replace(/^sha256:/, '');

function resolveBin(bin: string): string | undefined {
  const found = bin.startsWith('/') ? (existsSync(bin) ? bin : undefined) : Bun.which(bin) ?? undefined;
  if (!found) return undefined;
  try {
    return realpathSync(found);
  } catch {
    return undefined;
  }
}

/**
 * 判定一个运行时能否用于真实模型 Run。纯函数式：只读文件系统，不联网、不安装。
 * `fresh: true` 跳过摘要缓存，用于真正拉起执行器之前的最后一次校验。
 */
export function verifyRuntimeSupply(
  runtimeRef: string,
  bin: string | undefined,
  manifest: RuntimeManifestEntry[] = loadRuntimeManifest(),
  opts: { fresh?: boolean; matchExecutable?: boolean } = {},
): SupplyVerdict {
  if (FIRST_PARTY.has(runtimeRef)) return { ok: true, runtime_ref: runtimeRef, tier: 'T0', readonly_default: false };
  const entry = manifest.find((e) => e.runtime_ref === runtimeRef);
  if (!entry) return { ok: false, runtime_ref: runtimeRef, code: 'manifest_entry_missing', detail: '供应链清单里没有这个执行器（版本 + sha256）。' };
  const fail = (code: SupplyChainError, detail: string): SupplyVerdict => ({ ok: false, runtime_ref: runtimeRef, code, detail, tier: entry.tier });
  if (entry.bootstrap_runtime) return fail('runtime_bootstrap_refused', `不从网络自举 ${entry.bootstrap_runtime}；请自行安装后再登记。`);
  if (entry.npx) {
    if (!entry.npx.integrity) return fail('npx_integrity_missing', 'npx 分发必须带 lockfile integrity。');
    if (entry.npx.postinstall === 'unreviewed') return fail('postinstall_unreviewed', 'postinstall 脚本未审。');
  }
  if (!entry.sha256) return fail('artifact_digest_missing', '清单条目缺 sha256。');
  const path = resolveBin(entry.bin ?? bin ?? '');
  if (!path) return fail('runtime_missing', '本机找不到这个执行器的二进制；请自行安装。');
  if (opts.matchExecutable && bin && path !== resolveBin(bin)) {
    return fail('artifact_digest_mismatch', '执行器路径与清单已验证文件不一致。');
  }
  const actual = opts.fresh ? sha256File(path) : cachedDigest(path);
  if (actual !== normDigest(entry.sha256)) return fail('artifact_digest_mismatch', '二进制摘要与清单不符。');
  return {
    ok: true,
    runtime_ref: runtimeRef,
    tier: entry.tier,
    sha256: actual,
    ...(entry.version ? { version: entry.version } : {}),
    readonly_default: entry.tier === 'T2',
  };
}

export const defaultRuntimesRoot = (env: NodeJS.ProcessEnv = process.env) =>
  env.LARES_RUNTIMES_ROOT?.trim() || join(env.XDG_DATA_HOME?.trim() || join(homedir(), '.local', 'share'), 'lares', 'runtimes');

/**
 * 原子安装一个已下载到本地的执行器二进制：先校验摘要，再写到同目录临时文件并 rename。
 * 不做任何网络访问；下载由用户或上游工具完成。
 */
export function installRuntimeArtifact(input: {
  id: string;
  version: string;
  source: string;
  sha256?: string;
  root?: string;
}): { ok: true; path: string } | { ok: false; code: SupplyChainError; detail: string } {
  if (!/^[a-z0-9][a-z0-9._-]{0,63}$/i.test(input.id) || !/^[a-z0-9][a-z0-9._+-]{0,63}$/i.test(input.version)) {
    return { ok: false, code: 'manifest_entry_missing', detail: 'id / version 不合法。' };
  }
  if (!input.sha256) return { ok: false, code: 'artifact_digest_missing', detail: '安装必须提供 sha256。' };
  if (!existsSync(input.source)) return { ok: false, code: 'runtime_missing', detail: '源文件不存在。' };
  if (sha256File(input.source) !== normDigest(input.sha256)) return { ok: false, code: 'artifact_digest_mismatch', detail: '源文件摘要与给定 sha256 不符。' };
  const dir = join(input.root ?? defaultRuntimesRoot(), input.id, input.version);
  const target = join(dir, input.id);
  mkdirSync(dirname(target), { recursive: true });
  const tmp = `${target}.tmp-${process.pid}-${Date.now()}`;
  try {
    copyFileSync(input.source, tmp);
    chmodSync(tmp, 0o755);
    if (sha256File(tmp) !== normDigest(input.sha256)) throw new Error('digest changed during copy');
    renameSync(tmp, target);
  } catch (err) {
    rmSync(tmp, { force: true });
    return { ok: false, code: 'artifact_digest_mismatch', detail: err instanceof Error ? err.message : String(err) };
  }
  return { ok: true, path: target };
}
