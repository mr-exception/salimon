import { BadRequestException, Controller, Get, Inject, Param, Query, Res } from '@nestjs/common'
import { utcClock, type Clock } from '../accounts/lifecycle'
import type { CoreSimulation } from '../simulation/runtime'
import { importSources } from '../universe/imports/adapter'
import { poolCounts, type Preparation, type PreparerRecord } from '../universe/preparer'
import { bases, recordDigest, type CatalogRecord } from '../universe/records'
import { Admin, adminFailure, available, Staff } from './access'
import type { Permission } from './permissions'
import { listQuery, missing, readLimit, readOne, readPage, readRelated, recordId, startingWith, time, type AdminDatabase } from './read'
import { known, sharedReadings, unavailable, type Reading } from './reading'
import type { StaffSession } from './sessions'

type Response = Parameters<typeof available>[0]
type Row = Record<string, any>
/** Counting stops here, as on the dashboard. */
const countLimit = 100_000
const kinds = ['system', 'star', 'planet', 'moon', 'minor', 'station'] as const
const word = (value: unknown) => typeof value === 'string' && /^[\w:., -]{1,200}$/.test(value) ? value : value === null || value === undefined ? null : 'other'
const byId = { id: { field: '_id', direction: 1, unique: true } } as const
const given = (value: string | undefined, allowed: readonly string[]) => { if (value !== undefined && !allowed.includes(value)) throw new BadRequestException(adminFailure); return value }

