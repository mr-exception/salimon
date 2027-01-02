import { createHash } from 'node:crypto'
import type { Vec3 } from '../world/vector'
import { canonicalDigest, isDigest, isName } from './canonical'
import { AU_M, CELL_M, LIGHT_YEAR_M, PARSEC_M, SECTOR_CELLS, SECTOR_M, SUN, distanceBetween, frame, galacticPosition, sectorCorner, sectorKey, type GalacticPosition, type SectorCoordinates } from './coordinates'
import { stellarDensity, type Population } from './galaxy'
import { REFERENCE_EPOCH, noDetails, quantity, type CatalogRecord, type Orbit, type Rotation } from './records'

/** Everything that decides what a fictional body is. Its digest belongs to the release, so nothing here can change unseen. */
export interface FictionDefinition {
  readonly schema: 1
  /** The evaluator below. Another arithmetic needs another name. */
  readonly evaluator: 'milky-way-v1'
  /** Start of all its names, as in `salimon-fiction:mw1.3509_0_-1.s0002.p01`. */
  readonly namespace: string
  /** A 64-bit number as decimal text. */
  readonly seed: string
  /** Mean mass of a star system, which turns the mass of the galaxy into a number of systems. */
  readonly meanSystemSolarMasses: number
  /** Where the census of real stars is almost complete, nothing is made up. */
  readonly empty: readonly { readonly cell: Vec3; readonly radiusLy: number }[]
  /** Layers that were there before. Each of their systems takes the place of a fictional one. A later layer changes nothing here. */
  readonly occupancy: readonly { readonly id: string; readonly digest: string }[]
  /** No fictional system is nearer to one of those. */
  readonly separationLy: number
}

export const fictionDefinition = (occupancy: FictionDefinition['occupancy']): FictionDefinition => ({ schema: 1, evaluator: 'milky-way-v1', namespace: 'mw1', seed: '1549', meanSystemSolarMasses: 0.5,
  empty: [{ cell: SUN.cell, radiusLy: 30 }], occupancy, separationLy: 0.1 })
export const fictionRecipe = (definition: FictionDefinition) => ({ id: definition.evaluator, digest: canonicalDigest('recipe', definition), definition: definition as unknown as Readonly<Record<string, unknown>> })

/** More than the densest sector at the centre has. */
const maximumSlots = 9999
const G = 6.6743e-11, SUN_KG = 1.98841e30, SUN_M = 6.957e8, SUN_W = 3.828e26, EARTH_KG = 5.9722e24, EARTH_M = 6.371e6, JUPITER_KG = 1.89813e27, JUPITER_M = 6.9911e7, YEAR_S = 31_557_600, turn = 2 * Math.PI
/** Ages in billions of years, metallicity and its spread, the lag behind the rotation of the galaxy and the spread of velocities in km/s. Authored from published ranges. */
const populations: Readonly<Record<Population, { readonly ageGyr: readonly [number, number]; readonly metallicity: readonly [number, number]; readonly gradient: number; readonly lag: number; readonly spread: Vec3 }>> = {
  thin: { ageGyr: [0.5, 9], metallicity: [0, 0.18], gradient: -0.06, lag: 8, spread: [32, 21, 16] },
  thick: { ageGyr: [9, 12], metallicity: [-0.55, 0.25], gradient: 0, lag: 48, spread: [64, 42, 37] },
  bulge: { ageGyr: [8, 12], metallicity: [0, 0.35], gradient: 0, lag: 120, spread: [100, 90, 80] },
}

/** Twelve digits are more than any of these values means, and hide the last bits in which two machines could differ. */
const tidy = (value: number) => Number(value.toPrecision(12)) + 0
const cube = (value: number) => value * value * value
const scaled = ([x, y, z]: Vec3, by: number): Vec3 => [x * by, y * by, z * by]
const plus = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]]
const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
const unitOf = (value: Vec3) => scaled(value, 1 / Math.hypot(...value))

