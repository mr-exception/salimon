import Box from '@mui/material/Box'
import Link from '@mui/material/Link'
import { Link as RouterLink, useParams } from 'react-router'
import { z } from 'zod'
import { placeSchema, PlaceValue } from '@/entities/place'
import { motionName, shipStatuses, ShipStatus } from '@/entities/ship'
import { readingSchema, type Reading } from '@/shared/api'
import { EntityDetail, Fields } from '@/shared/detail'
import { quantity } from '@/shared/lib/format'
import { Id, Missing, Page, ReadingValue } from '@/shared/ui'

const levels = z.record(z.string(), z.number())
const worn = z.object({ condition: z.number(), maximum: z.number(), status: z.string(), levels })
const job = z.object({ recipeId: z.string(), progress: z.number(), paused: z.boolean() }).nullable()
const systems = z.object({
  chargeJ: z.number(), capacityJ: z.number(), fuel: z.array(z.object({ itemId: z.string(), remaining: z.number() }).nullable()), fabricator: job, bench: job,
  modules: z.object({ core: worn, thruster: worn, storage: z.object({ levels }) }), locker: z.number().nullable(),
})
const schema = z.object({
  id: z.string(), characterId: z.string().nullable(), status: z.enum(shipStatuses), regionId: z.string().nullable(), podIds: z.array(z.string()), place: readingSchema(placeSchema).nullable(),
  motion: readingSchema(z.object({ status: z.string(), velocityMps: z.array(z.number()).length(3) })).nullable(), door: readingSchema(z.enum(['open', 'closed'])).nullable(), systems: readingSchema(systems).nullable(),
  wreck: z.object({ id: z.string(), place: placeSchema, removed: z.boolean() }).nullable(),
})
type Systems = z.output<typeof systems>

const percent = (part: number) => quantity(part * 100, '%')
const jobText = (work: Systems['fabricator']) => work ? `${work.recipeId}, ${percent(work.progress)}${work.paused ? ', waiting for power' : ''}` : 'Idle'
const levelsText = (of: Record<string, number>) => Object.entries(of).map(([name, level]) => `${name} ${level}`).join(', ') || 'No upgrades'
const wornText = ({ condition, maximum, status, levels }: z.output<typeof worn>) => `${percent(condition / maximum)}, ${status}. ${levelsText(levels)}`
const parts: readonly (readonly [label: string, text: (systems: Systems) => string])[] = [
  ['Charge', ({ chargeJ, capacityJ }) => `${quantity(chargeJ / 1e6, 'MJ')} of ${quantity(capacityJ / 1e6, 'MJ')}`],
  ['Fuel', ({ fuel }) => fuel.flatMap(slot => slot ? [`${slot.itemId} ${percent(slot.remaining)}`] : []).join(', ') || 'Empty'],
  ['Fabricator', ({ fabricator }) => jobText(fabricator)], ['Gear bench', ({ bench }) => jobText(bench)],
  ['Core', ({ modules }) => wornText(modules.core)], ['Thruster', ({ modules }) => wornText(modules.thruster)], ['Storage', ({ modules }) => levelsText(modules.storage.levels)],
  ['Utility locker', ({ locker }) => locker === null ? 'Not started' : locker >= 1 ? 'Built' : percent(locker)],
]
const systemFields = (reading: Reading<Systems>) => parts.map(([label, text]) => [label, <ReadingValue reading={reading}>{text}</ReadingValue>] as const)

export default function ShipPage() {
  const id = useParams().id!
  return (
    <Page title="Ship">
      <EntityDetail key={id} path={'ships/' + encodeURIComponent(id)} name="ship" schema={schema}>
        {({ characterId, status, regionId, podIds, place, motion, door, systems, wreck, ...ship }) => <>
          <Fields title="Record" fields={[
            ['ID', <Id value={ship.id} name="ship" />], ['Status', <ShipStatus status={status} />],
            ['Character', characterId ? <Id value={characterId} name="character" to={'/characters/' + encodeURIComponent(characterId)} /> : <Missing>Not recorded</Missing>],
            ['Region', regionId ?? <Missing>Not recorded</Missing>],
            ['Pods', podIds.length ? podIds.map(pod => <Box key={pod} component="span" sx={{ display: 'block' }}><Id value={pod} name="pod" to={'/stasis-pods/' + encodeURIComponent(pod)} /></Box>) : <Missing>None</Missing>],
            ...status === 'active' ? [['Inventory', <Link component={RouterLink} to={'/inventories/' + encodeURIComponent('ship:' + ship.id)}>What it stores</Link>] as const] : [],
            ...place ? [['Place', <ReadingValue reading={place}>{value => <PlaceValue place={value} />}</ReadingValue>] as const] : [],
            ...motion ? [['Motion', <ReadingValue reading={motion}>{({ status, velocityMps }) => `${motionName(status)}, ${quantity(Math.hypot(...velocityMps), 'm/s')}`}</ReadingValue>] as const] : [],
            ...door ? [['Door', <ReadingValue reading={door}>{value => value === 'open' ? 'Open' : 'Closed'}</ReadingValue>] as const] : [],
          ]} />
          {systems && <Fields title="Systems" fields={systemFields(systems)} />}
          {wreck && <Fields title="Wreck" fields={[['ID', <Id value={wreck.id} name="wreck" />], ['State', wreck.removed ? 'Removed from the world' : 'In the world'], ['Place', <PlaceValue place={wreck.place} />]]} />}
        </>}
      </EntityDetail>
    </Page>
  )
}
