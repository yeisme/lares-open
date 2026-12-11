/**
 * 取消语义（execution-spine design §4.4）：协议取消 → 等 grace → SIGTERM → 等 grace → SIGKILL。
 *
 * - 协议取消后回合在 grace 内收敛，或 TERM 后进程自行退出：`cancelled`（确认已停）；
 * - 必须 SIGKILL 或进程仍然存活：`unknown`（无法确认副作用），Run 进入 unknown → reconcile，不重派。
 * 网关 token 由控制面在 Run 离开活跃状态时统一 revoke。
 */
export const cancelGraceMs = (env: NodeJS.ProcessEnv = process.env) => {
  const n = Number(env.LARES_CANCEL_GRACE_MS);
  return Number.isFinite(n) && n >= 0 ? n : 5_000;
};

const settledWithin = (p: Promise<unknown>, ms: number) =>
  Promise.race([p.then(() => true, () => true), new Promise<boolean>((r) => {
    const t = setTimeout(() => r(false), ms);
    (t as { unref?: () => void }).unref?.();
  })]);

export type CancelStep = 'protocol' | 'term' | 'kill';

export async function escalateCancel(opts: {
  /** 协议级取消（Codex turn/interrupt、ACP session/cancel）；没有就直接 TERM */
  protocolCancel?: () => void;
  /** 回合收敛（成功、失败或被取消）时 settle */
  settled: Promise<unknown>;
  terminate: (graceMs: number) => Promise<'term' | 'kill' | 'alive' | 'none'>;
  graceMs?: number;
  onStep?: (step: CancelStep) => void;
}): Promise<'cancelled' | 'unknown'> {
  const grace = opts.graceMs ?? cancelGraceMs();
  if (opts.protocolCancel) {
    opts.onStep?.('protocol');
    try {
      opts.protocolCancel();
    } catch {
      // 写失败时直接走信号
    }
    if (await settledWithin(opts.settled, grace)) return 'cancelled';
  }
  opts.onStep?.('term');
  const res = await opts.terminate(grace);
  if (res === 'kill') opts.onStep?.('kill');
  return res === 'term' || res === 'none' ? 'cancelled' : 'unknown';
}
