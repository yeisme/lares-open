import type { ProductRunItem, RunStepItem, RunStepKind, RunStepSource, RunStepStatus } from '@pa/contracts'

/**
 * 工作进程回放模型：把 Run 步骤（安全摘要）排成时间轴上的块。
 * 唯一派生入口；页面不各自推导。步骤全部完成 ≠ Run 成功 ≠ Goal 完成，这里也不给出任何「完成度」结论。
 */

export interface ReplayBlock {
  stepRef: string
  runRef: string
  seq: number
  kind: RunStepKind
  title: string
  status: RunStepStatus
  toolName?: string
  artifactRefs: string[]
  source: RunStepSource
  start: number
  end: number
  /** 运行中：右沿跟随 now */
  live: boolean
}

export interface ReplayTrack {
  runRef: string
  label: string
  depth: number
  runStatus: string
  blocks: ReplayBlock[]
  /** hermes = 运行时上报；synth = 只有控制面合成段；none = 没有步骤 */
  provenance: 'hermes' | 'synth' | 'mixed' | 'none'
}

export interface RunReplay {
  tracks: ReplayTrack[]
  start: number
  end: number
  live: boolean
  /** 主轨的步骤计数（只是计数，不是进度结论） */
  doneCount: number
  stepCount: number
  unknownCount: number
}

export interface ReplayInput {
  run: ProductRunItem
  steps: RunStepItem[]
}

const MIN_BLOCK_MS = 1000

function toBlocks(steps: RunStepItem[], now: number): ReplayBlock[] {
  return [...steps]
    .sort((a, b) => a.seq - b.seq)
    .map((s) => {
      const start = Date.parse(s.started_at)
      const parsedEnd = s.ended_at ? Date.parse(s.ended_at) : NaN
      const live = s.status === 'running'
      const end = live ? Math.max(now, start) : Number.isFinite(parsedEnd) ? parsedEnd : start
      return {
        stepRef: s.step_ref,
        runRef: s.run_ref,
        seq: s.seq,
        kind: s.kind,
        title: s.title,
        status: s.status,
        toolName: s.tool_name,
        artifactRefs: s.artifact_refs,
        source: s.source,
        start,
        end: Math.max(end, start + MIN_BLOCK_MS),
        live,
      }
    })
    .filter((b) => Number.isFinite(b.start))
}

function provenance(steps: RunStepItem[]): ReplayTrack['provenance'] {
  if (!steps.length) return 'none'
  const hermes = steps.some((s) => s.source === 'hermes')
  const synth = steps.some((s) => s.source !== 'hermes')
  return hermes && synth ? 'mixed' : hermes ? 'hermes' : 'synth'
}

function track(input: ReplayInput, depth: number, now: number): ReplayTrack {
  return {
    runRef: input.run.ref,
    label: input.run.parent_run_ref ? `subagent · ${input.run.role}` : `Run · ${input.run.role}`,
    depth,
    runStatus: input.run.status,
    blocks: toBlocks(input.steps, now),
    provenance: provenance(input.steps),
  }
}

/** 主轨 + 子轨（subagent 只排一层，按创建时间） */
export function buildRunReplay(main: ReplayInput, children: ReplayInput[], now: number = Date.now()): RunReplay {
  const tracks = [
    track(main, 0, now),
    ...[...children]
      .sort((a, b) => a.run.created_at.localeCompare(b.run.created_at))
      .map((c) => track(c, 1, now)),
  ]
  const blocks = tracks.flatMap((t) => t.blocks)
  const runStart = Date.parse(main.run.created_at)
  const start = blocks.length ? Math.min(...blocks.map((b) => b.start)) : Number.isFinite(runStart) ? runStart : now
  const live = blocks.some((b) => b.live)
  const end = blocks.length ? Math.max(...blocks.map((b) => b.end)) : start
  const own = main.steps
  return {
    tracks,
    start,
    end: Math.max(end, start + MIN_BLOCK_MS),
    live,
    doneCount: own.filter((s) => s.status === 'done').length,
    stepCount: own.length,
    unknownCount: own.filter((s) => s.status === 'unknown').length,
  }
}

/** 播放头所在时刻每条轨正在进行（或最近结束）的块 */
export function blocksAt(replay: RunReplay, t: number): Map<string, ReplayBlock | undefined> {
  const out = new Map<string, ReplayBlock | undefined>()
  for (const tr of replay.tracks) {
    const hit = tr.blocks.find((b) => b.start <= t && t < b.end) ?? [...tr.blocks].reverse().find((b) => b.end <= t)
    out.set(tr.runRef, hit)
  }
  return out
}

export const STEP_KIND_LABEL_ZH: Record<RunStepKind, string> = {
  plan: '计划',
  think: '思考',
  search: '搜索',
  read: '阅读',
  tool_call: '调用工具',
  write: '写作',
  approval_wait: '等你批准',
  handoff: '交接',
  subagent: '派生',
  output: '输出',
  unsupported: '未知步骤',
}

export const STEP_STATUS_LABEL_ZH: Record<RunStepStatus, string> = {
  running: '进行中',
  done: '已走完',
  failed: '失败',
  skipped: '已跳过',
  unknown: '待对账',
  unsupported: '未知状态',
}

export function formatDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return '—'
  const s = Math.round(ms / 1000)
  if (s < 60) return `${s} 秒`
  const m = Math.floor(s / 60)
  if (m < 60) return `${m} 分 ${s % 60} 秒`
  return `${Math.floor(m / 60)} 小时 ${m % 60} 分`
}
