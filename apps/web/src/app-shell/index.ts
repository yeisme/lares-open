export { CapsuleShell } from './CapsuleShell'
export { CapsuleDragBar } from './CapsuleDragBar'
export { LeftCapsule } from './LeftCapsule'
export { RightCapsule, WORKSPACE_TOOL_SPECS } from './RightCapsule'
export { TwoSlotStage } from './TwoSlotStage'
export { ContextDrawer } from './ContextDrawer'
export { DirectoryPopover } from './DirectoryPopover'
export { MobileDock } from './MobileDock'
export { StudioStage } from './StudioStage'
export { useViewportTier, resolveViewportTier } from './useViewportTier'
export type { ViewportTier } from './useViewportTier'
export {
  INSPECTOR_DRAWER,
  SHELL_NAV_SPECS,
  openBtwSheet,
  reconnectControlPlane,
  toggleInspectorDrawer,
  toggleShellDensity,
} from './shell-actions'
export type { ShellNavSpec, ShellOverlay } from './shell-actions'
export { buildShellCommands, useShellCommands } from './shell-commands'
export type { ShellCommandContext } from './shell-commands'
export { useShellHotkeys } from './useShellHotkeys'
export type { ShellHotkeyOptions } from './useShellHotkeys'
export {
  DIRECTORY_PINS_STORAGE_KEY,
  readStoredDensity,
  resetDirectoryPinsForTests,
  toggleDirectoryPin,
  useDirectoryPins,
  useShellDensityPersistence,
} from './shell-preferences'
