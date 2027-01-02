import { length, sub as subtract, type Vec3 } from '../world/vector'
import { AU_M, distanceBetween, offsetBetween, sectorKey, sectorsAround, translated, type GalacticPosition, type SectorCoordinates } from './coordinates'
import { UnknownMotion, orbitAt, type SystemMotion } from './ephemeris'
import { REFERENCE_EPOCH, isEpoch, type CatalogRecord, type Epoch } from './records'
import { secondsBetween } from './astrometry'
import type { Universe } from './universe'

/** No record may move faster than this (`checkRecord`), and the pull of the galaxy adds far less than the rest in a thousand years. */
const fastestMps = 3.01e6
/** How far from its star a body can be whose orbit is not known at all. */
const unknownReachM = 2000 * AU_M

export const epochAfter = ({ day, nanos }: Epoch, seconds: number): Epoch => {
  const whole = Math.floor(seconds), total = nanos + Math.round((seconds - whole) * 1e9) + (whole % 86_400) * 1e9, carry = Math.floor(total / 86_400e9)
  return { day: day + Math.trunc(whole / 86_400) + carry, nanos: total - carry * 86_400e9, scale: 'tt' }
}

/** What a resolver may hold and do at once. */
export interface ResolverLimits { readonly records: number; readonly sectors: number; readonly loads: number; readonly sectorsPerQuery: number; readonly systemsPerQuery: number }
export const resolverLimits: ResolverLimits = { records: 20_000, sectors: 20_000, loads: 8, sectorsPerQuery: 4_000, systemsPerQuery: 2_000 }

/** Keeps what was used last, up to a total weight. Whoever asks for something that is already on its way gets the same answer, and a failure is never kept. */
export function sharedCache<Value>(most: number, weigh: (value: Value) => number) {
  const held = new Map<string, { readonly value: Value; readonly weight: number }>(), loading = new Map<string, Promise<Value>>()
  const counts = { hits: 0, misses: 0, evictions: 0, weight: 0 }
  return {
    counts: () => ({ ...counts, entries: held.size }),
    async get(key: string, load: () => Promise<Value>): Promise<Value> {
      const found = held.get(key)
      if (found) {
        counts.hits++
        held.delete(key)
        held.set(key, found)
        return found.value
      }
      const pending = loading.get(key)
      if (pending) { counts.hits++; return pending }
      counts.misses++
      const promise = load().then(value => {
        const weight = weigh(value)
        held.set(key, { value, weight })
        counts.weight += weight
        for (const [oldest, entry] of held) {
          if (counts.weight <= most) break
          held.delete(oldest)
          counts.weight -= entry.weight
          counts.evictions++
        }
        return value
      }).finally(() => loading.delete(key))
      loading.set(key, promise)
      return promise
    },
  }
}

/** Run at most so many at once. */
export function limiter(most: number) {
  let running = 0
  const waiting: (() => void)[] = []
  return async <Value>(work: () => Promise<Value>): Promise<Value> => {
    if (running >= most) await new Promise<void>(resolve => waiting.push(resolve))
    else running++
    try { return await work() } finally {
      const next = waiting.shift()
      if (next) next()
      else running--
    }
  }
}

/** A straight way at a constant speed, or a place for some time. */
export interface Sweep { readonly from: GalacticPosition; readonly to: GalacticPosition; readonly start: Epoch; readonly end: Epoch; readonly radiusM: number }
export interface Found { readonly id: string; readonly systemId: string; readonly kind: CatalogRecord['kind'] }
export interface SweepResult {
  /** Everything that comes this near at some time of the sweep. */
  readonly bodies: readonly Found[]
  /** What could be there, because its motion is not known. Nobody may take the way for free while this is not empty. */
  readonly uncertain: readonly (Found & { readonly reason: string })[]
}

