import { canonicalJson, sha256 } from '../canonical'
import { SOLAR_MOTION } from '../astrometry'
import { SUN, frame } from '../coordinates'
import { REFERENCE_EPOCH, noDetails, quantity, type BodyKind, type CatalogRecord } from '../records'
import type { EphemerisReference } from '../store'
import type { Adapter, Issue } from './adapter'
import { MalformedSource } from './csv'

const source = 'jpl-horizons', gravityModel = 'mass-from-gm-v1', G = 6.6743e-11
const SYSTEM = 'salimon-real:sol'
const bodyId = (code: string) => `${SYSTEM}.b${code.replace(';', '')}`

/** What is imported of the Solar System: the code in Horizons, the name that the answer has to show, what it goes around, and the hours between samples.
 * The steps keep a cubic between two samples within about a kilometre. */
const inventory: readonly (readonly [code: string, name: string, kind: BodyKind, parent: string | null, stepHours: number])[] = [
  ['10', 'Sun', 'star', null, 24], ['199', 'Mercury', 'planet', '10', 12], ['299', 'Venus', 'planet', '10', 24], ['399', 'Earth', 'planet', '10', 12], ['301', 'Moon', 'moon', '399', 6], ['499', 'Mars', 'planet', '10', 24],
  ['599', 'Jupiter', 'planet', '10', 6], ['501', 'Io', 'moon', '599', 1], ['502', 'Europa', 'moon', '599', 2], ['503', 'Ganymede', 'moon', '599', 3], ['504', 'Callisto', 'moon', '599', 6],
  ['699', 'Saturn', 'planet', '10', 12], ['606', 'Titan', 'moon', '699', 6], ['799', 'Uranus', 'planet', '10', 24], ['899', 'Neptune', 'planet', '10', 12], ['801', 'Triton', 'moon', '899', 3],
  ['999', 'Pluto', 'minor', '10', 3], ['901', 'Charon', 'moon', '999', 3], ['1;', 'Ceres', 'minor', '10', 24], ['2;', 'Pallas', 'minor', '10', 24], ['4;', 'Vesta', 'minor', '10', 24],
]
const maximumSamples = 20_000

/** From the first to the last day, in barycentric dynamical time. Another step is only for tests and short checks. */
export interface HorizonsParameters { readonly start: string; readonly stop: string; readonly bodies: readonly string[]; readonly stepHours?: number }

/** Exact places and speeds of one body in metres from the barycentre of the Solar System. Nothing is known outside of these samples. */
export interface EphemerisDocument {
  readonly schema: 1
  readonly kind: 'ephemeris'
  readonly body: string
  readonly center: 'solar-system-barycentre'
  readonly frame: 'icrf'
  /** Never more than 2 ms from terrestrial time, and used as such. */
  readonly scale: 'tdb'
  /** The model of JPL, such as DE441. */
  readonly model: string
  readonly startJd: number
  readonly stepS: number
  readonly states: readonly (readonly [x: number, y: number, z: number, vx: number, vy: number, vz: number])[]
}

const entry = (code: string) => {
  const found = inventory.find(([known]) => known === code)
  if (!found) throw Error('Unknown body ' + code)
  return { name: found[1], kind: found[2], parent: found[3], stepHours: found[4] }
}
const step = ({ stepHours }: HorizonsParameters, code: string) => stepHours ?? entry(code).stepHours
const julianDay = (date: string) => Date.parse(date + 'T00:00:00Z') / 86_400_000 + 2_440_587.5
const samples = (parameters: HorizonsParameters, code: string) => (julianDay(parameters.stop) - julianDay(parameters.start)) * 24 / step(parameters, code) + 1

/** The text of an answer, or null if Horizons has no ephemeris of this body for that time. It reports errors also with status 200. */
function answer(body: string): string | null {
  let document: { readonly signature?: { readonly source?: string }; readonly error?: unknown; readonly result?: unknown }
  try { document = JSON.parse(body) as typeof document } catch { throw new MalformedSource('No JSON') }
  const { error, result } = document ?? {}
  if (/No ephemeris for target/i.test(`${String(error ?? '')} ${typeof result === 'string' ? result : ''}`)) return null
  if (error !== undefined || typeof result !== 'string') throw new MalformedSource('Error answer')
  return result
}

