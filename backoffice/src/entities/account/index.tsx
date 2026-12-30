import Chip from '@mui/material/Chip'
import Stack from '@mui/material/Stack'
import { z } from 'zod'
import { timeSchema } from '@/shared/api'

export const accountSchema = z.object({
  id: z.string(), username: z.string(), status: z.enum(['active', 'suspended', 'deleted']), createdAt: timeSchema,
  /** Masked by Core. */
  address: z.string(),
  emailVerifiedAt: timeSchema.nullable(), verificationDeadline: timeSchema.nullable(), deletionDeadline: timeSchema.nullable(),
  providers: z.array(z.string()),
})
export type Account = z.output<typeof accountSchema>

type State = readonly [text: string, color: 'default' | 'success' | 'warning' | 'error']

/** What the record means now. Core removes an account some time after its deadline, and until then it is over but still there. */
export function accountStates({ status, emailVerifiedAt, verificationDeadline, deletionDeadline }: Account, now = Date.now()): readonly State[] {
  const over = (deadline: string | null) => !!deadline && Date.parse(deadline) <= now
  const unverified: State[] = emailVerifiedAt ? [] : [over(verificationDeadline) ? ['Verification expired', 'error'] : ['Not verified', 'warning']]
  switch (status) {
    case 'suspended': return [['Suspended', 'error'], ...unverified]
    case 'deleted': return [over(deletionDeadline) ? ['Deleted, removal due', 'error'] : ['Deleted, can come back', 'warning'], ...unverified]
    case 'active': return unverified.length ? unverified : [['Active', 'success']]
  }
}

export function AccountStatus({ account }: { account: Account }) {
  return (
    <Stack component="span" direction="row" useFlexGap sx={{ display: 'inline-flex', flexWrap: 'wrap', gap: 0.5 }}>
      {accountStates(account).map(([text, color]) => <Chip key={text} component="span" size="small" variant="outlined" label={text} color={color} />)}
    </Stack>
  )
}

const providers: Record<string, string> = { google: 'Google' }
export const providerName = (provider: string) => providers[provider] ?? 'Another provider'
