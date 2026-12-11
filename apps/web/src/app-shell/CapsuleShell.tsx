import { useEffect, useState } from 'react'
import { appStore, applyDensityToDocument, applyThemeToDocument } from '../app/app-store'
import { startControlPlaneRuntime } from '../app/live-bootstrap'
import { useRouteSync } from '../app/router'
import { CommandPalette, ShortcutGuideModal, ToastViewport } from '../primitives'
import { CapsuleDragBar } from './CapsuleDragBar'
import { DirectoryPopover } from './DirectoryPopover'
import { LeftCapsule } from './LeftCapsule'
import { MobileDock } from './MobileDock'
import { RightCapsule } from './RightCapsule'
import { useShellCommands } from './shell-commands'
import type { ShellOverlay } from './shell-actions'
import { useShellDensityPersistence } from './shell-preferences'
import { StudioStage } from './StudioStage'
import { TwoSlotStage } from './TwoSlotStage'
import { useShellHotkeys } from './useShellHotkeys'
import { useViewportTier } from './useViewportTier'

export interface CapsuleShellProps {
  autoStartRuntime?: boolean
}

export function CapsuleShell({ autoStartRuntime = true }: CapsuleShellProps) {
  const tier = useViewportTier()
  useRouteSync()
  useShellDensityPersistence()

  const [overlay, setOverlay] = useState<ShellOverlay>(null)
  const commands = useShellCommands(setOverlay)
  useShellHotkeys({ overlay, onOverlayChange: setOverlay })

  useEffect(() => {
    const snap = appStore.getSnapshot()
    applyThemeToDocument(snap.theme)
    applyDensityToDocument(snap.density)
    if (autoStartRuntime) {
      startControlPlaneRuntime()
    }
  }, [autoStartRuntime])

  const isMobile = tier === 'mobile'

  return (
    <div
      data-testid="capsule-shell"
      data-viewport-tier={tier}
      className="min-h-screen w-full overflow-x-hidden bg-background text-foreground"
    >
      {isMobile ? (
        <MobileDock />
      ) : (
        <>
          <CapsuleDragBar />
          <LeftCapsule onOpenCommandPalette={() => setOverlay('command-palette')} />
          <DirectoryPopover />
          <RightCapsule tier={tier} />
        </>
      )}

      <TwoSlotStage tier={tier}>
        <StudioStage tier={tier} />
      </TwoSlotStage>

      <CommandPalette
        open={overlay === 'command-palette'}
        onOpenChange={(open) => setOverlay(open ? 'command-palette' : null)}
        items={commands}
        onOpenShortcutGuide={() => setOverlay('shortcut-guide')}
      />
      <ShortcutGuideModal
        open={overlay === 'shortcut-guide'}
        onOpenChange={(open) => setOverlay(open ? 'shortcut-guide' : null)}
      />
      <ToastViewport position={isMobile ? 'bottom-center' : 'bottom-right'} />
    </div>
  )
}
