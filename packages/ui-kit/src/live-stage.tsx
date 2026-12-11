import * as React from 'react'
import {
  WORKING_PROTECTED_BUBBLE,
  redactStageActor,
  type BotAppearance,
  type OrgArchetype,
  type StageActivity,
  type StageActor,
  type StageMode,
  type StageZone,
  type StationProp,
} from '@pa/contracts'
import { FOCUS_RING, HOVER_SURFACE, TRANSITION_FAST, cn } from './primitives'
import { MOTION, MOTION_EASE, prefersReducedMotion } from './motion'
import { Select } from './select'

/**
 * 实时舞台（assistant.live_stage.v1）：语义 SVG 等距剧场 + 六区。
 * 视觉是 SVG，交互是真按钮：每位成员一个 button（roving tabindex、Enter 激活），
 * 拖拽有键盘等价的「分配到…」菜单。动效走 WAAPI，减少动态效果时全部静止（淡入除外）。
 */

export const STAGE_ITEM_MIME = 'application/x-pa-stage-item'

export interface StageDragItem {
  kind: 'todo' | 'file' | 'message'
  id: string
  label: string
}

export interface LiveStageActor extends StageActor {
  name: string
  role?: string
  hue?: number
  appearance?: BotAppearance
  /** 工位陈设（来自 genome.station_prop）；只用于画桌上的小物件 */
  prop?: StationProp
}

export type StageIntent = 'open' | 'answer' | 'reconcile'

export interface LiveStageProps {
  actors: LiveStageActor[]
  mode: StageMode
  archetype?: OrgArchetype
  locked?: boolean
  /** 可被分配的事项；有它时才出现「分配到…」键盘入口 */
  assignable?: StageDragItem[]
  onActorActivate?: (actor: LiveStageActor, intent: StageIntent) => void
  onDropOnActor?: (actor: LiveStageActor, item: StageDragItem) => void
  onDropOnRoundtable?: (item: StageDragItem) => void
  className?: string
}

export const ZONE_LABEL: Record<StageZone, string> = {
  work_desks: '工作台',
  roundtable: '圆桌',
  needs_you_counter: '待你处理柜台',
  archive_shelf: '归档架',
  cozy_lounge: '休息区',
  reconcile_bay: '对账区',
}
export const ACTIVITY_LABEL: Record<StageActivity, string> = {
  typing: '工作中', reading: '阅读中', talking: '发言中', holding_sign: '举牌等你', archiving: '归档中',
  napping: '小憩', coffee: '喝咖啡', walking: '走动', reconciling: '待对账', idle: '空闲',
}
const ZONE_ORDER: StageZone[] = ['work_desks', 'roundtable', 'needs_you_counter', 'archive_shelf', 'cozy_lounge', 'reconcile_bay']

/** 等距网格：列 c、行 r -> 菱形中心（菱形半宽 TW=100、半高 TH=44，比 2:1 略扁，舞台更矮、人物相对更大） */
const TW = 100
const TH = 44
const ZONE_GRID: Record<StageZone, [number, number]> = {
  work_desks: [0, 0], roundtable: [1, 0], needs_you_counter: [2, 0], archive_shelf: [0, 1], cozy_lounge: [1, 1], reconcile_bay: [2, 1],
}
export function zoneCenter(zone: StageZone): { x: number; y: number } {
  const [c, r] = ZONE_GRID[zone]
  return { x: 200 + (c - r) * TW, y: TH + (c + r) * TH }
}
/** 脚底落点：人物以脚底（li 的 78% 高处）对齐座位，所以 dy 比脚底相对格心的偏移略正 */
const SEAT_OFFSETS: Array<[number, number]> = [[0, 10], [-38, 20], [38, 20], [-20, -2], [20, -2], [0, 30]]
/** 画布高：5 个半高的菱形网格 + 底下 12 的台面厚度；容器宽高比与百分比坐标都以它为准 */
const VB_W = 500
const SLAB = 12
const VB_H = TH * 5 + SLAB
/** 座位 -> 容器内百分比坐标（同一函数给测试与布局用） */
export function seatPosition(zone: StageZone, index: number): { left: number; top: number } {
  const c = zoneCenter(zone)
  const [dx, dy] = SEAT_OFFSETS[index % SEAT_OFFSETS.length] ?? [0, 0]
  return { left: ((c.x + dx) / VB_W) * 100, top: ((c.y + dy) / VB_H) * 100 }
}

export function intentFor(zone: StageZone): StageIntent {
  return zone === 'reconcile_bay' ? 'reconcile' : zone === 'needs_you_counter' ? 'answer' : 'open'
}

/** 地面色只用主题里的 team 色做很淡的一层，相邻两格交替深浅，读出格子而不靠描边堆线 */
const SKIN: Record<OrgArchetype, { floor: [string, string]; label: string }> = {
  company: { floor: ['fill-team-1/[0.16]', 'fill-team-1/[0.07]'], label: '现代办公室' },
  family: { floor: ['fill-team-2/[0.16]', 'fill-team-2/[0.07]'], label: '温馨客厅' },
  town: { floor: ['fill-team-3/[0.16]', 'fill-team-3/[0.07]'], label: '创作街区' },
}

