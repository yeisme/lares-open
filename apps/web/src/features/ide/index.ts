export { IdeWorkbench } from './IdeWorkbench'
export type { IdeWorkbenchProps } from './IdeWorkbench'
export { FileTree } from './FileTree'
export type { FileTreeProps, IdeTreeEntry } from './FileTree'
export { QuickOpen } from './QuickOpen'
export type { QuickOpenProps } from './QuickOpen'
export { WorkspaceSearch } from './WorkspaceSearch'
export type { WorkspaceSearchProps } from './WorkspaceSearch'
export { EditorTabs, breadcrumbSegments } from './EditorTabs'
export type { EditorTabsProps, EditorTab } from './EditorTabs'
export { ProblemsTestsPanel, diagnosticHandoff, testHandoff } from './ProblemsTestsPanel'
export type { ProblemsTestsPanelProps, HandToAgentPayload, PanelTab, ProblemsFilter } from './ProblemsTestsPanel'
export { IDE_MOCK_TREE, IDE_MOCK_DIAGNOSTICS, IDE_MOCK_TESTS, createIdeMockFetch, ideMockFileFor } from './ide-mock-data'
export { ReadOnlyCodeView, buildExternalEditorUri } from './ReadOnlyCodeView'
export type {
  ReadOnlyCodeViewProps,
  IdeFileDocument,
  MtimeConflictInfo,
} from './ReadOnlyCodeView'
export {
  SensitiveFileMaskBanner,
  SensitiveValueSpan,
  isSensitiveOwnerConfigPath,
  splitSensitiveConfigLine,
} from './SensitiveFileMask'
export type {
  SensitiveFileMaskBannerProps,
  SensitiveValueSpanProps,
  MaskedLineSplit,
} from './SensitiveFileMask'
