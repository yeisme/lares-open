import * as React from 'react'
import { PlusIcon, StarIcon, XIcon } from 'lucide-react'
import { FOCUS_RING, cn } from './primitives'

type Stars = 0 | 1 | 2 | 3 | 4 | 5
const stars = [1, 2, 3, 4, 5] as const
const control = 'cursor-pointer rounded-sm disabled:cursor-not-allowed disabled:opacity-50'

export function StarRating({ value, onChange, disabled, size = 'md', label, testId }: {
  value: Stars; onChange?: (value: Stars) => void; disabled?: boolean; size?: 'sm' | 'md'; label: string; testId?: string
}) {
  const inactive = disabled || !onChange
  return (
    <div role="radiogroup" aria-label={label} data-testid={testId} className="inline-flex items-center gap-1" onKeyDown={(event) => {
      if (inactive || event.altKey || event.metaKey || event.ctrlKey) return
      let next: number
      if (/^[0-5]$/.test(event.key)) next = Number(event.key)
      else if (event.key === 'ArrowRight' || event.key === 'ArrowDown') next = value % 5 + 1
      else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') next = value > 1 ? value - 1 : 5
      else return
      event.preventDefault()
      event.stopPropagation()
      onChange?.(next as Stars)
      event.currentTarget.querySelectorAll('button')[Math.max(0, next - 1)]?.focus()
    }}>
      {stars.map((star) => (
        <button key={star} type="button" role="radio" aria-checked={value === star} aria-label={star + ' 星'}
          tabIndex={star === (value || 1) ? 0 : -1} disabled={inactive}
          onClick={() => onChange?.(star === value ? 0 : star)} className={cn(control, FOCUS_RING, 'p-0.5 text-brand')}>
          <StarIcon aria-hidden="true" className={cn(size === 'sm' ? 'size-3' : 'size-4', star <= value && 'fill-current')} />
        </button>
      ))}
      {value > 0 && !inactive && <button type="button" aria-label="清除评分" onClick={() => onChange?.(0)} className={cn(control, FOCUS_RING, 'p-0.5')}><XIcon className="size-3" /></button>}
    </div>
  )
}

export function PaletteStrip({ swatches, state, activeIndex, onPick, testId }: {
  swatches: readonly { hsl: readonly [number, number, number]; weight?: number }[]
  state: 'ready' | 'empty' | 'pending' | 'locked'; activeIndex?: number; onPick?: (index: number) => void; testId?: string
}) {
  const labels = { empty: '暂无调色板', pending: '正在采样', locked: '锁屏遮蔽' }
  return (
    <div data-testid={testId} data-palette-state={state} className="flex min-h-6 overflow-hidden rounded-sm">
      {state !== 'ready' ? <span className="text-xs text-muted-foreground">{labels[state]}</span> : swatches.map(({ hsl: [h, s, l], weight }, index) => {
        const style = { backgroundColor: 'hsl(' + h + ' ' + s + '% ' + l + '%)', flexGrow: weight ?? 1 }
        const label = '色样 ' + (index + 1)
        return onPick ? <button key={index} type="button" aria-label={label} aria-pressed={activeIndex === index} onClick={() => onPick(index)} style={style} className="min-w-5 cursor-pointer focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring aria-pressed:ring-2 aria-pressed:ring-inset aria-pressed:ring-foreground" />
          : <span key={index} role="img" aria-label={label} style={style} />
      })}
    </div>
  )
}

