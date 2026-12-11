/**
 * 预设工作区与 Herdr 研发项目生成（幂等按 ref 补齐，绝不覆盖或删改用户已有数据）。
 */
import type { ControlPlane } from './core.js';
import { seedBotHub } from './bot-hub-seed.js';
import { seedRunArtifacts } from './artifacts-seed.js';
import { seedProposalsForStore } from './agents-audit.js';
import { seedTodos } from './todo-seed.js';
import type { TodoItem, TodoProject } from './todo-types.js';
import type { FleetThread } from './fleet/types.js';

export type WorkspacePresetId = 'herdr_workspace' | 'demo_starter';

export type WorkspacePresetSummary = {
  id: WorkspacePresetId;
  title: string;
  description: string;
  projects_count: number;
  todos_count: number;
  includes_artifacts: boolean;
};

export const PRESET_CATALOG: WorkspacePresetSummary[] = [
  {
    id: 'herdr_workspace',
    title: 'Herdr 多终端研发工作区',
    description: '包含「Herdr 多终端协作」与「Lares 内网演进」两个项目、分支/线程属性与 Lead→Implementer→Reviewer→Verifier 阶段任务。',
    projects_count: 2,
    todos_count: 7,
    includes_artifacts: false,
  },
  {
    id: 'demo_starter',
    title: '完整演示工作区（含资产与 Bots）',
    description: '补齐默认 Bots、运维周报 / Pinax 评审 / Herdr 项目、多模态示例资产与待决策提案。',
    projects_count: 5,
    todos_count: 17,
    includes_artifacts: true,
  },
];

function herdrProjects(owner: string): TodoProject[] {
  const ts = new Date().toISOString();
  return [
    {
      schema: 'assistant.todo_project.v1',
      project_ref: 'prj_herdr_core',
      owner_ref: owner,
      name: 'Herdr 多终端协作',
      color: 'teal',
      icon: '🖥️',
      sections: [
        { section_ref: 'sec_herdr_plan', name: '规划', rank: 1 },
        { section_ref: 'sec_herdr_impl', name: '实现', rank: 2 },
        { section_ref: 'sec_herdr_review', name: '审查', rank: 3 },
        { section_ref: 'sec_herdr_verify', name: '验证', rank: 4 },
      ],
      prop_defs: [
        { key: 'branch', label: '分支', type: 'text' },
        { key: 'thread_ref', label: '关联线程', type: 'text' },
        { key: 'effort', label: '工作量', type: 'select', options: ['小', '中', '大'] },
      ],
      archived: false,
      rank: 4,
      revision: 1,
      created_at: ts,
      updated_at: ts,
    },
    {
      schema: 'assistant.todo_project.v1',
      project_ref: 'prj_lares_release',
      owner_ref: owner,
      name: 'Lares 内网演进',
      color: 'amber',
      icon: '🚀',
      sections: [
        { section_ref: 'sec_lares_hardening', name: '安全加固', rank: 1 },
        { section_ref: 'sec_lares_mobile', name: '手机端', rank: 2 },
      ],
      prop_defs: [
        { key: 'surface', label: '端面', type: 'select', options: ['Node', 'Hub', 'Web', 'Mobile'] },
        { key: 'verified', label: '实机验收', type: 'checkbox' },
      ],
      archived: false,
      rank: 5,
      revision: 1,
      created_at: ts,
      updated_at: ts,
    },
  ];
}

