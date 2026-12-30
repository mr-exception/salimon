import Chip from '@mui/material/Chip'

export const shipStatuses = ['active', 'lost', 'missing'] as const
/** A missing ship has an owner on record, but neither a present state nor an end. */
const statuses = { active: ['Active', 'success'], lost: ['Lost', 'default'], missing: ['No record', 'warning'] } as const

export function ShipStatus({ status }: { status: (typeof shipStatuses)[number] }) {
  const [text, color] = statuses[status]
  return <Chip component="span" size="small" variant="outlined" label={text} color={color} />
}

const motions: Record<string, string> = {
  landed: 'Landed', takeoff: 'Taking off', orbit: 'In orbit', landing: 'Landing', meeting: 'Meeting another craft', holding: 'Waiting beside another craft', docking: 'Docking', docked: 'Docked', undocking: 'Undocking',
  settling: 'Returning to its orbit', steadying: 'Steadying', drifting: 'Drifting', down: 'Down outside its site', orient: 'Turning', burn: 'Burning', coast: 'Coasting', velocity: 'Matching speed', capture: 'Entering orbit',
}
/** A motion that this site does not know yet is shown as Core names it. */
export const motionName = (motion: string) => motions[motion] ?? motion
