import type { Genome } from './genome.js';

export interface RouterPick { type: 'router_pick'; picked_by: 'rules' | 'model'; bot_refs: string[]; reason: string }
export interface ChooserInput { text: string; candidates: Genome[]; lead: Genome; max: number }
export interface ChooserResult { picked_by: 'rules' | 'model'; bot_refs: string[]; reason: string }
/** Seam: a small model may replace the rule chooser later. It can only pick among `candidates`; it never grants permissions. */
export type Chooser = (input: ChooserInput) => ChooserResult;

export const MAX_ROUTER_PICKS = 4;
const ACK_RE = /^(好的?|嗯+|哦+|谢谢|多谢|ok|okay|收到|知道了|行|哈+|赞|👍|好吧)[\s!！。.~，,]*$/i;

function terms(s: string): string[] {
  const out = new Set<string>();
  const low = s.toLowerCase();
  for (const w of low.split(/[^\p{L}\p{N}]+/u)) if (w.length >= 2 && !/^\p{Script=Han}+$/u.test(w)) out.add(w);
  for (const run of low.match(/\p{Script=Han}+/gu) ?? []) {
    if (run.length <= 2) out.add(run);
    for (let i = 0; i + 2 <= run.length; i++) out.add(run.slice(i, i + 2));
  }
  return [...out];
}

export function scoreMember(g: Genome, text: string): number {
  const low = text.toLowerCase();
  const fields = [g.charter.role_title, g.charter.department ?? '', g.charter.deliverable_contract ?? '', ...g.loadout.skill_refs.map((s) => s.replace(/[_.:-]+/g, ' '))];
  let score = 0;
  for (const t of new Set(fields.flatMap(terms))) if (low.includes(t)) score++;
  return score;
}

export const rulesChooser: Chooser = ({ text, candidates, lead, max }) => {
  const t = text.trim();
  const scored = candidates.map((g) => ({ g, s: scoreMember(g, t) })).filter((x) => x.s > 0).sort((a, b) => b.s - a.s).slice(0, max);
  if (scored.length) return { picked_by: 'rules', bot_refs: scored.map((x) => x.g.ref), reason: `按职责关键词匹配：${scored.map((x) => x.g.charter.role_title).join('、')}` };
  if (t.length <= 2 || ACK_RE.test(t)) return { picked_by: 'rules', bot_refs: [], reason: '寒暄或确认，无需成员回应' };
  if (/[?？]|请|帮|能否|怎么|如何|吗|谁|什么|需要|安排|看看|\bplease\b|\bhow\b|\bwhat\b/i.test(t) && candidates.some((c) => c.ref === lead.ref)) return { picked_by: 'rules', bot_refs: [lead.ref], reason: '无明确匹配，由 Lead 兜底接话' };
  return { picked_by: 'rules', bot_refs: [], reason: '没有成员的职责与这条相关' };
};

/** Pure code picks candidates, the chooser narrows them to 0..max; output is sanitised to candidates. */
export function routeMessage(members: Genome[], lead: Genome, text: string, chooser: Chooser): RouterPick {
  const candidates = members.filter((m) => m.duty !== 'off_duty' && m.activity !== 'unknown');
  const res = chooser({ text, candidates, lead, max: MAX_ROUTER_PICKS });
  const allowed = new Set(candidates.map((c) => c.ref));
  const refs = [...new Set(res.bot_refs)].filter((r) => allowed.has(r)).slice(0, MAX_ROUTER_PICKS);
  return { type: 'router_pick', picked_by: res.picked_by, bot_refs: refs, reason: String(res.reason).slice(0, 200) };
}
