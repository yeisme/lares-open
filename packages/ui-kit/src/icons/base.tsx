import * as React from 'react'

export interface DomainIconProps extends Omit<React.SVGProps<SVGSVGElement>, 'children' | 'ref'> {
  size?: number | string
}

export type DomainIcon = React.ForwardRefExoticComponent<DomainIconProps & React.RefAttributes<SVGSVGElement>>

/** 24 网格、描边 1.75、currentColor，与 lucide 同形态（size/className/aria-hidden）。 */
export function createIcon(name: string, body: React.ReactNode): DomainIcon {
  const Icon = React.forwardRef<SVGSVGElement, DomainIconProps>(({ size = 24, className, strokeWidth = 1.75, ...rest }, ref) => (
    <svg
      ref={ref}
      xmlns="http://www.w3.org/2000/svg"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      aria-hidden={rest['aria-label'] ? undefined : true}
      {...rest}
    >
      {body}
    </svg>
  ))
  Icon.displayName = name
  return Icon
}
