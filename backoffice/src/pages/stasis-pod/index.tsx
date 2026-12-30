import type { ReactNode } from 'react'
import { useParams } from 'react-router'
import { z } from 'zod'
import { deathCause } from '@/entities/character'
import { placeSchema, PlaceValue } from '@/entities/place'
import { PodStatus, podStatuses } from '@/entities/stasis-pod'
import { readingSchema, type Reading } from '@/shared/api'
import { EntityDetail, Fields } from '@/shared/detail'
import { quantity } from '@/shared/lib/format'
import { Id, Missing, Page, ReadingValue } from '@/shared/ui'

const condition = z.object({
  condition: z.number(), maximum: z.number(), status: z.string(), levels: z.record(z.string(), z.number()), upgrading: z.object({ property: z.string(), progress: z.number() }).nullable(),
  powered: z.boolean(), watts: z.number(), failure: z.object({ characterId: z.string(), cause: z.string() }).nullable(),
})
const schema = z.object({
  id: z.string(), shipId: z.string(), status: z.enum(podStatuses), place: readingSchema(placeSchema), characterId: z.string().nullable(), accountId: z.string().nullable(),
  occupant: readingSchema(z.object({ characterId: z.string(), presence: z.enum(['online', 'offline']) }).nullable()).nullable(), condition: readingSchema(condition).nullable(),
})
type Condition = z.output<typeof condition>

const character = (id: string) => <Id value={id} name="character" to={'/characters/' + encodeURIComponent(id)} />
const parts: readonly (readonly [label: string, text: (condition: Condition) => ReactNode])[] = [
  ['Condition', ({ condition, maximum, status }) => `${quantity(condition / maximum * 100, '%')}, ${status}`],
  ['Ready', ({ powered, watts }) => `${powered ? 'Yes' : 'No'}, draws ${quantity(watts, 'W')} while somebody is inside`],
  ['Upgrades', ({ levels, upgrading }) => [...Object.entries(levels).map(([name, level]) => `${name} ${level}`), ...upgrading ? [`${upgrading.property} in progress, ${quantity(upgrading.progress * 100, '%')}`] : []].join(', ') || <Missing>None</Missing>],
  ['Failed for', ({ failure }) => failure ? <>{character(failure.characterId)} {deathCause(failure.cause)}</> : <Missing>Nobody</Missing>],
]
const conditionFields = (reading: Reading<Condition>) => parts.map(([label, text]) => [label, <ReadingValue reading={reading}>{text}</ReadingValue>] as const)

export default function StasisPodPage() {
  const id = useParams().id!
  return (
    <Page title="Stasis Pod">
      <EntityDetail key={id} path={'stasis-pods/' + encodeURIComponent(id)} name="pod" schema={schema}>
        {({ shipId, status, place, characterId, accountId, occupant, condition, ...pod }) => <>
          <Fields title="Record" fields={[
            ['ID', <Id value={pod.id} name="pod" />], ['Status', <PodStatus status={status} />], ['Ship', <Id value={shipId} name="ship" to={'/ships/' + encodeURIComponent(shipId)} />],
            ['Assigned to', characterId ? character(characterId) : <Missing>Nobody</Missing>],
            ...accountId ? [['Account', <Id value={accountId} name="account" to={'/accounts/' + encodeURIComponent(accountId)} />] as const] : [],
            ...occupant ? [['Inside', <ReadingValue reading={occupant}>{value => value ? <>{character(value.characterId)} {value.presence === 'online' ? 'Awake' : 'Asleep'}</> : 'Nobody'}</ReadingValue>] as const] : [],
            ['Place', <ReadingValue reading={place}>{value => <PlaceValue place={value} />}</ReadingValue>],
          ]} />
          {condition && <Fields title="State" fields={conditionFields(condition)} />}
        </>}
      </EntityDetail>
    </Page>
  )
}