function herdrTodos(owner: string): TodoItem[] {
  const now = Date.now();
  const iso = (offsetHours: number) => new Date(now + offsetHours * 3600_000).toISOString();
  const base = {
    schema: 'assistant.todo.v1' as const,
    owner_ref: owner,
    artifact_refs: [] as string[],
    blocked_by: [] as string[],
    source: 'manual' as const,
    revision: 1,
    created_at: iso(-24),
    updated_at: iso(-1),
  };
  return [
    {
      ...base,
      todo_ref: 'todo_herdr_term_resize',
      kind: 'task',
      title: '打通 lares-node 终端自适应尺寸与历史缓冲回放',
      body: '确保在 Web 抽屉和手机端打开 Herdr 线程时保留最近 120 行输出并同步 cols×rows。',
      status: 'doing',
      priority: 'p0',
      start_at: iso(-12),
      due_at: iso(18),
      assignee: { kind: 'bot', ref: 'bot_hermes_steward' },
      tags: ['Herdr', '终端'],
      project_ref: 'prj_herdr_core',
      section_ref: 'sec_herdr_impl',
      props: { branch: 'feat/terminal-resize', effort: '大' },
      review_needed: true,
      status_note: 'Node 侧已就绪，等你确认 Web 联调。',
    },
    {
      ...base,
      todo_ref: 'todo_herdr_sub_pty',
      kind: 'task',
      title: '验证 native PTY TIOCSWINSZ 与 VT 重排边界',
      status: 'done',
      priority: 'p1',
      parent_ref: 'todo_herdr_term_resize',
      project_ref: 'prj_herdr_core',
      section_ref: 'sec_herdr_verify',
      tags: ['Herdr', 'Go'],
      props: { branch: 'feat/terminal-resize', effort: '小' },
    },
    {
      ...base,
      todo_ref: 'todo_herdr_sub_capture',
      kind: 'task',
      title: '支持从终端一键抓取脱敏日志存入私密资产库',
      status: 'open',
      priority: 'p1',
      parent_ref: 'todo_herdr_term_resize',
      project_ref: 'prj_herdr_core',
      section_ref: 'sec_herdr_impl',
      tags: ['资产', '终端'],
      due_at: iso(24),
      props: { branch: 'feat/terminal-resize', effort: '中' },
    },
    {
      ...base,
      todo_ref: 'todo_herdr_worktree_review',
      kind: 'task',
      title: '审查 pa-implementer 产出的并发分支改动',
      body: '使用独立 reviewer 视角核对脏工作区与未提交改动。',
      status: 'open',
      priority: 'p1',
      assignee: { kind: 'team', ref: 'team_research_cell' },
      blocked_by: ['todo_herdr_term_resize'],
      tags: ['Herdr', '审查'],
      project_ref: 'prj_herdr_core',
      section_ref: 'sec_herdr_review',
      start_at: iso(18),
      due_at: iso(48),
      props: { branch: 'feat/terminal-resize', effort: '中' },
    },
    {
      ...base,
      todo_ref: 'todo_herdr_plan_template',
      kind: 'task',
      title: '梳理 Herdr Lead → Implementer → Verifier 任务拆解模板',
      status: 'open',
      priority: 'p2',
      tags: ['Herdr', '模板'],
      project_ref: 'prj_herdr_core',
      section_ref: 'sec_herdr_plan',
      due_at: iso(72),
      props: { effort: '小' },
    },
    {
      ...base,
      todo_ref: 'todo_lares_mobile_fleet',
      kind: 'task',
      title: '手机端打通机群只读快照、Needs You 审批与推送深链',
      status: 'doing',
      priority: 'p1',
      tags: ['手机端', 'Fleet'],
      project_ref: 'prj_lares_release',
      section_ref: 'sec_lares_mobile',
      start_at: iso(-6),
      due_at: iso(30),
      props: { surface: 'Mobile', verified: false },
    },
    {
      ...base,
      todo_ref: 'todo_lares_caddy_tls',
      kind: 'task',
      title: '核验局域网 HTTPS 反代与短期终端票据防重放',
      status: 'done',
      priority: 'p0',
      tags: ['安全', '内网'],
      project_ref: 'prj_lares_release',
      section_ref: 'sec_lares_hardening',
      props: { surface: 'Hub', verified: true },
    },
  ];
}

