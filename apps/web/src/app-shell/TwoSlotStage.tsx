import type { ReactNode } from 'react'
import { useAppState } from '../app/app-store'
import { ContextDrawer } from './ContextDrawer'
import type { ViewportTier } from './useViewportTier'

export interface TwoSlotStageProps {
  tier: ViewportTier
  children: ReactNode
}

export function TwoSlotStage({ tier, children }: TwoSlotStageProps) {
  const drawer = useAppState((s) => s.drawer)
  const hasDesktopDrawer = tier === 'desktop' && drawer !== null

  const spacingClass = tier === 'mobile' ? 'pt-12 pb-20' : 'pt-10'
  const gridClass = hasDesktopDrawer
    ? 'grid-cols-[minmax(0,1fr)_360px]'
    : 'grid-cols-[minmax(0,1fr)]'

  return (
    <div
      data-testid="two-slot-stage"
      className={`grid min-h-screen w-full overflow-x-hidden ${spacingClass} ${gridClass}`}
    >
      <main className="min-w-0 flex-1 overflow-x-hidden px-4 py-4 md:px-6 md:py-5">
        {children}
      </main>
      {drawer !== null ? <ContextDrawer tier={tier} /> : null}
    </div>
  )
}
