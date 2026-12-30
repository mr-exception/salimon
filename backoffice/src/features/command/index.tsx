import Alert from '@mui/material/Alert'
import Box from '@mui/material/Box'
import Button from '@mui/material/Button'
import Dialog from '@mui/material/Dialog'
import DialogActions from '@mui/material/DialogActions'
import DialogContent from '@mui/material/DialogContent'
import DialogContentText from '@mui/material/DialogContentText'
import DialogTitle from '@mui/material/DialogTitle'
import MenuItem from '@mui/material/MenuItem'
import TextField from '@mui/material/TextField'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useId, useState, type ReactNode } from 'react'
import { z } from 'zod'
import { useSession } from '@/entities/session'
import { ApiError, useApi } from '@/shared/api'
import { Failure } from '@/shared/ui'

const answer = z.object({ outcome: z.enum(['succeeded', 'failed', 'denied']) })
const results = {
  succeeded: ['success', 'Done. The audit log has a record of it.'],
  failed: ['warning', 'Nothing was changed. The record is not in the state that this needs any more. Close this to see it as it is now.'],
  denied: ['error', 'Core does not allow this. Nothing was changed.'],
} as const
class WrongCode extends Error {}

export interface CommandProps {
  readonly permission: string
  /** Below `/api/v1/admin/`, with every part encoded. */
  readonly path: string
  readonly label: string
  readonly title: string
  readonly danger?: boolean
  readonly choice?: { readonly name: string; readonly label: string; readonly options: readonly { readonly value: string; readonly label: string }[] }
  /** What will happen. */
  readonly children: ReactNode
}

/** A button for one command of Core, for those who may use it. Nothing is sent before a reason and a second click. */
export function CommandButton({ permission, ...props }: CommandProps) {
  const [open, setOpen] = useState(false), queries = useQueryClient()
  if (!useSession().permissions.includes(permission)) return null
  return <>
    <Button variant="outlined" size="small" color={props.danger ? 'error' : 'primary'} onClick={() => setOpen(true)}>{props.label}</Button>
    {open && <CommandDialog {...props} onClose={changed => {
      setOpen(false)
      // Only now, because the new state of the record can take this button away.
      if (changed) void queries.invalidateQueries({ queryKey: ['admin'] })
    }} />}
  </>
}

function CommandDialog({ path, label, title, danger, choice, children, onClose }: Omit<CommandProps, 'permission'> & { onClose: (changed: boolean) => void }) {
  const api = useApi(), { csrf } = useSession(), id = useId()
  // One name for one command. After a lost answer the same button asks for the outcome instead of doing it twice.
  const [operationId, setOperationId] = useState(() => crypto.randomUUID())
  const [reason, setReason] = useState(''), [chosen, setChosen] = useState(''), [code, setCode] = useState('')
  const [asksCode, setAsksCode] = useState(false)
  const send = useMutation({
    mutationFn: async () => {
      if (asksCode) {
        try { await api.post('auth/prove', { csrf, body: { code: code.replaceAll(' ', '') }, schema: z.object({}) }) } catch (error) {
          throw error instanceof ApiError && error.kind === 'invalid' ? new WrongCode() : error
        }
        setAsksCode(false)
      }
      return api.post(path, { csrf, body: { operationId, reason: reason.trim(), ...(choice && { [choice.name]: chosen }) }, schema: answer })
    },
    onError: error => { if (error instanceof ApiError && error.kind === 'unproven') { setAsksCode(true); setCode('') } },
  })
  const result = send.data && results[send.data.outcome], close = () => onClose(!!send.data || send.isError)
  const ready = reason.trim().length >= 5 && (!choice || !!chosen) && (!asksCode || /^\d{6}$/.test(code.replaceAll(' ', '')))
  const quiet = send.error instanceof ApiError && send.error.kind === 'unproven'
  return (
    <Dialog open onClose={() => { if (!send.isPending) close() }} aria-labelledby={id} fullWidth maxWidth="sm">
      <DialogTitle id={id}>{title}</DialogTitle>
      <Box component="form" noValidate onSubmit={event => { event.preventDefault(); if (ready && !send.isPending) send.mutate() }}>
        <DialogContent sx={{ display: 'grid', gap: 2, pt: 0 }}>
          {result ? <Alert severity={result[0]} role="status">{result[1]}</Alert> : <>
            <DialogContentText>{children}</DialogContentText>
            {choice && <TextField select required label={choice.label} value={chosen} onChange={event => { setChosen(event.target.value); setOperationId(crypto.randomUUID()) }}>
              {choice.options.map(({ value, label }) => <MenuItem key={value} value={value}>{label}</MenuItem>)}
            </TextField>}
            <TextField required autoFocus label="Reason" value={reason} onChange={event => setReason(event.target.value)} autoComplete="off" slotProps={{ htmlInput: { maxLength: 300 } }}
              helperText="At least 5 characters. It stays in the audit log for a year, so leave out personal data." />
            {asksCode && <TextField required autoFocus label="Code from the app" value={code} onChange={event => setCode(event.target.value)} autoComplete="one-time-code" error={send.error instanceof WrongCode}
              helperText="6 digits. A command needs a code that is at most 10 minutes old." slotProps={{ htmlInput: { inputMode: 'numeric' } }} />}
            {send.error instanceof WrongCode ? <Alert severity="error">This code was not accepted. Each code works once.</Alert> : send.isError && !quiet && <Failure error={send.error} />}
          </>}
        </DialogContent>
        <DialogActions>
          <Button onClick={close} disabled={send.isPending} autoFocus={!!result}>{result ? 'Close' : 'Cancel'}</Button>
          {!result && <Button type="submit" variant="contained" color={danger ? 'error' : 'primary'} disabled={!ready} loading={send.isPending}>{label}</Button>}
        </DialogActions>
      </Box>
    </Dialog>
  )
}
