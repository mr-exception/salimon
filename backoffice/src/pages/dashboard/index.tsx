import Alert from '@mui/material/Alert'
import Box from '@mui/material/Box'
import Chip from '@mui/material/Chip'
import Link from '@mui/material/Link'
import Paper from '@mui/material/Paper'
import ToggleButton from '@mui/material/ToggleButton'
import ToggleButtonGroup from '@mui/material/ToggleButtonGroup'
import Typography from '@mui/material/Typography'
import { useId, type ReactNode } from 'react'
import { Link as RouterLink, useSearchParams } from 'react-router'
import { z } from 'zod'
import { HealthStatus, healthStatusSchema } from '@/entities/health'
import { readingSchema, timeSchema, type Reading } from '@/shared/api'
import { EntityDetail } from '@/shared/detail'
import { quantity } from '@/shared/lib/format'
import { Page, ReadingValue, Time } from '@/shared/ui'
import { Registrations } from './registrations'

const ranges = [7, 30, 90]
const count = z.object({ count: z.number().int(), more: z.boolean() })
type Count = z.output<typeof count>
const sites = { published: z.number().int(), reserved: z.number().int(), unreserved: z.number().int() }
const figure = <Shape extends z.ZodRawShape>(shape: Shape) => readingSchema(z.object(shape)).nullable()
const schema = z.object({
  days: z.number(), accounts: figure({ active: count, unverified: count, suspended: count, deleted: count }),
  registrations: figure({ total: z.number().int(), days: z.array(z.object({ date: z.iso.date(), count: z.number().int() })).max(90) }),
  characters: figure({ alive: count, dead: count }), connected: readingSchema(z.number().int()).nullable(), ships: figure({ active: count, lost: count }), mail: figure({ pending: count, failed: count }),
  startingSites: figure({ ...sites, available: z.number().int().nullable(), planets: z.array(z.object({ id: z.string(), parentId: z.string(), revision: z.string(), regionId: z.string(), open: z.boolean().nullable(), region: healthStatusSchema.nullable(), ...sites })).max(25), more: z.boolean() }),
  startPool: figure({ ready: z.number().int(), target: z.number().int().nullable(), prepared: z.number().int(), preparing: z.boolean() }),
  health: z.object({ observedAt: timeSchema, database: healthStatusSchema, simulation: healthStatusSchema, mailWorker: healthStatusSchema, mailEvents: healthStatusSchema }).nullable(),
})

function Card({ title, wide, children }: { title: string; wide?: boolean; children: ReactNode }) {
  const id = useId()
  return (
    <Paper component="section" variant="outlined" aria-labelledby={id} sx={{ p: 2, minWidth: 0, ...wide && { gridColumn: '1 / -1' } }}>
      <Typography id={id} variant="h2" sx={{ mb: 1.5 }}>{title}</Typography>
      {children}
    </Paper>
  )
}

const number = ({ count, more }: Count) => (more ? 'More than ' : '') + quantity(count, '')

/** One line for each count, with the list that it counts behind it. */
function Counts<Name extends string>({ reading, of }: { reading: Reading<Readonly<Record<Name, Count>>>; of: readonly (readonly [name: Name, label: string, to: string])[] }) {
  return (
    <ReadingValue reading={reading}>{value => (
      <Box component="span" sx={{ display: 'block', mb: 1 }}>
        {of.map(([name, label, to], at) => (
          <Box key={name} component="span" sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: 2, py: 0.25 }}>
            <Link component={RouterLink} to={to} variant="body2">{label}</Link>
            <Typography component="span" sx={at ? undefined : { fontSize: '1.75rem', fontWeight: 600, lineHeight: 1.2 }}>{number(value[name])}</Typography>
          </Box>
        ))}
      </Box>
    )}</ReadingValue>
  )
}