/** How far from the centre of its system a body can get, and how fast it can be there. Null if its orbit is not known. */
function reaches(records: readonly CatalogRecord[], motion: SystemMotion) {
  const byId = new Map(records.map(record => [record.id, record])), known = new Map<string, { readonly farM: number; readonly fastMps: number } | null>()
  function reach(id: string): { readonly farM: number; readonly fastMps: number } | null {
    const before = known.get(id)
    if (before !== undefined) return before
    const record = byId.get(id)!, measured = motion.reach(id)
    let value: { farM: number; fastMps: number } | null
    if (record.parentId === null) value = { farM: 0, fastMps: 0 }
    else if (measured) value = measured
    else {
      const parent = reach(record.parentId)
      if (record.orbit) {
        const { semiMajorAxisM: a, eccentricity: e } = record.orbit, nearest = orbitAt({ ...record.orbit, meanAnomalyRad: 0 }, record.orbit.epoch, id)
        value = parent && { farM: parent.farM + a * (1 + e), fastMps: parent.fastMps + length(nearest.velocityMps) }
      } else value = record.kind === 'star' && records.filter(({ kind }) => kind === 'star').length === 1 ? parent : null
    }
    known.set(id, value)
    return value
  }
  return reach
}

/** Whether something comes within a radius between two times. `distance` never changes faster than `speedMps`, so a wide miss rules out a long time at once.
 * It can only err by saying yes: where the steps run out, near misses count as hits. */
export function comesWithin(distance: (seconds: number) => number, speedMps: number, durationS: number, radiusM: number, steps = 4000) {
  const open: [number, number][] = [[0, durationS]], tolerance = Math.max(1, radiusM * 1e-9)
  while (open.length) {
    const [from, to] = open.pop()!, middle = (from + to) / 2, slack = speedMps * (to - from) / 2, at = distance(middle)
    if (at <= radiusM) return true
    if (at - slack > radiusM) continue
    if (slack <= tolerance || --steps <= 0) return true
    open.push([from, middle], [middle, to])
  }
  return false
}

