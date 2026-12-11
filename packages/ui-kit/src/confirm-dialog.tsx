import * as React from 'react'
import { AlertTriangleIcon, LockIcon } from 'lucide-react'
import { Button, Dialog, DialogContent, cn } from './primitives'

export interface ConfirmDialogFact {
  label: string
  value: React.ReactNode
  tone?: 'neutral' | 'warning' | 'destructive'
  testId?: string
}

export interface ConfirmDialogTestIds {
  root?: string
  confirm?: string
  cancel?: string
  facts?: string
}

export interface ConfirmDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  title: string
  description?: string
  facts?: ConfirmDialogFact[]
  tone?: 'destructive' | 'warning' | 'neutral'
  confirmLabel?: string
  cancelLabel?: string
  onConfirm: () => void | Promise<void>
  busy?: boolean
  error?: string | null
  disabledReason?: string | null
  lockedReason?: string | null
  testIds?: ConfirmDialogTestIds
  children?: React.ReactNode
}

/**
 * 统一二次确认对话框：
 * - 基于 Radix Dialog（保留 role="dialog"）
 * - 默认焦点落在「取消」按钮
 * - Esc / 遮罩点击 / 取消 零写入（不调用 onConfirm）
 * - busy / 提交中期间防重
 * - onConfirm 抛错时保持对话框打开并显示错误
 */
export function ConfirmDialog({
  open,
  onOpenChange,
  title,
  description,
  facts,
  tone = 'neutral',
  confirmLabel = '确认',
  cancelLabel = '取消',
  onConfirm,
  busy = false,
  error = null,
  disabledReason = null,
  lockedReason = null,
  testIds,
  children,
}: ConfirmDialogProps) {
  const cancelRef = React.useRef<HTMLButtonElement>(null)
  const inFlightRef = React.useRef(false)
  const [submitting, setSubmitting] = React.useState(false)
  const [localError, setLocalError] = React.useState<string | null>(null)

  React.useEffect(() => {
    if (!open) {
      inFlightRef.current = false
      setSubmitting(false)
      setLocalError(null)
    }
  }, [open])

  const effectiveBusy = busy || submitting
  const blockedReason = lockedReason || disabledReason
  const effectiveError = error ?? localError

  const handleConfirm = async () => {
    if (effectiveBusy || blockedReason || inFlightRef.current) return
    inFlightRef.current = true
    setSubmitting(true)
    setLocalError(null)
    try {
      await onConfirm()
    } catch (err) {
      const message = err instanceof Error && err.message ? err.message : '操作失败，请重试'
      setLocalError(message)
    } finally {
      inFlightRef.current = false
      setSubmitting(false)
    }
  }

  const handleCancel = () => {
    if (effectiveBusy) return
    onOpenChange(false)
  }

  const confirmVariant =
    tone === 'destructive' ? 'destructive' : tone === 'warning' ? 'warning' : 'primary'

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next && effectiveBusy) return
        onOpenChange(next)
      }}
    >
      <DialogContent
        title={title}
        description={description}
        testId={testIds?.root}
        onOpenAutoFocus={(event) => {
          event.preventDefault()
          cancelRef.current?.focus()
        }}
        onEscapeKeyDown={(event) => {
          if (effectiveBusy) event.preventDefault()
        }}
        onPointerDownOutside={(event) => {
          if (effectiveBusy) event.preventDefault()
        }}
      >
        <div className="flex flex-col gap-4" data-component="confirm-dialog" data-tone={tone}>
          {facts && facts.length > 0 ? (
            <dl
              data-testid={testIds?.facts}
              className="flex flex-col gap-2 rounded-md border border-hairline bg-surface-sunken p-3 text-xs"
            >
              {facts.map((fact, idx) => (
                <div
                  key={`${fact.label}-${idx}`}
                  data-testid={fact.testId}
                  className={cn(
                    'flex flex-col gap-0.5 rounded-sm px-1 py-0.5',
                    fact.tone === 'destructive'
                      ? 'bg-destructive/10 text-destructive'
                      : fact.tone === 'warning'
                        ? 'bg-warning/10 text-warning'
                        : 'text-foreground',
                  )}
                >
                  <dt className="text-[11px] font-medium text-muted-foreground">{fact.label}</dt>
                  <dd className="min-w-0 break-words">{fact.value}</dd>
                </div>
              ))}
            </dl>
          ) : null}

          {children}

          {blockedReason ? (
            <div
              role="status"
              className="flex items-start gap-2 rounded-md border border-hairline bg-muted px-3 py-2 text-xs text-muted-foreground"
            >
              {lockedReason ? (
                <LockIcon className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
              ) : (
                <AlertTriangleIcon className="mt-0.5 size-3.5 shrink-0 text-warning" aria-hidden="true" />
              )}
              <span>{blockedReason}</span>
            </div>
          ) : null}

          {effectiveError ? (
            <div
              role="alert"
              className="flex items-start gap-2 rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive"
            >
              <AlertTriangleIcon className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
              <span>{effectiveError}</span>
            </div>
          ) : null}

          <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
            <Button
              ref={cancelRef}
              variant="outline"
              size="md"
              disabled={effectiveBusy}
              onClick={handleCancel}
              data-testid={testIds?.cancel}
            >
              {cancelLabel}
            </Button>
            <Button
              variant={confirmVariant}
              size="md"
              disabled={effectiveBusy || Boolean(blockedReason)}
              title={blockedReason ?? undefined}
              onClick={() => void handleConfirm()}
              data-testid={testIds?.confirm}
            >
              {confirmLabel}
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  )
}
