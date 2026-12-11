/**
 * Task Management v2 helpers: project validation, breakdown proposal & view description.
 * Kept separate from todos.ts to preserve clean separation and low complexity.
 */
import { ControlPlaneApiError } from './errors.js';
import {
  MAX_TODO_PROPS,
  PROJECT_COLORS,
  PROP_TYPES,
  type ProjectColor,
  type PropType,
  type TodoBreakdownProposal,
  type TodoItem,
  type TodoProject,
  type TodoProjectInput,
  type TodoPropDef,
  type TodoProps,
  type TodoSection,
  type TodoViewGroup,
  type TodoViewLayout,
  type TodoViewProposal,
  type TodoViewSort,
} from './todo-types.js';

const bad = (msg: string) => new ControlPlaneApiError(400, 'invalid_argument', msg);
const PROP_KEY_RE = /^[a-z][a-z0-9_]{0,23}$/;

export function validateTodoProps(raw: unknown, project?: TodoProject): TodoProps | undefined {
  if (raw === null) return undefined;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw bad('props must be an object.');
  const entries = Object.entries(raw as Record<string, unknown>);
  if (entries.length > MAX_TODO_PROPS) throw bad(`At most ${MAX_TODO_PROPS} props are allowed.`);
  const defs = project ? new Map(project.prop_defs.map((d) => [d.key, d])) : undefined;
  const out: TodoProps = {};
  for (const [k, v] of entries) {
    if (!PROP_KEY_RE.test(k)) throw bad(`Invalid prop key "${k}".`);
    if (v === null || v === undefined) continue;
    if (defs) {
      const def = defs.get(k);
      if (!def) throw bad(`Prop "${k}" is not defined on project ${project!.project_ref}.`);
      if (def.type === 'number') {
        if (typeof v !== 'number' || !Number.isFinite(v)) throw bad(`Prop "${k}" must be a finite number.`);
      } else if (def.type === 'checkbox') {
        if (typeof v !== 'boolean') throw bad(`Prop "${k}" must be a boolean.`);
      } else if (def.type === 'select') {
        if (typeof v !== 'string' || (def.options?.length && !def.options.includes(v))) {
          throw bad(`Prop "${k}" must be one of the project options.`);
        }
      } else if (def.type === 'date') {
        if (typeof v !== 'string' || Number.isNaN(Date.parse(v))) throw bad(`Prop "${k}" must be an ISO date.`);
      } else if (typeof v !== 'string') {
        throw bad(`Prop "${k}" must be a string.`);
      }
    }
    if (typeof v === 'string') out[k] = v.slice(0, 200);
    else if (typeof v === 'number' && Number.isFinite(v)) out[k] = v;
    else if (typeof v === 'boolean') out[k] = v;
    else throw bad(`Prop "${k}" value must be string, number, or boolean.`);
  }
  return Object.keys(out).length ? out : undefined;
}

