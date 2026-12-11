/// <reference types="bun" />
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { describe, expect, it } from 'bun:test'
import { dark, interaction, light, motion, radius, spacing } from '@pa/tokens'
import { renderToStaticMarkup } from 'react-dom/server'
import {
  ApprovalCard,
  BrandTile,
  Card,
  CopyButton,
  Button,
  CheckpointCard,
  CostStrip,
  DISABLED_STATE,
  EmptyState,
  ErrorState,
  FOCUS_RING,
  GlassPill,
  HOVER_SURFACE,
  Keycap,
  LoadingState,
  Meter,
  PAGE_MAX_W,
  PAGE_PAD,
  PageBar,
  PanelHeader,
  ResultSummary,
  Ring,
  StatusBadge,
  StepRail,
  TRANSITION_FAST,
  WorkspacePage,
  buttonVariants,
  type SharedStatus,
} from './index'

function parseHexRgb(hex: string): [number, number, number] {
  const clean = hex.startsWith('#') ? hex.slice(1) : hex
  expect(clean).toHaveLength(6)
  return [
    Number.parseInt(clean.slice(0, 2), 16),
    Number.parseInt(clean.slice(2, 4), 16),
    Number.parseInt(clean.slice(4, 6), 16),
  ]
}

function linearChannel(byte: number): number {
  const s = byte / 255
  return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
}

function relativeLuminance(hex: string): number {
  const [r, g, b] = parseHexRgb(hex)
  return 0.2126 * linearChannel(r) + 0.7152 * linearChannel(g) + 0.0722 * linearChannel(b)
}

function wcagContrast(fgHex: string, bgHex: string): number {
  const l1 = relativeLuminance(fgHex)
  const l2 = relativeLuminance(bgHex)
  const lightLum = Math.max(l1, l2)
  const darkLum = Math.min(l1, l2)
  return (lightLum + 0.05) / (darkLum + 0.05)
}

function walkTsFiles(dir: string, acc: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    if (entry === 'node_modules' || entry === 'dist') continue
    const full = join(dir, entry)
    if (statSync(full).isDirectory()) {
      walkTsFiles(full, acc)
    } else if (/\.(ts|tsx)$/.test(entry)) {
      acc.push(full)
    }
  }
  return acc
}

function resolveRepoRoot(): string {
  const candidate = resolve(import.meta.dir, '../../..')
  if (existsSync(join(candidate, 'apps/web/src/styles/tailwind.css'))) return candidate
  return process.cwd()
}

