import Paper from '@mui/material/Paper'
import Stack from '@mui/material/Stack'
import Table from '@mui/material/Table'
import TableBody from '@mui/material/TableBody'
import TableCell from '@mui/material/TableCell'
import TableContainer from '@mui/material/TableContainer'
import TableHead from '@mui/material/TableHead'
import TableRow from '@mui/material/TableRow'
import type { ReactNode } from 'react'
import { useParams } from 'react-router'
import { z } from 'zod'
import { CharacterStatus } from '@/entities/character'
import { containerName, loadSchema, LoadText } from '@/entities/inventory'
import { readingSchema } from '@/shared/api'
import { EntityDetail, Fields } from '@/shared/detail'
import { quantity } from '@/shared/lib/format'
import { Id, Missing, Page, ReadingValue } from '@/shared/ui'

const contents = loadSchema.extend({
  items: z.array(z.object({ itemId: z.string(), name: z.string(), count: z.number().int(), gramsPerItem: z.number().int(), grams: z.number().int(), slots: z.number().int() })),
  gear: z.array(z.object({ id: z.string(), definitionId: z.string(), grams: z.number().int(), condition: z.number(), location: z.string(), suitId: z.string().nullable() })),
})
const schema = z.object({
  id: z.string(), characterId: z.string().nullable(), shipId: z.string().nullable(), accountId: z.string().nullable(), characterStatus: z.enum(['alive', 'dead']).nullable(),
  containers: z.array(z.object({ id: z.string(), kind: z.string(), contents: readingSchema(contents) })),
})

const locations: Record<string, string> = { inventory: 'Loose', equipped: 'Worn', drawer: 'Stored', bench: 'On the gear bench', 'module-storage': 'Stored', installed: 'In the suit' }

function Rows({ label, columns, rows }: { label: string; columns: readonly string[]; rows: readonly { key: string; cells: readonly ReactNode[] }[] }) {
  return (
    <TableContainer component={Paper} variant="outlined">
      <Table size="small" aria-label={label}>
        <TableHead><TableRow>{columns.map(column => <TableCell key={column}>{column}</TableCell>)}</TableRow></TableHead>
        <TableBody>{rows.map(({ key, cells }) => <TableRow key={key}>{cells.map((cell, at) => <TableCell key={columns[at]}>{cell}</TableCell>)}</TableRow>)}</TableBody>
      </Table>
    </TableContainer>
  )
}

function Contents({ name, value: { items, gear } }: { name: string; value: z.output<typeof contents> }) {
  return (
    <Stack spacing={2}>
      {items.length > 0 && <Rows label={`Items, ${name}`} columns={['Item', 'Count', 'Each', 'Together', 'Slots']}
        rows={items.map(({ itemId, name, count, gramsPerItem, grams, slots }) => ({ key: itemId, cells: [name, count, quantity(gramsPerItem, 'g'), quantity(grams, 'g'), slots] }))} />}
      {gear.length > 0 && <Rows label={`Gear, ${name}`} columns={['Gear', 'ID', 'Mass', 'Condition', 'Where']}
        rows={gear.map(({ id, definitionId, grams, condition, location }) => ({ key: id, cells: [definitionId, <Id value={id} name="gear" />, quantity(grams, 'g'), quantity(condition / 10, '%'), locations[location] ?? location] }))} />}
      {!items.length && !gear.length && <Missing>Empty</Missing>}
    </Stack>
  )
}

export default function InventoryPage() {
  const id = useParams().id!
  return (
    <Page title="Inventory">
      <EntityDetail key={id} path={'inventories/' + encodeURIComponent(id)} name="inventory" schema={schema}>
        {({ characterId, shipId, accountId, characterStatus, containers, ...inventory }) => <>
          <Fields title="Record" fields={[
            ['ID', <Id value={inventory.id} name="inventory" />],
            [shipId ? 'Ship of the character' : 'Character', characterId ? <Id value={characterId} name="character" to={'/characters/' + encodeURIComponent(characterId)} /> : <Missing>Not recorded</Missing>],
            ...characterStatus ? [['Status', <CharacterStatus status={characterStatus} />] as const] : [],
            ...accountId ? [['Account', <Id value={accountId} name="account" to={'/accounts/' + encodeURIComponent(accountId)} />] as const] : [],
            ...shipId ? [['Ship', <Id value={shipId} name="ship" to={'/ships/' + encodeURIComponent(shipId)} />] as const] : [],
          ]} />
          {containers.length === 0 && <Missing>No container</Missing>}
          {containers.map(({ id, kind, contents }) => <Stack key={id} spacing={2}>
            <Fields title={containerName(kind)} fields={[['ID', <Id value={id} name="container" />], ['Load', <ReadingValue reading={contents}>{value => <LoadText load={value} />}</ReadingValue>]]} />
            {contents.state === 'known' && <Contents name={containerName(kind)} value={contents.value} />}
          </Stack>)}
        </>}
      </EntityDetail>
    </Page>
  )
}
