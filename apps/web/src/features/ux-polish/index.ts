export {
  WorkspacePresetSwitcher,
  DEFAULT_WORKSPACE_PRESETS,
  WORKSPACE_PRESETS_STORAGE_KEY,
  type WorkspacePreset,
  type WorkspacePresetLayout,
  type WorkspacePresetSwitcherProps,
} from './WorkspacePresetSwitcher'

export {
  SplitDiffViewer,
  computeLineDiff,
  computeWordDiff,
  type DiffLine,
  type DiffViewMode,
  type SplitDiffViewerProps,
  type SplitRow,
  type WordSegment,
} from './SplitDiffViewer'

export {
  MarkdownExportMenu,
  buildFrontmatter,
  buildPrSnippet,
  renderStandaloneHtml,
  type MarkdownExportFormat,
  type MarkdownExportMenuProps,
} from './MarkdownExportMenu'

export {
  KeyboardChordTrainer,
  formatKeyChord,
  type KeyChordEventLike,
  type KeyboardChordTrainerProps,
} from './KeyboardChordTrainer'

export { FocusModeController, type FocusModeControllerProps } from './FocusModeController'

export {
  QuickScratchpadDrawer,
  SCRATCHPAD_STORAGE_KEY,
  countMarkdownMetrics,
  type QuickScratchpadDrawerProps,
} from './QuickScratchpadDrawer'

export {
  NotificationCenterPopover,
  type NotificationCategory,
  type NotificationCenterPopoverProps,
  type RuntimeNotification,
} from './NotificationCenterPopover'

export {
  AccessibilityAuditBadge,
  A11Y_PREFS_STORAGE_KEY,
  type AccessibilityAuditBadgeProps,
  type AccessibilityPrefs,
  type UiFontScale,
} from './AccessibilityAuditBadge'

export {
  clipboardRingStore,
  type ClipboardItemKind,
  type ClipboardRingItem,
} from './clipboard-ring-store'

export { ClipboardHistoryRing, type ClipboardHistoryRingProps } from './ClipboardHistoryRing'

export {
  ContextBudgetMeter,
  type ContextBudgetMeterProps,
  type ContextBudgetState,
} from './ContextBudgetMeter'

export {
  QuickJumpBreadcrumbs,
  type BreadcrumbSegment,
  type BreadcrumbSibling,
  type QuickJumpBreadcrumbsProps,
} from './QuickJumpBreadcrumbs'

export {
  ReleaseNotesChangelog,
  BUILTIN_CHANGELOG_ADR_ENTRIES,
  type ChangelogAdrEntry,
  type ReleaseNotesChangelogProps,
} from './ReleaseNotesChangelog'

export { StudioEnhanceBar, type StudioEnhanceBarProps } from './StudioEnhanceBar'
