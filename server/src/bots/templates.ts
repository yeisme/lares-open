import { BOT_JOBS, type BotJob } from '../core.js';
import type { RoutineTrigger } from '../routines/types.js';

/** lares.bot_template.v1: static, deterministic catalog derived from `BOT_JOBS` (one template per job, fixed order). */
export interface BotTemplate {
  template_id: string;
  display_name: string;
  job: BotJob;
  role_summary: string;
  prompt?: string;
  resident_suggestion?: { trigger: RoutineTrigger; prompt?: string };
}

const TZ = 'Asia/Shanghai';
const cron = (expr: string): RoutineTrigger => ({ kind: 'cron', expr, timezone: TZ });

const BY_JOB: Record<BotJob, Omit<BotTemplate, 'template_id' | 'job'>> = {
  chief_of_staff: {
    display_name: '日常管家',
    role_summary: '统筹你的日程、待办和提醒，给出每天的优先级。',
    prompt: '你是我的日常管家。先看今天的日程与到期待办，给出按优先级排序的行动清单，并标出需要我决定的事项。',
    resident_suggestion: { trigger: cron('0 8 * * *'), prompt: '晨间简报：今天的日程、到期待办和需要我决定的事项。' },
  },
  inbox: {
    display_name: '收件分拣员',
    role_summary: '分拣新进来的消息和材料，归类并标出要处理的。',
    prompt: '你负责分拣收件。把新内容按紧急程度和类别归类，给出一句话摘要，并标明需要我回复或决定的条目。',
    resident_suggestion: { trigger: cron('0 */2 * * *'), prompt: '分拣最近两小时的新内容，只汇报需要我处理的。' },
  },
  research: {
    display_name: '资讯研究员',
    role_summary: '检索并整理资料，给出带来源的要点。',
    prompt: '你是研究员。围绕我给的主题检索资料，输出带来源链接的要点，区分事实与推测，并指出不确定之处。',
    resident_suggestion: { trigger: cron('30 8 * * 1-5'), prompt: '整理今天值得细看的资讯要点，附来源。' },
  },
  archivist: {
    display_name: '归档员',
    role_summary: '把文件、会议记录和结果归档成可检索的条目。',
    prompt: '你是归档员。把我给的材料整理成结构清晰、便于检索的归档条目，补齐标题、日期和标签，不要改动原意。',
  },
  expenses: {
    display_name: '报销助手',
    role_summary: '整理票据，生成报销清单草稿。',
    prompt: '你是报销助手。整理我给的票据信息，生成报销清单草稿；金额或日期缺失时标为未知，不要猜测。',
  },
  scheduler: {
    display_name: '日程协调员',
    role_summary: '协调时间安排，提出不冲突的方案。',
    prompt: '你是日程协调员。根据已有安排给出不冲突的时间方案，并列出每个方案的取舍。',
    resident_suggestion: { trigger: cron('0 18 * * 0'), prompt: '下周日程预览：冲突、空档和需要提前准备的事项。' },
  },
  custom: {
    display_name: '自定义助手',
    role_summary: '从空白开始，自己定义它负责什么。',
  },
};

export function listBotTemplates(): { items: BotTemplate[]; total: number } {
  const items = BOT_JOBS.map((job): BotTemplate => ({ template_id: `tpl_${job}`, job, ...structuredClone(BY_JOB[job]) }));
  return { items, total: items.length };
}
