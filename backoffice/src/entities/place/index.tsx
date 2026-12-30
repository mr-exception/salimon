import Box from '@mui/material/Box'
import { z } from 'zod'
import { Id } from '@/shared/ui'

const kinds: Record<string, string> = { 'planet-fixed': 'On the planet', 'ship-local': 'In the ship', 'station-local': 'In the station', 'wreck-local': 'In the wreck', 'open-space': 'In open space near' }
export const placeSchema = z.object({ kind: z.string(), regionId: z.string(), supportId: z.string(), position: z.array(z.number()).length(3) })
export type Place = z.output<typeof placeSchema>

/** The frame that a position belongs to, and the position as Core has it. Rounding would hide what staff compare. */
export function PlaceValue({ place: { kind, supportId, position } }: { place: Place }) {
  return (
    <Box component="span" sx={{ display: 'block' }}>
      {kinds[kind] ?? kind} <Id value={supportId} name="place" {...kind === 'ship-local' && { to: '/ships/' + encodeURIComponent(supportId) }} />
      <Box component="code" sx={{ display: 'block', fontSize: '0.8125rem', overflowWrap: 'anywhere' }}>{position.join(', ')} m</Box>
    </Box>
  )
}
