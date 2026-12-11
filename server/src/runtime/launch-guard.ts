/**
 * 执行器启动参数门禁（execution-spine design §4.4）：禁止任何跳过审批 / 沙箱的开关。
 * Bypass 只能由控制面按 brief 授权自动应答审批请求，绝不改执行器参数。
 */
import { ControlPlaneApiError } from '../errors.js';

export const FORBIDDEN_LAUNCH_FLAGS = [
  '--dangerously-skip-permissions',
  '--dangerously-bypass-approvals-and-sandbox',
  '--yolo',
  '--full-auto',
  '--allow-dangerously-skip-permissions',
  'bypassPermissions',
  'approval_policy=never',
  'approval-policy=never',
  'approvalPolicy=never',
  'sandbox_mode=danger-full-access',
] as const;

const norm = (s: string) => s.replace(/["'\s]/g, '').toLowerCase();

export function forbiddenLaunchFlags(argv: readonly string[]): string[] {
  const hits: string[] = [];
  for (const arg of argv) {
    const a = norm(arg);
    for (const flag of FORBIDDEN_LAUNCH_FLAGS) {
      const f = norm(flag);
      if (a === f || a.startsWith(`${f}=`) || (f.includes('=') && a.includes(f))) hits.push(flag);
    }
  }
  // `--permission-mode bypassPermissions` / `-c approval_policy=never` 拆成两个参数时也要拦
  for (let i = 0; i + 1 < argv.length; i++) {
    const pair = norm(`${argv[i]}=${argv[i + 1]}`);
    if (/permission-?mode=bypasspermissions/.test(pair) || /^(-c|--config)=approval_policy=never$/.test(pair)) hits.push(`${argv[i]} ${argv[i + 1]}`);
  }
  return [...new Set(hits)];
}

export function assertSafeLaunchArgs(argv: readonly string[]): void {
  const hits = forbiddenLaunchFlags(argv);
  if (hits.length) {
    throw new ControlPlaneApiError(400, 'launch_flag_forbidden', `Executor launch flags that skip approvals are forbidden: ${hits.join(', ')}.`, false, 'remove_flag', undefined, { flags: hits });
  }
}
