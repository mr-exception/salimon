import { STABILIZER_ID } from '../crafting/equipment.ts'
import { bodyOf, spinOn, type Hull, type Turning } from '../flight/spin.ts'
import type { StabilizerProgram } from '../gameplay-network/protocol.ts'
import type { PowerLedger } from '../power/powerLedger.ts'
import { add, cross, length, scale, type Vec3 } from '../world/vector.ts'
import { stepRemoteStabilization, type MountProof, type RemoteProgram, type RemoteRating } from './remote-stabilization.ts'
import { zero } from './rigid-body.ts'

/** One stabilizer: a short boom with two opposed nozzles at each end, clamped to a hull. It only turns the hull and never pushes it away. */
export const STABILIZER = {
  definitionId: STABILIZER_ID,
  maxWatts: 500,
  /** Turning force of each watt, from half of the thrust at each end of a 4 m boom. */
  leverM: 2,
  /** Energy that wears a new unit out. */
  lifeJ: 2_000_000,
  points: 1_000,
  /** From the centre of the ship that sends it to the mount. The same reach powers it. */
  rangeM: 60,
  /** What sending one unit over takes from the Core. */
  deployJ: 10_000,
} as const

/** Clamps on the hull of a Scout, beside the cabin and away from its port: across and aft from the centre, on the roof. */
export const SCOUT_MOUNTS: Readonly<Record<string, Vec3>> = {
  'bow-port': [-3, -4, 2], 'bow-starboard': [3, -4, 2], 'aft-port': [-3, 3, 2], 'aft-starboard': [3, 3, 2],
}

/** What the units do. `stop` ends every turn, `match` turns the ship along with the station, `align` turns it like the ship that sent them,
 * and `maintain` keeps it so until someone ends it. */
export type { StabilizerProgram }

export interface UnitCondition {
  readonly id: string
  readonly mount: string
  /** Exact durability as a reduced fraction. */
  readonly remaining: string
}

/** A ship slower than this counts as steady. It would take days to turn once. */
export const STEADY_RAD_PER_S = 1e-6

const arms: readonly Vec3[] = [[1, 0, 0], [0, 1, 0], [0, 0, 1]]
/** Both directions about each axis of the hull. A pair of nozzles gives no net push. */
const modes = arms.flatMap((_, axis) => [1, -1].map(sign => {
  const arm = arms[(axis + 1) % 3]!, push = scale(arms[(axis + 2) % 3]!, sign / 2)
  return [{ offsetM: scale(arm, STABILIZER.leverM), forceNPerWatt: push }, { offsetM: scale(arm, -STABILIZER.leverM), forceNPerWatt: scale(push, -1) }]
}))

function ratingFor(kind: RemoteProgram['kind'], units: number): RemoteRating {
  const turning = kind === 'stop' || kind === 'match'
  return { revision: 'scout-stabilizer:v1', maxAttached: Object.keys(SCOUT_MOUNTS).length, deploymentRangeM: STABILIZER.rangeM, maxWatts: STABILIZER.maxWatts,
    // Durability is the only limit of use.
    poweredTicks: Number.MAX_SAFE_INTEGER, wearPerQ: `1/${STABILIZER.lifeJ * 60 / STABILIZER.points}`, priority: 2,
    orientationGain: 0.01 * Math.sqrt(units), rateTolerance: turning ? STEADY_RAD_PER_S : 2e-5, angleTolerance: 0.1 * Math.PI / 180 }
}

export interface StabilizedShip {
  readonly hull: Turning
  readonly units: readonly UnitCondition[]
  readonly power: PowerLedger
  readonly status: ReturnType<typeof stepRemoteStabilization>['status']
}

/** Run the units of one origin on a freely turning ship for one tick. The energy comes from the origin's Core. */
export function stabilize({ hull, massKg, units, program, like, turn = zero, power, tick, delivered = 1 }: {
  readonly hull: Turning; readonly massKg: number; readonly units: readonly UnitCondition[]; readonly program: StabilizerProgram
  /** How the ship that sent them points. */
  readonly like: Hull
  /** The turn to match. */
  readonly turn?: Vec3
  readonly power: PowerLedger; readonly tick: string
  /** Real thrust for each watt, for the study. */
  readonly delivered?: number
}): StabilizedShip {
  const targetId = 'target', frameId = 'orbit', referenceId = 'reference', body = bodyOf(hull, massKg)
  const axes = { heading: [0, 0, 1], up: [0, 1, 0] } as const
  const remote: RemoteProgram = program === 'stop' ? { kind: program, targetId } : program === 'match' ? { kind: program, targetId, referenceId }
    : { kind: program, targetId, referenceId, relative: axes }
  const { module, power: left, status, wrench } = stepRemoteStabilization({ tick, rating: ratingFor(program, units.length),
    module: { id: 'module', originShip: 'origin', ratingRevision: 'scout-stabilizer:v1', tick: String(BigInt(tick) - 1n), program: remote,
      units: units.map(({ id, mount, remaining }) => ({ id, durability: remaining, poweredTicks: 0, custody: { kind: 'mounted', targetId, mountId: mount, frameId } })) },
    target: { id: targetId, frameId, kind: 'ship', tick, permitted: true, body, external: { forceN: zero, torqueNm: zero } },
    reference: { id: referenceId, tick, frameId, heading: like.heading, up: like.aft, omega: program === 'match' ? turn : zero },
    mounts: units.map(({ id, mount }): MountProof => ({ unitId: id, targetId, mountId: mount, frameId, tick, condition: 'operational', derating: 1, allowed: true, modes })),
    power, otherLoads: [], generation: { maxWatts: 0, availableQ: 0 } }, { kind: 'continue', targetId })
  const worn = new Map(module.units.map(({ id, durability }) => [id, durability]))
  return { hull: spinOn(hull, massKg, 1 / 60, scale(wrench.torqueNm, delivered)), power: left.state, status,
    units: units.map(unit => ({ ...unit, remaining: worn.get(unit.id)! })) }
}

/** Where a mount is in space. */
export const mountAt = (positionM: Vec3, { heading, aft }: Hull, mount: string): Vec3 => {
  const [x, y, z] = SCOUT_MOUNTS[mount]!, right = cross(heading, aft)
  return add(positionM, add(add(scale(right, x), scale(aft, y)), scale(heading, z)))
}
export const isSteady = (spin: Vec3 | undefined) => spin === undefined || length(spin) <= STEADY_RAD_PER_S
