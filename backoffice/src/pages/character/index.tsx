import Link from '@mui/material/Link'
import { Link as RouterLink, useParams } from 'react-router'
import { z } from 'zod'
import { CharacterStatus, deathCause, presenceName, presenceSchema } from '@/entities/character'
import { placeSchema, PlaceValue } from '@/entities/place'
import { readingSchema, type Reading } from '@/shared/api'
import { EntityDetail, Fields } from '@/shared/detail'
import { quantity } from '@/shared/lib/format'
import { Id, Missing, Page, ReadingValue } from '@/shared/ui'

const condition = z.object({ health: z.number(), hunger: z.number(), fatigue: z.number(), radiation: z.number(), poison: z.number() })
const schema = z.object({
  id: z.string(), accountId: z.string(), username: z.string().nullable(), status: z.enum(['alive', 'dead']), shipId: z.string(), podId: z.string().nullable(),
  death: z.object({ cause: z.string().nullable(), podId: z.string().nullable() }).nullable(), presence: readingSchema(presenceSchema), place: readingSchema(placeSchema), condition: readingSchema(condition),
})
type Condition = z.output<typeof condition>

const meters: readonly (readonly [label: string, text: (condition: Condition) => string])[] = [
  ['Health', ({ health }) => quantity(health, 'of 200')], ['Fed', ({ hunger }) => quantity(hunger * 100, '%')], ['Rested', ({ fatigue }) => quantity(fatigue * 100, '%')],
  ['Radiation', ({ radiation }) => quantity(radiation, 'of 100')], ['Poison', ({ poison }) => quantity(poison, 'of 100')],
]
const conditionFields = (reading: Reading<Condition>) => meters.map(([label, text]) => [label, <ReadingValue reading={reading}>{text}</ReadingValue>] as const)

export default function CharacterPage() {
  const id = useParams().id!
  return (
    <Page title="Character">
      <EntityDetail key={id} path={'characters/' + encodeURIComponent(id)} name="character" schema={schema}>
        {({ accountId, username, status, shipId, podId, death, presence, place, condition, ...character }) => <>
          <Fields title="Record" fields={[
            ['ID', <Id value={character.id} name="character" />], ['Status', <CharacterStatus status={status} />],
            ['Account', <>{username ?? <Missing>Removed</Missing>} <Id value={accountId} name="account" {...username !== null && { to: '/accounts/' + encodeURIComponent(accountId) }} /></>],
            ['Ship', <Id value={shipId} name="ship" to={'/ships/' + encodeURIComponent(shipId)} />],
            ...death ? [['Cause of death', death.cause ? deathCause(death.cause) : <Missing>Not recorded</Missing>] as const, ['Pod of the last life', death.podId ? <Id value={death.podId} name="pod" to={'/stasis-pods/' + encodeURIComponent(death.podId)} /> : <Missing>None</Missing>] as const]
              : [['Pod', podId ? <Id value={podId} name="pod" to={'/stasis-pods/' + encodeURIComponent(podId)} /> : <Missing>None</Missing>] as const, ['Presence', <ReadingValue reading={presence}>{presenceName}</ReadingValue>] as const],
            ['Inventory', <Link component={RouterLink} to={'/inventories/' + encodeURIComponent('character:' + character.id)}>What it carries</Link>],
            [status === 'dead' ? 'Last place' : 'Place', <ReadingValue reading={place}>{value => <PlaceValue place={value} />}</ReadingValue>],
          ]} />
          {status === 'alive' && <Fields title="Condition" fields={conditionFields(condition)} />}
        </>}
      </EntityDetail>
    </Page>
  )
}
