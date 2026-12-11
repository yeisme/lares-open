import * as React from 'react'
import { DISABLED_STATE, FOCUS_RING, TRANSITION_FAST, cn } from './primitives'

interface FieldContextValue {
  id: string
  describedBy?: string
  invalid: boolean
  required?: boolean
}

const FieldContext = React.createContext<FieldContextValue | null>(null)

export interface TextInputProps extends Omit<React.InputHTMLAttributes<HTMLInputElement>, 'size'> {
  size?: 'sm' | 'md'
  invalid?: boolean
}

export const TextInput = React.forwardRef<HTMLInputElement, TextInputProps>(function TextInput(
  { size = 'md', invalid, className, id, 'aria-invalid': ariaInvalid, 'aria-describedby': ariaDescribedBy, required, ...props },
  ref,
) {
  const ctx = React.useContext(FieldContext)
  const resolvedId = id ?? ctx?.id
  const isInvalid =
    invalid ??
    (ariaInvalid !== undefined ? ariaInvalid === true || ariaInvalid === 'true' : ctx?.invalid) ??
    false
  const describedBy = [ariaDescribedBy, ctx?.describedBy].filter(Boolean).join(' ') || undefined

  return (
    <input
      ref={ref}
      id={resolvedId}
      required={required ?? ctx?.required}
      aria-invalid={isInvalid ? true : undefined}
      aria-describedby={describedBy}
      data-component="text-input"
      className={cn(
        'w-full min-w-0 rounded-md border bg-surface-sunken px-2.5 text-xs text-foreground placeholder:text-muted-foreground',
        size === 'sm' ? 'h-7 max-[820px]:h-11' : 'h-8 max-[820px]:h-11',
        isInvalid ? 'border-destructive' : 'border-hairline',
        TRANSITION_FAST,
        FOCUS_RING,
        DISABLED_STATE,
        className,
      )}
      {...props}
    />
  )
})

export interface TextAreaProps extends React.TextareaHTMLAttributes<HTMLTextAreaElement> {
  invalid?: boolean
}

export const TextArea = React.forwardRef<HTMLTextAreaElement, TextAreaProps>(function TextArea(
  { invalid, className, id, 'aria-invalid': ariaInvalid, 'aria-describedby': ariaDescribedBy, required, rows = 3, ...props },
  ref,
) {
  const ctx = React.useContext(FieldContext)
  const resolvedId = id ?? ctx?.id
  const isInvalid =
    invalid ??
    (ariaInvalid !== undefined ? ariaInvalid === true || ariaInvalid === 'true' : ctx?.invalid) ??
    false
  const describedBy = [ariaDescribedBy, ctx?.describedBy].filter(Boolean).join(' ') || undefined

  return (
    <textarea
      ref={ref}
      id={resolvedId}
      rows={rows}
      required={required ?? ctx?.required}
      aria-invalid={isInvalid ? true : undefined}
      aria-describedby={describedBy}
      data-component="text-area"
      className={cn(
        'w-full min-w-0 rounded-md border bg-surface-sunken px-2.5 py-2 text-xs leading-relaxed text-foreground placeholder:text-muted-foreground',
        isInvalid ? 'border-destructive' : 'border-hairline',
        TRANSITION_FAST,
        FOCUS_RING,
        DISABLED_STATE,
        className,
      )}
      {...props}
    />
  )
})

export interface FieldErrorProps extends React.HTMLAttributes<HTMLParagraphElement> {
  children?: React.ReactNode
}

export function FieldError({ children, className, ...props }: FieldErrorProps) {
  if (!children) return null
  return (
    <p
      role="alert"
      data-component="field-error"
      className={cn('text-xs text-destructive', className)}
      {...props}
    >
      {children}
    </p>
  )
}

export interface FieldProps {
  label: React.ReactNode
  htmlFor?: string
  description?: React.ReactNode
  error?: React.ReactNode
  required?: boolean
  testId?: string
  className?: string
  children: React.ReactNode
}

export function Field({
  label,
  htmlFor,
  description,
  error,
  required = false,
  testId,
  className,
  children,
}: FieldProps) {
  const autoId = React.useId()
  const fieldId = htmlFor ?? autoId
  const descId = description ? `${fieldId}-desc` : undefined
  const errId = error ? `${fieldId}-err` : undefined
  const describedBy = [descId, errId].filter(Boolean).join(' ') || undefined

  const ctx = React.useMemo<FieldContextValue>(
    () => ({ id: fieldId, describedBy, invalid: Boolean(error), required }),
    [fieldId, describedBy, error, required],
  )

  return (
    <FieldContext.Provider value={ctx}>
      <div data-component="field" data-testid={testId} data-invalid={error ? 'true' : 'false'} className={cn('flex flex-col gap-1.5', className)}>
        <label htmlFor={fieldId} className="inline-flex items-center gap-1 text-xs font-medium text-foreground">
          <span>{label}</span>
          {required ? (
            <span aria-hidden="true" className="text-destructive">
              *
            </span>
          ) : null}
        </label>
        {children}
        {description ? (
          <p id={descId} className="text-xs text-muted-foreground">
            {description}
          </p>
        ) : null}
        {error ? <FieldError id={errId}>{error}</FieldError> : null}
      </div>
    </FieldContext.Provider>
  )
}