/** Numbers of one body. Each field has its own hash, so a new field never moves another one, and no order of asking matters. */
function lanes(definition: FictionDefinition, key: string) {
  const bits = (field: string) => createHash('sha256').update(`salimon.universe.lane.v1\n${definition.seed}\n${key}\n${field}`).digest()
  const unit = (field: string) => (Number(bits(field).readBigUInt64BE(0) >> 12n) + 0.5) / 2 ** 52
  return {
    unit,
    between: (field: string, low: number, high: number) => low + (high - low) * unit(field),
    /** Even in the logarithm. */
    scale: (field: string, low: number, high: number) => low * (high / low) ** unit(field),
    whole: (field: string, low: number, high: number) => low + Math.floor((high - low + 1) * unit(field)),
    normal: (field: string) => Math.sqrt(-2 * Math.log(unit(field))) * Math.cos(turn * unit(field + '.turn')),
    direction(field: string): Vec3 {
      const z = 2 * unit(field) - 1, angle = turn * unit(field + '.turn'), flat = Math.sqrt(1 - z * z)
      return [flat * Math.cos(angle), flat * Math.sin(angle), z]
    },
    seeds: () => Object.fromEntries(['resources', 'terrain', 'visual'].map(domain => [domain, String(bits('seed.' + domain).readBigUInt64BE(0))])),
  }
}
type Lanes = ReturnType<typeof lanes>