export function validateProjectInput(
  input: TodoProjectInput,
  partial: boolean,
  existingCount = 0,
): {
  name?: string;
  color?: ProjectColor;
  icon?: string;
  parent_ref?: string;
  sections?: TodoSection[];
  prop_defs?: TodoPropDef[];
  archived?: boolean;
  rank?: number;
} {
  const out: {
    name?: string;
    color?: ProjectColor;
    icon?: string;
    parent_ref?: string;
    sections?: TodoSection[];
    prop_defs?: TodoPropDef[];
    archived?: boolean;
    rank?: number;
  } = {};

  if (input.name !== undefined || !partial) {
    const name = typeof input.name === 'string' ? input.name.trim() : '';
    if (!name || [...name].length > 60) throw bad('Project name must be 1-60 characters.');
    out.name = name;
  }
  if (input.color !== undefined) {
    if (!(PROJECT_COLORS as readonly string[]).includes(input.color)) {
      throw bad(`Project color must be one of: ${PROJECT_COLORS.join(', ')}.`);
    }
    out.color = input.color as ProjectColor;
  } else if (!partial) {
    out.color = 'slate';
  }
  if (input.icon !== undefined) {
    if (input.icon === null || input.icon === '') out.icon = undefined;
    else if (typeof input.icon === 'string') out.icon = [...input.icon.trim()].slice(0, 4).join('') || undefined;
    else throw bad('icon must be a string.');
  }
  if (input.parent_ref !== undefined) {
    out.parent_ref = typeof input.parent_ref === 'string' && input.parent_ref.trim() ? input.parent_ref.trim() : undefined;
  }
  if (input.archived !== undefined) {
    if (typeof input.archived !== 'boolean') throw bad('archived must be a boolean.');
    out.archived = input.archived;
  } else if (!partial) {
    out.archived = false;
  }
  if (input.rank !== undefined) {
    if (typeof input.rank !== 'number' || !Number.isFinite(input.rank)) throw bad('rank must be a finite number.');
    out.rank = input.rank;
  } else if (!partial) {
    out.rank = existingCount + 1;
  }
  if (input.sections !== undefined) {
    if (!Array.isArray(input.sections) || input.sections.length > 30) throw bad('sections must have at most 30 items.');
    const seenSec = new Set<string>();
    out.sections = input.sections.map((raw, i) => {
      if (!raw || typeof raw !== 'object') throw bad('section must be an object.');
      const name = typeof raw.name === 'string' ? raw.name.trim().slice(0, 40) : '';
      if (!name) throw bad('Section name is required.');
      const section_ref =
        typeof raw.section_ref === 'string' && raw.section_ref.trim()
          ? raw.section_ref.trim().slice(0, 64)
          : `sec_${crypto.randomUUID().replaceAll('-', '').slice(0, 12)}`;
      if (seenSec.has(section_ref)) throw bad(`Duplicate section_ref: ${section_ref}.`);
      seenSec.add(section_ref);
      const rank = typeof raw.rank === 'number' && Number.isFinite(raw.rank) ? raw.rank : i + 1;
      return { section_ref, name, rank };
    });
  } else if (!partial) {
    out.sections = [];
  }
  if (input.prop_defs !== undefined) {
    if (!Array.isArray(input.prop_defs) || input.prop_defs.length > MAX_TODO_PROPS) {
      throw bad(`prop_defs must have at most ${MAX_TODO_PROPS} items.`);
    }
    const seenKey = new Set<string>();
    out.prop_defs = input.prop_defs.map((raw) => {
      if (!raw || typeof raw !== 'object') throw bad('prop_def must be an object.');
      const key = typeof raw.key === 'string' ? raw.key.trim() : '';
      if (!key || !PROP_KEY_RE.test(key)) throw bad(`Invalid prop_def key "${key}".`);
      if (seenKey.has(key)) throw bad(`Duplicate prop_def key: ${key}.`);
      seenKey.add(key);
      const label = typeof raw.label === 'string' && raw.label.trim() ? raw.label.trim().slice(0, 24) : key;
      const type = raw.type;
      if (!(PROP_TYPES as readonly string[]).includes(type)) throw bad(`Unknown prop type "${String(type)}".`);
      const options =
        type === 'select' && Array.isArray(raw.options)
          ? raw.options.filter((x): x is string => typeof x === 'string' && Boolean(x.trim())).map((x) => x.trim().slice(0, 24)).slice(0, 20)
          : undefined;
      return { key, label, type: type as PropType, ...(options ? { options } : {}) };
    });
  } else if (!partial) {
    out.prop_defs = [];
  }
  return out;
}

