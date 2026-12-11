import { useEffect, useState } from 'react'

export type ViewportTier = 'desktop' | 'tablet' | 'mobile'

export const DESKTOP_MIN_WIDTH = 1100
export const TABLET_MIN_WIDTH = 768

export function resolveViewportTier(width: number): ViewportTier {
  if (width < TABLET_MIN_WIDTH) return 'mobile'
  if (width < DESKTOP_MIN_WIDTH) return 'tablet'
  return 'desktop'
}

function readWidth(): number {
  if (typeof window === 'undefined') return 1440
  return window.innerWidth > 0 ? window.innerWidth : 1440
}

export function useViewportTier(): ViewportTier {
  const [tier, setTier] = useState<ViewportTier>(() => resolveViewportTier(readWidth()))

  useEffect(() => {
    const update = () => setTier(resolveViewportTier(readWidth()))
    update()
    window.addEventListener('resize', update)
    return () => window.removeEventListener('resize', update)
  }, [])

  return tier
}
