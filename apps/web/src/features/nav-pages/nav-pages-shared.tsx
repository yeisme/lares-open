import { useEffect, useState, type CSSProperties, type ReactNode } from 'react'
import { sanitizePackValue } from '@pa/contracts'
import { isExplicitMockMode } from '../../app/api-transport'
import { EmptyLiveState } from '../../primitives'

/**
 * Shared primitives for the six Left-Capsule navigation workspaces.
 *
 * Invariants:
 * - Rich interactive data is rendered ONLY in explicit mock mode (`?mode=mock`).
 *   Live mode is strictly Fail-Closed and never silently falls back to fake data.
 * - Zero hardcoded hex colors; every color goes through semantic design tokens.
 */

export type SnoozePreset = '15m' | '1h' | 'tomorrow'

export const SNOOZE_PRESETS: ReadonlyArray<{ id: SnoozePreset; label: string }> = [
  { id: '15m', label: '15m' },
  { id: '1h', label: '1h' },
  { id: 'tomorrow', label: '明日' },
]

/** Resolve mock mode: explicit override (tests) wins, otherwise read the live URL each render. */
export function useMockMode(override?: boolean): boolean {
  return override ?? isExplicitMockMode()
}

/** Stable `now` source: deterministic when `nowMs` is provided, otherwise ticks every `tickMs`. */
export function useNowMs(nowMs?: number, tickMs = 30_000): number {
  const [, setTick] = useState(0)
  useEffect(() => {
    if (nowMs !== undefined) return
    const id = setInterval(() => setTick((n) => n + 1), tickMs)
    return () => clearInterval(id)
  }, [nowMs, tickMs])
  return nowMs ?? Date.now()
}

export function formatCountdown(targetIso: string | null | undefined, nowMs: number): string {
  if (!targetIso) return '—'
  const target = Date.parse(targetIso)
  if (!Number.isFinite(target)) return '—'
  const diff = target - nowMs
  if (diff <= 0) return '待触发'
  const totalMinutes = Math.ceil(diff / 60_000)
  const days = Math.floor(totalMinutes / 1440)
  const hours = Math.floor((totalMinutes % 1440) / 60)
  const minutes = totalMinutes % 60
  if (days > 0) return `${days}d ${hours}h`
  if (hours > 0) return `${hours}h ${minutes}m`
  return `${minutes}m`
}

export function formatClock(iso: string): string {
  const t = Date.parse(iso)
  if (!Number.isFinite(t)) return '—'
  const d = new Date(t)
  const hh = String(d.getHours()).padStart(2, '0')
  const mm = String(d.getMinutes()).padStart(2, '0')
  return `${hh}:${mm}`
}

export function formatStamp(iso: string): string {
  const t = Date.parse(iso)
  if (!Number.isFinite(t)) return '—'
  const d = new Date(t)
  const mm = String(d.getMonth() + 1).padStart(2, '0')
  const dd = String(d.getDate()).padStart(2, '0')
  return `${mm}-${dd} ${formatClock(iso)}`
}

/** Compute the snooze deadline for a preset relative to `nowMs`. */
export function snoozeDeadline(preset: SnoozePreset, nowMs: number): string {
  if (preset === '15m') return new Date(nowMs + 15 * 60_000).toISOString()
  if (preset === '1h') return new Date(nowMs + 60 * 60_000).toISOString()
  const next = new Date(nowMs)
  next.setHours(9, 0, 0, 0)
  if (next.getTime() <= nowMs) next.setDate(next.getDate() + 1)
  return next.toISOString()
}

/**
 * Outbound DLP redaction. Reuses the control plane's own export sanitizer
 * (`sanitizePackValue`) so the tester reflects the real redaction rules.
 */
export function redactOutbound(text: string): string {
  return typeof text === 'string' ? String(sanitizePackValue(text)) : ''
}

export function countRedactions(input: string, output: string): number {
  return (output.match(/\[REDACTED[A-Z_]*\]/g) ?? []).length - (input.match(/\[REDACTED[A-Z_]*\]/g) ?? []).length
}

export const cardClass = 'rounded-lg border border-hairline bg-card shadow-hud-float'
export const panelClass = 'rounded-md border border-hairline bg-surface-raised'
export const inputClass =
  'h-8 w-full rounded-md border border-hairline bg-surface-raised px-2.5 text-xs text-foreground placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring'
export const selectClass = inputClass
export const btnPrimaryClass =
  'inline-flex h-8 items-center gap-1.5 rounded-md bg-brand px-3 text-xs font-medium text-brand-foreground transition-opacity hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50'
