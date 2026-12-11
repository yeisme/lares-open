import { Eye, EyeOff, ShieldAlert } from 'lucide-react'
import { useAppState } from '../../app/app-store'

const SAFE_ENV_TEMPLATE_NAMES = new Set([
  '.env.example',
  '.env.sample',
  '.env.template',
])

const SSH_SENSITIVE_DIRECTIVES = new Set([
  'hostname',
  'identityfile',
  'proxycommand',
  'proxyjump',
  'user',
  'port',
  'certificatefile',
  'localforward',
  'remoteforward',
  'dynamicforward',
])

/**
 * Returns true when a workspace/home path is an Owner sensitive config file
 * (`.env`, `.env.*` excluding templates, or `~/.ssh/config`) that MUST default
 * to ScreenShareMask blurred values.
 */
export function isSensitiveOwnerConfigPath(path: string): boolean {
  const normalized = path.replace(/\\/g, '/').trim().toLowerCase()
  if (!normalized) return false
  const segs = normalized.split('/').filter(Boolean)
  const base = segs[segs.length - 1] ?? ''

  if (base === '.env') return true
  if (base.startsWith('.env.') && !SAFE_ENV_TEMPLATE_NAMES.has(base)) return true
  if (segs.includes('.ssh') && (base === 'config' || base.startsWith('config.'))) return true
  if (normalized.endsWith('/.ssh/config') || normalized === '~/.ssh/config') return true
  return false
}

export interface MaskedLineSplit {
  hasSensitiveValue: boolean
  prefix: string
  secretValue: string
}

/**
 * Splits a sensitive config line into a visible key/directive prefix and a
 * secret value segment that should be masked while ScreenShareMask is active.
 */
export function splitSensitiveConfigLine(line: string, path: string): MaskedLineSplit {
  const trimmed = line.trim()
  if (!trimmed || trimmed.startsWith('#')) {
    return { hasSensitiveValue: false, prefix: line, secretValue: '' }
  }

  const normalized = path.replace(/\\/g, '/').toLowerCase()
  const isSshConfig = normalized.includes('.ssh/') && normalized.includes('config')

  if (isSshConfig) {
    const match = /^(\s*)([A-Za-z][A-Za-z0-9_-]*)(\s+|=)(.+)$/.exec(line)
    if (match && SSH_SENSITIVE_DIRECTIVES.has(match[2].toLowerCase())) {
      return {
        hasSensitiveValue: true,
        prefix: `${match[1]}${match[2]}${match[3]}`,
        secretValue: match[4],
      }
    }
    return { hasSensitiveValue: false, prefix: line, secretValue: '' }
  }

  // .env* KEY=VALUE (optional `export ` prefix)
  const envMatch = /^(\s*(?:export\s+)?[A-Za-z_][A-Za-z0-9_.-]*\s*=\s*)(.*)$/.exec(line)
  if (envMatch && envMatch[2].length > 0) {
    return {
      hasSensitiveValue: true,
      prefix: envMatch[1],
      secretValue: envMatch[2],
    }
  }

  return { hasSensitiveValue: false, prefix: line, secretValue: '' }
}

export interface SensitiveFileMaskBannerProps {
  path: string
  revealed: boolean
  onToggleReveal: () => void
}

export function SensitiveFileMaskBanner({
  path,
  revealed,
  onToggleReveal,
}: SensitiveFileMaskBannerProps) {
  const globalMasked = useAppState((s) => s.screenShareMasked)
  const effectiveMasked = globalMasked || !revealed

  return (
    <div
      data-testid="sensitive-file-mask-banner"
      data-masked={effectiveMasked ? 'true' : 'false'}
      className="flex flex-wrap items-center justify-between gap-2 border-b border-hairline bg-surface-raised px-3 py-2 text-xs"
    >
      <div className="flex min-w-0 items-center gap-2 text-warning">
        <ShieldAlert className="h-4 w-4 shrink-0" aria-hidden="true" />
        <span className="truncate font-medium">
          Owner 敏感配置（<span className="font-mono">{path}</span>）默认开启 ScreenShareMask 遮罩
        </span>
      </div>

      <div className="flex items-center gap-2">
        {globalMasked ? (
          <span
            data-testid="global-screen-share-lock-hint"
            className="rounded-sm bg-selected px-1.5 py-0.5 text-[11px] font-medium text-brand"
          >
            全局录屏遮罩已锁定
          </span>
        ) : null}
        <button
          type="button"
          data-testid="sensitive-mask-toggle"
          onClick={onToggleReveal}
          disabled={globalMasked}
          aria-pressed={!effectiveMasked}
          className="inline-flex h-7 items-center gap-1.5 rounded-md border border-hairline bg-control px-2.5 text-xs font-medium text-foreground transition-colors hover:bg-control-hover disabled:cursor-not-allowed disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          {effectiveMasked ? (
            <>
              <Eye className="h-3.5 w-3.5" aria-hidden="true" />
              <span>仅本会话显示明文</span>
            </>
          ) : (
            <>
              <EyeOff className="h-3.5 w-3.5" aria-hidden="true" />
              <span>恢复遮罩</span>
            </>
          )}
        </button>
      </div>
    </div>
  )
}

export interface SensitiveValueSpanProps {
  value: string
  masked: boolean
}

export function SensitiveValueSpan({ value, masked }: SensitiveValueSpanProps) {
  if (masked) {
    return (
      <span
        data-testid="sensitive-masked-value"
        data-masked="true"
        aria-label="已遮罩敏感值"
        className="inline-block select-none rounded-sm bg-surface-raised px-1.5 py-0 font-mono text-muted-foreground blur-[3px]"
      >
        ••••••••••••
      </span>
    )
  }
  return (
    <span
      data-testid="sensitive-revealed-value"
      data-masked="false"
      className="font-mono text-[var(--bg-syntax-string)]"
    >
      {value}
    </span>
  )
}
