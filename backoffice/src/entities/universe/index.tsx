import Link from '@mui/material/Link'
import Stack from '@mui/material/Stack'
import { Link as RouterLink } from 'react-router'
import { z } from 'zod'
import { quantity } from '@/shared/lib/format'
import { Missing, Time } from '@/shared/ui'

export const kinds = ['system', 'star', 'planet', 'moon', 'minor', 'station'] as const
export const kindNames = { system: 'System', star: 'Star', planet: 'Planet', moon: 'Moon', minor: 'Small body', station: 'Station' } as const
/** How it is known that something exists. Invented and observed must never look the same. */
export const bases = ['observed', 'inferred', 'authored', 'fictional'] as const
export const basisNames = { observed: 'Observed', inferred: 'Inferred', authored: 'Written by us', fictional: 'Invented' } as const
export const importStates = ['waiting', 'staged', 'failed', 'cancelled'] as const
export const importStateNames = { waiting: 'In progress', staged: 'Finished', failed: 'Failed', cancelled: 'Cancelled' } as const
export const outcomes = ['unplaced', 'quarantined', 'proposal'] as const
export const outcomeNames = { unplaced: 'No place known', quarantined: 'Set aside', proposal: 'Needs a decision' } as const
export const preparationStates = ['preparing', 'waiting', 'ready', 'failed'] as const
export const preparationStateNames = { preparing: 'Being prepared', waiting: 'Tries again', ready: 'Ready', failed: 'Failed' } as const

/** A count that Core stops at some point, and then says so. */
export const countSchema = z.object({ count: z.number().int(), more: z.boolean() })
export const counted = ({ count, more }: z.output<typeof countSchema>) => (more ? 'More than ' : '') + quantity(count, '')
export const startCounts = z.object({ ready: z.number().int(), claimed: z.number().int(), invalid: z.number().int() })
export const duration = (milliseconds: number | null) => milliseconds === null ? <Missing>Not measured</Missing> : milliseconds < 1000 ? quantity(milliseconds, 'ms') : quantity(milliseconds / 1000, 's')
/** Core's own words, such as `rate_limited`, as people write them. */
export const reason = (word: string | null) => word === null ? <Missing>None</Missing> : word.replaceAll(/[_-]/g, ' ')
export const moment = (value: string | null, without: string) => value === null ? <Missing>{without}</Missing> : <Time value={value} />

const places = [['/universe', 'Overview'], ['/universe/bodies', 'Bodies'], ['/universe/imports', 'Imports'], ['/universe/quarantine', 'Records set aside'], ['/universe/planets', 'Prepared planets'], ['/universe/preparations', 'Preparations']] as const
/** The way between the pages of the universe. */
export function UniversePlaces({ here }: { here?: (typeof places)[number][0] }) {
  return (
    <Stack component="nav" aria-label="Universe" direction="row" useFlexGap sx={{ flexWrap: 'wrap', columnGap: 2, rowGap: 0.5, mb: 2 }}>
      {places.map(([to, text]) => <Link key={to} component={RouterLink} to={to} aria-current={to === here ? 'page' : undefined} {...to === here && { color: 'textPrimary', underline: 'none' as const }}>{text}</Link>)}
    </Stack>
  )
}