export function applyWorkspacePreset(
  control: ControlPlane,
  owner: string,
  preset: WorkspacePresetId,
): { preset: WorkspacePresetId; added_projects: number; added_todos: number; added_artifacts: number } {
  const beforeProj = control.store.todoProjects.size;
  const beforeTodos = control.store.todos.size;
  const beforeArt = control.store.artifacts.size;

  if (preset === 'demo_starter') {
    if (control.store.bots.size === 0) seedBotHub(control.store);
    // Preserve existing projects/todos; only insert missing seed entries
    const prevTodos = new Map(control.store.todos);
    const prevProjs = new Map(control.store.todoProjects);
    seedTodos(control.store, owner);
    for (const [k, v] of prevProjs) control.store.todoProjects.set(k, v);
    for (const [k, v] of prevTodos) control.store.todos.set(k, v);

    const prevArts = new Map(control.store.artifacts);
    seedRunArtifacts(control.store, owner);
    for (const [k, v] of prevArts) control.store.artifacts.set(k, v);

    if (control.store.proposals.size === 0) {
      for (const prop of seedProposalsForStore(owner)) control.store.proposals.set(prop.proposal_ref, prop);
    }
  }

  for (const p of herdrProjects(owner)) {
    if (!control.store.todoProjects.has(p.project_ref)) {
      control.store.todoProjects.set(p.project_ref, p);
    }
  }
  for (const t of herdrTodos(owner)) {
    if (!control.store.todos.has(t.todo_ref)) {
      control.store.todos.set(t.todo_ref, t);
    }
  }

  const addedProjects = Math.max(0, control.store.todoProjects.size - beforeProj);
  const addedTodos = Math.max(0, control.store.todos.size - beforeTodos);
  const addedArtifacts = Math.max(0, control.store.artifacts.size - beforeArt);
  if (addedProjects > 0 || addedTodos > 0 || addedArtifacts > 0) {
    control.store.emit('preset.applied', preset, { owner_ref: owner }, {
      preset,
      added_projects: addedProjects,
      added_todos: addedTodos,
      added_artifacts: addedArtifacts,
    });
  }
  return { preset, added_projects: addedProjects, added_todos: addedTodos, added_artifacts: addedArtifacts };
}

/**
 * 基于当前活跃的 Herdr / Fleet 线程生成对应研发项目与任务（无活跃线程时回退为 Herdr 工作区模板）。
 */
