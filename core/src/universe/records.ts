import { canonicalDigest, isDigest, isName } from './canonical'
import { frame, isGalacticPosition, type GalacticPosition } from './coordinates'
import type { Vec3 } from '../world/vector'

/** How a value is known. Only `observed` came from an instrument. `inferred` follows from observations and a model,
 * `authored` was decided by a person, and `fictional` was drawn by a published recipe. */
export const bases = ['observed', 'inferred', 'authored', 'fictional'] as const
export type Basis = typeof bases[number]
export const kinds = ['system', 'star', 'planet', 'moon', 'minor', 'station'] as const
export type BodyKind = typeof kinds[number]

/** The unit belongs to the name, so that no value travels without it. */
export const quantityNames = ['massKg', 'minimumMassKg', 'radiusM', 'temperatureK', 'luminosityW', 'ageS', 'metallicityDex', 'surfacePressurePa', 'apparentMagnitudeG', 'distanceM',
  // What is known of an orbit when its plane or its phase is not.
  'semiMajorAxisM', 'orbitalPeriodS', 'eccentricity', 'inclinationRad', 'periapsisArgumentRad', 'periapsisTimeJd',
  // The star in the same published solution. It is kept with the planet, because another paper can give the same star another mass.
  'hostMassKg', 'hostRadiusM',
  // What a telescope measured, at the epoch of its release.
  'rightAscensionDeg', 'declinationDeg', 'parallaxMas', 'properMotionRaMasPerYr', 'properMotionDecMasPerYr', 'radialVelocityMps'] as const
export type QuantityName = typeof quantityNames[number]
const signed = new Set<QuantityName>(['metallicityDex', 'apparentMagnitudeG', 'periapsisArgumentRad',
  'declinationDeg', 'parallaxMas', 'properMotionRaMasPerYr', 'properMotionDecMasPerYr', 'radialVelocityMps'])
const positive = new Set<QuantityName>(['massKg', 'minimumMassKg', 'radiusM', 'distanceM', 'semiMajorAxisM', 'orbitalPeriodS', 'periapsisTimeJd', 'hostMassKg', 'hostRadiusM'])

export interface Quantity {
  readonly value: number
  readonly basis: Basis
  /** The source of an observation, or the model or document that the value comes from. */
  readonly from: string
  /** One standard error down and up as published, or the interval of a model. Null is not known. */
  readonly interval: readonly [low: number, high: number] | null
  /** The source gives only a bound. */
  readonly limit?: 'upper' | 'lower'
}

export interface Epoch { readonly day: number; readonly nanos: number; readonly scale: 'tt' }

/** An elliptic orbit at its epoch. The axes point to the periapsis, along the motion there, and out of the plane. */
export interface Orbit {
  readonly semiMajorAxisM: number
  readonly eccentricity: number
  readonly periodS: number
  /** Mean anomaly at the epoch. */
  readonly meanAnomalyRad: number
  readonly axes: readonly [Vec3, Vec3]
  readonly epoch: Epoch
  readonly basis: Basis
  readonly from: string
}

/** How a body turns. The reference points from its centre through its first meridian at the epoch. */
export interface Rotation { readonly axis: Vec3; readonly reference: Vec3; readonly periodS: number; readonly epoch: Epoch; readonly basis: Basis; readonly from: string }

/** Where a system is in the galaxy at its epoch, and how fast it goes. A missing velocity was not measured. */
export interface GalacticState {
  readonly frame: typeof frame
  readonly epoch: Epoch
  readonly position: GalacticPosition
  readonly velocityMps: Vec3 | null
  readonly basis: Basis
  readonly from: string
  /** One standard error of the place, where its source gives one. */
  readonly errorM: number | null
}

/** The name of a body in a source. Its release belongs to it, because another release can use the same name for something else. */
export interface Alias { readonly source: string; readonly release: string; readonly id: string }

