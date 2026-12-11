/**
 * 设计令牌的 TS 真源（零 DOM 依赖）：颜色 light/dark、圆角、动效、字号阶梯、层级。
 * CSS 侧是 apps/web/src/styles/tailwind.css；apps/web/tests/unit/tokens.test.ts 逐值比对两边。
 */
export { light, dark } from './colors'
export type { ColorToken } from './colors'

/** 动效节奏（毫秒）：快 120=按下/勾选/芯片，中 200=形变/交叉淡化/面板宽度，慢 320=大块进场；统一 cubic-bezier(0.2, 0, 0, 1) */
export const motion = {
  fast: 140,
  base: 180,
  slow: 180,
  /** 与 CSS --ease-spring 同值 */
  easeSpring: 'cubic-bezier(0.2, 0, 0, 1)',
  /** 与 CSS --ease-snappy 同值（收敛为同一克制减速曲线，无过冲回弹） */
  easeSnappy: 'cubic-bezier(0.2, 0, 0, 1)',
} as const

/** 圆角阶梯（rem，收敛为 4–8px）：sm=4px（角标/小标），md/pill=6px（按钮/输入/标签），lg..3xl/float=8px（卡片/面板） */
export const radius = {
  sm: '0.25rem',
  md: '0.375rem',
  lg: '0.5rem',
  xl: '0.5rem',
  '2xl': '0.5rem',
  '3xl': '0.5rem',
  float: '0.5rem',
  pill: '0.375rem',
} as const

/** 字号阶梯：meta/display/title/hero 在 CSS 里自定义；其余是 Tailwind 默认值（这里登记，供其他端对齐） */
export const typeScale = {
  xs: { size: '12px', lineHeight: '1rem' },
  meta: { size: '13px', lineHeight: '1.25rem' },
  sm: { size: '14px', lineHeight: '1.25rem' },
  base: { size: '16px', lineHeight: '1.5rem' },
  xl: { size: '20px', lineHeight: '1.75rem' },
  display: { size: '28px', lineHeight: '2.25rem', letterSpacing: '-0.02em' },
  /** 页头大标题 */
  title: { size: '32px', lineHeight: '2.25rem', letterSpacing: '-0.03em' },
  /** 启动页、登录页、空状态的首屏标题 */
  hero: { size: '48px', lineHeight: '3.25rem', letterSpacing: '-0.045em' },
} as const

/** 层级（阴影）：control 药丸控件、e1 悬浮卡、e2 抬起、e3 键帽；取值来自颜色令牌里的 hudShadow* */
export const elevation = {
  control: 'hudShadowControl',
  e1: 'hudShadowFloat',
  e2: 'hudShadowLift',
  e3: 'hudShadowKey',
} as const

/** 密度两档：compact（默认，列表行 36px）/ comfortable；与 tailwind.css 的 :root 与 [data-density="comfortable"] 同源 */
export const density = {
  compact: { controlH: '2rem', rowH: '2.25rem', gapPage: '1.25rem', rowPy: '0.375rem', cardPad: '1rem' },
  comfortable: { controlH: '2.25rem', rowH: '2.75rem', gapPage: '1.75rem', rowPy: '0.625rem', cardPad: '1.25rem' },
} as const

/** 全站 8px 栅格间距与版式容器约束，供页面与组件统一引用 */
export const spacing = {
  gridPx: 8,
  xs: '0.25rem',
  sm: '0.5rem',
  md: '1rem',
  lg: '1.5rem',
  xl: '2rem',
  pagePadX: '1rem',
  pagePadTop: '0.5rem',
  pagePadBottom: '1.5rem',
  pageMaxWidth: '1480px',
} as const

/** 全站交互状态单一规格：键盘焦点环、禁用态、动效节奏与悬停模式 */
export const interaction = {
  focusRingClass: 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
  focusRingWidthPx: 2,
  disabledClass: 'disabled:cursor-not-allowed disabled:opacity-50',
  disabledOpacity: 0.5,
  hoverMode: 'surface-elevation',
  motionFastMs: 140,
  motionBaseMs: 180,
  motionEasing: 'cubic-bezier(0.2, 0, 0, 1)',
} as const
