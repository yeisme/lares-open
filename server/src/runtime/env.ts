/**
 * scrubEnv()（execution-spine design §4.6）：执行器子进程的唯一 env 出口。
 *
 * - 基础白名单只有 PATH / HOME / LANG / TERM 等非敏感变量，加上驱动声明的变量名；
 * - 拒绝规则优先于白名单：*_API_KEY / *_TOKEN / *_SECRET / *_PASSWORD / AWS_* 等一律丢弃，
 *   即使驱动把它写进了 env_allowlist；
 * - 模型凭据只能经 ModelGateway 注入：按 wire 写入 base_url + 一次性 token。
 */
import type { GatewayWire } from '../gateway/model-gateway.js';

export const BASE_ENV_ALLOWLIST = ['PATH', 'HOME', 'LANG', 'LC_ALL', 'TERM', 'TMPDIR', 'USER', 'SHELL', 'XDG_RUNTIME_DIR'] as const;

const DENY_PATTERNS: readonly RegExp[] = [
  /_API_KEY$/i,
  /^API_KEY$/i,
  /_TOKEN$/i,
  /_SECRET$/i,
  /_SECRET_KEY$/i,
  /_PASSWORD$/i,
  /_AUTH_TOKEN$/i,
  /^AWS_/i,
  /^GITHUB_TOKEN$/i,
  /^GH_TOKEN$/i,
  /^NPM_TOKEN$/i,
];

export const isDeniedEnvKey = (key: string) => DENY_PATTERNS.some((re) => re.test(key));

export type GatewayEnvInjection = { wire: GatewayWire; base_url: string; token: string };

export type ScrubEnvOptions = {
  /** 驱动声明的额外变量名（仍受拒绝规则约束） */
  allowlist?: readonly string[];
  /** 覆盖 HOME（如 Run 专用临时 HOME） */
  home?: string;
  gateway?: GatewayEnvInjection;
};

export function scrubEnv(parent: NodeJS.ProcessEnv = process.env, opts: ScrubEnvOptions = {}): Record<string, string> {
  const out: Record<string, string> = {};
  for (const key of [...BASE_ENV_ALLOWLIST, ...(opts.allowlist ?? [])]) {
    if (isDeniedEnvKey(key)) continue;
    const val = parent[key];
    if (typeof val === 'string') out[key] = val;
  }
  if (opts.home) out.HOME = opts.home;
  const gw = opts.gateway;
  if (gw) {
    if (gw.wire === 'anthropic-messages') {
      out.ANTHROPIC_BASE_URL = gw.base_url;
      out.ANTHROPIC_AUTH_TOKEN = gw.token;
    } else {
      out.OPENAI_BASE_URL = gw.base_url;
      out.OPENAI_API_KEY = gw.token;
    }
  }
  return out;
}