/** One body or system of one layer. It never changes once its layer is published. */
export interface CatalogRecord {
  readonly schema: 1
  readonly id: string
  readonly kind: BodyKind
  /** The system itself for a system. */
  readonly systemId: string
  /** What it goes around. A system has none. */
  readonly parentId: string | null
  readonly name: string | null
  /** How it is known that this body exists at all. */
  readonly basis: Basis
  readonly aliases: readonly Alias[]
  /** Only a system has a place in the galaxy. Everything else has an orbit, or nothing if that is not known. */
  readonly state: GalacticState | null
  readonly orbit: Orbit | null
  readonly rotation?: Rotation
  readonly quantities: Readonly<Partial<Record<QuantityName, Quantity>>>
  /** Independent seeds of its detailed worlds, as decimal 64-bit integers. */
  readonly seeds: Readonly<Record<string, string>>
  /** Documents that were published about it, such as the ground of a starting planet. */
  readonly documents: readonly { readonly kind: string; readonly revision: string; readonly digest: string }[]
}

const idPattern = /^(?:salimon-fiction|salimon-real|salimon-station):[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)*$/
/** Bodies of the published worlds keep the name that saved games already use. */
const legacyStation = /^[a-z0-9]+(?:-[a-z0-9]+)*-orbital-\d+$/
export const isBodyId = (id: unknown): id is string => typeof id === 'string' && id.length <= 128 && (idPattern.test(id) || legacyStation.test(id))
export const aliasKey = ({ source, release, id }: Alias) => JSON.stringify([source, release, id])
const largestSeed = 2n ** 64n

const plain = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)
const exactly = (value: unknown, names: readonly string[], optional: readonly string[] = []) =>
  plain(value) && names.every(name => Object.hasOwn(value, name)) && Object.keys(value).every(name => names.includes(name) || optional.includes(name))
const finite = (vector: unknown): vector is Vec3 => Array.isArray(vector) && vector.length === 3 && vector.every(Number.isFinite)
export const isEpoch = (epoch: Epoch) => exactly(epoch, ['day', 'nanos', 'scale']) && epoch.scale === 'tt' && Number.isSafeInteger(epoch.day) && Math.abs(epoch.day) <= 3_000_000 &&
  Number.isSafeInteger(epoch.nanos) && epoch.nanos >= 0 && epoch.nanos < 86_400_000_000_000
const origin = ({ basis, from }: { readonly basis: Basis; readonly from: string }) => bases.includes(basis) && isName(from)

function quantityProblem(name: string, quantity: Quantity): string | undefined {
  if (!quantityNames.includes(name as QuantityName)) return 'unknown quantity ' + name
  if (!exactly(quantity, ['value', 'basis', 'from', 'interval'], ['limit']) || !origin(quantity)) return 'origin of ' + name
  const { value, interval, limit } = quantity
  if (!Number.isFinite(value) || !signed.has(name as QuantityName) && value < 0 || positive.has(name as QuantityName) && value === 0 || name === 'eccentricity' && value >= 1) return 'value of ' + name
  if (interval !== null && !(Array.isArray(interval) && interval.length === 2 && interval.every(Number.isFinite) && interval[0]! <= value && value <= interval[1]!)) return 'interval of ' + name
  if (limit !== undefined && limit !== 'upper' && limit !== 'lower') return 'limit of ' + name
  return undefined
}

const perpendicular = (a: Vec3, b: Vec3) => finite(a) && finite(b) && Math.abs(Math.hypot(...a) - 1) <= 1e-9 && Math.abs(Math.hypot(...b) - 1) <= 1e-9 && Math.abs(a[0] * b[0] + a[1] * b[1] + a[2] * b[2]) <= 1e-9
function orbitProblem(orbit: Orbit) {
  if (!exactly(orbit, ['semiMajorAxisM', 'eccentricity', 'periodS', 'meanAnomalyRad', 'axes', 'epoch', 'basis', 'from']) || !origin(orbit) || !isEpoch(orbit.epoch)) return 'orbit'
  const { semiMajorAxisM, eccentricity, periodS, meanAnomalyRad, axes: [a, b] } = orbit
  if (!(semiMajorAxisM > 0 && Number.isFinite(semiMajorAxisM) && periodS > 0 && Number.isFinite(periodS) && eccentricity >= 0 && eccentricity < 1 && Number.isFinite(meanAnomalyRad))) return 'orbit values'
  if (!perpendicular(a, b)) return 'orbit axes'
  return undefined
}