/** A pole that leans by some angle, and a pair of axes around a pole. */
function leaning(pole: Vec3, angle: number, lane: Lanes, field: string): Vec3 {
  const [across] = around(pole, turn * lane.unit(field))
  return unitOf(plus(scaled(pole, Math.cos(angle)), scaled(across, Math.sin(angle))))
}
function around(pole: Vec3, angle: number): [Vec3, Vec3] {
  const first = unitOf(cross(Math.abs(pole[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0], pole)), second = cross(pole, first)
  const across = unitOf(plus(scaled(first, Math.cos(angle)), scaled(second, Math.sin(angle))))
  return [across, cross(pole, across)]
}
const tidyAxis = ([x, y, z]: Vec3): Vec3 => [tidy(x), tidy(y), tidy(z)]

/** Number of events for a mean, from one even number. */
function poisson(mean: number, unit: number) {
  if (mean > 400) throw Error('Mean is too large')
  let chance = Math.exp(-mean), sum = chance, count = 0
  while (sum < unit && count < maximumSlots) sum += chance *= mean / ++count
  return count
}

/** Mass from the initial mass function of Kroupa (2001), up to the heaviest star that still burns hydrogen at this age. Dead stars are not modelled. */
function starMass(unit: number, ageGyr: number) {
  const most = Math.min(8, (10 / ageGyr) ** 0.4), low = (mass: number) => (0.08 ** -0.3 - mass ** -0.3) / 0.3, high = (mass: number) => 0.5 * (0.5 ** -1.3 - mass ** -1.3) / 1.3
  const below = low(Math.min(most, 0.5)), all = below + (most > 0.5 ? high(most) : 0), at = unit * all
  return at <= below ? (0.08 ** -0.3 - 0.3 * at) ** (-1 / 0.3) : (0.5 ** -1.3 - 1.3 * (at - below) / 0.5) ** (-1 / 1.3)
}
const luminosity = (mass: number) => mass < 0.43 ? 0.23 * mass ** 2.3 : mass < 2 ? mass ** 4 : 1.4 * mass ** 3.5
const starRadius = (mass: number) => mass ** (mass < 1 ? 0.8 : 0.57)

export interface Slot { readonly systemId: string; readonly key: string; readonly population: Population; readonly position: GalacticPosition }

/** The galaxy that nobody measured. Every answer follows from the definition alone. It needs no memory, and asks nothing and nobody. */
export function fictionalGalaxy(definition: FictionDefinition) {
  const { schema, evaluator, namespace, seed, meanSystemSolarMasses: mean, empty, occupancy, separationLy } = definition
  if (schema !== 1 || evaluator !== 'milky-way-v1' || !/^[a-z][a-z0-9]{0,15}$/.test(namespace) || namespace === 'awakening' || !/^\d{1,20}$/.test(seed) || !(mean > 0) || !(separationLy >= 0 && separationLy < 1) ||
      !empty.every(({ cell, radiusLy }) => cell.length === 3 && cell.every(Number.isSafeInteger) && radiusLy > 0) || !occupancy.every(({ id, digest }) => isName(id) && isDigest(digest))) throw Error('Invalid recipe of the galaxy')
  const from = evaluator, prefix = `salimon-fiction:${namespace}.`, fictional = (value: number) => quantity(tidy(value), 'fictional', from)
  const pattern = new RegExp(`^(salimon-fiction:${namespace}\\.(-?\\d{1,5})_(-?\\d{1,5})_(-?\\d{1,5})\\.s(\\d{4}))(?:\\.[a-z0-9.]+)?$`)

  /** What a name says about where its system was born. */
  function locate(id: string): { readonly systemId: string; readonly sector: SectorCoordinates } | null {
    const found = pattern.exec(id)
    if (!found) return null
    const sector = [found[2], found[3], found[4]].map(Number) as unknown as SectorCoordinates
    // Another spelling of the same numbers is no name.
    return found[1] === `${prefix}${sectorKey(sector)}.s${found[5]}` ? { systemId: found[1], sector } : null
  }

  /** All places for systems of a sector, before real ones take some of them. */
  function places(sector: SectorCoordinates): Slot[] {
    const key = sectorKey(sector), lane = lanes(definition, `${namespace}.${key}`), kpc = 1000 * PARSEC_M
    const [x, y, z] = sector.map(value => (value + 0.5) * SECTOR_M / kpc) as unknown as Vec3, radius = Math.hypot(x, y)
    if (Math.hypot(radius, z) > 30) return []
    const density = (Object.keys(stellarDensity) as Population[]).map(name => [name, stellarDensity[name](radius, z)] as const), all = density.reduce((sum, [, value]) => sum + value, 0)
    const expected = all * cube(SECTOR_M / kpc) / mean
    const count = expected > 400 ? Math.max(0, Math.round(expected + Math.sqrt(expected) * lane.normal('systems'))) : poisson(expected, lane.unit('systems'))
    if (count > maximumSlots) throw Error('Too many systems in one sector')
    const corner = sectorCorner(sector)
    return Array.from({ length: count }, (_, index) => {
      const slot = `${namespace}.${key}.s${String(index).padStart(4, '0')}`, at = lanes(definition, slot)
      let draw = at.unit('population') * all
      const population = (density.find(([, value]) => (draw -= value) < 0) ?? density[0]!)[0]
      const cells = ['x', 'y', 'z'].map(axis => at.whole('cell.' + axis, 0, SECTOR_CELLS - 1)), offset = ['x', 'y', 'z'].map(axis => Math.round(at.between('offset.' + axis, 0, CELL_M - 1)))
      return { systemId: 'salimon-fiction:' + slot, key: slot, population,
        position: galacticPosition(corner.cell.map((value, axis) => value + cells[axis]!) as unknown as Vec3, offset.map(value => value - CELL_M / 2) as unknown as Vec3) }
    })
  }

  /** The systems of a sector. `inside` are known systems in it, and `near` those around it that are not farther away than the separation. */
  function systems(sector: SectorCoordinates, inside: readonly GalacticPosition[], near: readonly GalacticPosition[] = []): Slot[] {
    const left = places(sector)
    // A known system is one of the systems that the density asks for, so it replaces the nearest place.
    for (const known of inside) {
      if (!left.length) break
      const distances = left.map(({ position }) => distanceBetween(position, known))
      left.splice(distances.indexOf(Math.min(...distances)), 1)
    }
    return left.filter(({ position }) => !empty.some(({ cell, radiusLy }) => distanceBetween(position, { cell, offsetM: [0, 0, 0] }) < radiusLy * LIGHT_YEAR_M) &&
      ![...inside, ...near].some(known => distanceBetween(position, known) < separationLy * LIGHT_YEAR_M))
  }

  /** A system with all its bodies. */
  function bodies({ systemId, key, population, position }: Slot): CatalogRecord[] {
    const lane = lanes(definition, key), { ageGyr, metallicity: [usual, spread], gradient, lag, spread: speeds } = populations[population], epoch = REFERENCE_EPOCH
    const [x, y] = position.cell.map(value => value * CELL_M / (1000 * PARSEC_M)) as unknown as Vec3, radius = Math.max(Math.hypot(x, y), 1e-6)
    const age = lane.between('age', ...ageGyr), metallicity = Math.max(-3, Math.min(0.5, usual + (population === 'thin' ? gradient * (radius - 8.2) : 0) + spread * lane.normal('metallicity')))
    // The galaxy turns clockwise seen from its north pole. Its speed is almost the same everywhere outside of the centre.
    const around8 = 233 * radius / Math.hypot(radius, 0.5) - lag * Math.min(1, radius / 4), out: Vec3 = [x / radius, y / radius, 0], along: Vec3 = [y / radius, -x / radius, 0]
    const wander = (field: string, axis: 0 | 1 | 2) => speeds[axis] * Math.max(-3, Math.min(3, lane.normal(field)))
    const velocity = plus(plus(scaled(out, wander('speed.out', 0)), scaled(along, around8 + wander('speed.along', 1))), [0, 0, wander('speed.up', 2)]).map(value => tidy(value * 1000)) as unknown as Vec3
    const base = { schema: 1, ...noDetails, systemId, basis: 'fictional' } as const, records: CatalogRecord[] = []
    records.push({ ...base, id: systemId, kind: 'system', parentId: null, state: { frame, epoch, position, velocityMps: velocity, basis: 'fictional', from, errorM: null } })

    const orbit = (own: Lanes, axisM: number, eccentricity: number, massKg: number, pole: Vec3): Orbit => {
      const [across, next] = around(pole, turn * own.unit('periapsis'))
      return { semiMajorAxisM: tidy(axisM), eccentricity: tidy(eccentricity), periodS: tidy(turn * Math.sqrt(cube(axisM) / (G * massKg))), meanAnomalyRad: tidy(turn * own.unit('phase')), axes: [tidyAxis(across), tidyAxis(next)], epoch, basis: 'fictional', from }
    }
    const rotation = (own: Lanes, pole: Vec3, periodS: number): Rotation => ({ axis: tidyAxis(pole), reference: tidyAxis(around(pole, turn * own.unit('meridian'))[0]), periodS: tidy(periodS), epoch, basis: 'fictional', from })
    const locked = ({ meanAnomalyRad, axes: [across, next], periodS }: Orbit): Rotation => ({ axis: tidyAxis(cross(across, next)),
      reference: tidyAxis(plus(scaled(across, -Math.cos(meanAnomalyRad)), scaled(next, -Math.sin(meanAnomalyRad)))), periodS, epoch, basis: 'fictional', from })

    const mass = starMass(lane.unit('mass'), age), pole = lane.direction('pole'), ages = { ageS: fictional(age * 1e9 * YEAR_S), metallicityDex: fictional(metallicity) }
    const star = (name: string, solar: number, place: Orbit | null) => {
      const own = lanes(definition, `${key}.${name}`), light = luminosity(solar), size = starRadius(solar)
      records.push({ ...base, id: `${systemId}.${name}`, kind: 'star', parentId: systemId, orbit: place, rotation: rotation(own, leaning(pole, 0.1 * own.unit('tilt'), own, 'tilt.turn'), own.between('day', 10, 60) * 86_400),
        quantities: { massKg: fictional(solar * SUN_KG), radiusM: fictional(size * SUN_M), luminosityW: fictional(light * SUN_W), temperatureK: fictional(5772 * (light / (size * size)) ** 0.25), ...ages } })
    }
    /** Nothing farther from its star than this stays there. */
    let edgeAu = Infinity
    if (mass > 0.1 && lane.unit('pair') < 0.3) {
      const second = Math.max(0.08, mass * lane.between('pair.mass', 0.2, 1)), axisAu = lane.scale('pair.axis', 40, 1500), eccentricity = lane.between('pair.eccentricity', 0, 0.6), both = (mass + second) * SUN_KG
      // The two stars go around their common centre, always opposite to each other.
      const first = orbit(lane, axisAu * AU_M * second / (mass + second), eccentricity, both, leaning(pole, lane.between('pair.tilt', 0, 0.4), lane, 'pair.tilt.turn')), periodS = tidy(turn * Math.sqrt(cube(axisAu * AU_M) / (G * both)))
      const other: Orbit = { ...first, semiMajorAxisM: tidy(axisAu * AU_M * mass / (mass + second)), periodS, axes: [scaled(first.axes[0], -1).map(value => value + 0) as unknown as Vec3, scaled(first.axes[1], -1).map(value => value + 0) as unknown as Vec3] }
      star('a', mass, { ...first, periodS })
      star('b', second, other)
      edgeAu = 0.2 * axisAu * (1 - eccentricity)
    } else star('a', mass, null)

    const starId = systemId + '.a', starKg = mass * SUN_KG, root = Math.sqrt(mass), light = luminosity(mass), snowAu = 2.7 * Math.sqrt(light)
    const giants = Math.min(0.7, 0.18 * mass * 10 ** (1.2 * metallicity)), planets: { readonly axisAu: number; readonly eccentricity: number; readonly kg: number }[] = []
    const solid = (own: Lanes, name: string, kind: 'planet' | 'moon' | 'minor', parentId: string, kg: number, radiusM: number, place: Orbit, turning: Rotation, warmth?: number) =>
      records.push({ ...base, id: `${systemId}.${name}`, kind, parentId, orbit: place, rotation: turning, seeds: own.seeds(), quantities: { massKg: fictional(kg), radiusM: fictional(radiusM), ...(warmth && { temperatureK: fictional(warmth) }) } })
    const wanted = metallicity < -1.5 ? 0 : lane.whole('planets', 1, 10)
    let axisAu = lane.scale('planets.first', 0.04, 0.35) * root
    for (let index = 0; index < wanted; index++) {
      const name = 'p' + String(index + 1).padStart(2, '0'), own = lanes(definition, `${key}.${name}`), cold = axisAu > snowAu, draw = own.unit('kind')
      const giant = cold && draw < giants, icy = !giant && draw < (cold ? 0.5 : 0.25)
      let kg: number, radiusM: number
      if (giant) {
        kg = Math.min(own.scale('mass', 0.15, 6) * JUPITER_KG, 0.01 * starKg)
        radiusM = JUPITER_M * own.between('radius', 0.92, 1.08) * Math.min(1, (kg / JUPITER_KG / 0.4) ** 0.25)
      } else if (icy) {
        radiusM = own.scale('radius', 1.8, cold ? 4.5 : 3.4) * EARTH_M
        kg = own.between('density', 1100, 2200) * 4 / 3 * Math.PI * cube(radiusM)
      } else {
        // Rock gets denser under its own weight, about as Zeng et al. (2016) find.
        radiusM = own.scale('radius', cold ? 0.2 : 0.35, cold ? 0.9 : 1.6) * EARTH_M
        kg = EARTH_KG * (radiusM / EARTH_M) ** 3.7 * own.between('density', 0.85, 1.1) * (cold ? 0.6 : 1)
      }
      const eccentricity = 0.1 * own.unit('eccentricity') ** 2, before = planets.at(-1)
      if (before) {
        // Neighbours stay at least six of their Hill radii apart, also where their orbits come closest.
        const hill = 3 * Math.cbrt((before.kg + kg) / (3 * starKg))
        axisAu = Math.max(axisAu, before.axisAu * (1 + before.eccentricity + hill) / (1 - eccentricity - hill))
      }
      if (axisAu > 45 * root || axisAu * (1 + eccentricity) > edgeAu) break
      planets.push({ axisAu, eccentricity, kg })
      const plane = leaning(pole, 0.05 * own.unit('tilt'), own, 'tilt.turn'), place = orbit(own, axisAu * AU_M, eccentricity, starKg + kg, plane), spin = leaning(plane, own.between('obliquity', 0, 0.6), own, 'obliquity.turn')
      solid(own, name, 'planet', starId, kg, radiusM, place, axisAu < 0.3 * Math.cbrt(mass) ? locked(place) : rotation(own, spin, own.scale('day', giant || icy ? 9 : 10, giant || icy ? 20 : 70) * 3600),
        278.5 * light ** 0.25 / Math.sqrt(axisAu))
      const hillM = axisAu * AU_M * (1 - eccentricity) * Math.cbrt(kg / (3 * starKg)), moons = giant ? own.whole('moons', 4, 9) : icy ? own.whole('moons', 1, 5) : Math.floor(3 * own.unit('moons') ** 2)
      let moonM = radiusM * own.between('moons.first', 5, 8) * (giant || icy ? 1 : own.scale('moons.far', 1, 5))
      for (let moon = 0; moon < moons && moonM < 0.3 * hillM; moon++) {
        const moonName = `${name}.m${String(moon + 1).padStart(2, '0')}`, its = lanes(definition, `${key}.${moonName}`), moonKg = kg * its.scale('mass', giant || icy ? 3e-7 : 1e-8, giant || icy ? 8e-5 : 4e-3)
        const moonOrbit = orbit(its, moonM, 0.01 * its.unit('eccentricity'), kg + moonKg, leaning(spin, 0.02 * its.unit('tilt'), its, 'tilt.turn'))
        solid(its, moonName, 'moon', `${systemId}.${name}`, moonKg, Math.cbrt(moonKg / (its.between('density', 1500, 3300) * 4 / 3 * Math.PI)), moonOrbit, locked(moonOrbit))
        moonM *= its.between('next', 1.5, 2.1)
      }
      axisAu *= own.between('next', 1.4, 2.4)
    }

    // The largest small bodies, each with its own orbit: in gaps that the planets leave around the snow line, and outside of all of them.
    const belts: [number, number][] = []
    planets.forEach((planet, index) => {
      const next = planets[index + 1], gap = (body: typeof planet) => 4 * Math.cbrt(body.kg / (3 * starKg)) + body.eccentricity
      if (!next || next.axisAu < 0.5 * snowAu || planet.axisAu > 2 * snowAu) return
      const low = planet.axisAu * (1 + gap(planet)), high = next.axisAu * (1 - gap(next))
      if (high > 1.25 * low) belts.push([low, high])
    })
    const last = planets.at(-1), outside = last ? last.axisAu * (1.3 + 4 * Math.cbrt(last.kg / (3 * starKg)) + last.eccentricity) : 2 * snowAu
    if (outside * 1.8 < edgeAu) belts.push([outside, outside * 1.8])
    let number = 0
    belts.slice(-3).forEach(([low, high], belt) => {
      const count = lane.whole('belt.' + belt, 6, 24)
      for (let index = 0; index < count; index++) {
        const name = 'n' + String(++number).padStart(3, '0'), own = lanes(definition, `${key}.${name}`), middle = own.between('axis', low, high)
        const radiusM = Math.min(750e3, 80e3 * (1 - own.unit('radius')) ** -0.4), kg = own.between('density', 1500, 2600) * 4 / 3 * Math.PI * cube(radiusM)
        // It reaches the edges of its belt at most.
        const eccentricity = Math.min(0.15 * own.unit('eccentricity'), 1 - low / middle, high / middle - 1), plane = leaning(pole, 0.18 * own.unit('tilt'), own, 'tilt.turn')
        solid(own, name, 'minor', starId, kg, radiusM, orbit(own, middle * AU_M, eccentricity, starKg + kg, plane), rotation(own, own.direction('spin'), own.scale('day', 4, 40) * 3600))
      }
    })
    return records
  }
  return { definition, locate, places, systems, bodies, separationM: separationLy * LIGHT_YEAR_M }
}
export type FictionalGalaxy = ReturnType<typeof fictionalGalaxy>