export const btnGhostClass =
  'inline-flex h-8 items-center gap-1.5 rounded-md bg-control px-3 text-xs font-medium text-foreground transition-colors hover:bg-control-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50'
export const btnOutlineClass =
  'inline-flex h-8 items-center gap-1.5 rounded-md border border-hairline bg-control px-3 text-xs font-medium text-foreground transition-colors hover:bg-control-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50'
export const btnDangerClass =
  'inline-flex h-8 items-center gap-1.5 rounded-md border border-destructive/40 bg-control px-3 text-xs font-medium text-destructive transition-colors hover:bg-control-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50'

export function chipClass(active: boolean): string {
  return `inline-flex h-7 items-center gap-1.5 whitespace-nowrap rounded-md border px-2.5 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
    active
      ? 'border-brand/40 bg-selected text-brand'
      : 'border-hairline bg-control text-muted-foreground hover:bg-control-hover hover:text-foreground'
  }`
}

/** `content-visibility: auto` keeps very long decks (30+ bots) cheap to render. Tailwind 4.3 has no utility for it yet. */
export const contentVisibilityAuto: CSSProperties = {
  contentVisibility: 'auto',
  containIntrinsicSize: 'auto 112px',
}

export interface CardProps {
  title: ReactNode
  subtitle?: ReactNode
  right?: ReactNode
  children: ReactNode
  className?: string
  testId?: string
  bodyClassName?: string
}

export function Card({ title, subtitle, right, children, className = '', testId, bodyClassName = '' }: CardProps) {
  return (
    <section data-testid={testId} className={`flex flex-col gap-3 p-4 ${cardClass} ${className}`}>
      <header className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <h2 className="text-sm font-semibold text-foreground">{title}</h2>
          {subtitle ? <p className="mt-0.5 text-xs text-muted-foreground">{subtitle}</p> : null}
        </div>
        {right ? <div className="flex flex-wrap items-center gap-2">{right}</div> : null}
      </header>
      <div className={`min-w-0 ${bodyClassName}`}>{children}</div>
    </section>
  )
}

export interface ChipProps {
  active: boolean
  onClick: () => void
  children: ReactNode
  testId?: string
  count?: number
}

export function Chip({ active, onClick, children, testId, count }: ChipProps) {
  return (
    <button
      type="button"
      data-testid={testId}
      aria-pressed={active}
      onClick={onClick}
      className={chipClass(active)}
    >
      <span>{children}</span>
      {count !== undefined ? (
        <span className="font-mono text-[11px] text-muted-foreground">{count}</span>
      ) : null}
    </button>
  )
}

export interface FailClosedNoticeProps {
  title: string
  description: string
  testId: string
  /** Optional extra real (non-fabricated) actions that remain valid in live mode, e.g. navigation buttons. */
  children?: ReactNode
}

/** Honest Fail-Closed surface for live mode: no fabricated rows, no silent mock fallback. */
export function FailClosedNotice({ title, description, testId, children }: FailClosedNoticeProps) {
  return (
    <div data-testid={testId} className="flex flex-col gap-4">
      <EmptyLiveState
        title={title}
        description={`${description}（Fail-Closed：未回退任何模拟数据；追加 ?mode=mock 可预览完整交互。）`}
      />
      {children}
    </div>
  )
}

export interface FieldProps {
  label: string
  htmlFor: string
  hint?: string
  children: ReactNode
}

export function Field({ label, htmlFor, hint, children }: FieldProps) {
  return (
    <label htmlFor={htmlFor} className="flex flex-col gap-1.5 text-xs text-muted-foreground">
      <span className="font-medium">{label}</span>
      {children}
      {hint ? <span className="text-[11px] text-muted-foreground">{hint}</span> : null}
    </label>
  )
}

export interface SearchInputProps {
  value: string
  onChange: (next: string) => void
  placeholder: string
  ariaLabel: string
  testId?: string
}

export function SearchInput({ value, onChange, placeholder, ariaLabel, testId }: SearchInputProps) {
  return (
    <input
      type="search"
      data-testid={testId}
      aria-label={ariaLabel}
      value={value}
      onChange={(e) => onChange(e.target.value)}
      placeholder={placeholder}
      className={`${inputClass} max-w-xs`}
    />
  )
}

export function matchesQuery(query: string, ...fields: Array<string | undefined | null>): boolean {
  const q = query.trim().toLowerCase()
  if (!q) return true
  return fields.some((f) => typeof f === 'string' && f.toLowerCase().includes(q))
}
