/**
 * assistant.todo.v1：个人待办与白板便签的类型。
 *
 * 不变量：待办完成 ≠ 目标完成；派发出去的 Run 结束只把待办标为「本次结束待确认」
 * （review_needed），status 保持 doing，要人点「完成」。
 */
export const TODO_STATUSES = ['open', 'doing', 'blocked', 'done', 'cancelled', 'unknown'] as const;
export type TodoStatus = (typeof TODO_STATUSES)[number];
export const TODO_PRIORITIES = ['p0', 'p1', 'p2', 'p3'] as const;
export type TodoPriority = (typeof TODO_PRIORITIES)[number];
export const TODO_KINDS = ['task', 'note'] as const;
export type TodoKind = (typeof TODO_KINDS)[number];
export const MAX_TODO_TITLE = 200;
export const MAX_TODO_BODY = 4000;
export const MAX_TODOS = 500;
export const MAX_TODO_RANK = 1e12;
export const MAX_TODO_TAGS = 8;
export const MAX_TODO_TAG_LEN = 24;
export const MAX_TODO_PROPS = 20;
export const MAX_TODO_PROJECTS = 100;
export const MAX_TODO_COMMENTS = 100;
export const MAX_TODO_COMMENT_BODY = 2000;
export const MAX_ACCEPTANCE_CRITERIA = 2000;

export const TODO_DRAFT_STATUSES = ['pending_confirm', 'confirmed', 'discarded'] as const;
export type TodoDraftStatus = (typeof TODO_DRAFT_STATUSES)[number];

export interface TodoCommentItem {
  comment_ref: string;
  author_kind: 'user' | 'bot' | 'system';
  author_ref?: string;
  body: string;
  created_at: string;
  run_ref?: string;
}

export interface TaskUsageRollup {
  total_tokens: number | null;
  prompt_tokens: number | null;
  completion_tokens: number | null;
  cost_minor: number | null;
  currency?: string;
  model_ref?: string;
  run_count: number;
  with_subtasks?: {
    total_tokens: number | null;
    cost_minor: number | null;
    task_count: number;
  };
}

export const PROJECT_COLORS = ['slate', 'red', 'orange', 'amber', 'green', 'teal', 'blue', 'violet', 'pink'] as const;
export type ProjectColor = (typeof PROJECT_COLORS)[number];
export const PROP_TYPES = ['text', 'number', 'select', 'checkbox', 'date'] as const;
export type PropType = (typeof PROP_TYPES)[number];

export type TodoPropValue = string | number | boolean;
export type TodoProps = Record<string, TodoPropValue>;

export interface TodoSection {
  section_ref: string;
  name: string;
  rank: number;
}

export interface TodoPropDef {
  key: string;
  label: string;
  type: PropType;
  options?: string[];
}

export interface TodoProject {
  schema: 'assistant.todo_project.v1';
  project_ref: string;
  owner_ref: string;
  name: string;
  color: ProjectColor;
  icon?: string;
  parent_ref?: string;
  sections: TodoSection[];
  prop_defs: TodoPropDef[];
  archived: boolean;
  rank: number;
  revision: number;
  created_at: string;
  updated_at: string;
}

export interface TodoProjectInput {
  name?: string;
  color?: string;
  icon?: string | null;
  parent_ref?: string | null;
  sections?: Array<{ section_ref?: string; name: string; rank?: number }>;
  prop_defs?: TodoPropDef[];
  archived?: boolean;
  rank?: number;
}

export interface TodoBreakdownProposal {
  todo_ref: string;
  steps: Array<{
    title: string;
    priority: TodoPriority;
    assignee?: TodoAssignee;
    due_at?: string;
  }>;
  note?: string;
}

export type TodoViewLayout = 'list' | 'board' | 'table' | 'agenda' | 'calendar' | 'timeline' | 'plan';
export type TodoViewGroup = 'none' | 'status' | 'priority' | 'assignee' | 'project' | 'section' | 'due' | 'tag';
export type TodoViewSort = 'manual' | 'due' | 'priority' | 'title' | 'status' | 'start' | 'created' | 'updated';

export interface TodoViewProposal {
  name: string;
  query: string;
  layout?: TodoViewLayout;
  group_by?: TodoViewGroup;
  sort_by?: TodoViewSort;
  sort_dir?: 'asc' | 'desc';
  show_done?: boolean;
  note?: string;
}

export type TodoAssignee = { kind: 'bot'|'team'|'me'; ref?: string };

export type TodoItem = {
  schema: 'assistant.todo.v1';
  todo_ref: string;
  owner_ref: string;
  kind: TodoKind;
  title: string;
  body?: string;
  status: TodoStatus;
  priority: TodoPriority;
  start_at?: string;
  due_at?: string;
  completed_at?: string;
  assignee?: TodoAssignee;
  goal_ref?: string;
  run_ref?: string;
  review_needed?: boolean;
  status_note?: string;
  artifact_refs: string[];
  blocked_by: string[];
  tags: string[];
  project_ref?: string;
  section_ref?: string;
  parent_ref?: string;
  props?: TodoProps;
  board_pos?: { x: number; y: number; lane?: string };
  /** 同一列内的排序键（越小越靠前）；客户端取相邻两项中点，缺省的排在有 rank 的之后 */
  rank?: number;
  draft_status?: TodoDraftStatus;
  use_worktree?: boolean;
  worktree_branch?: string;
  acceptance_criteria?: string;
  comments?: TodoCommentItem[];
  usage_rollup?: TaskUsageRollup;
  source: 'manual'|'bot'|'connector';
  connector_ref?: string;
  revision: number;
  created_at: string;
  updated_at: string;
};

export type TodoInput = Partial<
  Pick<TodoItem, 'kind'|'title'|'body'|'priority'|'start_at'|'due_at'|'assignee'|'goal_ref'|'artifact_refs'|'blocked_by'|'tags'|'project_ref'|'section_ref'|'parent_ref'|'props'|'board_pos'|'rank'|'use_worktree'|'acceptance_criteria'>
>;

export type TodoAction = 'start'|'done'|'reopen'|'cancel';