/** What the database holds of the universe, and how it is made. It counts only what was written down. The recipe describes far more, which has no list and no number here. */
export function universeReader(db: AdminDatabase, starts: () => CoreSimulation['starts'], clock: Clock = utcClock) {
  const read = sharedReadings(clock), count = async (collection: string, filter: object, hint: string) => {
    const found = await db.collection(collection).countDocuments(filter, { ...readLimit, limit: countLimit + 1, hint })
    return { count: Math.min(found, countLimit), more: found > countLimit }
  }
  const each = async <Name extends string>(names: readonly Name[], counting: (name: Name) => ReturnType<typeof count>) => Object.fromEntries(await Promise.all(names.map(async name => [name, await counting(name)]))) as Record<Name, Awaited<ReturnType<typeof count>>>

  async function active() {
    const head = await readOne(db, 'universe_heads', { _id: 'active' }, ['release', 'digest', 'sequence', 'activatedAt']) as Row | null
    if (!head) return null
    const stored = await readOne(db, 'universe_releases', { _id: head.release }, ['manifest', 'digest', 'publishedAt']) as Row | null
    if (stored?.digest !== head.digest) throw Error('The active release is missing')
    return { head, manifest: stored!.manifest as { layers: { id: string; digest: string }[]; recipe: { id: string; digest: string } | null }, publishedAt: stored!.publishedAt as Date }
  }
  async function release() {
    const found = await active()
    if (!found) return null
    const { head, manifest, publishedAt } = found, layers = new Map((await readRelated(db, 'universe_layers', '_id', manifest.layers.map(({ id }) => id), ['manifest.kind', 'manifest.records', 'manifest.sources', 'manifest.models', 'completedAt']) as Row[]).map(layer => [layer._id, layer]))
    return { id: String(head.release), digest: String(head.digest), sequence: Number(head.sequence), activatedAt: time(head.activatedAt), publishedAt: time(publishedAt), recipe: manifest.recipe && { id: manifest.recipe.id, digest: manifest.recipe.digest },
      layers: manifest.layers.map(({ id, digest }) => {
        const { manifest: layer, completedAt } = layers.get(id) as Row
        return { id, digest, kind: layer.kind as string, records: layer.records as number, models: layer.models as string[], completedAt: time(completedAt),
          sources: (layer.sources as Row[]).slice(0, 20).map(source => ({ id: String(source.id), release: String(source.release), retrievedAt: source.retrievedAt as string | null, attribution: String(source.attribution), use: String(source.use) })) }
      }) }
  }
  /** Bodies in the layers of the active release, and what was prepared beside them. */
  async function coverage() {
    const found = await active(), ids = found?.manifest.layers.map(({ id }) => id) ?? []
    const [byBasis, byKind, prepared, regions, planets, refused] = await Promise.all([
      each(bases, basis => count('universe_records', { layer: { $in: ids }, 'record.basis': basis }, 'v1_admin_layer_basis')), each(kinds, kind => count('universe_records', { layer: { $in: ids }, kind }, 'v1_record_kind')),
      count('universe_bodies', {}, '_id_'), count('universe_neighborhoods', {}, '_id_'), count('universe_starting_worlds', {}, '_id_'), count('universe_refused_planets', {}, '_id_')])
    return { byBasis, byKind, preparedBodies: prepared, preparedRegions: regions, preparedPlanets: planets, refusedPlanets: refused, describedByRecipe: !!found?.manifest.recipe }
  }
  async function imports() {
    const jobs = db.collection<Row & { _id: string }>('universe_import_jobs')
    return { jobs: await each(['waiting', 'staged', 'failed', 'cancelled'], status => count('universe_import_jobs', { status }, 'v1_admin_status')),
      quarantine: await each(['unplaced', 'quarantined', 'proposal'], outcome => count('universe_quarantine', { outcome }, 'v1_admin_outcome')),
      sources: await Promise.all(Object.values(importSources).map(async ({ id, provider }) => {
        const newest = (filter: object) => jobs.find({ adapter: id, ...filter }, { ...readLimit, hint: 'v1_admin_adapter' }).sort({ updatedAt: -1 }).limit(1).project({ status: 1, lastFailure: 1, nextAttemptAt: 1, updatedAt: 1 }).next() as Promise<Row | null>
        const [last, success] = await Promise.all([newest({}), newest({ status: 'staged' })])
        return { id, provider, lastStatus: last ? String(last.status) : null, lastAttemptAt: time(last?.updatedAt), lastSuccessAt: time(success?.updatedAt), lastFailure: word(last?.lastFailure), nextAttemptAt: last?.status === 'waiting' ? time(last.nextAttemptAt) : null }
      })) }
  }
  async function pool() {
    const { open, prepared, preparations, preparer } = await poolCounts(db as never, readLimit), target = await readOne(db, 'universe_starter_targets', { _id: 'open' }, ['target', 'updatedAt']) as Row | null
    const times = (await db.collection<Row>('universe_starter_preparations').find({ state: 'ready' }, { ...readLimit, hint: 'v1_preparation_due' }).sort({ nextAttemptAt: -1 }).limit(100).project({ durationMs: 1 }).toArray())
      .flatMap(({ durationMs }) => typeof durationMs === 'number' ? [durationMs] : []).sort((a, b) => a - b)
    return { open: { ...open, target: target ? Number(target.target) : null }, prepared: { ...prepared, target: preparer ? preparer.target : null }, preparations,
      preparer: preparer && preparerView(preparer), preparationMs: times.length ? { count: times.length, median: times[Math.floor(times.length / 2)]!, most: times.at(-1)! } : null }
  }
  /** Without a holder nobody works, whatever the last one wrote. */
  const preparerView = ({ held, status, updatedAt, lastReadyAt, lastFailure, cache }: PreparerRecord & { held: boolean }) => ({ running: held, status: held ? status : status === 'stopped' || status === 'failing' ? status : 'lost', updatedAt: time(updatedAt), lastReadyAt: time(lastReadyAt),
    lastFailure: lastFailure && { category: word(lastFailure.category), at: time(lastFailure.at) }, cache: cache ?? null })

  const bodyFields = ['id', 'layer', 'digest', 'kind', 'systemId', 'parentId', 'record']
  const bodyRow = ({ id, layer, kind, systemId, parentId, record }: Row) => ({ id, kind, systemId, parentId: parentId ?? null, layer, basis: record.basis, name: record.name ?? null })
  const layersNow = async () => (await active())?.manifest.layers.map(({ id }) => id) ?? []

  return {
    async summary(_query: unknown, permissions: readonly Permission[]) {
      if (Object.keys((_query ?? {}) as object).length) throw new BadRequestException(adminFailure)
      const live = starts(), now = new Date(+clock.now())
      const [activeRelease, covered, importing, ready] = await Promise.all([read('release', release), read('coverage', coverage), read('imports', imports), read('pool', pool)])
      /** What this Core measured since it started. Another one or none has other numbers, so without the game it is unavailable. */
      const beginning: Reading<ReturnType<NonNullable<typeof live>>> | null = !permissions.includes('system.read') ? null : live ? known(live(), 'live', now) : unavailable
      return { release: activeRelease, coverage: covered, imports: importing, pool: ready, starts: beginning }
    },
    async jobs(query: unknown) {
      const page = listQuery(query, 'universe-imports', { filters: ['status', 'source'], sorts: byId }), { status, source } = page.filters
      given(status, ['waiting', 'staged', 'failed', 'cancelled'])
      given(source, Object.values(importSources).map(({ id }) => id))
      const { items, nextCursor } = await readPage(db, 'universe_import_jobs', page, { ...(status && { status }), ...(source && { adapter: source }) }, ['adapter', 'provider', 'status', 'base.release', 'expected', 'rows', 'bytes', 'attempts', 'nextAttemptAt', 'lastFailure', 'result', 'createdAt', 'updatedAt'])
      return { items: (items as Row[]).map(job => ({ id: job._id, source: job.adapter, provider: job.provider, status: job.status, base: job.base?.release ?? null, rows: job.rows, expected: job.expected ?? null, bytes: job.bytes, attempts: job.attempts, lastFailure: word(job.lastFailure),
        nextAttemptAt: job.status === 'waiting' ? time(job.nextAttemptAt) : null, createdAt: time(job.createdAt), updatedAt: time(job.updatedAt),
        result: job.result ? { layer: job.result.layer, records: job.result.records, kept: job.result.kept, proposals: job.result.proposals, unplaced: job.result.unplaced, quarantined: job.result.quarantined } : null })), nextCursor }
    },
    async quarantine(query: unknown) {
      const page = listQuery(query, 'universe-quarantine', { filters: ['job', 'outcome'], sorts: byId }), { job, outcome } = page.filters
      given(outcome, ['unplaced', 'quarantined', 'proposal'])
      const { items, nextCursor } = await readPage(db, 'universe_quarantine', page, { ...(job && { job: recordId(job) }), ...(outcome && { outcome }) }, ['job', 'id', 'outcome', 'reason'])
      return { items: (items as Row[]).map(({ _id, job, id, outcome, reason }) => ({ id: _id, job, bodyId: word(id), outcome, reason: word(reason) })), nextCursor }
    },
    /** Only bodies that were written down. What the recipe describes cannot be listed. */
    async bodies(query: unknown) {
      const page = listQuery(query, 'universe-bodies', { filters: ['kind', 'system', 'id'], sorts: { id: { field: 'id', direction: 1, unique: true } } }), { kind, system, id } = page.filters
      given(kind, kinds)
      const { items, nextCursor } = await readPage(db, 'universe_records', page, { layer: { $in: await layersNow() }, ...(kind && { kind }), ...(system && { systemId: recordId(system) }), ...(id && { id: startingWith(id) }) }, [...bodyFields.filter(name => name !== 'record'), 'record.basis', 'record.name'])
      return { items: (items as Row[]).map(bodyRow), nextCursor }
    },
    async body(id: string) {
      const found = await readOne(db, 'universe_records', { id, layer: { $in: await layersNow() } }, bodyFields) as Row | null
      if (!found) return null
      const record = found.record as CatalogRecord
      if (recordDigest(record) !== found.digest) throw Error('A record of the catalog has changed')
      // The seeds decide what players have to find, so they stay in Core.
      const origin = (value: { basis: string; from: string } | null | undefined) => value ? { basis: value.basis, from: value.from } : null
      return { ...bodyRow(found), digest: String(found.digest), aliases: record.aliases.slice(0, 50).map(({ source, release, id }) => ({ source, release, id })), state: origin(record.state), orbit: origin(record.orbit),
        quantities: Object.entries(record.quantities).map(([name, quantity]) => ({ name, value: quantity!.value, basis: quantity!.basis, from: quantity!.from, interval: quantity!.interval })), documents: record.documents.map(({ kind, revision, digest }) => ({ kind, revision, digest })) }
    },
    async planets(query: unknown) {
      const page = listQuery(query, 'universe-planets', { filters: ['id'], sorts: byId }), { id } = page.filters
      const { items, nextCursor } = await readPage(db, 'universe_starting_worlds', page, id ? { _id: startingWith(id) } : {}, ['bodyId', 'release', 'evidence', 'neighborhood', 'preparedAt']), rows = items as Row[]
      const [regions, starts] = await Promise.all([readRelated(db, 'universe_neighborhoods', '_id', rows.map(({ neighborhood }) => neighborhood), ['neighborhood.radiusM', 'neighborhood.systems', 'neighborhood.kinds', 'neighborhood.bases']),
        rows.length ? db.collection<Row>('universe_starter_places').aggregate<{ _id: { regionId: string; place: string; state: string }; count: number }>([{ $match: { regionId: { $in: rows.map(({ _id }) => _id) } } }, { $group: { _id: { regionId: '$regionId', place: '$place', state: '$state' }, count: { $sum: 1 } } }], { ...readLimit, hint: 'v1_admin_region' }).toArray() : []])
      const around = new Map((regions as Row[]).map(region => [region._id, region.neighborhood]))
      return { items: rows.map(planet => {
        const own = starts.filter(({ _id }) => _id.regionId === planet._id), sum = (state: string) => own.filter(({ _id }) => _id.state === state).reduce((total, { count }) => total + count, 0), region = around.get(planet.neighborhood)
        return { id: planet._id, bodyId: planet.bodyId, release: planet.release, preparedAt: time(planet.preparedAt), place: own.some(({ _id }) => _id.place === 'open') ? 'open' : own.length ? 'prepared' : null, ready: sum('ready'), claimed: sum('claimed'), invalid: sum('invalid'),
          sites: planet.evidence.sites, gravityMps2: planet.evidence.gravityMps2, flightShare: planet.evidence.flightShare, podDays: planet.evidence.podDays, earthDistanceLy: planet.evidence.earthDistanceLy,
          region: region ? { radiusM: region.radiusM, systems: region.systems, bodies: Object.values(region.kinds as Record<string, number>).reduce((total, number) => total + number, 0), kinds: region.kinds, bases: region.bases } : null }
      }), nextCursor }
    },
    async preparations(query: unknown) {
      const page = listQuery(query, 'universe-preparations', { filters: ['state'], sorts: byId }), { state } = page.filters
      given(state, ['preparing', 'waiting', 'ready', 'failed'] satisfies Preparation['state'][])
      const { items, nextCursor } = await readPage(db, 'universe_starter_preparations', page, state ? { state } : {}, ['state', 'attempts', 'nextAttemptAt', 'reason', 'startedAt', 'finishedAt', 'durationMs'])
      return { items: (items as Row[]).map(job => ({ id: job._id, state: job.state, attempts: job.attempts, reason: word(job.reason), nextAttemptAt: job.state === 'waiting' ? time(job.nextAttemptAt) : null, startedAt: time(job.startedAt), finishedAt: time(job.finishedAt), durationMs: job.durationMs ?? null })), nextCursor }
    },
  }
}
export type UniverseReader = ReturnType<typeof universeReader>
export const UNIVERSE_READER = Symbol('Admin universe reader')