const WAAPI: Partial<Record<StageActivity, { frames: Keyframe[]; duration: number }>> = {
  typing: { frames: [{ transform: 'translateY(0)' }, { transform: 'translateY(-1.5px)' }, { transform: 'translateY(0)' }], duration: 520 },
  talking: { frames: [{ transform: 'scale(1)' }, { transform: 'scale(1.06)' }, { transform: 'scale(1)' }], duration: 700 },
  holding_sign: { frames: [{ transform: 'rotate(-3deg)' }, { transform: 'rotate(3deg)' }], duration: 1400 },
  archiving: { frames: [{ transform: 'translateX(-2px)' }, { transform: 'translateX(2px)' }], duration: 1600 },
  napping: { frames: [{ transform: 'translateY(0)' }, { transform: 'translateY(2px)' }], duration: 3000 },
  coffee: { frames: [{ transform: 'translateY(0)' }, { transform: 'translateY(-2px)' }], duration: 1100 },
  walking: { frames: [{ transform: 'translateX(-3px)' }, { transform: 'translateX(3px)' }], duration: 900 },
  reconciling: { frames: [{ opacity: 1 }, { opacity: 0.6 }], duration: 1200 },
  idle: { frames: [{ transform: 'translateY(0)' }, { transform: 'translateY(-1px)' }], duration: 2400 },
}

/** 播放当前活动的骨架动画；减少动态效果 / 无 WAAPI 时静止。返回是否真的在播（供测试断言） */
export function useActivityMotion(ref: React.RefObject<SVGGElement | null>, activity: StageActivity): void {
  React.useEffect(() => {
    const el = ref.current
    const spec = WAAPI[activity]
    if (!el || !spec || typeof el.animate !== 'function' || prefersReducedMotion()) return
    const anim = el.animate(spec.frames, { duration: spec.duration, iterations: Infinity, direction: 'alternate', easing: MOTION_EASE })
    return () => anim.cancel()
  }, [ref, activity])
}

