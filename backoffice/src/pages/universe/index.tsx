import Alert from '@mui/material/Alert'
import Box from '@mui/material/Box'
import Link from '@mui/material/Link'
import Typography from '@mui/material/Typography'
import { useId, type ReactNode } from 'react'
import Paper from '@mui/material/Paper'
import { Link as RouterLink } from 'react-router'
import { z } from 'zod'
import { bases, basisNames, counted, countSchema, duration, importStateNames, importStates, kindNames, kinds, moment, outcomeNames, outcomes, preparationStateNames, preparationStates, reason, startCounts, UniversePlaces } from '@/entities/universe'
import { readingSchema, timeSchema } from '@/shared/api'
import { EntityDetail, Fields } from '@/shared/detail'
import { quantity } from '@/shared/lib/format'
import { Id, Missing, Page, ReadingValue, Time } from '@/shared/ui'

const each = <Name extends string>(names: readonly Name[]) => z.record(z.enum(names as readonly [Name, ...Name[]]), countSchema)
const whole = z.number().int(), cache = z.object({ hits: whole, misses: whole, evictions: whole, weight: whole, entries: whole })
const schema = z.object({
  release: readingSchema(z.object({ id: z.string(), digest: z.string(), sequence: whole, activatedAt: timeSchema.nullable(), publishedAt: timeSchema.nullable(), recipe: z.object({ id: z.string(), digest: z.string() }).nullable(),
    layers: z.array(z.object({ id: z.string(), digest: z.string(), kind: z.string(), records: whole, models: z.array(z.string()), completedAt: timeSchema.nullable(),
      sources: z.array(z.object({ id: z.string(), release: z.string(), retrievedAt: z.string().nullable(), attribution: z.string(), use: z.string() })) })) }).nullable()),
  coverage: readingSchema(z.object({ byBasis: each(bases), byKind: each(kinds), preparedBodies: countSchema, preparedRegions: countSchema, preparedPlanets: countSchema, refusedPlanets: countSchema, describedByRecipe: z.boolean() })),
  imports: readingSchema(z.object({ jobs: each(importStates), quarantine: each(outcomes), sources: z.array(z.object({ id: z.string(), provider: z.string(), lastStatus: z.string().nullable(), lastAttemptAt: timeSchema.nullable(), lastSuccessAt: timeSchema.nullable(),
    lastFailure: z.string().nullable(), nextAttemptAt: timeSchema.nullable() })) })),
  pool: readingSchema(z.object({ open: startCounts.extend({ target: whole.nullable() }), prepared: startCounts.extend({ target: whole.nullable() }), preparations: z.record(z.enum(preparationStates), whole),
    preparer: z.object({ running: z.boolean(), status: z.string(), updatedAt: timeSchema.nullable(), lastReadyAt: timeSchema.nullable(), lastFailure: z.object({ category: z.string().nullable(), at: timeSchema.nullable() }).nullable(), cache: z.object({ sectors: cache, systems: cache }).nullable() }).nullable(),
    preparationMs: z.object({ count: whole, median: z.number(), most: z.number() }).nullable() })),
  starts: readingSchema(z.object({ begun: whole, withoutPlace: whole, recent: whole, p50Ms: z.number().nullable(), p95Ms: z.number().nullable(), p99Ms: z.number().nullable() })).nullable(),
})
type Summary = z.output<typeof schema>
type Known<Part> = Extract<Part, { state: 'known' }> extends { value: infer Value } ? Value : never
type Starts = Known<Summary['pool']>['open']

const preparerTexts: Readonly<Record<string, string>> = { starting: 'Starting', preparing: 'Preparing', full: 'Has prepared enough', 'no-recipe': 'The active release has no recipe', exhausted: 'Found no more planets', failing: 'Fails and tries again', stopped: 'Stopped', lost: 'Lost. It ended without saying so' }
const list = (to: string, text: ReactNode) => <Link component={RouterLink} to={to}>{text}</Link>