@Controller('admin/universe')
export class AdminUniverseController {
  constructor(@Inject(UNIVERSE_READER) private readonly universe: UniverseReader) {}

  @Get() @Admin('world.read')
  summary(@Query() query: unknown, @Staff() staff: StaffSession, @Res({ passthrough: true }) response: Response) { return available(response, () => this.universe.summary(query, staff.permissions)) }

  @Get('imports') @Admin('world.read')
  imports(@Query() query: unknown, @Res({ passthrough: true }) response: Response) { return available(response, () => this.universe.jobs(query)) }

  @Get('quarantine') @Admin('world.read')
  quarantine(@Query() query: unknown, @Res({ passthrough: true }) response: Response) { return available(response, () => this.universe.quarantine(query)) }

  @Get('planets') @Admin('world.read')
  planets(@Query() query: unknown, @Res({ passthrough: true }) response: Response) { return available(response, () => this.universe.planets(query)) }

  @Get('preparations') @Admin('world.read')
  preparations(@Query() query: unknown, @Res({ passthrough: true }) response: Response) { return available(response, () => this.universe.preparations(query)) }

  @Get('bodies') @Admin('world.read')
  bodies(@Query() query: unknown, @Res({ passthrough: true }) response: Response) { return available(response, () => this.universe.bodies(query)) }

  @Get('bodies/:id') @Admin('world.read')
  async body(@Param('id') id: string, @Res({ passthrough: true }) response: Response) {
    const found = await available(response, () => this.universe.body(recordId(id)))
    if (!found) throw missing()
    return found
  }
}
