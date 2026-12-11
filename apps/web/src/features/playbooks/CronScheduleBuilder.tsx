import { useMemo, useState } from 'react'
import { CalendarClock, CheckCircle2 } from 'lucide-react'
import { CRON_PRESETS, type CronPreset } from './playbooks-mock-data'

export interface CronScheduleSpec {
  expression: string
  summaryZh: string
  summaryEn: string
  nextRuns: string[]
}

export interface CronScheduleBuilderProps {
  initialExpression?: string
  anchorIso?: string
  onSave?: (spec: CronScheduleSpec) => void
  className?: string
}

function parseCronField(
  token: string,
  min: number,
  max: number,
): Set<number> | null {
  const result = new Set<number>()
  const parts = token.split(',')
  for (const part of parts) {
    const trimmed = part.trim()
    if (!trimmed) return null
    if (trimmed === '*') {
      for (let i = min; i <= max; i++) result.add(i)
      continue
    }
    if (trimmed.startsWith('*/')) {
      const step = Number.parseInt(trimmed.slice(2), 10)
      if (!Number.isInteger(step) || step <= 0) return null
      for (let i = min; i <= max; i += step) result.add(i)
      continue
    }
    if (trimmed.includes('-')) {
      const [startRaw, endRaw] = trimmed.split('-')
      const start = Number.parseInt(startRaw, 10)
      const end = Number.parseInt(endRaw, 10)
      if (
        !Number.isInteger(start) ||
        !Number.isInteger(end) ||
        start < min ||
        end > max ||
        start > end
      ) {
        return null
      }
      for (let i = start; i <= end; i++) result.add(i)
      continue
    }
    const val = Number.parseInt(trimmed, 10)
    if (!Number.isInteger(val) || val < min || val > max) return null
    result.add(val)
  }
  return result.size > 0 ? result : null
}

export function describeCronExpression(expr: string): {
  valid: boolean
  summaryZh: string
  summaryEn: string
} {
  const fields = expr.trim().split(/\s+/)
  if (fields.length !== 5) {
    return {
      valid: false,
      summaryZh: '无效 Cron 表达式（需要 5 个字段：分 时 日 月 周）',
      summaryEn: 'Invalid cron expression (expected 5 fields)',
    }
  }
  const preset = CRON_PRESETS.find((p) => p.expression === fields.join(' '))
  if (preset) {
    return { valid: true, summaryZh: preset.summaryZh, summaryEn: preset.summaryEn }
  }
  const [minF, hourF, domF, monF, dowF] = fields
  const mins = parseCronField(minF, 0, 59)
  const hours = parseCronField(hourF, 0, 23)
  const doms = parseCronField(domF, 1, 31)
  const mons = parseCronField(monF, 1, 12)
  const dows = parseCronField(dowF, 0, 6)
  if (!mins || !hours || !doms || !mons || !dows) {
    return {
      valid: false,
      summaryZh: 'Cron 字段包含越界或非法语法',
      summaryEn: 'Cron field out of range or invalid syntax',
    }
  }
  return {
    valid: true,
    summaryZh: `自定义调度：分(${minF}) 时(${hourF}) 日(${domF}) 月(${monF}) 周(${dowF})`,
    summaryEn: `Custom schedule: min(${minF}) hour(${hourF}) dom(${domF}) mon(${monF}) dow(${dowF})`,
  }
}

export function computeNextCronRuns(
  expr: string,
  anchorDate: Date,
  count = 5,
): string[] {
  const fields = expr.trim().split(/\s+/)
  if (fields.length !== 5) return []
  const mins = parseCronField(fields[0], 0, 59)
  const hours = parseCronField(fields[1], 0, 23)
  const doms = parseCronField(fields[2], 1, 31)
  const mons = parseCronField(fields[3], 1, 12)
  const dows = parseCronField(fields[4], 0, 6)
  if (!mins || !hours || !doms || !mons || !dows) return []

  const results: string[] = []
  const cursor = new Date(anchorDate.getTime())
  cursor.setUTCSeconds(0, 0)
  cursor.setUTCMinutes(cursor.getUTCMinutes() + 1)

  const maxIterations = 60 * 24 * 35
  for (let i = 0; i < maxIterations && results.length < count; i++) {
    const m = cursor.getUTCMinutes()
    const h = cursor.getUTCHours()
    const dom = cursor.getUTCDate()
    const mon = cursor.getUTCMonth() + 1
    const dow = cursor.getUTCDay()
    if (mins.has(m) && hours.has(h) && doms.has(dom) && mons.has(mon) && dows.has(dow)) {
      results.push(cursor.toISOString().replace('.000Z', 'Z'))
    }
    cursor.setUTCMinutes(cursor.getUTCMinutes() + 1)
  }
  return results
}

const DEFAULT_ANCHOR_ISO = '2026-12-11T08:00:00Z'

