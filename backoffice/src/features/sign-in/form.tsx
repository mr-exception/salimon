import { zodResolver } from '@hookform/resolvers/zod'
import Alert from '@mui/material/Alert'
import Box from '@mui/material/Box'
import Button from '@mui/material/Button'
import TextField from '@mui/material/TextField'
import { useEffect, useRef, type ReactNode } from 'react'
import { useForm, type DefaultValues, type Path } from 'react-hook-form'
import type { z } from 'zod'
import { ApiError } from '@/shared/api'

export interface FormField<Values> {
  readonly name: Path<Values>
  readonly label: string
  readonly type?: 'password'
  readonly autoComplete: string
  readonly help?: string
  readonly numeric?: boolean
}

/** One fixed text for each refusal. Core does not say which part of a proof was wrong, and neither does this. */
function reason(error: unknown, refused: string, invalid: string) {
  if (!(error instanceof ApiError)) return 'Something went wrong. Reload the page.'
  if (error.kind === 'unauthenticated') return refused
  if (error.kind === 'invalid') return invalid
  if (error.kind === 'limited') {
    const seconds = Math.ceil((error.details.retryAfterMs ?? 60_000) / 1000)
    return `Too many attempts. Try again in ${seconds < 120 ? `${seconds} s` : `${Math.ceil(seconds / 60)} min`}.`
  }
  return error.kind === 'forbidden' ? 'Core does not accept sign-ins from this address.' : error.message
}

/** A small form for one step. What was typed stays in the form and is gone with it. */
export function StepForm<Schema extends z.ZodType<Record<string, string>, Record<string, string>>>({ schema, fields, button, refused, invalid = 'Core did not accept this. Check what you entered.', onSend }: {
  schema: Schema
  fields: readonly FormField<z.output<Schema>>[]
  button: string
  refused: ReactNode & string
  invalid?: string
  onSend: (values: z.output<Schema>) => Promise<unknown>
}) {
  type Values = z.output<Schema>
  const { register, handleSubmit, setError, formState: { errors, isSubmitting } } = useForm<Values>({
    resolver: zodResolver(schema) as never, defaultValues: Object.fromEntries(fields.map(({ name }) => [name, ''])) as DefaultValues<Values>,
  })
  const first = useRef<HTMLInputElement | null>(null)
  useEffect(() => { first.current?.focus() }, [])
  const failed = errors.root?.message
  return (
    <Box component="form" noValidate onSubmit={event => void handleSubmit(async values => {
      try { await onSend(values as Values) } catch (error) { setError('root', { message: reason(error, refused, invalid) }) }
    })(event)} sx={{ display: 'grid', gap: 2 }}>
      <div role="alert">{failed && <Alert severity="error" role="presentation">{failed}</Alert>}</div>
      {fields.map(({ name, label, type, autoComplete, help, numeric }, index) => {
        const { ref, ...input } = register(name)
        const problem = errors[name]?.message as string | undefined
        return <TextField key={name} {...input} label={label} type={type ?? 'text'} autoComplete={autoComplete} error={!!problem} helperText={problem ?? help} fullWidth
          inputRef={(element: HTMLInputElement | null) => { ref(element); if (index === 0) first.current = element }}
          slotProps={{ htmlInput: { spellCheck: false, autoCapitalize: 'none', ...(numeric && { inputMode: 'numeric' }) } }} />
      })}
      <Button type="submit" variant="contained" size="large" loading={isSubmitting}>{button}</Button>
    </Box>
  )
}