describe('design tokens convergence (P3)', () => {
  it('converges dark and light themes to 4 grayscale steps + 1px hairline border', () => {
    const darkSteps = [dark.bgBackground, dark.bgSidebar, dark.bgCard, dark.bgSurfaceRaised]
    expect(darkSteps.map(parseHexRgb)).toEqual([
      [0x0f, 0x12, 0x17],
      [0x14, 0x18, 0x20],
      [0x19, 0x1f, 0x28],
      [0x21, 0x28, 0x34],
    ])
    expect(new Set(darkSteps).size).toBe(4)
    expect(dark.bgSurfaceSunken).toBe(dark.bgBackground)
    expect(dark.bgBackdrop).toBe(dark.bgBackground)
    expect(dark.bgGlass).toBe(dark.bgCard)
    expect(dark.bgBubble).toBe(dark.bgCard)
    expect(dark.bgBoard).toBe(dark.bgSidebar)
    expect(dark.bgMuted).toBe(dark.bgSurfaceRaised)

    expect(parseHexRgb(dark.bgBorder)).toEqual([0x25, 0x2d, 0x3a])
    expect(dark.bgHairline).toBe(dark.bgBorder)
    expect(dark.bgGridLine).toBe(dark.bgBorder)
    expect(dark.bgGlassBorder).toBe(dark.bgBorder)
    expect(dark.bgBoardLine).toBe(dark.bgBorder)

    const lightSteps = [light.bgCard, light.bgBackground, light.bgSurfaceSunken, light.bgMuted]
    expect(lightSteps.map(parseHexRgb)).toEqual([
      [0xff, 0xff, 0xff],
      [0xfc, 0xfc, 0xfd],
      [0xf4, 0xf5, 0xf7],
      [0xec, 0xee, 0xf2],
    ])
    expect(new Set(lightSteps).size).toBe(4)
    expect(light.bgSurfaceRaised).toBe(light.bgCard)
    expect(light.bgSidebar).toBe(light.bgSurfaceSunken)
    expect(light.bgGlass).toBe(light.bgCard)
    expect(light.bgBackdrop).toBe(light.bgMuted)

    expect(parseHexRgb(light.bgBorder)).toEqual([0xe5, 0xe7, 0xec])
    expect(light.bgHairline).toBe(light.bgBorder)
    expect(light.bgGridLine).toBe(light.bgBorder)
    expect(light.bgGlassBorder).toBe(light.bgBorder)
    expect(light.bgBoardLine).toBe(light.bgBorder)
  })

  it('uses single system blue brand accent and >= 4.5:1 info/text contrast across all surfaces', () => {
    const systemBlue: [number, number, number] = [0x0a, 0x84, 0xff]
    expect(parseHexRgb(light.bgBrand)).toEqual(systemBlue)
    expect(parseHexRgb(light.bgAccent)).toEqual(systemBlue)
    expect(parseHexRgb(dark.bgBrand)).toEqual(systemBlue)
    expect(parseHexRgb(dark.bgAccent)).toEqual(systemBlue)

    expect(parseHexRgb(dark.bgInfo)).toEqual([0x64, 0xb5, 0xff])
    expect(parseHexRgb(light.bgInfo)).toEqual([0x00, 0x50, 0xaa])

    const darkSurfaces = [dark.bgBackground, dark.bgSidebar, dark.bgCard, dark.bgSurfaceRaised]
    for (const surface of darkSurfaces) {
      expect(wcagContrast(dark.bgInfo, surface)).toBeGreaterThanOrEqual(4.5)
      expect(wcagContrast(dark.bgForeground, surface)).toBeGreaterThanOrEqual(4.5)
      expect(wcagContrast(dark.bgMutedForeground, surface)).toBeGreaterThanOrEqual(4.5)
    }

    const lightSurfaces = [light.bgCard, light.bgBackground, light.bgSurfaceSunken, light.bgMuted]
    for (const surface of lightSurfaces) {
      expect(wcagContrast(light.bgInfo, surface)).toBeGreaterThanOrEqual(4.5)
      expect(wcagContrast(light.bgForeground, surface)).toBeGreaterThanOrEqual(4.5)
      expect(wcagContrast(light.bgMutedForeground, surface)).toBeGreaterThanOrEqual(4.5)
    }
  })

  it('constrains radius scale to 4-8px and motion tokens to 140/180ms cubic-bezier(0.2,0,0,1)', () => {
    for (const [key, value] of Object.entries(radius)) {
      const rem = Number.parseFloat(value)
      expect(value.endsWith('rem'), key).toBe(true)
      expect(rem * 16, key).toBeGreaterThanOrEqual(4)
      expect(rem * 16, key).toBeLessThanOrEqual(8)
    }
    expect(radius.sm).toBe('0.25rem')
    expect(radius.md).toBe('0.375rem')
    expect(radius.pill).toBe('0.375rem')
    expect(radius.float).toBe('0.5rem')

    expect(motion.fast).toBe(140)
    expect(motion.base).toBe(180)
    expect(motion.slow).toBe(180)
    expect(motion.easeSpring).toBe('cubic-bezier(0.2, 0, 0, 1)')
    expect(motion.easeSnappy).toBe('cubic-bezier(0.2, 0, 0, 1)')
  })

  it('removes blur glassmorphism, gradients, and overshoot bounce from tailwind.css and ui-kit source', () => {
    const root = resolveRepoRoot()
    const css = readFileSync(join(root, 'apps/web/src/styles/tailwind.css'), 'utf8')

    const glassMatch = css.match(/@utility glass \{[\s\S]*?\}/)
    expect(glassMatch?.[0]).toContain('backdrop-filter: none')
    expect(glassMatch?.[0]).not.toContain('blur(')

    const canvasMatch = css.match(/@utility bg-canvas \{[\s\S]*?\}/)
    expect(canvasMatch?.[0]).not.toContain('radial-gradient')

    const keyMatch = css.match(/@utility bg-key \{[\s\S]*?\}/)
    expect(keyMatch?.[0]).not.toContain('linear-gradient')

    expect(css).not.toContain('0.34, 1.56')
    expect(css).toContain(`--bg-info: ${dark.bgInfo};`)
    expect(css).toContain(`--bg-hairline: ${dark.bgHairline};`)

    const srcDir = join(root, 'packages/ui-kit/src')
    for (const file of walkTsFiles(srcDir)) {
      if (file.endsWith('design-system.test.tsx')) continue
      const content = readFileSync(file, 'utf8')
      expect(content, file).not.toContain('backdrop-blur')
      expect(content, file).not.toContain('bg-glass')
      expect(content, file).not.toContain('animate-pulse')
      expect(content, file).not.toContain('rounded-2xl')
      expect(content, file).not.toContain('rounded-3xl')
      expect(content, file).not.toMatch(/[✓✕✗⚠●○]/)
    }
  })
})