export default function DashboardPage() {
  const [params, setParams] = useSearchParams()
  const days = ranges.find(range => String(range) === params.get('days')) ?? 30
  return (
    <Page title="Dashboard">
      <ToggleButtonGroup exclusive size="small" aria-label="Range of the chart" value={days} sx={{ mb: 2 }}
        onChange={(_, next: number | null) => next && setParams({ days: String(next) }, { replace: true })}>
        {ranges.map(range => <ToggleButton key={range} value={range} sx={{ textTransform: 'none' }}>{range} days</ToggleButton>)}
      </ToggleButtonGroup>
      <EntityDetail path={'dashboard?days=' + days} name="dashboard" schema={schema} everyMs={60_000}>
        {({ accounts, registrations, characters, connected, ships, mail, startingSites, startPool, health }) => (
          <Box sx={{ display: 'grid', gap: 2, gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 15rem), 1fr))' }}>
            {connected && <Card title="Players in the game">
              <ReadingValue reading={connected}>{value => <Typography component="span" sx={{ display: 'block', mb: 1, fontSize: '1.75rem', fontWeight: 600, lineHeight: 1.2 }}>{quantity(value, '')}</Typography>}</ReadingValue>
            </Card>}
            {accounts && <Card title="Accounts"><Counts reading={accounts} of={[['active', 'Active', '/accounts?status=active'], ['unverified', 'Never verified', '/accounts?status=unverified'],
              ['suspended', 'Suspended', '/accounts?status=suspended'], ['deleted', 'Deleted', '/accounts?status=deleted']]} /></Card>}
            {characters && <Card title="Characters"><Counts reading={characters} of={[['alive', 'Alive', '/characters?status=alive'], ['dead', 'Dead', '/characters?status=dead']]} /></Card>}
            {ships && <Card title="Ships"><Counts reading={ships} of={[['active', 'Active', '/ships?status=active'], ['lost', 'Lost', '/ships?status=lost']]} /></Card>}
            {mail && <Card title="Mail"><Counts reading={mail} of={[['pending', 'Waiting', '/mail?status=pending'], ['failed', 'Failed', '/mail?status=failed']]} /></Card>}
            {health && <Card title="Health">
              {([['Database', health.database], ['Game world', health.simulation], ['Mail worker', health.mailWorker], ['Mail events', health.mailEvents]] as const).map(([label, status]) => (
                <Box key={label} sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 2, py: 0.25 }}><Typography variant="body2">{label}</Typography><HealthStatus status={status} /></Box>
              ))}
              <Typography variant="caption" color="textSecondary" sx={{ display: 'block', mt: 1 }}><Time value={health.observedAt} />. <Link component={RouterLink} to="/system">Details</Link></Typography>
            </Card>}
            {startPool && <Card title="Ready starts">
              <ReadingValue reading={startPool} block>{({ ready, target, prepared, preparing }) => <>
                {target !== null && !ready && <Alert severity="error" sx={{ mb: 1.5 }}>No start is ready. Nobody can begin a new run.</Alert>}
                <Typography sx={{ fontSize: '1.75rem', fontWeight: 600, lineHeight: 1.2 }}>{quantity(ready, '')}{target !== null && ` of ${quantity(target, '')}`}</Typography>
                <Typography variant="body2">{target === null ? 'No Core with the game has kept starts here yet. ' : ''}{quantity(prepared, '')} more on prepared planets that are not open. {preparing ? 'More are being prepared.' : 'Nobody prepares more.'}</Typography>
                <Link component={RouterLink} to="/universe" variant="body2">Universe</Link>
              </>}</ReadingValue>
            </Card>}
            {startingSites && <Card title="Starting sites" wide>
              <ReadingValue reading={startingSites} block>{({ published, reserved, unreserved, available, planets, more }) => <>
                {!(available ?? unreserved) && <Alert severity="error" sx={{ mb: 1.5 }}>Every site that is open is reserved. Nobody can begin a new run.</Alert>}
                <Typography sx={{ fontSize: '1.75rem', fontWeight: 600, lineHeight: 1.2 }}>At most {quantity(available ?? unreserved, '')} left</Typography>
                <Typography variant="body2" sx={{ mb: 1 }}>{quantity(reserved, '')} of {quantity(published, '')} published sites are reserved. {available === null ? 'This Core cannot say which planets are open for new runs. ' : available !== unreserved && `${quantity(unreserved - available, '')} more are free on planets that are not open for new runs. `}A site stays reserved after its character dies.
                  One that is left can still be refused, when something stands on it or its resources are used up.</Typography>
                <Box component="ul" sx={{ m: 0, p: 0, listStyle: 'none' }}>
                  {planets.map(({ id, ...planet }) => (
                    <Box key={id} component="li" sx={{ py: 0.75, overflowWrap: 'anywhere' }}>
                      <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', columnGap: 1, rowGap: 0.5 }}>
                        <Link component={RouterLink} to={'/celestial-bodies/' + id} variant="body2">{id}</Link>
                        {planet.open !== null && <Chip component="span" size="small" variant="outlined" label={planet.open ? 'Open for new runs' : 'Closed for new runs'} color={planet.open ? 'success' : 'default'} />}
                        {planet.region && <Box component="span" sx={{ display: 'inline-flex', alignItems: 'center', gap: 0.5 }}><Typography component="span" variant="caption" color="textSecondary">Region</Typography><HealthStatus status={planet.region} /></Box>}
                      </Box>
                      <Typography variant="body2">{planet.unreserved ? `At most ${quantity(planet.unreserved, '')} of ${quantity(planet.published, '')} left` : `All ${quantity(planet.published, '')} reserved`}</Typography>
                      <Typography variant="caption" color="textSecondary" component="span">Region {planet.regionId}, star {planet.parentId}, publication {planet.revision}</Typography>
                    </Box>
                  ))}
                </Box>
                {more && <Typography variant="body2">Only the planets with the fewest sites left are listed.</Typography>}
              </>}</ReadingValue>
            </Card>}
            {registrations && <Card title={`New accounts in the last ${days} days`} wide>
              <ReadingValue reading={registrations} block>{({ total, days: each }) => <>
                <Typography variant="body2" sx={{ mb: 1 }}>{quantity(total, '')} in whole days of UTC, with today so far. Accounts that Core has removed since then are not in it.</Typography>
                <Registrations days={each} />
              </>}</ReadingValue>
            </Card>}
          </Box>
        )}
      </EntityDetail>
    </Page>
  )
}
