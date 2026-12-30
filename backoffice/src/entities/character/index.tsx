import Chip from '@mui/material/Chip'
import { z } from 'zod'

const causes: Record<string, string> = {
  reassigned: 'Pod was given to somebody else', unassigned: 'Pod was given up', destroyed: 'Pod was destroyed', dismantled: 'Pod was dismantled', power: 'Pod lost its power', wear: 'Pod was worn out',
  'unsafe-logout': 'Left without a pod', hazard: 'Hazard', combat: 'Combat', starvation: 'Starvation', crash: 'Crash',
}
/** A cause that this site does not know yet is shown as Core names it. */
export const deathCause = (cause: string) => causes[cause] ?? cause

export function CharacterStatus({ status }: { status: 'alive' | 'dead' }) {
  return <Chip component="span" size="small" variant="outlined" label={status === 'alive' ? 'Alive' : 'Dead'} color={status === 'alive' ? 'success' : 'default'} />
}

/** Someone who lost the connection stays in the world for a short time. */
export const presenceSchema = z.enum(['online', 'disconnected', 'offline'])
export const presenceName = (presence: z.output<typeof presenceSchema>) => ({ online: 'In the game', disconnected: 'In the world, connection lost', offline: 'Not in the game' })[presence]