describe('ui-kit system primitives semantics and 8px grid', () => {
  it('renders StatusBadge on 8px grid with lucide icon and machine-readable semantics', () => {
    const expected: Record<SharedStatus, string> = {
      healthy: 'success',
      attention: 'warning',
      blocked: 'destructive',
      unknown: 'neutral',
    }
    for (const [status, tone] of Object.entries(expected) as Array<[SharedStatus, string]>) {
      const html = renderToStaticMarkup(<StatusBadge status={status} />)
      expect(html).toContain('data-component="status-badge"')
      expect(html).toContain(`data-status="${status}"`)
      expect(html).toContain(`data-tone="${tone}"`)
      expect(html).toContain('data-grid="8px"')
      expect(html).toContain('h-6')
      expect(html).toContain('px-2')
      expect(html).toContain('rounded-sm')
      expect(html).toContain('<svg')
    }
    expect(renderToStaticMarkup(<StatusBadge status="unknown" />)).toContain('未知，需对账')
  })

  it('renders PageBar without blur on unified 8px grid and 8px container radius', () => {
    const html = renderToStaticMarkup(
      <PageBar
        title="工作台"
        meta="3 条"
        tabs={<span>页签</span>}
        actions={<span>操作</span>}
        secondary={<span>二级筛选</span>}
      />,
    )
    expect(html).toContain('data-component="page-bar"')
    expect(html).toContain('data-grid="8px"')
    expect(html).toContain('min-h-12')
    expect(html).toContain('px-4')
    expect(html).toContain('py-2')
    expect(html).toContain('rounded-lg')
    expect(html).toContain('bg-card')
    expect(html).not.toContain('backdrop-blur')
  })

  it('renders EmptyState with lucide icon container instead of custom artwork', () => {
    const html = renderToStaticMarkup(
      <EmptyState title="暂无消息" hint="稍后查看" illustration="doc" compact={false} />,
    )
    expect(html).toContain('data-component="empty-state"')
    expect(html).toContain('data-illustration="doc"')
    expect(html).toContain('data-compact="false"')
    expect(html).toContain('data-grid="8px"')
    expect(html).toContain('size-10')
    expect(html).toContain('rounded-lg')
    expect(html).toContain('lucide-')
    expect(html).toContain('<svg')

    const noIconHtml = renderToStaticMarkup(
      <EmptyState title="空" illustration="none" compact />,
    )
    expect(noIconHtml).toContain('data-compact="true"')
    expect(noIconHtml).toContain('data-illustration="none"')
    expect(noIconHtml).not.toContain('<svg')
  })

  it('renders CostStrip with factual availability markers on 8px grid', () => {
    const unknownHtml = renderToStaticMarkup(<CostStrip />)
    expect(unknownHtml).toContain('data-component="cost-strip"')
    expect(unknownHtml).toContain('data-grid="8px"')
    expect(unknownHtml).toContain('data-tokens-known="false"')
    expect(unknownHtml).toContain('data-usd-known="false"')
    expect(unknownHtml).toContain('data-duration-known="false"')
    expect(unknownHtml).toContain('min-h-8')
    expect(unknownHtml).toContain('px-4')
    expect(unknownHtml).toContain('py-2')
    expect(unknownHtml).toContain('rounded-md')
    expect(unknownHtml).toContain('未知 tokens')
    expect(unknownHtml).toContain('$ 未知')
    expect(unknownHtml).toContain('时长未知')

    const knownHtml = renderToStaticMarkup(<CostStrip tokens={1200} estimatedUsd={0.42} durationSec={8} />)
    expect(knownHtml).toContain('data-tokens-known="true"')
    expect(knownHtml).toContain('data-usd-known="true"')
    expect(knownHtml).toContain('data-duration-known="true"')
  })

  it('renders ResultSummary, ApprovalCard, CheckpointCard, LoadingState, ErrorState, and GlassPill cleanly', () => {
    const summaryHtml = renderToStaticMarkup(
      <ResultSummary summary="已完成校验" process={<span>步骤记录</span>} />,
    )
    expect(summaryHtml).toContain('data-component="result-summary"')
    expect(summaryHtml).toContain('data-status="healthy"')
    expect(summaryHtml).toContain('data-expanded="false"')
    expect(summaryHtml).toContain('data-grid="8px"')
    expect(summaryHtml).toContain('rounded-lg')
    expect(summaryHtml).toContain('p-4')
    expect(summaryHtml).toContain('h-8')

    const approvalHtml = renderToStaticMarkup(<ApprovalCard title="待确认" />)
    expect(approvalHtml).toContain('data-component="approval-card"')
    expect(approvalHtml).toContain('data-grid="8px"')
    expect(approvalHtml).toContain('p-4')

    const checkpointHtml = renderToStaticMarkup(<CheckpointCard summary="已暂停" />)
    expect(checkpointHtml).toContain('data-component="checkpoint-card"')
    expect(checkpointHtml).toContain('data-grid="8px"')
    expect(checkpointHtml).toContain('p-4')

    const loadingHtml = renderToStaticMarkup(<LoadingState />)
    expect(loadingHtml).toContain('data-component="loading-state"')
    expect(loadingHtml).not.toContain('animate-pulse')
    expect(loadingHtml).toContain('animate-spin')

    const errorHtml = renderToStaticMarkup(<ErrorState description="请重试" />)
    expect(errorHtml).toContain('data-component="error-state"')
    expect(errorHtml).toContain('p-4')

    const pillHtml = renderToStaticMarkup(<GlassPill><span>项</span></GlassPill>)
    expect(pillHtml).toContain('data-component="glass-pill"')
    expect(pillHtml).toContain('rounded-md')
    expect(pillHtml).toContain('border-hairline')
    expect(pillHtml).not.toContain('glass ')
  })

  it('replaces percentage progress bars and text symbols with factual slots and lucide icons', () => {
    const meterHtml = renderToStaticMarkup(<Meter value={3} max={8} ariaLabel="已完成步骤" />)
    expect(meterHtml).toContain('data-component="meter"')
    expect(meterHtml).toContain('data-semantics="factual-ratio"')
    expect(meterHtml).toContain('data-value="3"')
    expect(meterHtml).toContain('data-max="8"')
    expect(meterHtml).toContain('grid-cols-8')
    expect(meterHtml).not.toContain('%')

    const indeterminateHtml = renderToStaticMarkup(<Meter indeterminate ariaLabel="进行中" />)
    expect(indeterminateHtml).toContain('data-semantics="indeterminate"')

    const ringHtml = renderToStaticMarkup(<Ring value={3} max={8} size="md" caption="阶段完成" />)
    expect(ringHtml).toContain('data-component="ring"')
    expect(ringHtml).toContain('data-semantics="factual-ratio"')
    expect(ringHtml).toContain('3/8')
    expect(ringHtml).not.toContain('%')

    const railHtml = renderToStaticMarkup(
      <StepRail
        ariaLabel="阶段"
        steps={[
          { label: '步骤一', status: 'done' },
          { label: '步骤二', status: 'blocked' },
          { label: '步骤三', status: 'pending' },
        ]}
      />,
    )
    expect(railHtml).toContain('data-component="step-rail"')
    expect(railHtml).toContain('rounded-sm')
    expect(railHtml).toContain('<svg')
    expect(railHtml).not.toMatch(/[✓✕✗⚠●○]/)
  })
})

