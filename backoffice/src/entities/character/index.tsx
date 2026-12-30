import Chip from '@mui/material/Chip'

const causes: Record<string, string> = {
  reassigned: 'Pod was given to somebody else', unassigned: 'Pod was given up', destroyed: 'Pod was destroyed', dismantled: 'Pod was dismantled', power: 'Pod lost its power', wear: 'Pod was worn out',
  'unsafe-logout': 'Left without a pod', hazard: 'Hazard', combat: 'Combat', starvation: 'Starvation', crash: 'Crash',
}
/** A cause that this site does not know yet is shown as Core names it. */
export const deathCause = (cause: string) => causes[cause] ?? cause

export function CharacterStatus({ status }: { status: 'alive' | 'dead' }) {
  return <Chip component="span" size="small" variant="outlined" label={status === 'alive' ? 'Alive' : 'Dead'} color={status === 'alive' ? 'success' : 'default'} />
}
