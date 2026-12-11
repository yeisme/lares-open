import { useEffect } from 'react'
import { appStore, applyDensityToDocument, applyThemeToDocument } from '../app/app-store'
import { startControlPlaneRuntime } from '../app/live-bootstrap'
import { useRouteSync } from '../app/router'
import { CapsuleDragBar } from './CapsuleDragBar'
import { DirectoryPopover } from './DirectoryPopover'
import { LeftCapsule } from './LeftCapsule'
import { MobileDock } from './MobileDock'
import { RightCapsule } from './RightCapsule'
import { StudioStage } from './StudioStage'
import { TwoSlotStage } from './TwoSlotStage'
import { useViewportTier } from './useViewportTier'

export interface CapsuleShellProps {
  autoStartRuntime?: boolean
}

export function CapsuleShell({ autoStartRuntime = true }: CapsuleShellProps) {
  const tier = useViewportTier()
  useRouteSync()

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
          <LeftCapsule />
          <DirectoryPopover />
          <RightCapsule tier={tier} />
        </>
      )}

      <TwoSlotStage tier={tier}>
        <StudioStage tier={tier} />
      </TwoSlotStage>
    </div>
  )
}