function rotationProblem(rotation: Rotation) {
  const { axis, reference, periodS, epoch } = rotation
  return exactly(rotation, ['axis', 'reference', 'periodS', 'epoch', 'basis', 'from']) && origin(rotation) && isEpoch(epoch) && Number.isFinite(periodS) && periodS > 0 && perpendicular(axis, reference) ? undefined : 'rotation'
}
function stateProblem(state: GalacticState) {
  return exactly(state, ['frame', 'epoch', 'position', 'velocityMps', 'basis', 'from', 'errorM']) && origin(state) && state.frame === frame && isEpoch(state.epoch) &&
    isGalacticPosition(state.position) && (state.velocityMps === null || finite(state.velocityMps) && Math.hypot(...state.velocityMps) < 3e6) &&
    (state.errorM === null || Number.isFinite(state.errorM) && state.errorM >= 0) ? undefined : 'state'
}

/** Refuse a record that could not be told apart, placed or traced back later. */
export function checkRecord(record: CatalogRecord): CatalogRecord {
  const fail = (what: string): never => { throw Error(`Invalid catalog record ${String(record?.id).slice(0, 128)}: ${what}`) }
  if (!exactly(record, ['schema', 'id', 'kind', 'systemId', 'parentId', 'name', 'basis', 'aliases', 'state', 'orbit', 'quantities', 'seeds', 'documents'], ['rotation'])) fail('fields')
  const { schema, id, kind, systemId, parentId, name, basis, aliases, state, orbit, rotation, quantities, seeds, documents } = record
  if (schema !== 1 || !isBodyId(id) || !isBodyId(systemId) || !kinds.includes(kind) || !bases.includes(basis)) fail('identity')
  if (name !== null && !(typeof name === 'string' && name.length > 0 && name.length <= 128)) fail('name')
  // A fictional body never carries the name of an observed one, and an observed one always can be traced back.
  if (id.startsWith('salimon-fiction:') ? basis === 'observed' || aliases.length > 0 : id.startsWith('salimon-real:') && (basis === 'fictional' || !aliases.length)) fail('basis')
  if (kind === 'system' ? systemId !== id || parentId !== null || !state || orbit !== null : systemId === id || !isBodyId(parentId) || parentId === id || state !== null) fail('place in its system')
  if (rotation && kind === 'system') fail('rotation')
  if (new Set(aliases.map(aliasKey)).size !== aliases.length || !aliases.every(alias => exactly(alias, ['source', 'release', 'id']) && isName(alias.source) && isName(alias.release) &&
      typeof alias.id === 'string' && alias.id.length > 0 && alias.id.length <= 128)) fail('aliases')
  if (!plain(quantities) || !plain(seeds)) fail('quantities')
  const problem = (state && stateProblem(state)) ?? (orbit && orbitProblem(orbit)) ?? (rotation && rotationProblem(rotation)) ?? Object.entries(quantities).map(([key, quantity]) => quantityProblem(key, quantity)).find(Boolean)
  if (problem) fail(problem)
  const values = Object.entries(seeds)
  if (!values.every(([domain, seed]) => isName(domain) && /^(0|[1-9]\d{0,19})$/.test(seed) && BigInt(seed) < largestSeed) || new Set(Object.values(seeds)).size !== values.length) fail('seeds')
  if (!documents.every(document => exactly(document, ['kind', 'revision', 'digest']) && isName(document.kind) && isName(document.revision) && isDigest(document.digest))) fail('documents')
  return record
}

export const recordDigest = (record: CatalogRecord) => canonicalDigest('record', record)
/** Midnight at the start of 2026, when the published places and motions are true. */
export const REFERENCE_EPOCH: Epoch = Object.freeze({ day: 20_454, nanos: 69_184_000_000, scale: 'tt' })
export const quantity = (value: number, basis: Basis, from: string, interval: Quantity['interval'] = null): Quantity => ({ value, basis, from, interval })
export const noDetails = { name: null, aliases: [], state: null, orbit: null, quantities: {}, seeds: {}, documents: [] } as const