describe('ui unification contracts (T-lares-ui-unify-a)', () => {
  it('snapshots 8px spacing tokens and unified page skeleton primitives', () => {
    expect(spacing).toEqual({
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
    })
    for (const key of ['sm', 'md', 'lg', 'xl', 'pagePadX', 'pagePadTop', 'pagePadBottom'] as const) {
      const px = Number.parseFloat(spacing[key]) * 16
      expect(px % spacing.gridPx, `${key}=${px}px`).toBe(0)
    }

    expect(PAGE_PAD).toBe('px-4 pb-6 pt-2')
    expect(PAGE_MAX_W).toBe('max-w-[1480px]')

    const pageHtml = renderToStaticMarkup(
      <WorkspacePage>
        <PanelHeader title="工作区" meta="2 条" />
      </WorkspacePage>,
    )
    expect(pageHtml).toContain('data-component="workspace-page"')
    expect(pageHtml).toContain('data-grid="8px"')
    expect(pageHtml).toContain('max-w-[1480px]')
    expect(pageHtml).toContain('gap-4')
    expect(pageHtml).toContain('data-component="panel-header"')
    expect(pageHtml).toContain('min-h-12')
    expect(pageHtml).toContain('px-4')
    expect(pageHtml).toContain('py-2')
  })

  it('enforces single focus ring, unified disabled state, surface hover, and 140/180ms cubic-bezier motion', () => {
    expect(interaction).toEqual({
      focusRingClass: 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
      focusRingWidthPx: 2,
      disabledClass: 'disabled:cursor-not-allowed disabled:opacity-50',
      disabledOpacity: 0.5,
      hoverMode: 'surface-elevation',
      motionFastMs: motion.fast,
      motionBaseMs: motion.base,
      motionEasing: motion.easeSpring,
    })

    expect(FOCUS_RING).toBe(interaction.focusRingClass)
    expect(DISABLED_STATE).toBe(interaction.disabledClass)
    expect(HOVER_SURFACE).toBe('hover:bg-control-hover')
    expect(TRANSITION_FAST).toContain('duration-(--motion-fast)')
    expect(TRANSITION_FAST).toContain('ease-(--ease-spring)')
    expect(TRANSITION_FAST).toContain('motion-reduce:transition-none')

    for (const sample of [
      buttonVariants(),
      renderToStaticMarkup(<Button>执行</Button>),
      renderToStaticMarkup(<Keycap>操作</Keycap>),
    ]) {
      expect(sample).toContain(FOCUS_RING)
      expect(sample).toContain(DISABLED_STATE)
      expect(sample).toContain('duration-(--motion-fast)')
      expect(sample).toContain('ease-(--ease-spring)')
      expect(sample).toContain('motion-reduce:transition-none')
      expect(sample).not.toContain('focus-visible:ring-offset-')
      expect(sample).not.toContain('disabled:pointer-events-none')
      expect(sample).not.toContain('disabled:opacity-45')
    }

    const root = resolveRepoRoot()
    const dirs = [join(root, 'packages/ui-kit/src'), join(root, 'apps/web/src/app-shell')]
    for (const dir of dirs) {
      for (const file of walkTsFiles(dir)) {
        if (file.endsWith('design-system.test.tsx')) continue
        const content = readFileSync(file, 'utf8')
        expect(content, file).not.toMatch(/focus-visible:ring-(?:4|info|destructive|primary|foreground|offset-)/)
        expect(content, file).not.toMatch(/disabled:(?:pointer-events-none|cursor-default|opacity-(?:30|35|40|45|60))/)
        expect(content, file).not.toMatch(/hover:(?:border-|scale-)/)
        expect(content, file).not.toMatch(/duration-(?:120|200)/)
        expect(content, file).not.toContain('ease-in-out')
        expect(content, file).not.toMatch(/easing:\s*['"]ease-out['"]/)
        expect(content.replaceAll('--ease-spring', ''), file).not.toMatch(/\bease-spring\b/)

        for (const [idx, line] of content.split('\n').entries()) {
          if (/\btransition-(?:\[|colors|transform|opacity|shadow|all)/.test(line)) {
            expect(line, `${file}:${idx + 1}`).toContain('motion-reduce:')
          }
        }
      }
    }
  })

  it('guarantees EmptyState, ErrorState, and LoadingState tri-state exports and machine-readable attributes', () => {
    expect(typeof EmptyState).toBe('function')
    expect(typeof ErrorState).toBe('function')
    expect(typeof LoadingState).toBe('function')

    const emptyHtml = renderToStaticMarkup(
      <EmptyState testId="tri-empty" title="没有待处理事项" hint="全部队列已清空" action={<Button>创建任务</Button>} />,
    )
    expect(emptyHtml).toContain('data-component="empty-state"')
    expect(emptyHtml).toContain('data-testid="tri-empty"')
    expect(emptyHtml).toContain('data-grid="8px"')
    expect(emptyHtml).toContain('创建任务')

    const loadingHtml = renderToStaticMarkup(<LoadingState testId="tri-loading" label="正在同步状态…" />)
    expect(loadingHtml).toContain('role="status"')
    expect(loadingHtml).toContain('data-component="loading-state"')
    expect(loadingHtml).toContain('data-testid="tri-loading"')
    expect(loadingHtml).toContain('data-grid="8px"')
    expect(loadingHtml).toContain('motion-reduce:animate-none')
    expect(loadingHtml).toContain('正在同步状态…')

    const errorHtml = renderToStaticMarkup(
      <ErrorState testId="tri-error" title="同步失败" description="请检查连接状态" action={<Button>重试</Button>} />,
    )
    expect(errorHtml).toContain('role="alert"')
    expect(errorHtml).toContain('data-component="error-state"')
    expect(errorHtml).toContain('data-testid="tri-error"')
    expect(errorHtml).toContain('data-grid="8px"')
    expect(errorHtml).toContain('同步失败')
    expect(errorHtml).toContain('重试')
  })
})

describe('asset library v2 primitives', () => {
  it('renders keyboard-addressable ratings, range and radio controls', async () => {
    const { StarRating, RangeField, SegmentedControl } = await import('./asset-library')
    const change = () => {}
    const html = renderToStaticMarkup(<>
      <StarRating label="评分" value={3} onChange={change} />
      <RangeField label="大小" min={120} max={360} value={180} onInput={change} onCommit={change} />
      <SegmentedControl label="圆角" value="micro" options={[{ id: 'micro', label: '微圆角' }]} onChange={change} />
    </>)
    expect(html).toContain('role="radiogroup"')
    expect(html).toContain('aria-label="3 星" tabindex="0"')
    expect(html).toContain('type="range"')
    expect(html).toContain('type="radio"')
  })

  it('renders drop states, a real color swatch, a named plot and removable tags', async () => {
    const { HistogramPlot, PaletteStrip, PocketCapsule, PocketTile, TagChips } = await import('./asset-library')
    const bins = new Uint32Array(64)
    const html = renderToStaticMarkup(<>
      <PocketTile name="海报" count={1} hue={42} previews={[]} dropState="over" />
      <PocketCapsule name="海报" count={1} hue={42} dropState="invalid" />
      <PaletteStrip state="ready" swatches={[{ hsl: [42, 50, 50] }]} />
      <HistogramPlot r={bins} g={bins} b={bins} luma={bins} mode="luma" ariaSummary="亮度直方图" />
      <TagChips tags={['海报']} onRemove={() => {}} />
    </>)
    expect(html).toContain('data-drop-state="over"')
    expect(html).toContain('data-drop-state="invalid"')
    expect(html).toContain('hsl(42 50% 50%)')
    expect(html).toContain('aria-label="亮度直方图"')
    expect(html).toContain('aria-label="移除标签 海报"')
    expect(html).not.toMatch(/#[\da-f]{3,8}\b/i)
  })

  it('Card is static by default and lifts only when interactive', () => {
    const stat = renderToStaticMarkup(<Card>a</Card>)
    const live = renderToStaticMarkup(<Card interactive>a</Card>)
    expect(stat).toContain('card-surface')
    expect(stat).not.toContain('card-interactive')
    expect(live).toContain('card-interactive')
    expect(live).not.toContain('card-surface')
  })

  it('CopyButton renders both icons with no hardcoded colors', () => {
    const html = renderToStaticMarkup(<CopyButton value="x" />)
    expect(html).toContain('data-component="copy-button"')
    expect(html).toContain('aria-label="复制"')
    expect(html.match(/<svg/g)).toHaveLength(2)
    expect(html).not.toMatch(/#[\da-f]{3,8}\b/i)
  })

  it('BrandTile renders inline currentColor svg for every brand without hex or CDN', () => {
    for (const name of ['aigora', 'claude', 'codex', 'gemini', 'ollama', 'herdr', 'github', 'vscode', 'terminal', 'typescript', 'markdown', 'pdf', 'image', 'video', 'audio'] as const) {
      const html = renderToStaticMarkup(<BrandTile name={name} />)
      expect(html).toContain(`data-brand="${name}"`)
      expect(html).toContain('stroke="currentColor"')
      expect(html).not.toMatch(/#[\da-f]{3,8}\b/i)
      expect(html.replaceAll('http://www.w3.org/2000/svg', '')).not.toMatch(/https?:/i)
    }
  })
})
