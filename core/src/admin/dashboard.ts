import { BadRequestException, Controller, Get, Inject, Query, Res } from '@nestjs/common'
import { utcClock, type Clock } from '../accounts/lifecycle'
import { Admin, adminFailure, available, Staff } from './access'
import { starterSiteKeys } from '../characters/canonical-starter-allocation'
import { poolCounts } from '../universe/preparer'
import type { StartingPlanet } from '../world/catalog'
import type { Live } from './characters'
import type { Permission } from './permissions'
import { readLimit, type AdminDatabase } from './read'
import { known, sharedReadings, unavailable, type Reading } from './reading'
import type { StaffSession } from './sessions'
import type { SystemReader } from './system'

type Response = Parameters<typeof available>[0]
const dayMs = 86_400_000
export const dashboardDays = [7, 30, 90] as const
/** Counting stops here, so that many records cost no more than some. */
const countLimit = 100_000
/** The planets with the fewest sites left come first. The totals have all of them. */
const planetLimit = 25

/** Each figure has its own owner, its own permission and its own failure. */
export function dashboardReader(db: AdminDatabase, observe: Live, system: SystemReader, startingPlanets: () => Promise<readonly StartingPlanet[]>, openRegions: () => readonly string[] | undefined = () => undefined, clock: Clock = utcClock) {
  const count = async (collection: string, filter: object, hint: string) => {
    const counted = await db.collection(collection).countDocuments(filter, { ...readLimit, limit: countLimit + 1, hint })
    return { count: Math.min(counted, countLimit), more: counted > countLimit }
  }
  /** `more` marks a lower bound. */
  const counts = async <Name extends string>(of: Readonly<Record<Name, ReturnType<typeof count>>>) =>
    Object.fromEntries(await Promise.all(Object.entries(of).map(async ([name, counting]) => [name, await counting]))) as Record<Name, Awaited<ReturnType<typeof count>>>

  /** Whole days in UTC. The last one is today, so it is not over yet. */
  async function registrations(days: number) {
    const today = Math.floor(+clock.now() / dayMs) * dayMs, from = today - (days - 1) * dayMs
    const found = await db.collection('accounts').aggregate<{ _id: Date; count: number }>([
      { $match: { createdAt: { $gte: new Date(from), $lt: new Date(today + dayMs) } } }, { $limit: countLimit + 1 }, { $project: { _id: 0, createdAt: 1 } },
      { $group: { _id: { $dateTrunc: { date: '$createdAt', unit: 'day', timezone: 'UTC' } }, count: { $sum: 1 } } },
    ], { ...readLimit, hint: 'v1_admin_created' }).toArray()
    const byDay = new Map(found.map(({ _id, count }) => [+_id, count])), total = found.reduce((sum, { count }) => sum + count, 0)
    // A part of the days would look like a drop.
    if (total > countLimit) throw Error('Too many registrations for one answer')
    return { total, days: Array.from({ length: days }, (_, day) => ({ date: new Date(from + day * dayMs).toISOString().slice(0, 10), count: byDay.get(from + day * dayMs) ?? 0 })) }
  }

  /** Reservations outlive their runs, so neither accounts nor characters tell how many sites are left. */
  async function readStartingSites() {
    const published = await startingPlanets()
    if (published.reduce((sum, { siteIds }) => sum + siteIds.length, 0) > countLimit) throw Error('Too many starting sites for one answer')
    const keys = published.map(({ id, regionId, siteIds }) => siteIds.map(site => starterSiteKeys(id, regionId, site)))
    const found = await db.collection<{ _id: string }>('starter_site_reservations').find({ _id: { $in: keys.flat(2) } }, { ...readLimit, hint: '_id_' }).project<{ _id: string }>({ _id: 1 }).toArray()
    const reserved = new Set(found.map(({ _id }) => _id))
    const open = openRegions()
    const planets = published.map(({ id, parentId, revision, regionId }, at) => {
      const sites = keys[at]!, taken = sites.filter(names => names.some(name => reserved.has(name))).length
      return { id, parentId, revision, regionId, open: open ? open.includes(regionId) : null, published: sites.length, reserved: taken, unreserved: sites.length - taken }
    }).sort((a, b) => a.unreserved - b.unreserved || (a.id < b.id ? -1 : 1))
    const total = (of: 'published' | 'reserved' | 'unreserved') => planets.reduce((sum, planet) => sum + planet[of], 0)
    const available = open ? planets.reduce((sum, planet) => sum + (planet.open ? planet.unreserved : 0), 0) : null
    return { published: total('published'), reserved: total('reserved'), unreserved: total('unreserved'), available, planets: planets.slice(0, planetLimit), more: planets.length > planetLimit }
  }

  /** The starts that wait for new players. Everything else about them is in the universe. */
  async function startPool() {
    const { open, prepared, preparer } = await poolCounts(db as never, readLimit), target = await db.collection<{ _id: string; target: number }>('universe_starter_targets').findOne({ _id: 'open' }, readLimit)
    return { ready: open.ready, target: target?.target ?? null, prepared: prepared.ready, preparing: preparer?.held ?? false }
  }

  const durable = {
    accounts: () => counts({ active: count('accounts', { status: 'active' }, 'v1_admin_status_created'), unverified: count('accounts', { emailVerifiedAt: null }, 'v1_admin_verified_created'),
      suspended: count('accounts', { status: 'suspended' }, 'v1_admin_status_created'), deleted: count('accounts', { status: 'deleted' }, 'v1_admin_status_created') }),
    characters: () => counts({ alive: count('characters', { status: 'alive' }, 'v1_admin_status'), dead: count('characters', { status: 'dead' }, 'v1_admin_status') }),
    ships: () => counts({ active: count('ship_custody', {}, 'v1_admin_ship'), lost: count('ship_terminal_outcomes', {}, '_id_') }),
    mail: () => counts({ pending: count('mail_outbox', { status: 'pending' }, 'v1_admin_status_created'), failed: count('mail_outbox', { status: 'failed' }, 'v1_admin_status_created') }),
  }
  const read = sharedReadings(clock)
  const connected = (): Reading<number> => {
    const live = observe()
    return live ? known(live.connected, 'live', live.observedAt) : unavailable
  }

  return async (query: unknown, permissions: readonly Permission[]) => {
    const { days: asked = '30', ...rest } = (query ?? {}) as Record<string, unknown>, days = dashboardDays.find(days => String(days) === asked)
    if (!days || Object.keys(rest).length) throw new BadRequestException(adminFailure)
    /** Null is a figure that this member may not see. */
    const may = async <Value>(permission: Permission, figure: () => Promise<Value> | Value) => permissions.includes(permission) ? await figure() : null
    const [accounts, registered, characters, inGame, ships, mail, sites, pool, observed] = await Promise.all([
      may('accounts.read', () => read('accounts', durable.accounts)), may('accounts.read', () => read('registrations ' + days, () => registrations(days))),
      may('characters.read', () => read('characters', durable.characters)), may('characters.read', connected), may('ships.read', () => read('ships', durable.ships)),
      may('mail.read', () => read('mail', durable.mail)), may('world.read', () => read('starting sites', readStartingSites)), may('world.read', () => read('start pool', startPool)), may('system.read', system),
    ])
    const health = observed && { observedAt: observed.observedAt, database: observed.database.status, simulation: observed.simulation.status, mailWorker: observed.mail.worker!.status, mailEvents: observed.mail.sqs!.status }
    /** The sites are shared for some seconds. Whether a region runs is as new as the health beside it. */
    const regionStatus = (id: string): string | null => observed && (observed.simulation.regions.find(region => region.id === id)?.status ?? (observed.simulation.status === 'off' ? 'off' : 'unknown'))
    const startingSites = sites?.state === 'known' ? { ...sites, value: { ...sites.value, planets: sites.value.planets.map(planet => ({ ...planet, region: regionStatus(planet.regionId) })) } } : sites
    return { days, accounts, registrations: registered, characters, connected: inGame, ships, mail, startingSites, startPool: pool, health }
  }
}
export type DashboardReader = ReturnType<typeof dashboardReader>
export const DASHBOARD_READER = Symbol('Admin dashboard reader')

@Controller('admin/dashboard')
export class AdminDashboardController {
  constructor(@Inject(DASHBOARD_READER) private readonly dashboard: DashboardReader) {}

  @Get() @Admin('dashboard.read')
  read(@Query() query: unknown, @Staff() staff: StaffSession, @Res({ passthrough: true }) response: Response) {
    return available(response, () => this.dashboard(query, staff.permissions))
  }
}