function parse(result: string, code: string, parameters: HorizonsParameters): EphemerisDocument {
  const field = (name: string) => new RegExp(`^${name}\\s*: *(.*?) *$`, 'm').exec(result)?.[1] ?? ''
  const need = (fits: boolean, what: string) => { if (!fits) throw new MalformedSource('Unexpected ' + what) }
  const target = field('Target body name'), { name } = entry(code), number = code.replace(';', '')
  // A small body has its number in front, as in "1 Ceres (A801 AA)", and every other one behind, as in "Earth (399)".
  need(code.endsWith(';') ? target.startsWith(`${number} ${name} `) : target.startsWith(`${name} (${number}) `), 'target')
  need(/^Solar System Barycenter \(0\)/.test(field('Center body name')), 'center')
  need(field('Output units') === 'KM-S' && field('Output type') === 'GEOMETRIC cartesian states' && field('Reference frame') === 'ICRF' && /^2\b/.test(field('Output format')), 'units or frame')
  need(/ TDB$/.test(field('Start time')) && / TDB$/.test(field('Stop\\s+time')), 'time scale')
  const model = /\{source: ([^}]+)\}/.exec(target)?.[1]?.trim(), table = /\$\$SOE\n([\s\S]*?)\$\$EOE/.exec(result)?.[1]
  if (!model || !table) throw new MalformedSource('No samples')
  const number64 = String.raw`\s*(-?\d\.\d+E[+-]\d+)`, row = new RegExp(String.raw`(\d+\.\d+) = A\.D\. [^\n]* TDB *\n *X =${number64} Y =${number64} Z =${number64}\n *VX=${number64} VY=${number64} VZ=${number64}\n`, 'y')
  const states: EphemerisDocument['states'][number][] = [], startJd = julianDay(parameters.start), stepDays = step(parameters, code) / 24
  for (let at = 0; at < table.length; at = row.lastIndex) {
    row.lastIndex = at
    const found = row.exec(table)
    if (!found) throw new MalformedSource('Unreadable sample')
    need(Math.abs(Number(found[1]) - startJd - states.length * stepDays) < 1e-6, 'time of a sample')
    states.push(found.slice(2, 8).map(value => Number(value) * 1000 + 0) as unknown as EphemerisDocument['states'][number])
  }
  need(states.length === samples(parameters, code), 'number of samples')
  return { schema: 1, kind: 'ephemeris', body: bodyId(code), center: 'solar-system-barycentre', frame: 'icrf', scale: 'tdb', model, startJd, stepS: stepDays * 86_400, states }
}

/** Mass and mean radius from the text about the body. It is written by hand for each body, so what is not clearly there stays unknown. */
export function physicalValues(result: string): CatalogRecord['quantities'] {
  const text = result.split('Ephemeris /')[0]!
  const gm = /\bGM(?: \(planet\))?,? *\(?km\^3\/s\^2\)? *= *(\d+(?:\.\d+)?)/.exec(text)?.[1] ?? /\bGM= *(\d+(?:\.\d+)?)/.exec(text)?.[1]
  const radius = /\bmean radius,? *\(?km\)? *= *(\d+(?:\.\d+)?)(?: *\+- *(\d+(?:\.\d+)?))?/i.exec(text) ?? /^ *Radius \(km, IAU2015\) *= *(\d+(?:\.\d+)?)(?: *\+- *(\d+(?:\.\d+)?))?/m.exec(text) ?? /\bRAD= *(\d+(?:\.\d+)?)/.exec(text)
  const size = Number(radius?.[1]) * 1000, error = Number(radius?.[2]) * 1000
  return { ...(Number(gm) > 0 && { massKg: quantity(Number(gm) * 1e9 / G, 'inferred', gravityModel) }),
    ...(size > 0 && { radiusM: quantity(size, 'observed', source, error > 0 ? [size - error, size + error] : null) }) }
}

