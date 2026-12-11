import { AccessibilityAuditBadge, type AccessibilityPrefs } from './AccessibilityAuditBadge'
import { ClipboardHistoryRing } from './ClipboardHistoryRing'
import { ContextBudgetMeter, type ContextBudgetState } from './ContextBudgetMeter'
import { FocusModeController } from './FocusModeController'
import { KeyboardChordTrainer } from './KeyboardChordTrainer'
import {
  NotificationCenterPopover,
  type RuntimeNotification,
} from './NotificationCenterPopover'
import { QuickScratchpadDrawer } from './QuickScratchpadDrawer'
import { ReleaseNotesChangelog } from './ReleaseNotesChangelog'
import {
  WorkspacePresetSwitcher,
  type WorkspacePreset,
  type WorkspacePresetLayout,
} from './WorkspacePresetSwitcher'

export interface StudioEnhanceBarProps {
  position?: 'floating' | 'inline'
  currentLayout?: WorkspacePresetLayout
  onApplyPreset?: (preset: WorkspacePreset) => void
  focusActive?: boolean
  onFocusChange?: (active: boolean) => void
  onPromoteScratchpad?: (content: string) => void
  notifications?: RuntimeNotification[]
  onNotificationsChange?: (next: RuntimeNotification[]) => void
  onSelectNotification?: (item: RuntimeNotification) => void
  contextBudget?: ContextBudgetState
  onCompactContext?: () => void
  onAccessibilityChange?: (prefs: AccessibilityPrefs) => void
  className?: string
}

export function StudioEnhanceBar({
  position = 'floating',
  currentLayout,
  onApplyPreset,
  focusActive,
  onFocusChange,
  onPromoteScratchpad,
  notifications,
  onNotificationsChange,
  onSelectNotification,
  contextBudget,
  onCompactContext,
  onAccessibilityChange,
  className = '',
}: StudioEnhanceBarProps) {
  const positionClasses =
    position === 'floating'
      ? 'fixed bottom-3 right-3 z-40'
      : 'relative'

  return (
    <div
      role="toolbar"
      aria-label="Studio 增强工具栏"
      className={`${positionClasses} flex flex-wrap items-center gap-1 rounded-lg border border-glass-border bg-glass/95 p-1 shadow-shell-capsule backdrop-blur-shell-glass ${className}`}
    >
      <WorkspacePresetSwitcher currentLayout={currentLayout} onApplyPreset={onApplyPreset} />
      <span className="h-4 w-px bg-hairline" aria-hidden="true" />
      <FocusModeController active={focusActive} onChange={onFocusChange} />
      <QuickScratchpadDrawer onPromoteToDoc={onPromoteScratchpad} />
      <ClipboardHistoryRing />
      <NotificationCenterPopover
        notifications={notifications}
        onNotificationsChange={onNotificationsChange}
        onSelectNotification={onSelectNotification}
      />
      <span className="h-4 w-px bg-hairline" aria-hidden="true" />
      <ContextBudgetMeter budget={contextBudget} onCompact={onCompactContext} />
      <AccessibilityAuditBadge onChange={onAccessibilityChange} />
      <KeyboardChordTrainer />
      <ReleaseNotesChangelog />
    </div>
  )
}