export function buildBreakdownProposal(todo: TodoItem, hint?: string): TodoBreakdownProposal {
  if (todo.kind !== 'task') throw bad('Notes cannot be broken down.');
  if (todo.parent_ref) throw bad('Subtasks cannot be broken down further.');
  const topic = todo.title.replace(/^(整理|核对|解决|提交|发布|给)/, '').trim() || todo.title;
  const cleanHint = typeof hint === 'string' && hint.trim() ? hint.trim().slice(0, 120) : undefined;
  const titles = [
    ...(cleanHint ? [`按「${cleanHint.slice(0, 40)}」梳理「${topic}」范围`] : []),
    `准备「${topic}」所需上下文与材料`,
    `执行并起草「${topic}」核心产出`,
    `核对结果并确认「${topic}」交付`,
  ].slice(0, 12);

  return {
    todo_ref: todo.todo_ref,
    steps: titles.map((title, i) => ({
      title: title.slice(0, 200),
      priority: i === 0 ? todo.priority : 'p2',
      ...(todo.assignee ? { assignee: todo.assignee } : {}),
    })),
    note: '这是建议拆解步骤，不会自动写入；确认后将逐条建为子任务。',
  };
}

// ---------- Natural language view description (POST /v1/todo-views:describe) ----------

const LAYOUT_WORDS: Array<[RegExp, TodoViewLayout, string]> = [
  [/表格|table/i, 'table', '表格布局'],
  [/看板|board|kanban/i, 'board', '看板布局'],
  [/时间线|甘特|timeline|gantt/i, 'timeline', '时间线布局'],
  [/日历|calendar/i, 'calendar', '日历布局'],
  [/日程|agenda/i, 'agenda', '日程布局'],
  [/列表|list/i, 'list', '列表布局'],
];

const FIELD_WORDS: Array<[RegExp, TodoViewGroup, string]> = [
  [/优先级|priority/i, 'priority', '优先级'],
  [/状态|status/i, 'status', '状态'],
  [/截止|日期|due/i, 'due', '截止'],
  [/负责人|指派|assignee|谁/i, 'assignee', '负责人'],
  [/项目|project/i, 'project', '项目'],
  [/分区|section/i, 'section', '分区'],
  [/标签|tag/i, 'tag', '标签'],
];

const DUE_WORDS: Record<string, string> = {
  today: 'today', 今天: 'today',
  overdue: 'overdue', 逾期: 'overdue', 已逾期: 'overdue',
  tomorrow: 'tomorrow', 明天: 'tomorrow',
  '7天': '7天', '7 days': '7天', 'next 7 days': '7天', 未来7天: '7天',
  本周: '本周', week: '本周',
  'no date': '无日期', 无日期: '无日期', 无截止: '无日期',
};

const STATUS_WORDS: Array<[string, string]> = [
  ['待开始', 'open'],
  ['进行中', 'doing'],
  ['待确认', 'review'],
  ['待你确认', 'review'],
  ['受阻', 'blocked'],
  ['已完成', 'done'],
  ['已取消', 'cancelled'],
  ['待对账', 'unknown'],
];

const PRIORITY_WORDS: Array<[RegExp, string[], string]> = [
  [/紧急|urgent|p0/i, ['p0'], 'P0'],
  [/高优先级|高优|重要|high/i, ['p0', 'p1'], 'P0/P1'],
  [/p1/i, ['p1'], 'P1'],
  [/p2|普通/i, ['p2'], 'P2'],
  [/p3|低优先级|不急/i, ['p3'], 'P3'],
];

export interface ViewDescribeContext {
  assignees: Array<{ key: string; name: string }>;
  projects: Array<{ ref: string; name: string }>;
  tags: string[];
}