function Part({ title, children }: { title: string; children: ReactNode }) {
  const id = useId()
  return (
    <Paper component="section" variant="outlined" aria-labelledby={id} sx={{ p: 2, minWidth: 0 }}>
      <Typography id={id} variant="h2" sx={{ mb: 1.5 }}>{title}</Typography>
      {children}
    </Paper>
  )
}
/** Lines inside a part. */
function Lines({ of }: { of: readonly (readonly [label: string, value: ReactNode])[] }) {
  return (
    <Box component="dl" sx={{ m: 0, display: 'grid', gridTemplateColumns: 'minmax(8rem, max-content) 1fr', columnGap: 3, rowGap: 0.5 }}>
      {of.map(([label, value]) => <Box key={label} sx={{ display: 'contents' }}><Typography component="dt" variant="body2" color="textSecondary">{label}</Typography><Typography component="dd" variant="body2" sx={{ m: 0, minWidth: 0, overflowWrap: 'anywhere' }}>{value}</Typography></Box>)}
    </Box>
  )
}

/** Ready, and how many there should be. Without a target nobody keeps a number. */
function ready({ ready, target }: Starts) {
  return <Box component="span" sx={{ fontSize: '1.25rem', fontWeight: 600 }}>{quantity(ready, '')}{target !== null && ` of ${quantity(target, '')}`}</Box>
}
const startLines = (name: string, starts: Starts) => [[`${name}, ready`, ready(starts)], [`${name}, taken`, quantity(starts.claimed, '')], [`${name}, invalid`, quantity(starts.invalid, '')]] as const