/** Answers from one release, kept in a bounded memory that everybody shares. Core uses it inside only: what a player may know is decided by scanners and charts. */
export function universeResolver(universe: Universe, limits = resolverLimits) {
  const limited = limiter(limits.loads), sectors = sharedCache<readonly { readonly id: string; readonly position: GalacticPosition }[]>(limits.sectors, systems => 1 + systems.length)
  const systems = sharedCache<{ readonly motion: SystemMotion; readonly reach: ReturnType<typeof reaches>; readonly farM: number } | null>(limits.records, found => found?.motion.records.length ?? 1)
  const sector = (at: SectorCoordinates) => sectors.get(sectorKey(at), () => limited(() => universe.systems(at)))
  const system = (id: string) => systems.get(id, () => limited(async () => {
    const motion = await universe.motion(id)
    if (!motion) return null
    const reach = reaches(motion.records, motion)
    return { motion, reach, farM: Math.max(0, ...motion.records.map(record => reach(record.id)?.farM ?? unknownReachM)) }
  }))

  /** Systems that were born near enough to be within a radius now. The names come from sectors of their birth, so a system that moved into another one keeps its name and is still found. */
  async function candidates(center: GalacticPosition, radiusM: number, drift: number) {
    const reachM = radiusM + drift + unknownReachM, found = await Promise.all(sectorsAround(center, reachM, limits.sectorsPerQuery * 2).map(sector))
    const near = found.flat().filter(({ position }) => distanceBetween(position, center) <= reachM)
    if (near.length > limits.systemsPerQuery) throw RangeError('Region holds too many systems')
    return near
  }

  return {
    universe,
    counts: () => ({ sectors: sectors.counts(), systems: systems.counts() }),
    motion: async (systemId: string) => (await system(systemId))?.motion ?? null,
    async byId(id: string): Promise<CatalogRecord | null> {
      const systemId = universe.systemOf(id)
      return systemId ? (await system(systemId))?.motion.records.find(record => record.id === id) ?? null : universe.byId(id)
    },

    /** Systems around a place at one time, the nearest first. Those whose place is not known then are told apart. */
    async systemsNear(center: GalacticPosition, radiusM: number, epoch: Epoch) {
      if (!isEpoch(epoch) || !(radiusM >= 0)) throw RangeError('Invalid query')
      const drift = fastestMps * Math.abs(secondsBetween(epoch, REFERENCE_EPOCH)), known: { readonly id: string; readonly distanceM: number; readonly position: GalacticPosition }[] = [], uncertain: string[] = []
      await Promise.all((await candidates(center, radiusM, drift)).map(async ({ id }) => {
        const found = (await system(id))!
        try {
          const { position } = found.motion.galactic(epoch), distanceM = distanceBetween(position, center)
          if (distanceM <= radiusM) known.push({ id, distanceM, position })
        } catch (error) {
          if (!(error instanceof UnknownMotion)) throw error
          uncertain.push(id)
        }
      }))
      return { systems: known.sort((a, b) => a.distanceM - b.distanceM || (a.id < b.id ? -1 : 1)), uncertain: uncertain.sort() }
    },

    /** Every body that comes near to a way at the time when somebody is there. */
    async sweep({ from, to, start, end, radiusM }: Sweep): Promise<SweepResult> {
      const durationS = isEpoch(start) && isEpoch(end) ? secondsBetween(end, start) : NaN, way = offsetBetween(to, from), lengthM = length(way)
      if (!(durationS >= 0) || !(radiusM >= 0) || durationS === 0 && lengthM > 0) throw RangeError('Invalid query')
      const middle = translated(from, way.map(value => value / 2) as unknown as Vec3), drift = fastestMps * Math.max(Math.abs(secondsBetween(start, REFERENCE_EPOCH)), Math.abs(secondsBetween(end, REFERENCE_EPOCH)))
      const placeAt = (seconds: number) => translated(from, way.map(value => durationS ? value * (seconds / durationS) : 0) as unknown as Vec3), speed = way.map(value => durationS ? value / durationS : 0) as unknown as Vec3
      const bodies: Found[] = [], uncertain: (Found & { reason: string })[] = []
      for (const { id: systemId } of await candidates(middle, lengthM / 2 + radiusM, drift)) {
        const { motion, reach, farM } = (await system(systemId))!
        let relativeMps: number, distance: (seconds: number) => number
        try {
          const first = motion.galactic(start), last = motion.galactic(end)
          if (!first.velocityMps || !last.velocityMps) throw new UnknownMotion(systemId, 'no_velocity')
          relativeMps = Math.max(length(subtract(first.velocityMps, speed)), length(subtract(last.velocityMps, speed)))
          distance = seconds => distanceBetween(motion.galactic(epochAfter(start, seconds)).position, placeAt(seconds))
        } catch (error) {
          if (!(error instanceof UnknownMotion)) throw error
          uncertain.push({ id: systemId, systemId, kind: 'system', reason: error.reason })
          continue
        }
        if (!comesWithin(distance, relativeMps, durationS, radiusM + farM)) continue
        for (const { id, kind } of motion.records) {
          if (kind === 'system') continue
          const bound = reach(id)
          if (!bound) {
            if (comesWithin(distance, relativeMps, durationS, radiusM + unknownReachM)) uncertain.push({ id, systemId, kind, reason: 'no_orbit' })
            continue
          }
          if (!comesWithin(distance, relativeMps, durationS, radiusM + bound.farM)) continue
          try {
            const own = (seconds: number) => { const epoch = epochAfter(start, seconds); return length(offsetBetween(motion.at(id, epoch).position, placeAt(seconds))) }
            if (comesWithin(own, relativeMps + bound.fastMps, durationS, radiusM)) bodies.push({ id, systemId, kind })
          } catch (error) {
            if (!(error instanceof UnknownMotion)) throw error
            uncertain.push({ id, systemId, kind, reason: error.reason })
          }
        }
      }
      const byId = (a: Found, b: Found) => a.id < b.id ? -1 : 1
      return { bodies: bodies.sort(byId), uncertain: uncertain.sort(byId) }
    },
  }
}
export type UniverseResolver = ReturnType<typeof universeResolver>
