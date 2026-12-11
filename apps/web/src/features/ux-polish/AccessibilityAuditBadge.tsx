import { useEffect, useState } from 'react'
import { Accessibility, Eye, Sparkles, X } from 'lucide-react'

export type UiFontScale = '100' | '110' | '125'

export interface AccessibilityPrefs {
  fontScale: UiFontScale
  highContrastFocus: boolean
  reducedMotion: boolean
}

export const A11Y_PREFS_STORAGE_KEY = 'lares.ux.a11y.v1'

const DEFAULT_PREFS: AccessibilityPrefs = {
  fontScale: '100',
  highContrastFocus: false,
  reducedMotion: false,
}

function loadPrefs(): AccessibilityPrefs {
  if (typeof window === 'undefined' || !window.localStorage) return DEFAULT_PREFS
  try {
    const raw = window.localStorage.getItem(A11Y_PREFS_STORAGE_KEY)
    if (!raw) return DEFAULT_PREFS
    const parsed = JSON.parse(raw) as Partial<AccessibilityPrefs>
    return {
      fontScale: parsed.fontScale === '110' || parsed.fontScale === '125' ? parsed.fontScale : '100',
      highContrastFocus: Boolean(parsed.highContrastFocus),
      reducedMotion: Boolean(parsed.reducedMotion),
    }
  } catch {
    return DEFAULT_PREFS
  }
}

function applyPrefsToDocument(prefs: AccessibilityPrefs): void {
  if (typeof document === 'undefined') return
  const root = document.documentElement
  root.setAttribute('data-ui-scale', prefs.fontScale)
  if (prefs.highContrastFocus) {
    root.setAttribute('data-high-contrast-focus', 'true')
  } else {
    root.removeAttribute('data-high-contrast-focus')
  }
  if (prefs.reducedMotion) {
    root.setAttribute('data-reduced-motion', 'true')
  } else {
    root.removeAttribute('data-reduced-motion')
  }
}

export interface AccessibilityAuditBadgeProps {
  onChange?: (prefs: AccessibilityPrefs) => void
  className?: string
}

export function AccessibilityAuditBadge({ onChange, className = '' }: AccessibilityAuditBadgeProps) {
  const [open, setOpen] = useState(false)
  const [prefs, setPrefs] = useState<AccessibilityPrefs>(() => loadPrefs())

  useEffect(() => {
    applyPrefsToDocument(prefs)
    if (typeof window !== 'undefined' && window.localStorage) {
      try {
        window.localStorage.setItem(A11Y_PREFS_STORAGE_KEY, JSON.stringify(prefs))
      } catch {
        // Ignore storage errors
      }
    }
    onChange?.(prefs)
  }, [prefs, onChange])

  const updatePrefs = (patch: Partial<AccessibilityPrefs>) => {
    setPrefs((prev) => ({ ...prev, ...patch }))
  }

  return (
    <div className={`relative inline-flex ${className}`}>
      <button
        type="button"
        onClick={() => setOpen((prev) => !prev)}
        aria-expanded={open}
        aria-label="无障碍与视觉舒适度"
        className="inline-flex h-7 items-center gap-1.5 rounded-md border border-hairline bg-card px-2 text-xs font-medium text-foreground shadow-hud-control transition-colors hover:bg-control-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <Accessibility className="h-3.5 w-3.5 text-muted-foreground" />
        <span className="font-mono text-[11px] tabular-nums">{prefs.fontScale}%</span>
      </button>

      {open && (
        <div
          role="dialog"
          aria-label="无障碍与视觉舒适度设置"
          className="absolute right-0 bottom-9 z-50 w-72 rounded-lg border border-hairline bg-card p-3 text-card-foreground shadow-hud-lift"
        >
          <div className="mb-2.5 flex items-center justify-between border-b border-hairline pb-2">
            <span className="text-xs font-semibold text-foreground">无障碍与视觉舒适度</span>
            <button
              type="button"
              onClick={() => setOpen(false)}
              aria-label="关闭无障碍设置"
              className="rounded p-1 text-muted-foreground hover:bg-control-hover hover:text-foreground"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>

          <div className="space-y-3">
            <div>
              <div className="mb-1.5 text-[11px] font-medium text-muted-foreground">界面字号缩放</div>
              <div role="group" aria-label="界面字号缩放" className="grid grid-cols-3 gap-1">
                {(['100', '110', '125'] as const).map((scale) => (
                  <button
                    key={scale}
                    type="button"
                    onClick={() => updatePrefs({ fontScale: scale })}
                    aria-pressed={prefs.fontScale === scale}
                    className={`rounded-md border px-2 py-1 font-mono text-xs tabular-nums transition-colors ${
                      prefs.fontScale === scale
                        ? 'border-brand bg-selected font-semibold text-foreground'
                        : 'border-hairline bg-surface-sunken text-muted-foreground hover:text-foreground'
                    }`}
                  >
                    {scale}%
                  </button>
                ))}
              </div>
            </div>

            <label className="flex cursor-pointer items-center justify-between gap-2 rounded-md border border-hairline bg-surface-sunken px-2.5 py-2 text-xs">
              <span className="inline-flex items-center gap-1.5 text-foreground">
                <Eye className="h-3.5 w-3.5 text-muted-foreground" />
                <span>高对比度焦点环</span>
              </span>
              <input
                type="checkbox"
                checked={prefs.highContrastFocus}
                onChange={(e) => updatePrefs({ highContrastFocus: e.target.checked })}
                aria-label="高对比度焦点环"
                className="h-3.5 w-3.5 accent-brand"
              />
            </label>

            <label className="flex cursor-pointer items-center justify-between gap-2 rounded-md border border-hairline bg-surface-sunken px-2.5 py-2 text-xs">
              <span className="inline-flex items-center gap-1.5 text-foreground">
                <Sparkles className="h-3.5 w-3.5 text-muted-foreground" />
                <span>强制减弱动画</span>
              </span>
              <input
                type="checkbox"
                checked={prefs.reducedMotion}
                onChange={(e) => updatePrefs({ reducedMotion: e.target.checked })}
                aria-label="强制减弱动画"
                className="h-3.5 w-3.5 accent-brand"
              />
            </label>
          </div>
        </div>
      )}
    </div>
  )
}
