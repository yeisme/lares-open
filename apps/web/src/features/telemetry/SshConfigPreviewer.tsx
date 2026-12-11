import { useMemo, useState } from 'react'
import { Eye, EyeOff, KeyRound } from 'lucide-react'
import { ScreenShareMask } from '../../primitives'
import { useAppState } from '../../app/app-store'
import { parseSshConfig } from './telemetry-types'

export interface SshConfigPreviewerProps {
  rawConfig: string
  className?: string
}

export function SshConfigPreviewer({
  rawConfig,
  className = '',
}: SshConfigPreviewerProps) {
  const globalMasked = useAppState((s) => s.screenShareMasked)
  const [sessionRevealed, setSessionRevealed] = useState(false)
  const hosts = useMemo(() => parseSshConfig(rawConfig), [rawConfig])

  // Blurred/masked by default; global ScreenShareMask always wins when enabled.
  const effectiveMasked = globalMasked || !sessionRevealed

  return (
    <section
      data-testid="ssh-config-previewer"
      className={`flex flex-col gap-3 rounded-lg border border-hairline bg-card p-4 ${className}`}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <KeyRound className="h-4 w-4 text-brand" aria-hidden="true" />
          <h3 className="text-sm font-semibold text-foreground">~/.ssh/config 只读解析预览</h3>
        </div>
        <button
          type="button"
          data-testid="ssh-session-reveal-toggle"
          onClick={() => setSessionRevealed((v) => !v)}
          disabled={globalMasked}
          title={globalMasked ? '全局录屏遮罩已开启，无法在当前会话明文显示' : '仅当前会话临时显隐敏感字段'}
          className="inline-flex h-7 items-center gap-1.5 rounded-md border border-hairline bg-control px-2.5 text-xs font-medium text-foreground hover:bg-control-hover disabled:cursor-not-allowed disabled:opacity-50"
        >
          {effectiveMasked ? (
            <Eye className="h-3.5 w-3.5" aria-hidden="true" />
          ) : (
            <EyeOff className="h-3.5 w-3.5" aria-hidden="true" />
          )}
          <span>{globalMasked ? '全局遮罩锁定' : sessionRevealed ? '隐藏密钥路径' : '本会话临时显露'}</span>
        </button>
      </div>

      <div className="grid grid-cols-1 gap-2.5 md:grid-cols-3">
        {hosts.map((entry) => (
          <div
            key={entry.host}
            data-testid={`ssh-host-${entry.host}`}
            className="flex flex-col gap-1.5 rounded-md border border-hairline bg-surface-raised p-3 text-xs"
          >
            <div className="flex items-center justify-between gap-2">
              <span className="font-mono font-semibold text-foreground">{entry.host}</span>
              <span className="font-mono text-[11px] text-muted-foreground">:{entry.port}</span>
            </div>
            <div className="font-mono text-[11px] text-muted-foreground">
              {entry.user}@{entry.hostname}
            </div>
            <div className="mt-1 flex flex-col gap-1 border-t border-hairline pt-1.5 text-[11px]">
              <div className="flex items-center justify-between gap-2">
                <span className="text-muted-foreground">IdentityFile</span>
                <span data-testid={`ssh-identity-${entry.host}`} className="font-mono">
                  {entry.identity_file ? (
                    effectiveMasked ? (
                      <span className="select-none rounded bg-surface-sunken px-1.5 py-0.5 text-muted-foreground blur-[3px]">
                        {entry.identity_file}
                      </span>
                    ) : (
                      <ScreenShareMask>{entry.identity_file}</ScreenShareMask>
                    )
                  ) : (
                    <span className="text-muted-foreground">未配置</span>
                  )}
                </span>
              </div>
              <div className="flex items-center justify-between gap-2">
                <span className="text-muted-foreground">ProxyJump</span>
                <span data-testid={`ssh-proxyjump-${entry.host}`} className="font-mono">
                  {entry.proxy_jump ? (
                    effectiveMasked ? (
                      <span className="select-none rounded bg-surface-sunken px-1.5 py-0.5 text-muted-foreground blur-[3px]">
                        {entry.proxy_jump}
                      </span>
                    ) : (
                      <ScreenShareMask>{entry.proxy_jump}</ScreenShareMask>
                    )
                  ) : (
                    <span className="text-muted-foreground">直连</span>
                  )}
                </span>
              </div>
            </div>
          </div>
        ))}
      </div>
    </section>
  )
}
