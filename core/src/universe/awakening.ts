import { createHash } from 'node:crypto'
import type { OpenedWorld } from '../world/registry'
import { AU_M, PARSEC_M, galacticPosition, translated, frame } from './coordinates'
import { noDetails, quantity, type CatalogRecord, type Epoch, type GalacticState, type Orbit } from './records'

/** The eight systems around the first awakening, published in 2026 from one fixed recipe. Saved games name their bodies, so this
 * repeats the arithmetic of that builder exactly (archived at 8f112bb, `client/universe/src/synthesis.rs`) and never changes. */
export const AWAKENING = { id: 'awakening-candidates-v1', recipeDigest: '294c3687e044dcd644937b0116b28694f9357be2c5489acc73bb14c58ff8c431', systems: 8 } as const
const builder = 'salimon-fiction-v1', seed = 412n
const center = galacticPosition([230_336_769, 0, 0], [-121_595_531_648, 0, 0]), extentPc = 2
const ageGyr = [3, 8] as const, feh = [-0.2, 0.3] as const
const solarMassKg = 1.98847e30, solarRadiusM = 695_700_000, yearS = 365.25 * 86400, G = 6.67430e-11

/** One independent 64-bit number for each field of each body. */
function lane(key: string, field: string) {
  const hash = createHash('sha256'), number = (value: bigint) => {
    const bytes = Buffer.alloc(8)
    bytes.writeBigUInt64LE(value)
    return bytes
  }
  hash.update(number(seed))
  for (const part of [builder, key, field]) hash.update(number(BigInt(Buffer.byteLength(part)))).update(part)
  return hash.digest().readBigUInt64LE(0)
}
const unit = (key: string, field: string) => (Number(lane(key, field) >> 32n) + 0.5) / 4294967296
const sample = (key: string, field: string, [low, high]: readonly [number, number]) => low + (high - low) * unit(key, field)
const cube = (value: number) => value * value * value
const volume = (radiusM: number) => 4 / 3 * Math.PI * cube(radiusM)

function stellarRadiusM(milli: number) {
  const mass = milli / 1000, target = mass * mass * (mass * mass)
  let low = 1, high = 2_000_000_000
  while (high - low > 1) {
    const middle = low + Math.floor((high - low) / 2), ratio = middle / solarRadiusM
    if (ratio * ratio * (ratio * ratio) * ratio <= target) low = middle
    else high = middle
  }
  return low
}

/** The systems have no measured motion. They share the one of their neighbourhood until a later release gives them their own. */
function awakeningSystem(slot: number, epoch: Epoch): CatalogRecord[] {
  const key = 'awakening.s' + String(slot).padStart(6, '0'), id = (name: string) => 'salimon-fiction:' + name, systemId = id(key), starId = id(key + '.star')
  const from = AWAKENING.id, fictional = (value: number) => quantity(value, 'fictional', from)
  const age = sample(key, 'age-gyr', ageGyr), metallicity = sample(key, 'feh', feh), draw = unit(key, 'imf')
  const [lower, upper] = draw < 0.8 ? [100, 500] : draw < 0.98 ? [500, 1000] : [1000, 2000]
  let milli = lower + Number(lane(key, 'stellar-mass') % BigInt(upper - lower))
  const lifetimeGyr = () => { const mass = milli / 1000; return 10 / (mass * mass * Math.sqrt(mass)) }
  while (lifetimeGyr() < age) milli--
  const starKg = solarMassKg * milli / 1000, starM = stellarRadiusM(milli)
  const ages = { ageS: fictional(age * 1e9 * yearS), metallicityDex: fictional(metallicity) }
  const away = (axis: string) => sample(key, axis, [-0.5, 0.5]) * extentPc * PARSEC_M
  const state: GalacticState = { frame, epoch, position: translated(center, [away('x'), away('y'), away('z')]), velocityMps: null, basis: 'fictional', from, errorM: null }
  const base = { schema: 1, systemId, basis: 'fictional', ...noDetails } as const
  const body = (name: string, kind: CatalogRecord['kind'], parentId: string, radiusM: number, density: number, axisM: number, parentKg: number): CatalogRecord => {
    const massKg = density * volume(radiusM), periodS = 2 * Math.PI * Math.sqrt(cube(axisM) / (G * (parentKg + massKg)))
    // The cohort has neither planes nor phases. Only bodies with a motion document have an orbit that can be evaluated.
    return { ...base, id: id(name), kind, parentId, quantities: { massKg: fictional(massKg), radiusM: fictional(radiusM), semiMajorAxisM: fictional(axisM), orbitalPeriodS: fictional(periodS), ...ages },
      seeds: Object.fromEntries(['resources', 'terrain', 'visual'].map(domain => [domain, String(lane(name, domain))])) }
  }
  const records: CatalogRecord[] = [{ ...base, id: systemId, kind: 'system', parentId: null, state },
    { ...base, id: starId, kind: 'star', parentId: systemId, quantities: { massKg: fictional(starKg), radiusM: fictional(starM), ...ages } }]
  const richness = Math.min(1, Math.max(0, (metallicity + 2.5) / 3))
  const count = 1 + Number(lane(key, 'planet-count') % 3n) + (unit(key, 'rich-disk') < richness ? 1 : 0)
  for (let planet = 0; planet < count; planet++) {
    const name = `${key}.p${String(planet).padStart(2, '0')}`, giant = planet >= 2 && unit(name, 'giant') < 0.05 + 0.6 * richness
    const radiusM = Math.round(sample(name, 'radius', giant ? [50e6, 85e6] : [2e6, 9e6])), density = Math.round(sample(name, 'density', giant ? [500, 2000] : [3500, 7000]))
    const axisM = AU_M * 0.4 * 6 ** planet * sample(name, 'axis', [1, 1.1]), planetKg = density * volume(radiusM), moonAxisM = 10 * radiusM
    records.push(body(name, 'planet', starId, radiusM, density, axisM, starKg))
    if (cube(moonAxisM) < cube(0.2 * axisM) * planetKg / (3 * starKg)) {
      records.push(body(name + '.m00', 'moon', id(name), Math.round(radiusM * (giant ? 0.025 : 0.08)), 3300, moonAxisM, planetKg))
    }
  }
  records.push(body(key + '.minor00', 'minor', starId, 250_000, 2200, 150 * AU_M, starKg))
  return records
}