/** 参数化小人：外观取自 BotAppearance（头/身/耳/眼/配件/色相），姿态由 activity 驱动。线条一律 1.25，高光是同色相的淡白，不画硬描边 */
export function StageFigure({ actor, className }: { actor: Pick<LiveStageActor, 'activity' | 'appearance' | 'hue'>; className?: string }) {
  const ap = actor.appearance
  const hue = ap?.palette.hue ?? actor.hue ?? 214
  const bodyRef = React.useRef<SVGGElement | null>(null)
  useActivityMotion(bodyRef, actor.activity)
  const head = ap?.body.head ?? 'round'
  const torso = ap?.body.torso ?? 'capsule'
  const ears = ap?.body.ears ?? 'none'
  const eyes = ap?.face.eyes ?? 'dots'
  const acc = ap?.accessories ?? []
  const closedEyes = actor.activity === 'napping'
  return (
    <svg viewBox="0 0 40 56" className={cn('h-full w-full overflow-visible', className)} style={{ '--bot-hue': hue } as React.CSSProperties} aria-hidden="true" focusable="false">
      <ellipse cx="20" cy="52.5" rx="13" ry="3.2" className="fill-foreground/[0.14]" />
      <g ref={bodyRef} data-activity={actor.activity} style={{ transformOrigin: '20px 50px', transformBox: 'view-box' }}>
        <rect x="14.5" y="46" width="4.2" height="5" rx="2" className="fill-bot" />
        <rect x="21.3" y="46" width="4.2" height="5" rx="2" className="fill-bot" />
        {torso === 'box' ? <rect x="10" y="28" width="20" height="20" rx="4" className="fill-bot/[0.82]" />
          : torso === 'pear' ? <path d="M14 28 H26 C34 36 34 48 20 48 C6 48 6 36 14 28 Z" className="fill-bot/[0.82]" />
          : <rect x="11" y="28" width="18" height="20" rx="9" className="fill-bot/[0.82]" />}
        <path d="M14.2 34 C14.2 32 15.2 30.8 16.8 30.5" fill="none" className="stroke-brand-foreground/45" strokeWidth="1.5" strokeLinecap="round" />
        {ears === 'cat' ? <path d="M11 13 L13 4 L19 10 M29 13 L27 4 L21 10" className="fill-bot" /> : null}
        {ears === 'bear' ? <><circle cx="12" cy="9" r="3.5" className="fill-bot" /><circle cx="28" cy="9" r="3.5" className="fill-bot" /></> : null}
        {ears === 'antenna' ? <path d="M20 9 V2.5" className="stroke-bot" strokeWidth="1.8" strokeLinecap="round" /> : null}
        {head === 'box' ? <rect x="10" y="9" width="20" height="18" rx="4.5" className="fill-bot stroke-card" strokeWidth="1.6" />
          : head === 'capsule' ? <rect x="11" y="8" width="18" height="20" rx="9" className="fill-bot stroke-card" strokeWidth="1.6" />
          : head === 'bean' ? <path d="M11 20 C11 8 29 8 29 20 C29 28 24 28 20 26 C16 28 11 28 11 20 Z" className="fill-bot stroke-card" strokeWidth="1.6" />
          : <circle cx="20" cy="18" r="10" className="fill-bot stroke-card" strokeWidth="1.6" />}
        <path d="M13.5 13.5 C15 11.2 17.4 10.2 19.6 10.2" fill="none" className="stroke-brand-foreground/35" strokeWidth="1.6" strokeLinecap="round" />
        {closedEyes ? <path d="M14 18 Q16 20 18 18 M22 18 Q24 20 26 18" fill="none" className="stroke-brand-foreground" strokeWidth="1.5" strokeLinecap="round" />
          : eyes === 'arcs' ? <path d="M14 19 Q16 16 18 19 M22 19 Q24 16 26 19" fill="none" className="stroke-brand-foreground" strokeWidth="1.5" strokeLinecap="round" />
          : eyes === 'visor' ? <rect x="13" y="15.5" width="14" height="4.5" rx="2.25" className="fill-brand-foreground" />
          : eyes === 'bars' ? <><rect x="14" y="15" width="2.4" height="6" rx="1.2" className="fill-brand-foreground" /><rect x="23.6" y="15" width="2.4" height="6" rx="1.2" className="fill-brand-foreground" /></>
          : <><circle cx="16" cy="18" r="1.9" className="fill-brand-foreground" /><circle cx="24" cy="18" r="1.9" className="fill-brand-foreground" /></>}
        {acc.includes('headset') ? <path d="M10 18 C10 7 30 7 30 18" fill="none" className="stroke-foreground/80" strokeWidth="1.5" /> : null}
        {acc.includes('glasses') ? <><circle cx="16" cy="18" r="3.6" fill="none" className="stroke-foreground/80" strokeWidth="1.2" /><circle cx="24" cy="18" r="3.6" fill="none" className="stroke-foreground/80" strokeWidth="1.2" /></> : null}
        {acc.includes('hat') || acc.includes('cap') ? <path d="M10 12 C10 3 30 3 30 12 Z" className="fill-bot-soft stroke-bot" strokeWidth="1.2" /> : null}
        {actor.activity === 'holding_sign' ? (
          <g><path d="M29 30 L28 36" className="stroke-bot" strokeWidth="1.5" strokeLinecap="round" /><rect x="25" y="19" width="13" height="10.5" rx="2.5" className="fill-attention" /><path d="M31.5 21.8 V25.4 M31.5 27.2 V27.5" className="stroke-brand-foreground" strokeWidth="1.6" strokeLinecap="round" /></g>
        ) : null}
        {actor.activity === 'napping' ? <path aria-hidden="true" d="M29 3.5h6l-6 7h6" className="stroke-foreground/70" fill="none" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" /> : null}
        {actor.activity === 'coffee' ? <g><rect x="26" y="34" width="8" height="7" rx="1.75" className="fill-card stroke-foreground/70" strokeWidth="1" /><path d="M34 36 q3 0 0 3" fill="none" className="stroke-foreground/70" strokeWidth="1" /></g> : null}
        {actor.activity === 'archiving' ? <rect x="26" y="34" width="9" height="8" rx="1.5" className="fill-card stroke-foreground/70" strokeWidth="1" /> : null}
        {actor.activity === 'reconciling' ? <circle cx="31" cy="8" r="3" className="fill-warning" /> : null}
      </g>
    </svg>
  )
}

/** 打字机：减少动态效果时直接给全文 */
export function useTypewriter(text: string, enabled: boolean): string {
  const [n, setN] = React.useState(enabled ? 0 : text.length)
  React.useEffect(() => {
    if (!enabled || prefersReducedMotion()) { setN(text.length); return }
    setN(0)
    const t = window.setInterval(() => setN((v) => (v >= text.length ? (window.clearInterval(t), v) : v + 1)), 40)
    return () => window.clearInterval(t)
  }, [text, enabled])
  return text.slice(0, n)
}

export function readStageItem(dt: Pick<DataTransfer, 'getData'>): StageDragItem | null {
  try {
    const v = JSON.parse(dt.getData(STAGE_ITEM_MIME)) as Partial<StageDragItem>
    if (typeof v.id === 'string' && typeof v.label === 'string' && (v.kind === 'todo' || v.kind === 'file' || v.kind === 'message')) return { kind: v.kind, id: v.id, label: v.label }
  } catch { /* 不是舞台事项 */ }
  return null
}
export const hasStageItem = (dt: Pick<DataTransfer, 'types'> | null | undefined): boolean => Array.from(dt?.types ?? []).includes(STAGE_ITEM_MIME)

/** 等距长方体：中心 (x,y)、半宽 a / 半深 b、高 h；三个面各自一个语义色，描边只在顶面 */
function IsoBox({ x, y, a, b, h, top = 'fill-card', left = 'fill-foreground/[0.07]', right = 'fill-foreground/[0.13]' }: { x: number; y: number; a: number; b: number; h: number; top?: string; left?: string; right?: string }) {
  const T = [x - a + b, y - a / 2 - b / 2]
  const R = [x + a + b, y + a / 2 - b / 2]
  const B = [x + a - b, y + a / 2 + b / 2]
  const L = [x - a - b, y - a / 2 + b / 2]
  const pts = (ps: number[][]) => ps.map((q) => q.join(' ')).join(' L')
  const up = (q: number[]) => [q[0]!, q[1]! - h]
  return (
    <g>
      <path d={`M${pts([L, B, up(B), up(L)])} Z`} className={left} />
      <path d={`M${pts([B, R, up(R), up(B)])} Z`} className={right} />
      <path d={`M${pts([up(T), up(R), up(B), up(L)])} Z`} className={cn(top, 'stroke-border')} strokeWidth="0.8" strokeLinejoin="round" />
    </g>
  )
}

/** 桌面小物件：每种工位陈设一个很小的剪影（原点在桌面中心上方），只表达「这个人坐哪种桌」 */
function DeskProp({ prop, x }: { prop: StationProp; x: number }) {
  const y = -22
  return (
    <g transform={`translate(${x} ${y})`} data-desk-prop={prop}>
      {prop === 'coder_dual_screen' ? <><IsoBox x={-6} y={-6} a={6} b={1} h={9} top="fill-foreground/[0.20]" /><IsoBox x={7} y={-3} a={6} b={1} h={9} top="fill-foreground/[0.20]" /></> : null}
      {prop === 'scholar_bookshelf' ? <><IsoBox x={0} y={0} a={7} b={3} h={3} top="fill-team-3/40" /><IsoBox x={0} y={-3} a={6} b={3} h={3} top="fill-team-1/40" /><IsoBox x={0} y={-6} a={5} b={2.5} h={3} top="fill-card" /></> : null}
      {prop === 'artist_easel' ? <><path d="M-7 4 L0 -16 L7 4 M-4 -4 H4" className="stroke-foreground/50" strokeWidth="1.4" fill="none" strokeLinecap="round" /><rect x="-5" y="-12" width="10" height="7" rx="1" className="fill-team-2/50" /></> : null}
      {prop === 'family_bar' ? <><rect x="-5" y="-9" width="9" height="9" rx="2" className="fill-card stroke-foreground/45" strokeWidth="1.1" /><path d="M4 -7 q4 0 0 5" fill="none" className="stroke-foreground/45" strokeWidth="1.1" /><path d="M-2 -13 q2 -3 0 -5" fill="none" className="stroke-foreground/25" strokeWidth="1" strokeLinecap="round" /></> : null}
      {prop === 'town_stall' ? <><path d="M-9 -8 H9 L7 -15 H-7 Z" className="fill-team-3/50" /><path d="M-7 -8 V2 M7 -8 V2" className="stroke-foreground/45" strokeWidth="1.2" /></> : null}
      {prop === 'executive_desk' ? <><IsoBox x={0} y={-1} a={6} b={1.5} h={4} top="fill-primary/40" /><path d="M10 0 V-10 q-5 -2 -6 0" fill="none" className="stroke-foreground/50" strokeWidth="1.2" strokeLinecap="round" /></> : null}
    </g>
  )
}

/** 每区一组很克制的家具：只有体块和一两个细节，让人物是视觉主角 */
function ZoneProps({ zone, archetype, props = [] }: { zone: StageZone; archetype: OrgArchetype; props?: StationProp[] }) {
  const { x, y } = zoneCenter(zone)
  return (
    <g transform={`translate(${x} ${y}) scale(0.78)`} data-zone-props={zone}>
      {zone === 'work_desks' ? (
        <>
          <IsoBox x={0} y={-12} a={30} b={7} h={6} />
          {props.length === 0 ? <><IsoBox x={-12} y={-20} a={7} b={1.2} h={9} top="fill-foreground/[0.18]" /><IsoBox x={12} y={-20} a={7} b={1.2} h={9} top="fill-foreground/[0.18]" /></> : null}
          {props.slice(0, 3).map((pr, i) => <DeskProp key={pr} prop={pr} x={props.length === 1 ? 0 : -22 + i * (44 / Math.max(props.length - 1, 1))} />)}
        </>
      ) : null}
      {zone === 'roundtable' ? (
        <>
          <ellipse cx="0" cy="12" rx="42" ry="19" className="fill-foreground/[0.12]" />
          <ellipse cx="0" cy="6" rx="42" ry="19" className={cn(archetype === 'family' ? 'fill-team-2/20' : 'fill-card', 'stroke-border')} strokeWidth="0.8" />
          <ellipse cx="0" cy="6" rx="28" ry="12" className="fill-foreground/[0.04]" />
          {[[-56, 2], [56, 2], [-30, 28], [30, 28]].map(([dx, dy]) => <ellipse key={`${dx}${dy}`} cx={dx} cy={dy} rx="7" ry="3.5" className="fill-foreground/[0.14]" />)}
        </>
      ) : null}
      {zone === 'needs_you_counter' ? (
        <>
          <IsoBox x={0} y={-12} a={34} b={6} h={9} />
          <IsoBox x={20} y={-22} a={5} b={1.2} h={7} top="fill-attention/70" left="fill-attention/50" right="fill-attention/60" />
        </>
      ) : null}
      {zone === 'archive_shelf' ? (
        <>
          <IsoBox x={-6} y={-16} a={30} b={5} h={20} />
          <path d="M-36 -26 l30 -15 M-36 -33 l30 -15" className="stroke-border" strokeWidth="1" fill="none" />
          <IsoBox x={34} y={6} a={7} b={5} h={5} />
          <IsoBox x={34} y={0} a={6} b={4} h={4} top="fill-foreground/[0.10]" />
        </>
      ) : null}
      {zone === 'cozy_lounge' ? (
        <>
          <ellipse cx="0" cy="12" rx="46" ry="18" className="fill-team-2/[0.10]" />
          <IsoBox x={0} y={-8} a={30} b={8} h={6} top="fill-team-2/20" />
          <IsoBox x={0} y={-17} a={30} b={2} h={13} top="fill-team-2/25" />
          <circle cx="58" cy="-2" r="7" className="fill-success/30" />
          <rect x="55" y="4" width="6" height="7" rx="1.5" className="fill-foreground/[0.14]" />
        </>
      ) : null}
      {zone === 'reconcile_bay' ? (
        <>
          <IsoBox x={0} y={-10} a={30} b={7} h={5} top="fill-warning/[0.10]" />
          <IsoBox x={-12} y={-12} a={8} b={4} h={3} top="fill-card" />
          <IsoBox x={12} y={-12} a={8} b={4} h={3} top="fill-card" />
        </>
      ) : null}
    </g>
  )
}

/** 台面：六格菱形地面 + 前沿厚度。左 / 右两面深浅不同，立体感来自明暗而不是阴影 */
function Slab({ archetype }: { archetype: OrgArchetype }) {
  const skin = SKIN[archetype]
  const L = zoneCenter('archive_shelf')
  const B = zoneCenter('reconcile_bay')
  const R = zoneCenter('needs_you_counter')
  const lx = L.x - TW
  const rx = R.x + TW
  const by = B.y + TH
  return (
    <>
      <path d={`M${lx} ${L.y} L${B.x} ${by} L${B.x} ${by + SLAB} L${lx} ${L.y + SLAB} Z`} className="fill-foreground/[0.08]" />
      <path d={`M${B.x} ${by} L${rx} ${R.y} L${rx} ${R.y + SLAB} L${B.x} ${by + SLAB} Z`} className="fill-foreground/[0.15]" />
      {ZONE_ORDER.map((z) => {
        const { x, y } = zoneCenter(z)
        const [c, r] = ZONE_GRID[z]
        const d = `M${x - TW} ${y} L${x} ${y - TH} L${x + TW} ${y} L${x} ${y + TH} Z`
        return (
          <g key={z}>
            <path data-zone-floor={z} d={d} className="fill-card stroke-border" strokeWidth="0.8" strokeLinejoin="round" />
            <path d={d} className={z === 'reconcile_bay' ? 'fill-warning/[0.10]' : skin.floor[(c + r) % 2]} />
          </g>
        )
      })}
    </>
  )
}

function useNarrow(): boolean {
  const [narrow, setNarrow] = React.useState(() => typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia('(max-width: 820px)').matches)
  React.useEffect(() => {
    if (typeof window.matchMedia !== 'function') return
    const mq = window.matchMedia('(max-width: 820px)')
    const on = () => setNarrow(mq.matches)
    on()
    mq.addEventListener('change', on)
    return () => mq.removeEventListener('change', on)
  }, [])
  return narrow
}

function SpeakerPulse() {
  const ref = React.useRef<HTMLSpanElement | null>(null)
  React.useEffect(() => {
    const el = ref.current
    if (!el || typeof el.animate !== 'function' || prefersReducedMotion()) return
    const a = el.animate([{ transform: 'scale(0.9)', opacity: 0.7 }, { transform: 'scale(1.25)', opacity: 0 }], { duration: 1100, iterations: Infinity, easing: MOTION_EASE })
    return () => a.cancel()
  }, [])
  return <span ref={ref} aria-hidden="true" data-testid="speaker-pulse" className="pointer-events-none absolute inset-x-0 top-0 mx-auto h-14 w-10 rounded-full ring-2 ring-primary/60" />
}

function Bubble({ text, typewriter, tone, quiet = false }: { text: string; typewriter: boolean; tone: 'plain' | 'attention'; quiet?: boolean }) {
  const shown = useTypewriter(text, typewriter)
  return (
    <span aria-hidden="true" data-testid="stage-bubble" className={cn(quiet && 'invisible group-hover:visible group-focus-visible:visible', 'pointer-events-none absolute bottom-full left-1/2 mb-0.5 max-w-[8.5rem] -translate-x-1/2 truncate rounded-lg px-2 py-0.5 text-[11px] leading-tight shadow-sm ring-1', tone === 'attention' ? 'bg-card text-attention-text ring-attention' : 'bg-card text-card-foreground ring-float-ring')}>
      {shown}<span className="invisible">{text.slice(shown.length)}</span>
    </span>
  )
}

/**
 * 谁刚换了区：换区的人在 320ms 的位移里显示「走动」姿态（位移本身是 li 的 CSS 过渡）。
 * 首次渲染不走；减少动态效果时一个都不报，人直接站到新位置。
 */
function useWalking(items: LiveStageActor[]): Set<string> {
  const prev = React.useRef<Map<string, StageZone> | null>(null)
  const [walking, setWalking] = React.useState<Set<string>>(() => new Set())
  React.useEffect(() => {
    const now = new Map(items.map((a) => [a.bot_ref, a.zone] as const))
    const before = prev.current
    prev.current = now
    if (!before || prefersReducedMotion()) return
    const moved = items.filter((a) => before.has(a.bot_ref) && before.get(a.bot_ref) !== a.zone).map((a) => a.bot_ref)
    if (!moved.length) return
    setWalking(new Set(moved))
    const t = window.setTimeout(() => setWalking(new Set()), MOTION.slow + 40)
    return () => window.clearTimeout(t)
  }, [items])
  return walking
}

const ACTION_HINT: Record<StageIntent, string> = { open: '查看', answer: '回答或审批', reconcile: '对账' }

export function LiveStage({ actors, mode, archetype = 'company', locked = false, assignable = [], onActorActivate, onDropOnActor, onDropOnRoundtable, className }: LiveStageProps) {
  const narrow = useNarrow()
  const eff: StageMode = narrow ? 'strip' : mode
  const skin = SKIN[archetype]
  const items = React.useMemo(
    () =>
      [...actors]
        .sort((a, b) => ZONE_ORDER.indexOf(a.zone) - ZONE_ORDER.indexOf(b.zone) || a.seat.index - b.seat.index)
        .map((a): LiveStageActor => {
          const red = redactStageActor(a, locked).bubble
          const bubble = red ?? (locked && a.zone === 'work_desks' ? { text: WORKING_PROTECTED_BUBBLE, sensitivity: 'personal' as const, redacted_preview: WORKING_PROTECTED_BUBBLE } : undefined)
          const { bubble: _drop, ...rest } = a
          void _drop
          return { ...rest, ...(bubble ? { bubble } : {}) } as LiveStageActor
        }),
    [actors, locked],
  )
  // 同一区里按排序先后依次落座：mock / 控制面给的 seat.index 重复时人也不会叠在一起
  const seatOf = React.useMemo(() => {
    const used = new Map<StageZone, number>()
    const out = new Map<string, number>()
    for (const a of items) { const n = used.get(a.zone) ?? 0; out.set(a.bot_ref, n); used.set(a.zone, n + 1) }
    return out
  }, [items])
  const walking = useWalking(items)
  const [activeRef, setActiveRef] = React.useState<string | null>(null)
  const current = items.some((a) => a.bot_ref === activeRef) ? activeRef : (items[0]?.bot_ref ?? null)
  const btns = React.useRef(new Map<string, HTMLButtonElement>())
  const [drop, setDrop] = React.useState<string | null>(null)
  const [menu, setMenu] = React.useState(false)
  const [pickedItem, setPickedItem] = React.useState(0)
  const menuBtn = React.useRef<HTMLButtonElement | null>(null)

  const move = (to: number) => {
    const t = items[(to + items.length) % items.length]
    if (!t) return
    setActiveRef(t.bot_ref)
    btns.current.get(t.bot_ref)?.focus()
  }
  const onKeyDown = (e: React.KeyboardEvent) => {
    const idx = items.findIndex((a) => a.bot_ref === (e.target as HTMLElement).closest('[data-bot]')?.getAttribute('data-bot'))
    if (idx < 0) return
    const key = e.key
    if (key === 'ArrowRight' || key === 'ArrowDown') { e.preventDefault(); move(idx + 1) }
    else if (key === 'ArrowLeft' || key === 'ArrowUp') { e.preventDefault(); move(idx - 1) }
    else if (key === 'Home') { e.preventDefault(); move(0) }
    else if (key === 'End') { e.preventDefault(); move(items.length - 1) }
  }
  const closeMenu = () => { setMenu(false); menuBtn.current?.focus() }
  const chosen = assignable[Math.min(pickedItem, Math.max(assignable.length - 1, 0))]

  const actorProps = (a: LiveStageActor, strip = false) => {
    const intent = intentFor(a.zone)
    const bubble = a.bubble?.text
    // 可见文字（名字 + 角标 / 气泡）必须整段出现在可访问名里，读屏与语音控制才对得上
    const tag = strip ? (a.zone === 'reconcile_bay' ? '对账' : a.zone === 'needs_you_counter' ? '等你' : ACTIVITY_LABEL[a.activity]) : `${a.zone === 'reconcile_bay' ? '对账' : ''}${bubble ?? ''}`
    return {
      'data-bot': a.bot_ref,
      'data-zone': a.zone,
      'data-activity': a.activity,
      'data-intent': intent,
      'aria-label': `${a.name}${tag}，${ZONE_LABEL[a.zone]}，${ACTIVITY_LABEL[a.activity]}。按 Enter ${ACTION_HINT[intent]}`,
      tabIndex: a.bot_ref === current ? 0 : -1,
      ref: (el: HTMLButtonElement | null) => { if (el) btns.current.set(a.bot_ref, el); else btns.current.delete(a.bot_ref) },
      onFocus: () => setActiveRef(a.bot_ref),
      onClick: () => onActorActivate?.(a, intent),
      onDragOver: (e: React.DragEvent) => { if (onDropOnActor && hasStageItem(e.dataTransfer)) { e.preventDefault(); setDrop(a.bot_ref) } },
      onDragLeave: () => setDrop((d) => (d === a.bot_ref ? null : d)),
      onDrop: (e: React.DragEvent) => {
        const item = readStageItem(e.dataTransfer)
        setDrop(null)
        if (item && onDropOnActor) { e.preventDefault(); onDropOnActor(a, item) }
      },
    }
  }

  const assignMenu = menu && assignable.length ? (
    <div role="dialog" aria-label="分配事项" data-testid="stage-assign-menu" className="absolute right-0 top-full z-20 mt-1 w-64 rounded-lg bg-card p-2 text-xs shadow-lift ring-1 ring-float-ring" onKeyDown={(e) => { if (e.key === 'Escape') { e.stopPropagation(); closeMenu() } }}>
      <label className="mb-1 block text-muted-foreground" htmlFor="stage-assign-item">选择事项</label>
      <Select id="stage-assign-item" size="sm" variant="field" autoFocus className="mb-2 w-full" value={pickedItem} onChange={(e) => setPickedItem(Number(e.target.value))}>
        {assignable.map((it, i) => <option key={it.id} value={i}>{it.label}</option>)}
      </Select>
      <div className="mb-1 text-muted-foreground">分配给</div>
      <ul role="list" aria-label="分配目标" className="flex max-h-44 flex-col gap-0.5 overflow-y-auto">
        {onDropOnRoundtable ? <li><button type="button" className={cn('w-full cursor-pointer rounded-md px-2 py-2 text-left text-foreground hover:bg-selected', TRANSITION_FAST, FOCUS_RING)} onClick={() => { if (chosen) onDropOnRoundtable(chosen); closeMenu() }}>圆桌（交给 Lead 拆分）</button></li> : null}
        {onDropOnActor ? items.map((a) => <li key={a.bot_ref}><button type="button" className={cn('w-full cursor-pointer rounded-md px-2 py-2 text-left text-foreground hover:bg-selected', TRANSITION_FAST, FOCUS_RING)} onClick={() => { if (chosen) onDropOnActor(a, chosen); closeMenu() }}>{a.name}</button></li>) : null}
      </ul>
      <button type="button" className={cn('mt-1 cursor-pointer rounded-md px-2 py-2 text-muted-foreground hover:bg-selected', TRANSITION_FAST, FOCUS_RING)} onClick={closeMenu}>取消</button>
    </div>
  ) : null
  const assignBtn = assignable.length && (onDropOnActor || onDropOnRoundtable) ? (
    <button ref={menuBtn} type="button" aria-haspopup="dialog" aria-expanded={menu} data-testid="stage-assign-button" className={cn('inline-flex h-8 cursor-pointer items-center gap-2 rounded-md bg-card px-4 text-xs font-medium text-foreground shadow-sm ring-1 ring-float-ring hover:bg-selected', TRANSITION_FAST, FOCUS_RING)} onClick={() => setMenu((v) => !v)}>
      分配到…
    </button>
  ) : null

  const hint = <span id="stage-keys" className="sr-only">方向键切换成员，Enter 打开，可用「分配到」菜单代替拖拽。</span>

  if (eff === 'strip') {
    return (
      <section aria-label="实时舞台" data-testid="live-stage" data-mode="strip" data-locked={locked || undefined} data-archetype={archetype} className={cn('relative flex min-w-0 items-start gap-2', className)}>
        {hint}
        <ul role="list" aria-describedby="stage-keys" onKeyDown={onKeyDown} className={cn('flex min-w-0 flex-1 gap-2', mode === 'theater' ? 'flex-wrap py-0.5' : 'h-11 items-center overflow-x-auto')}>
          {items.map((a) => (
            <li key={a.bot_ref} className="shrink-0">
              <button type="button" {...actorProps(a, true)} data-testid={`stage-actor-${a.bot_ref}`} className={cn('flex h-10 cursor-pointer items-center gap-2 rounded-md bg-muted py-0.5 pl-2 pr-3 text-xs text-foreground', TRANSITION_FAST, HOVER_SURFACE, FOCUS_RING, drop === a.bot_ref && 'ring-2 ring-primary')}>
                <span className="block h-8 w-6 shrink-0"><StageFigure actor={a} /></span>
                <span className="max-w-[6rem] truncate font-medium">{a.name}</span>
                <span aria-hidden="true" className={cn('text-[11px]', a.zone === 'needs_you_counter' ? 'font-medium text-attention-text' : a.zone === 'reconcile_bay' ? 'font-medium text-foreground' : 'text-muted-foreground')}>{a.zone === 'reconcile_bay' ? '对账' : a.zone === 'needs_you_counter' ? '等你' : ACTIVITY_LABEL[a.activity]}</span>
              </button>
            </li>
          ))}
        </ul>
        <div className="relative shrink-0">{assignBtn}{assignMenu}</div>
      </section>
    )
  }

  const big = eff === 'theater'
  const compact = !big
  const deskProps = [...new Set(items.filter((x) => x.zone === 'work_desks' && x.prop).map((x) => x.prop!))]
  return (
    <section aria-label="实时舞台" data-testid="live-stage" data-mode={eff} data-locked={locked || undefined} data-archetype={archetype} className={cn('min-w-0', className)}>
      {hint}
      <div className="mx-auto mb-2 flex items-center gap-2 text-xs text-muted-foreground" style={{ width: `min(100%, ${big ? 960 : 520}px)` }} data-testid="stage-header">
        {big ? <><span className="text-sm font-medium text-foreground">{skin.label}</span><span aria-hidden="true">·</span><span>{actors.length} 位成员</span></> : null}
        <div className="relative ml-auto">{assignBtn}{assignMenu}</div>
      </div>
      <div className="relative mx-auto rounded-lg bg-surface-sunken" style={{ width: `min(100%, ${big ? 960 : 520}px)`, aspectRatio: `${VB_W} / ${VB_H}` }}>
        <svg viewBox={`0 0 ${VB_W} ${VB_H}`} className="absolute inset-0 h-full w-full" role="img" aria-label={`${skin.label}等距舞台，六个区域：${ZONE_ORDER.map((z) => ZONE_LABEL[z]).join('、')}`} focusable="false">
          <Slab archetype={archetype} />
          {ZONE_ORDER.map((z) => <ZoneProps key={z} zone={z} archetype={archetype} props={z === 'work_desks' ? deskProps : undefined} />)}
        </svg>
        {compact ? null : ZONE_ORDER.map((z) => {
          const { x, y } = zoneCenter(z)
          return <span key={z} aria-hidden="true" data-zone-label={z} className="pointer-events-none absolute -translate-x-1/2 rounded-sm bg-card px-2 text-xs font-medium leading-5 tracking-wide text-foreground/70" style={{ left: `${(x / VB_W) * 100}%`, top: `${((y + 33) / VB_H) * 100}%` }}>{ZONE_LABEL[z]}</span>
        })}
        <div
          data-testid="stage-zone-roundtable"
          aria-hidden="true"
          className={cn('absolute -translate-x-1/2 -translate-y-1/2 rounded-lg transition-colors duration-(--motion-fast) ease-(--ease-spring) motion-reduce:transition-none', drop === 'roundtable' && 'bg-primary/10 ring-2 ring-primary')}
          style={{ left: `${(zoneCenter('roundtable').x / VB_W) * 100}%`, top: `${((zoneCenter('roundtable').y + 4) / VB_H) * 100}%`, width: '28%', height: '24%' }}
          onDragOver={(e) => { if (onDropOnRoundtable && hasStageItem(e.dataTransfer)) { e.preventDefault(); setDrop('roundtable') } }}
          onDragLeave={() => setDrop((d) => (d === 'roundtable' ? null : d))}
          onDrop={(e) => {
            const item = readStageItem(e.dataTransfer)
            setDrop(null)
            if (item && onDropOnRoundtable) { e.preventDefault(); onDropOnRoundtable(item) }
          }}
        />
        <ul role="list" aria-describedby="stage-keys" onKeyDown={onKeyDown} className="absolute inset-0 m-0 list-none p-0">
          {items.map((a) => {
            const pos = seatPosition(a.zone, seatOf.get(a.bot_ref) ?? a.seat.index)
            const talking = a.zone === 'roundtable' && a.activity === 'talking'
            const isWalking = walking.has(a.bot_ref)
            // 小舞台里气泡会互相压住：只常显「等你」这类需要你注意的，其余悬停 / 聚焦才出现
            const quiet = !big && a.zone !== 'needs_you_counter'
            return (
              <li key={a.bot_ref} data-walking={isWalking || undefined} className="absolute -translate-x-1/2 -translate-y-[78%] transition-[left,top] duration-(--motion-slow) ease-(--ease-spring) motion-reduce:transition-none" style={{ left: `${pos.left}%`, top: `${pos.top}%` }}>
                <button type="button" {...actorProps(a)} data-testid={`stage-actor-${a.bot_ref}`} className={cn('group relative flex cursor-pointer flex-col items-center rounded-lg', FOCUS_RING, drop === a.bot_ref && 'ring-2 ring-primary')}>
                  <span className={cn('relative block', big ? 'h-[6.9rem] w-[4.9rem]' : 'h-14 w-10')}>
                    {talking ? <SpeakerPulse /> : null}
                    <StageFigure actor={isWalking ? { ...a, activity: 'walking' } : a} />
                  </span>
                  <span aria-hidden="true" className="-mt-0.5 max-w-[4.5rem] truncate rounded-sm bg-card px-1.5 text-[10px] font-medium leading-4 text-foreground shadow-sm ring-1 ring-float-ring">{a.name}</span>
                  {a.zone === 'reconcile_bay' ? <span aria-hidden="true" className="mt-0.5 rounded-sm bg-card px-1.5 text-[10px] leading-4 text-attention-text ring-1 ring-float-ring">对账</span> : null}
                  {a.bubble ? <Bubble quiet={quiet} text={a.bubble.text} typewriter={talking} tone={a.zone === 'needs_you_counter' ? 'attention' : 'plain'} /> : null}
                </button>
              </li>
            )
          })}
        </ul>
      </div>
    </section>
  )
}