export function HistogramPlot({ r, g, b, luma, mode, shadowClipRatio = 0, highlightClipRatio = 0, ariaSummary, height = 80, testId }: {
  r: ArrayLike<number>; g: ArrayLike<number>; b: ArrayLike<number>; luma: ArrayLike<number>; mode: 'rgb' | 'luma'
  shadowClipRatio?: number; highlightClipRatio?: number; ariaSummary: string; height?: number; testId?: string
}) {
  const channels = mode === 'rgb' ? [[r, 'text-danger'], [g, 'text-success'], [b, 'text-brand']] as const : [[luma, 'text-foreground']] as const
  const peak = Math.max(1, ...channels.flatMap(([values]) => Array.from(values).slice(0, 64)))
  return (
    <div data-testid={testId}>
      <svg role="img" aria-label={ariaSummary} viewBox="0 0 63 40" preserveAspectRatio="none" style={{ height }} className="w-full rounded-sm bg-muted">
        {channels.map(([values, color]) => <path key={color} d={Array.from(values).slice(0, 64).map((n, i) => (i ? 'L' : 'M') + i + ' ' + (40 - 39 * n / peak)).join(' ')} stroke="currentColor" fill="none" vectorEffect="non-scaling-stroke" className={color} />)}
      </svg>
      <div className="flex flex-wrap gap-2 text-xs text-muted-foreground">
        {shadowClipRatio >= 0.02 && <span>暗部裁切 {(shadowClipRatio * 100).toFixed(1)}%（近似）</span>}
        {highlightClipRatio >= 0.02 && <span>高光裁切 {(highlightClipRatio * 100).toFixed(1)}%（近似）</span>}
      </div>
    </div>
  )
}

type PocketProps = {
  name: string; count: number; hue: number; dropState?: 'idle' | 'over' | 'invalid'; onOpen?: () => void
  dropHandlers?: Pick<React.HTMLAttributes<HTMLDivElement>, 'onDragEnter' | 'onDragOver' | 'onDragLeave' | 'onDrop'>; testId?: string
}
const pocketState = 'data-[drop-state=over]:ring-2 data-[drop-state=over]:ring-pocket data-[drop-state=invalid]:ring-1 data-[drop-state=invalid]:ring-danger'

export function PocketTile({ name, count, hue, previews, dropState = 'idle', onOpen, menu, dropHandlers, testId }: PocketProps & {
  previews: readonly { key: string; src: string; alt: string }[]; menu?: React.ReactNode
}) {
  return (
    <div {...dropHandlers} data-testid={testId} data-drop-state={dropState} style={{ '--pocket-hue': hue } as React.CSSProperties}
      className={cn('relative w-32 shrink-0 rounded-[var(--asset-radius,4px)]', pocketState)}>
      <button type="button" onClick={onOpen} className={cn('group flex w-full cursor-pointer flex-col gap-1 rounded-[var(--asset-radius,4px)] text-left', FOCUS_RING)}>
        <span className="relative flex h-16 w-full items-start justify-center overflow-hidden rounded-[var(--asset-radius,4px)] bg-pocket-soft pt-1 reduce-transparency:bg-card">
          {previews.slice(0, 3).map(({ key, src, alt }, index) => <img key={key} src={src} alt={alt} loading="lazy" decoding="async"
            style={{ rotate: index === 0 ? '-6deg' : index === 2 ? '6deg' : undefined }}
            className="h-12 w-8 rounded-sm bg-card object-cover shadow-lift transition-transform group-hover:-translate-y-0.5 motion-reduce:transition-none motion-reduce:group-hover:translate-y-0 reduce-transparency:shadow-none" />)}
          <span className="absolute right-1 bottom-1 rounded-sm bg-card px-1 text-xs tabular-nums">{count}</span>
        </span>
        <span className="w-full truncate px-1 text-xs font-medium">{name}</span>
      </button>
      {menu && <div className="absolute top-1 right-1">{menu}</div>}
    </div>
  )
}

export function PocketCapsule({ name, count, hue, dropState = 'idle', onOpen, dropHandlers, testId }: PocketProps) {
  return (
    <div {...dropHandlers} data-testid={testId} data-drop-state={dropState} style={{ '--pocket-hue': hue } as React.CSSProperties}
      className={cn('shrink-0 rounded-full', pocketState)}>
      <button type="button" onClick={onOpen} className={cn('inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-full border border-pocket-ring bg-pocket-soft px-2 text-xs reduce-transparency:border-pocket reduce-transparency:bg-card', FOCUS_RING)}>
        <span aria-hidden="true" className="size-2 rounded-full bg-pocket" />
        <span className="max-w-32 truncate">{name}</span><span className="tabular-nums text-muted-foreground">{count}</span>
      </button>
    </div>
  )
}