export function describeTodoViewProposal(text: string, ctx: ViewDescribeContext): TodoViewProposal {
  const s = text.trim();
  if (!s || s.length > 500) throw bad('View description text must be 1-500 characters.');

  const atoms: string[] = [];
  const got: string[] = [];

  const layoutMatch = LAYOUT_WORDS.find(([re]) => re.test(s));
  const layout = layoutMatch?.[1];
  if (layoutMatch) got.push(layoutMatch[2]);

  let group_by: TodoViewGroup | undefined;
  let sort_by: TodoViewSort | undefined;
  let sort_dir: 'asc' | 'desc' = 'asc';

  for (const m of s.matchAll(/按(?:照)?\s*([^\s，,。、]{1,6}?)\s*(分组|分|排序|排)/g)) {
    const word = m[1]!;
    const isSort = m[2]!.startsWith('排');
    const matched = FIELD_WORDS.find(([re]) => re.test(word));
    if (!matched) continue;
    const [, field, label] = matched;
    if (isSort && (field === 'priority' || field === 'status' || field === 'due')) {
      sort_by = field;
      if (/倒序|降序|最晚|desc/i.test(s)) sort_dir = 'desc';
      got.push(`按${label}排序`);
    } else if (!isSort) {
      group_by = field;
      got.push(`按${label}分组`);
    }
  }
  if (!sort_by && /最近|快到期|先到期/.test(s)) {
    sort_by = 'due';
    got.push('截止近的在前');
  }

  for (const [w, token] of Object.entries(DUE_WORDS)) {
    const matched = /^[a-z ]+$/i.test(w) ? new RegExp(`\\b${w}\\b`, 'i').test(s) : s.includes(w);
    if (matched) {
      atoms.push(token);
      got.push(w);
      break;
    }
  }

  let prioOptions: string[] | undefined;
  for (const [re, ps, label] of PRIORITY_WORDS) {
    if (re.test(s)) {
      prioOptions = ps;
      got.push(label);
      break;
    }
  }

  let show_done = /(包括|显示|含|带上?)已?完成|已完成的也/.test(s) ? true : undefined;
  for (const [word, statusVal] of STATUS_WORDS) {
    if (!s.includes(word) || (show_done && statusVal === 'done')) continue;
    atoms.push(`状态:${statusVal}`);
    got.push(word);
    if (statusVal === 'done' || statusVal === 'cancelled') show_done = true;
    break;
  }

  if (/我的|我负责|给我|分给我|assigned to me/i.test(s)) {
    atoms.push('@me');
    got.push('分给我');
  }

  for (const a of ctx.assignees) {
    const alias = [a.name, a.name.split(/\s+/)[0] ?? ''].find((n) => n.length >= 2 && s.includes(n));
    if (alias) {
      const refToken = `@${a.key.replace(/^(bot|team):/, '')}`;
      if (!atoms.includes(refToken)) {
        atoms.push(refToken);
        got.push(alias);
      }
    }
  }

  for (const p of ctx.projects) {
    if (p.name.length >= 2 && s.includes(p.name)) {
      atoms.push(`项目:${p.name}`);
      got.push(`项目 ${p.name}`);
    }
  }
  if (/收件箱|inbox/i.test(s)) {
    atoms.push('项目:收件箱');
    got.push('收件箱');
  }

  for (const m of s.matchAll(/#([^\s#，,。&|]{1,24})/g)) {
    const tok = `#${m[1]}`;
    if (!atoms.includes(tok)) {
      atoms.push(tok);
      got.push(tok);
    }
  }
  for (const tag of ctx.tags) {
    if (tag.length >= 2 && s.includes(tag) && !atoms.includes(`#${tag}`)) {
      atoms.push(`#${tag}`);
      got.push(`#${tag}`);
    }
  }

  if (show_done && !got.includes('已完成')) got.push('包括已完成');

  const query = prioOptions
    ? prioOptions.map((p) => [p, ...atoms].join(' & ')).join(' | ')
    : atoms.join(' & ');
  const name = s.replace(/[。.!！]+$/, '').slice(0, 20) || '新视图';

  return {
    name,
    query,
    ...(layout ? { layout } : {}),
    ...(group_by ? { group_by } : {}),
    ...(sort_by ? { sort_by, sort_dir } : {}),
    ...(show_done ? { show_done } : {}),
    note: got.length ? `理解成：${got.join('、')}` : '没认出筛选条件，可以用 #标签、p1、今天、@Bot 名字、按优先级分组 这样的说法',
  };
}