export default function UniversePage() {
  return (
    <Page title="Universe">
      <UniversePlaces here="/universe" />
      <EntityDetail path="universe" name="universe" schema={schema} everyMs={60_000}>
        {({ release, coverage, imports, pool, starts }) => <>
          <Box sx={{ display: 'grid', gap: 2, gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 24rem), 1fr))' }}>
            <Part title="Starts for new players">
              <ReadingValue reading={pool} block>{({ open, prepared, preparations, preparer, preparationMs }) => <>
                {open.target !== null && open.ready === 0 && <Alert severity="error" sx={{ mb: 1.5 }}>No start is ready. Nobody can begin a new run.</Alert>}
                {open.target !== null && open.ready > 0 && open.ready < open.target && <Alert severity="warning" sx={{ mb: 1.5 }}>Fewer starts are ready than there should be.</Alert>}
                {open.target === null && <Alert severity="info" sx={{ mb: 1.5 }}>No Core with the game has kept starts here yet.</Alert>}
                <Lines of={[...startLines('On open planets', open), ...startLines('On prepared planets', prepared),
                  ...preparationStates.map(state => [`Planets: ${preparationStateNames[state].toLowerCase()}`, list('/universe/preparations?state=' + state, quantity(preparations[state], ''))] as const),
                  ['Time for a planet', preparationMs ? <>{duration(preparationMs.median)} in the middle, {duration(preparationMs.most)} at most, of the last {quantity(preparationMs.count, '')}</> : <Missing>None was prepared</Missing>],
                  ['Preparer', preparer ? preparerTexts[preparer.status] ?? 'Unknown' : <Missing>Never ran</Missing>],
                  ...preparer ? [['Last word of it', moment(preparer.updatedAt, 'None')], ['Last planet', moment(preparer.lastReadyAt, 'None')], ['Last problem', preparer.lastFailure ? <>{reason(preparer.lastFailure.category)}, {moment(preparer.lastFailure.at, 'at an unknown time')}</> : reason(null)],
                    ['Its cache', preparer.cache ? `${quantity(preparer.cache.sectors.hits + preparer.cache.systems.hits, '')} found, ${quantity(preparer.cache.sectors.misses + preparer.cache.systems.misses, '')} loaded, ${quantity(preparer.cache.sectors.evictions + preparer.cache.systems.evictions, '')} dropped` : <Missing>Not measured</Missing>]] as const : []]} />
              </>}</ReadingValue>
            </Part>
            {starts && <Part title="New runs">
              <ReadingValue reading={starts} block>{({ begun, withoutPlace, recent, p50Ms, p95Ms, p99Ms }) => <>
                <Lines of={[['Begun', quantity(begun, '')], ['Found no start', quantity(withoutPlace, '')], ['Half were faster than', duration(p50Ms)], ['95% were faster than', duration(p95Ms)], ['99% were faster than', duration(p99Ms)]]} />
                <Typography variant="body2" sx={{ mt: 1 }}>Since this Core started. The times are those of the last {quantity(recent, '')}.</Typography>
              </>}</ReadingValue>
            </Part>}
            <Part title="Written bodies">
              <ReadingValue reading={coverage} block>{({ byBasis, byKind, preparedBodies, preparedRegions, preparedPlanets, refusedPlanets, describedByRecipe }) => <>
                <Lines of={[...bases.map(basis => [basisNames[basis], counted(byBasis[basis])] as const), ...kinds.map(kind => [`Kind: ${kindNames[kind].toLowerCase()}`, list('/universe/bodies?kind=' + kind, counted(byKind[kind]))] as const),
                  ['Prepared bodies', counted(preparedBodies)], ['Prepared regions', counted(preparedRegions)], ['Prepared planets', list('/universe/planets', counted(preparedPlanets))], ['Refused planets', counted(refusedPlanets)]]} />
                <Typography variant="body2" sx={{ mt: 1 }}>{describedByRecipe ? 'These numbers are only bodies that were written down. The recipe describes many more in the rest of the galaxy. They were never counted, so there is no number for them.' : 'These are all bodies of the active release. It has no recipe for the rest of the galaxy.'}</Typography>
              </>}</ReadingValue>
            </Part>
            <Part title="Sources">
              <ReadingValue reading={imports} block>{({ jobs, quarantine, sources }) => <>
                <Lines of={[...importStates.map(state => [`Imports: ${importStateNames[state].toLowerCase()}`, list('/universe/imports?status=' + state, counted(jobs[state]))] as const),
                  ...outcomes.map(outcome => [`Records: ${outcomeNames[outcome].toLowerCase()}`, list('/universe/quarantine?outcome=' + outcome, counted(quarantine[outcome]))] as const)]} />
                {sources.map(source => (
                  <Box key={source.id} component="section" aria-label={'Source ' + source.id} sx={{ mt: 1.5 }}>
                    <Typography variant="body2" sx={{ fontWeight: 600, overflowWrap: 'anywhere' }}>{list('/universe/imports?source=' + source.id, source.id)}</Typography>
                    {source.lastStatus === null ? <Typography variant="body2"><Missing>Was never asked</Missing></Typography>
                      : <Lines of={[['Last import', importStateNames[source.lastStatus as keyof typeof importStateNames] ?? 'Unknown'], ['Last sign of it', moment(source.lastAttemptAt, 'None')], ['Last success', moment(source.lastSuccessAt, 'None yet')], ['Last failure', reason(source.lastFailure)],
                        ...source.nextAttemptAt ? [['Goes on', <Time value={source.nextAttemptAt} />] as const] : []]} />}
                  </Box>
                ))}
              </>}</ReadingValue>
            </Part>
          </Box>
          <ReadingValue reading={release} block>{value => value === null ? <Alert severity="info">This database has no universe yet.</Alert> : <>
            <Fields title="Active release" fields={[['Name', value.id], ['Digest', <Id value={value.digest} name="digest" />], ['Number', quantity(value.sequence, '')], ['Published', moment(value.publishedAt, 'Unknown')], ['Active since', moment(value.activatedAt, 'Unknown')],
              ['Recipe for the rest of the galaxy', value.recipe ? <>{value.recipe.id} <Id value={value.recipe.digest} name="digest" /></> : <Missing>None</Missing>]]} />
            {value.layers.map(layer => (
              <Box key={layer.id} sx={{ mt: 2 }}>
                <Fields title={`Layer ${layer.id}`} fields={[['Holds', reason(layer.kind)], ['Digest', <Id value={layer.digest} name="digest" />], ['Records', quantity(layer.records, '')], ['Models', layer.models.join(', ') || <Missing>None</Missing>], ['Finished', moment(layer.completedAt, 'Unknown')],
                  ...layer.sources.flatMap((source, at) => [[`Source ${at + 1}`, <>{source.id}, release {source.release}, {source.retrievedAt ? <>read {z.iso.datetime().safeParse(source.retrievedAt).success ? <Time value={source.retrievedAt} /> : source.retrievedAt}</> : <Missing>written by hand</Missing>}</>] as const,
                    [`Credit ${at + 1}`, source.attribution] as const, [`Terms ${at + 1}`, source.use] as const])]} />
              </Box>
            ))}
          </>}</ReadingValue>
        </>}
      </EntityDetail>
    </Page>
  )
}