/** The Solar System from Horizons of JPL: exact samples for a stretch of time, one request for each body. */
export const horizonsAdapter: Adapter<HorizonsParameters> = {
  id: 'jpl-horizons-vectors-v1', provider: 'jpl-ssd', hosts: ['ssd.jpl.nasa.gov'], minimumIntervalMs: 2000,
  source: { id: source, release: 'horizons', attribution: 'NASA/JPL Solar System Dynamics, Horizons. https://ssd.jpl.nasa.gov/horizons/', use: 'unreviewed' },
  models: [gravityModel, SOLAR_MOTION.id],
  check(value) {
    const { start, stop, bodies = inventory.map(([code]) => code), stepHours, ...rest } = value as HorizonsParameters
    const day = (date: unknown) => typeof date === 'string' && /^\d{4}-\d\d-\d\d$/.test(date) && Number.isFinite(julianDay(date)) && new Date(date).toISOString().startsWith(date)
    if (Object.keys(rest).length || !day(start) || !day(stop) || start >= stop || !Array.isArray(bodies) || !bodies.length || new Set(bodies).size !== bodies.length ||
        stepHours !== undefined && !(Number.isInteger(stepHours) && stepHours >= 1 && stepHours <= 240)) throw Error('Horizons import needs a start, a later stop, and known bodies')
    const parameters: HorizonsParameters = { start, stop, bodies, ...(stepHours !== undefined && { stepHours }) }
    if (!bodies.includes('10')) throw Error('Horizons import needs the Sun')
    for (const code of bodies) {
      const count = samples(parameters, code), { parent } = entry(code)
      if (!Number.isInteger(count) || count < 2 || count > maximumSamples) throw Error('The steps of a Horizons import do not fit its time')
      if (parent && !bodies.includes(parent)) throw Error('Horizons import needs the body that another one goes around')
    }
    return parameters
  },
  first: '0',
  request(parameters, cursor) {
    const code = parameters.bodies[Number(cursor)]!
    return { url: 'https://ssd.jpl.nasa.gov/api/horizons.api?' + new URLSearchParams({ format: 'json', COMMAND: `'${code}'`, CENTER: "'500@0'", EPHEM_TYPE: "'VECTORS'", START_TIME: `'${parameters.start}'`, STOP_TIME: `'${parameters.stop}'`,
      STEP_SIZE: `'${step(parameters, code)}h'`, OUT_UNITS: "'KM-S'", REF_PLANE: "'FRAME'", VEC_TABLE: "'2'" }).toString() }
  },
  read(body, cursor, parameters) {
    const result = answer(body), code = parameters.bodies[Number(cursor)]!, next = Number(cursor) + 1
    return { rows: result === null ? 0 : parse(result, code, parameters).states.length, next: next < parameters.bodies.length ? String(next) : null }
  },
  async assemble(pages, parameters) {
    const records = new Map<string, CatalogRecord>(), documents: string[] = [], ephemerides: EphemerisReference[] = [], issues: Issue[] = [], alias = (id: string) => [{ source: 'jpl-horizons', release: 'naif', id }]
    const system: CatalogRecord = { schema: 1, ...noDetails, id: SYSTEM, kind: 'system', systemId: SYSTEM, parentId: null, name: 'Solar System', basis: 'observed', aliases: alias('0'),
      // The frame is defined by the place of the Sun, so this one is not a measurement.
      state: { frame, epoch: REFERENCE_EPOCH, position: SUN, velocityMps: SOLAR_MOTION.velocityMps, basis: 'authored', from: SOLAR_MOTION.id, errorM: null } }
    const found = new Map(pages.map(({ cursor, text }) => [parameters.bodies[Number(cursor)]!, answer(text)]))
    // A body comes after the one that it goes around, whatever the order of the request.
    for (const [code] of inventory) {
      const result = found.get(code)
      if (result === undefined) continue
      const { name, kind, parent } = entry(code)
      if (result === null) { issues.push({ id: bodyId(code), outcome: 'unplaced', reason: 'no_ephemeris_for_this_time' }); continue }
      if (parent && !records.has(parent)) { issues.push({ id: bodyId(code), outcome: 'unplaced', reason: 'parent_without_ephemeris' }); continue }
      const document = canonicalJson(parse(result, code, parameters))
      documents.push(document)
      ephemerides.push({ body: bodyId(code), fromJd: julianDay(parameters.start), toJd: julianDay(parameters.stop), digest: sha256(document) })
      records.set(code, { schema: 1, ...noDetails, id: bodyId(code), kind, systemId: SYSTEM, parentId: parent ? bodyId(parent) : SYSTEM, name, basis: 'observed', aliases: alias(code), quantities: physicalValues(result) })
    }
    return { records: records.size ? [system, ...records.values()] : [], issues, documents, ephemerides }
  },
}