export function CronScheduleBuilder({
  initialExpression = '*/15 * * * *',
  anchorIso = DEFAULT_ANCHOR_ISO,
  onSave,
  className = '',
}: CronScheduleBuilderProps) {
  const initialFields = initialExpression.trim().split(/\s+/)
  const [minute, setMinute] = useState(initialFields[0] ?? '*/15')
  const [hour, setHour] = useState(initialFields[1] ?? '*')
  const [dayOfMonth, setDayOfMonth] = useState(initialFields[2] ?? '*')
  const [month, setMonth] = useState(initialFields[3] ?? '*')
  const [dayOfWeek, setDayOfWeek] = useState(initialFields[4] ?? '*')
  const [savedNotice, setSavedNotice] = useState<string | null>(null)

  const expression = `${minute.trim()} ${hour.trim()} ${dayOfMonth.trim()} ${month.trim()} ${dayOfWeek.trim()}`
  const summary = useMemo(() => describeCronExpression(expression), [expression])
  const nextRuns = useMemo(() => {
    const anchor = new Date(anchorIso)
    return computeNextCronRuns(expression, Number.isNaN(anchor.getTime()) ? new Date() : anchor, 5)
  }, [expression, anchorIso])

  function applyPreset(preset: CronPreset) {
    const [m, h, dom, mon, dow] = preset.expression.split(' ')
    setMinute(m)
    setHour(h)
    setDayOfMonth(dom)
    setMonth(mon)
    setDayOfWeek(dow)
    setSavedNotice(null)
  }

  function handleSave() {
    if (!summary.valid) return
    onSave?.({
      expression,
      summaryZh: summary.summaryZh,
      summaryEn: summary.summaryEn,
      nextRuns,
    })
    setSavedNotice(`已保存调度规则：${expression}`)
  }

  return (
    <section
      data-testid="cron-schedule-builder"
      className={`flex flex-col gap-4 rounded-lg border border-hairline bg-card p-4 shadow-hud-float ${className}`}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <CalendarClock className="h-4 w-4 text-brand" aria-hidden="true" />
          <div>
            <h2 className="text-sm font-semibold text-foreground">
              5-Field Cron 定时调度构建器
            </h2>
            <p className="text-xs text-muted-foreground">
              预设模板、中英文语义摘要与确定性未来 5 次触发时间预览（UTC）。
            </p>
          </div>
        </div>

        <button
          type="button"
          data-testid="cron-save-button"
          disabled={!summary.valid}
          onClick={handleSave}
          className="inline-flex h-7 items-center gap-1.5 rounded-md bg-brand px-2.5 text-xs font-medium text-brand-foreground hover:opacity-90 disabled:opacity-40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
          <span>保存调度</span>
        </button>
      </div>

      <div className="flex flex-wrap items-center gap-1.5">
        {CRON_PRESETS.map((preset) => (
          <button
            key={preset.id}
            type="button"
            data-testid={`cron-preset-${preset.id}`}
            onClick={() => applyPreset(preset)}
            className={`rounded-md border px-2.5 py-1 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
              expression === preset.expression
                ? 'border-brand/40 bg-brand-soft text-brand'
                : 'border-hairline bg-surface-sunken text-muted-foreground hover:text-foreground'
            }`}
          >
            {preset.label}
          </button>
        ))}
      </div>

      <div className="grid grid-cols-5 gap-2">
        {[
          { label: '分 (Min)', value: minute, setter: setMinute, testId: 'cron-field-minute' },
          { label: '时 (Hour)', value: hour, setter: setHour, testId: 'cron-field-hour' },
          { label: '日 (DOM)', value: dayOfMonth, setter: setDayOfMonth, testId: 'cron-field-dom' },
          { label: '月 (Mon)', value: month, setter: setMonth, testId: 'cron-field-month' },
          { label: '周 (DOW)', value: dayOfWeek, setter: setDayOfWeek, testId: 'cron-field-dow' },
        ].map((field) => (
          <label key={field.testId} className="flex flex-col gap-1 text-xs">
            <span className="text-muted-foreground">{field.label}</span>
            <input
              type="text"
              data-testid={field.testId}
              value={field.value}
              onChange={(e) => {
                field.setter(e.target.value)
                setSavedNotice(null)
              }}
              className="h-8 rounded-md border border-hairline bg-surface-raised px-2 text-center font-mono text-xs text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            />
          </label>
        ))}
      </div>

      <div
        data-testid="cron-human-summary"
        className={`rounded-md border px-3 py-2 text-xs ${
          summary.valid
            ? 'border-hairline bg-surface-raised text-foreground'
            : 'border-destructive/40 bg-destructive/10 text-destructive'
        }`}
      >
        <p className="font-medium">{summary.summaryZh}</p>
        <p className="mt-0.5 text-muted-foreground">{summary.summaryEn}</p>
      </div>

      <div className="flex flex-col gap-1.5">
        <span className="text-xs font-medium text-foreground">未来 5 次触发时间预览</span>
        {nextRuns.length === 0 ? (
          <p className="text-xs text-muted-foreground">无法计算触发时间，请检查 Cron 语法。</p>
        ) : (
          <ol
            data-testid="cron-next-runs"
            className="grid grid-cols-1 gap-1.5 sm:grid-cols-2"
          >
            {nextRuns.map((iso, idx) => (
              <li
                key={iso}
                className="flex items-center justify-between rounded border border-hairline bg-surface-sunken px-2.5 py-1 font-mono text-xs tabular-nums text-foreground"
              >
                <span className="text-muted-foreground">Run {idx + 1}</span>
                <span>{iso}</span>
              </li>
            ))}
          </ol>
        )}
      </div>

      {savedNotice ? (
        <p className="text-xs text-success" data-testid="cron-saved-notice">
          {savedNotice}
        </p>
      ) : null}
    </section>
  )
}