export function createTodosFromHerdrThreads(
  control: ControlPlane,
  owner: string,
  liveThreads: readonly FleetThread[] = [],
): { projects: TodoProject[]; todos: TodoItem[]; source: 'live_threads' | 'herdr_template' } {
  const threads = liveThreads.filter((t) => t.status !== 'stopped' && t.status !== 'moved');
  if (threads.length === 0) {
    applyWorkspacePreset(control, owner, 'herdr_workspace');
    return {
      projects: [...control.store.todoProjects.values()].filter((p) => p.owner_ref === owner && p.project_ref.startsWith('prj_herdr')),
      todos: [...control.store.todos.values()].filter((t) => t.owner_ref === owner && t.project_ref === 'prj_herdr_core'),
      source: 'herdr_template',
    };
  }

  const createdProjects: TodoProject[] = [];
  const createdTodos: TodoItem[] = [];
  const nowIso = new Date().toISOString();

  for (const thr of threads) {
    const repoName = (thr.project || 'herdr-workspace').slice(0, 48);
    const slug = repoName.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '') || 'workspace';
    const projectRef = `prj_herdr_${slug}`;
    let proj = control.store.todoProjects.get(projectRef);
    if (!proj) {
      proj = {
        schema: 'assistant.todo_project.v1',
        project_ref: projectRef,
        owner_ref: owner,
        name: `Herdr · ${repoName}`,
        color: 'teal',
        icon: '🖥️',
        sections: [
          { section_ref: `sec_${slug}_run`, name: '进行中线程', rank: 1 },
          { section_ref: `sec_${slug}_verify`, name: '审查与验收', rank: 2 },
        ],
        prop_defs: [
          { key: 'thread_ref', label: '线程', type: 'text' },
          { key: 'branch', label: '分支', type: 'text' },
          { key: 'dirty', label: '未提交数', type: 'number' },
        ],
        archived: false,
        rank: control.store.todoProjects.size + 1,
        revision: 1,
        created_at: nowIso,
        updated_at: nowIso,
      };
      control.store.todoProjects.set(projectRef, proj);
      createdProjects.push(proj);
    }

    const todoRef = `todo_${thr.thread_ref}`;
    if (!control.store.todos.has(todoRef)) {
      let todoStatus: TodoItem['status'] = 'open';
      if (thr.status === 'needs_you') todoStatus = 'blocked';
      else if (thr.status === 'running') todoStatus = 'doing';
      const item: TodoItem = {
        schema: 'assistant.todo.v1',
        todo_ref: todoRef,
        owner_ref: owner,
        kind: 'task',
        title: `跟进线程：${thr.title}`,
        body: [
          `运行时：${thr.runtime}`,
          thr.cwd ? `目录：${thr.cwd}` : '',
          thr.branch ? `分支：${thr.branch}${thr.dirty ? `（${thr.dirty} 处未提交）` : ''}` : '',
        ].filter(Boolean).join('\n'),
        status: todoStatus,
        priority: thr.status === 'needs_you' ? 'p0' : 'p1',
        ...(thr.bot_ref ? { assignee: { kind: 'bot', ref: thr.bot_ref } } : { assignee: { kind: 'me' } }),
        tags: ['Herdr', thr.runtime].slice(0, 8),
        project_ref: projectRef,
        section_ref: `sec_${slug}_run`,
        props: {
          thread_ref: thr.thread_ref,
          ...(thr.branch ? { branch: thr.branch } : {}),
          ...(typeof thr.dirty === 'number' ? { dirty: thr.dirty } : {}),
        },
        review_needed: thr.status === 'reported',
        artifact_refs: [],
        blocked_by: [],
        source: 'bot',
        revision: 1,
        created_at: nowIso,
        updated_at: nowIso,
      };
      control.store.todos.set(todoRef, item);
      createdTodos.push(item);
    }
  }
  if (createdProjects.length > 0 || createdTodos.length > 0) {
    control.store.emit('todo.herdr_synced', 'herdr', { owner_ref: owner }, {
      projects: createdProjects.length,
      todos: createdTodos.length,
    });
  }
  return { projects: createdProjects, todos: createdTodos, source: 'live_threads' };
}

/** 运行时起步 Bot：对应运行时已启用且 bot 不存在时补一个，已有的绝不改动。 */
export const RUNTIME_STARTER_BOTS = [
  {
    bot_ref: 'bot_dsh_coder',
    runtime_ref: 'rt_dsh',
    enable_env: 'PA_RUNTIME_DSH',
    display_name: 'DeepSeek 编码助手',
    role_summary: '经 ACP 驱动本机 dsh（DeepSeek）：读代码、跑命令、改文件，工具调用与计划会实时出现在对话里。',
    avatar_hue: 222,
  },
] as const;

export function ensureRuntimeStarterBots(control: ControlPlane, owner: string, env: Record<string, string | undefined> = process.env): string[] {
  const added: string[] = [];
  for (const s of RUNTIME_STARTER_BOTS) {
    if (env[s.enable_env] !== '1' || control.store.bots.has(s.bot_ref)) continue;
    const bot = control.upsertMigratedBot(owner, { bot_ref: s.bot_ref, display_name: s.display_name, role_summary: s.role_summary, job: 'custom', runtime_ref: s.runtime_ref });
    bot.avatar_hue = s.avatar_hue;
    bot.status_note = `运行时 ${s.runtime_ref}，首次对话时拉起。`;
    added.push(s.bot_ref);
  }
  return added;
}
