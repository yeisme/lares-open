/**
 * 全站顶栏 / 工具栏高度节奏与触控行高常量（字面量以便 Tailwind 扫描）。
 * 冻结档位：xs=28px / sm=32px / md=36px / lg>=48px / touch>=44px。
 */
export const BAR = {
  xs: 'h-7',
  sm: 'h-8',
  md: 'h-9',
  lg: 'min-h-12',
} as const

export const TOUCH_ROW = 'min-h-11' as const
