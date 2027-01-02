import { z } from 'zod'
import { bases, basisNames, kinds, moment, UniversePlaces } from '@/entities/universe'
import { timeSchema } from '@/shared/api'
import { quantity } from '@/shared/lib/format'
import { defineList, EntityList } from '@/shared/list'
import { Id, Missing, Page } from '@/shared/ui'

const whole = z.number().int(), lightYearM = 9_460_730_472_580_800
const row = z.object({ id: z.string(), bodyId: z.string(), release: z.string(), preparedAt: timeSchema.nullable(), place: z.enum(['open', 'prepared']).nullable(), ready: whole, claimed: whole, invalid: whole, sites: whole, gravityMps2: z.number(), earthDistanceLy: z.number(),
  region: z.object({ radiusM: z.number(), systems: whole, bodies: whole, kinds: z.partialRecord(z.enum(kinds), whole), bases: z.partialRecord(z.enum(bases), whole) }).nullable() })
const placeNames = { open: 'Open for new runs', prepared: 'Waits to be opened' } as const
const planets = defineList({
  path: 'universe/planets', name: 'prepared planets', row,
  filters: [{ kind: 'text', name: 'id', label: 'ID', help: 'The start of it, at least 3 characters', maxLength: 128, pattern: /^[\w:.-]{3,128}$/ }],
  sorts: [{ column: 'id', descending: false }],
  columns: [
    { id: 'id', header: 'Region', cell: ({ id }) => <Id value={id} name="region" /> },
    { id: 'place', header: 'State', cell: ({ place }) => place ? placeNames[place] : <Missing>Has no starts</Missing> },
    { id: 'starts', header: 'Starts', cell: ({ ready, claimed, invalid }) => `${quantity(ready, '')} ready, ${quantity(claimed, '')} taken, ${quantity(invalid, '')} invalid` },
    { id: 'region', header: 'Around it', cell: ({ region }) => region ? `${quantity(region.bodies, '')} bodies in ${quantity(region.systems, '')} systems, ${quantity(region.radiusM / lightYearM, 'ly')}` : <Missing>Not prepared</Missing> },
    { id: 'bases', header: 'Known by', cell: ({ region }) => region ? bases.filter(basis => region.bases[basis]).map(basis => `${basisNames[basis]} ${quantity(region.bases[basis]!, '')}`).join(', ') : <Missing>Not prepared</Missing> },
    { id: 'gravity', header: 'Gravity', cell: ({ gravityMps2 }) => quantity(gravityMps2, 'm/s²') },
    { id: 'earth', header: 'From Earth', cell: ({ earthDistanceLy }) => quantity(earthDistanceLy, 'ly') },
    { id: 'body', header: 'Body', cell: ({ bodyId }) => <Id value={bodyId} name="body" /> },
    { id: 'release', header: 'Release', cell: ({ release }) => release },
    { id: 'preparedAt', header: 'Prepared', cell: ({ preparedAt }) => moment(preparedAt, 'Unknown') },
  ],
})

export default function UniversePlanetsPage() {
  return <Page title="Prepared planets"><UniversePlaces here="/universe/planets" /><EntityList list={planets} /></Page>
}