/** The published cohort, with the orbits and documents of the planets that have a ground. */
export function awakeningRecords(worlds: readonly OpenedWorld[]): CatalogRecord[] {
  const [first] = worlds
  if (!first) throw Error('No published world')
  const { day, nanos } = first.source.referenceEpoch, epoch: Epoch = { day, nanos, scale: 'tt' }
  const published = new Map(worlds.map(world => [world.bundle.bodyId, world]))
  const records = Array.from({ length: AWAKENING.systems }, (_, slot) => awakeningSystem(slot, epoch)).flat().map((record): CatalogRecord => {
    const world = published.get(record.id)
    if (!world) return record
    published.delete(record.id)
    const { motion, seeds, bundle, source } = world, { massKg, radiusM, semiMajorAxisM, orbitalPeriodS } = record.quantities
    // The catalog and the documents that the game already uses have to tell about the same planet.
    if (massKg?.value !== motion.planet_mass_kg || radiusM?.value !== source.terrain.radiusM || semiMajorAxisM?.value !== motion.semi_major_axis_meters ||
        orbitalPeriodS?.value !== motion.period_seconds || record.parentId !== bundle.starId || record.seeds.terrain !== String(seeds.terrain) ||
        record.seeds.resources !== String(seeds.resources)) throw Error('A published world is not the one of the catalog: ' + record.id)
    const [across, along] = motion.axes as unknown as Orbit['axes'], { revision } = bundle.world
    return { ...record, orbit: { semiMajorAxisM: motion.semi_major_axis_meters, eccentricity: motion.eccentricity, periodS: motion.period_seconds, meanAnomalyRad: motion.phase_radians,
      axes: [across, along], epoch, basis: 'authored', from: revision },
    documents: [{ kind: 'world', revision, digest: bundle.world.digest }, { kind: 'motion', revision, digest: bundle.motion.digest },
      { kind: 'environment', revision: bundle.environment.revision, digest: bundle.environment.digest }] }
  })
  if (published.size) throw Error('A published world is not part of the catalog: ' + [...published.keys()].join())
  for (const { bundle, station, stationPublication } of worlds) {
    if (!station || !stationPublication || !bundle.station) continue
    const systemId = bundle.starId.replace(/\.star$/, ''), { up, along, phaseRadians } = stationPublication.orbit
    records.push({ schema: 1, ...noDetails, id: station.id, kind: 'station', systemId, parentId: bundle.bodyId, basis: 'authored',
      orbit: { semiMajorAxisM: station.orbitM, eccentricity: 0, periodS: station.periodS, meanAnomalyRad: phaseRadians, axes: [up, along], epoch, basis: 'authored', from: bundle.station.revision },
      documents: [{ kind: 'station', revision: bundle.station.revision, digest: bundle.station.digest }] })
  }
  return records
}
