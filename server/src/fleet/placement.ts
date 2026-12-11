import type { RuntimeQuota } from './quota.js';
import type { Machine, Placement } from './types.js';

export type PlacementInput = {
  machine: Machine;
  runtime: string;
  running: number;
  /** undefined = not checked */
  hasRepo?: boolean;
  /** tightest live window of the runtime's provider on this machine (see runtimeQuota) */
  quota?: RuntimeQuota;
};

/** Higher is better. connected + runtime installed are hard requirements. */
export function scorePlacement(i: PlacementInput): Placement {
  const m = i.machine;
  const base = { machine_ref: m.machine_ref };
  if (m.state !== 'connected' && m.state !== 'degraded') return { ...base, score: 0, reasons: [], blocked: `机器${m.state === 'offline' ? '离线' : '未连接'}` };
  if (m.state === 'degraded' && m.executor === 'herdr') return { ...base, score: 0, reasons: [], blocked: '观测已断开' };
  if (!m.runtimes.includes(i.runtime)) return { ...base, score: 0, reasons: [], blocked: `未安装 ${i.runtime}` };
  const q = i.quota;
  const est = q?.estimated ? '（估算）' : '';
  if (q && q.used_pct >= 100) return { ...base, score: 0, reasons: [], blocked: `额度已用完${est}${q.resets_at ? `，${resetLabel(q.resets_at)}重置` : ''}` };
  const reasons: string[] = [`已装 ${i.runtime}`];
  if (m.state === 'degraded' && m.executor === 'hybrid') reasons.push('Herdr 观测断开，将回退 Native PTY');
  let score = 100;
  const s = m.last_sample;
  if (s) {
    const load = s.ncpu > 0 ? s.load1 / s.ncpu : 0;
    score -= s.cpu_pct * 0.4 + Math.min(load, 2) * 15;
    reasons.push(s.cpu_pct < 40 ? `负载低 ${Math.round(s.cpu_pct)}%` : `负载偏高 ${Math.round(s.cpu_pct)}%`);
  }
  if (i.running > 0) { score -= i.running * 6; reasons.push(`已有 ${i.running} 个线程在跑`); }
  else reasons.push('当前空闲');
  if (i.hasRepo) { score += 25; reasons.push('仓库已在本机'); }
  if (q) {
    // headroom matters even below the attention line: prefer the account that will last longer
    score += (100 - q.used_pct) * 0.1;
    if (q.used_pct >= 80) { score -= 20; reasons.push(`额度紧张 已用 ${Math.round(q.used_pct)}%${est}`); }
    else reasons.push(`额度充足 已用 ${Math.round(q.used_pct)}%${est}`);
  }
  return { ...base, score: Math.round(score * 10) / 10, reasons };
}

export function rankPlacements(list: Placement[]): Placement[] {
  return [...list].sort((a, b) => Number(!!a.blocked) - Number(!!b.blocked) || b.score - a.score || a.machine_ref.localeCompare(b.machine_ref));
}

/** "14:30" today, otherwise "11月14日 14:30" (Hub local time). */
function resetLabel(iso: string, now = new Date()): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const hm = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  return d.toDateString() === now.toDateString() ? `${hm} ` : `${d.getMonth() + 1}月${d.getDate()}日 ${hm} `;
}