export function RangeField({ label, min, max, step = 1, value, onInput, onCommit, onReset, format = String, disabled, testId }: {
  label: string; min: number; max: number; step?: number; value: number; onInput: (value: number) => void
  onCommit: (value: number) => void; onReset?: () => void; format?: (value: number) => string; disabled?: boolean; testId?: string
}) {
  return (
    <label className="flex min-w-0 items-center gap-2 text-xs">
      <span>{label}</span>
      <input type="range" data-testid={testId} aria-label={label} aria-valuetext={format(value)} min={min} max={max} step={step} value={value} disabled={disabled}
        onChange={(event) => onInput(event.currentTarget.valueAsNumber)}
        onPointerUp={(event) => onCommit(event.currentTarget.valueAsNumber)}
        onKeyUp={(event) => { if (['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End'].includes(event.key)) onCommit(event.currentTarget.valueAsNumber) }}
        onBlur={(event) => onCommit(event.currentTarget.valueAsNumber)} onDoubleClick={onReset}
        onKeyDown={(event) => {
          if (event.key !== 'PageUp' && event.key !== 'PageDown') return
          event.preventDefault()
          onInput(Math.min(max, Math.max(min, value + (event.key === 'PageUp' ? 4 : -4) * step)))
        }} className="min-w-0 flex-1 cursor-pointer accent-brand focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed" />
      <span className="shrink-0 tabular-nums text-muted-foreground">{format(value)}</span>
    </label>
  )
}

export function SegmentedControl<T extends string>({ label, value, options, onChange, testIdPrefix }: {
  label: string; value: T; options: readonly { id: T; label: string; hint?: string; disabled?: boolean }[]; onChange: (value: T) => void; testIdPrefix?: string
}) {
  const name = React.useId()
  return (
    <div role="radiogroup" aria-label={label} className="flex flex-wrap gap-1 rounded-sm bg-muted p-0.5">
      {options.map(({ id, label: text, hint, disabled }) => (
        <label key={id} title={hint} className="relative cursor-pointer rounded-sm px-2 py-1 text-xs has-checked:bg-card has-focus-visible:ring-2 has-focus-visible:ring-ring has-disabled:cursor-not-allowed has-disabled:opacity-50">
          <input type="radio" className="sr-only" name={name} value={id} checked={value === id} disabled={disabled}
            data-testid={testIdPrefix ? testIdPrefix + '-' + id : undefined} onChange={() => onChange(id)} />{text}
        </label>
      ))}
    </div>
  )
}

export function TagChips({ tags, suggestions, onAdd, onRemove, max = 8, disabled, testId }: {
  tags: readonly string[]; suggestions?: readonly { tag: string; source: string }[]; onAdd?: (tag: string) => void
  onRemove?: (tag: string) => void; max?: number; disabled?: boolean; testId?: string
}) {
  const [draft, setDraft] = React.useState('')
  const canAdd = !disabled && !!onAdd && tags.length < max
  return (
    <div data-testid={testId} className="flex flex-wrap items-center gap-1 text-xs">
      {tags.map((tag) => <span key={tag} className="inline-flex items-center gap-1 rounded-sm bg-muted px-1.5 py-1">
        {tag}{onRemove && <button type="button" disabled={disabled} aria-label={'移除标签 ' + tag} onClick={() => onRemove(tag)} className={cn(control, FOCUS_RING)}><XIcon className="size-3" /></button>}
      </span>)}
      {onAdd && <input aria-label="添加标签" placeholder="添加标签" value={draft} disabled={!canAdd} onChange={(event) => setDraft(event.target.value)}
        onKeyDown={(event) => {
          if (event.key !== 'Enter' || event.nativeEvent.isComposing || !canAdd || !draft.trim()) return
          event.preventDefault()
          onAdd(draft.trim())
          setDraft('')
        }} className="w-24 rounded-sm border border-hairline bg-card px-1.5 py-1 focus-visible:ring-2 focus-visible:ring-ring" />}
      {onAdd && suggestions?.filter(({ tag }) => !tags.includes(tag)).map(({ tag, source }) => (
        <button key={tag} type="button" title={source} disabled={!canAdd} onClick={() => onAdd(tag)} className={cn(control, FOCUS_RING, 'inline-flex items-center gap-1 border border-dashed border-hairline px-1.5 py-1')}>
          <PlusIcon className="size-3" />{tag}
        </button>
      ))}
    </div>
  )
}
