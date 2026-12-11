import { type TodoProps, type TodoPropDef, type TodoAssignee, type TodoPriority } from '@pa/contracts'

export interface TodoDraft {
  kind?: 'task' | 'note'
  title?: string
  body?: string
  priority?: TodoPriority
  due_at?: string | null
  assignee?: TodoAssignee | null
  goal_ref?: string | null
  blocked_by?: string[]
  board_pos?: { x: number; y: number; lane?: string } | null
  rank?: number | null
  artifact_refs?: string[]
  /** 需 features.todo_tags；服务端清洗：去 #、去重、最多 8 个、每个 1–24 字符 */
  tags?: string[]
  /** 需 features.todo_projects；null = 移回收件箱 */
  project_ref?: string | null
  section_ref?: string | null
  /** 需 features.todo_subtasks；只允许一层 */
  parent_ref?: string | null
  /** 需 features.todo_schedule */
  start_at?: string | null
  /** 需 features.todo_props；整体替换 */
  props?: TodoProps | null
}

export interface TodoProjectDraft {
  name?: string
  color?: string
  icon?: string | null
  sections?: { section_ref?: string; name: string; rank?: number }[]
  prop_defs?: TodoPropDef[]
  archived?: boolean
  rank?: number
}

export type WorkspacePresetId = 'herdr_workspace' | 'demo_starter'
