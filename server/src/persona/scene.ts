import type { LaresBotArchetypeId, LaresSpeakTrigger } from '../contracts/lares-bot.js';

export type Scene = 'dm' | 'group' | 'deliver' | 'audit';

export interface SceneInput {
  channel?: string;
  chatType: 'dm' | 'group';
  text: string;
  mentionsBot?: boolean;
  botNames?: string[];
  attachments?: Array<{ name?: string; kind?: string }>;
  archetypeId?: LaresBotArchetypeId | 'custom';
  speakTrigger?: LaresSpeakTrigger;
  snipeKeywords?: string[];
}

export interface SceneDecision {
  scene: Scene;
  observe: boolean;
  deliver: boolean;
  rule:
    | 'group-unaddressed'
    | 'group-keyword-snipe'
    | 'group-high-signal'
    | 'group-addressed'
    | 'audit-gate'
    | 'deliver-intent'
    | 'deliver-attachment'
    | 'dm-default';
  matched?: string;
}

export const HIGH_SIGNAL_PATTERNS: RegExp[] = [
  /[？?]\s*$/,
  /(怎么|怎么办|如何|为啥|为什么|哪[个儿]|谁|能不能|行不行|是不是|有没有)/,
  /(帮(我|个忙|忙)|求助|有人(知道|会|试过)吗|求问)/,
  /(说错|不对吧|反了吧|不是这样|搞错)/,
  /(笑死|哈哈哈哈哈|绷不住|太离谱)/,
];

export const DELIVER_PATTERNS: RegExp[] = [
  /帮我(写|做|改|实现|搭|弄|生成|搞|查|看|分析|部署|修)/,
  /(写|改|实现|重构|优化|调试|部署|排查)(一?下|个|一个)?(脚本|函数|接口|组件|方案|文档|代码|测试|页面|服务|配置)/,
  /(报错|异常|崩溃|不生效|跑不起来|起不来|挂了|白屏)/,
  /\b(debug|review|refactor|deploy|hotfix)\b/i,
  /分析(一下|下|这个|那个)/,
  /(做个|出个|给个)(方案|计划|设计|文档|脚本)/,
  /帮我(回复|转发|总结|翻译)/,
  /(配置|安装|升级|迁移)(一下|下)?(环境|依赖|数据库)/,
];

const AUDIT_PATTERNS: RegExp[] = [
  /(评审|审查|审计|验收|核对|挑刺|把关|过一遍|报销|对账)/,
  /\b(audit|verify|review)\b/i,
];

const CODE_OR_TRACE_PATTERNS: RegExp[] = [
  /```/,
  /^\s*(Error|TypeError|SyntaxError|ReferenceError|RangeError|Traceback|Exception):/m,
  /at\s+[^\n]+\([^)\n]+:\d+:\d+\)/,
  /\b(SELECT|INSERT|UPDATE|DELETE|CREATE TABLE)\b/i,
];

const AUDIT_ARCHETYPES = new Set<string>(['qa_gatekeeper', 'harsh_reviewer', 'expense_auditor']);

export function shouldDeliver(decision: SceneDecision): boolean {
  return decision.deliver;
}

export function hasHighSignal(text: string): string | undefined {
  for (const p of HIGH_SIGNAL_PATTERNS) {
    const hit = text.match(p);
    if (hit) return hit[0];
  }
  return undefined;
}

function isAddressed(input: SceneInput): boolean {
  if (input.mentionsBot) return true;
  const low = input.text.toLowerCase();
  for (const name of input.botNames ?? []) {
    const n = name.trim().toLowerCase();
    if (n && low.includes(n)) return true;
  }
  return false;
}

function hasCodeAttachment(attachments?: Array<{ name?: string; kind?: string }>): string | undefined {
  for (const a of attachments ?? []) {
    const k = (a.kind ?? '').toLowerCase();
    const n = (a.name ?? '').toLowerCase();
    if (k === 'code' || k === 'log' || /\.(ts|tsx|js|jsx|py|go|rs|sql|json|yaml|yml|log|sh)$/.test(n)) {
      return a.name ?? a.kind ?? 'attachment';
    }
  }
  return undefined;
}

export function classifyScene(input: SceneInput): SceneDecision {
  const text = (input.text ?? '').trim();

  if (input.chatType === 'group') {
    if (isAddressed(input)) {
      return { scene: 'group', observe: false, deliver: true, rule: 'group-addressed' };
    }
    if (input.speakTrigger === 'domain_keyword_snipe' && input.snipeKeywords?.length) {
      const low = text.toLowerCase();
      const kw = input.snipeKeywords.find((k) => k && low.includes(k.toLowerCase()));
      if (kw) {
        return { scene: 'group', observe: true, deliver: true, rule: 'group-keyword-snipe', matched: kw };
      }
    }
    if (input.speakTrigger === 'error_or_humor_interject' || input.speakTrigger === 'devil_advocate_gate') {
      const sig = hasHighSignal(text);
      if (sig) {
        return { scene: 'group', observe: true, deliver: true, rule: 'group-high-signal', matched: sig };
      }
    }
    return { scene: 'group', observe: true, deliver: false, rule: 'group-unaddressed' };
  }

  const isAuditor =
    input.speakTrigger === 'devil_advocate_gate' ||
    (input.archetypeId !== undefined && AUDIT_ARCHETYPES.has(input.archetypeId));

  if (isAuditor) {
    for (const p of AUDIT_PATTERNS) {
      const m = text.match(p);
      if (m) return { scene: 'audit', observe: false, deliver: true, rule: 'audit-gate', matched: m[0] };
    }
  }

  const att = hasCodeAttachment(input.attachments);
  if (att) {
    return { scene: isAuditor ? 'audit' : 'deliver', observe: false, deliver: true, rule: 'deliver-attachment', matched: att };
  }

  for (const p of CODE_OR_TRACE_PATTERNS) {
    const m = text.match(p);
    if (m) return { scene: isAuditor ? 'audit' : 'deliver', observe: false, deliver: true, rule: 'deliver-attachment', matched: m[0] };
  }

  for (const p of DELIVER_PATTERNS) {
    const m = text.match(p);
    if (m) return { scene: isAuditor ? 'audit' : 'deliver', observe: false, deliver: true, rule: 'deliver-intent', matched: m[0] };
  }

  return { scene: 'dm', observe: false, deliver: true, rule: 'dm-default' };
}
