import { z } from 'zod'
import { duration, moment, preparationStateNames, preparationStates, reason, UniversePlaces } from '@/entities/universe'
import { timeSchema } from '@/shared/api'
import { quantity } from '@/shared/lib/format'
import { defineList, EntityList } from '@/shared/list'
import { Id, Page } from '@/shared/ui'

const row = z.object({ id: z.string(), state: z.enum(preparationStates), attempts: z.number().int(), reason: z.string().nullable(), nextAttemptAt: timeSchema.nullable(), startedAt: timeSchema.nullable(), finishedAt: timeSchema.nullable(), durationMs: z.number().nullable() })
const preparations = defineList({
  path: 'universe/preparations', name: 'preparations', row,
  filters: [{ kind: 'choice', name: 'state', label: 'State', options: preparationStates.map(value => ({ value, label: preparationStateNames[value] })) }],
  sorts: [{ column: 'id', descending: false }],
  columns: [
    { id: 'id', header: 'Planet', cell: ({ id }) => <Id value={id} name="body" /> },
    { id: 'state', header: 'State', cell: ({ state }) => preparationStateNames[state] },
    { id: 'attempts', header: 'Tries', cell: ({ attempts }) => quantity(attempts, '') },
    { id: 'reason', header: 'Last problem', cell: ({ reason: why }) => reason(why) },
    { id: 'durationMs', header: 'Took', cell: ({ durationMs }) => duration(durationMs) },
    { id: 'startedAt', header: 'Started', cell: ({ startedAt }) => moment(startedAt, 'Unknown') },
    { id: 'finishedAt', header: 'Finished', cell: ({ finishedAt }) => moment(finishedAt, 'Not yet') },
    { id: 'nextAttemptAt', header: 'Next try', cell: ({ nextAttemptAt }) => moment(nextAttemptAt, 'None') },
  ],
})

export default function UniversePreparationsPage() {
  return <Page title="Preparations"><UniversePlaces here="/universe/preparations" /><EntityList list={preparations} /></Page>
}
