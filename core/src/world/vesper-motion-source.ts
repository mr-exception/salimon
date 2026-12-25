import { add, scale, type Vec3 } from './vector.ts'

const worldDigest = 'e2bfc551786763078fbe8f48dff0cd71813da7786eb39a6906ba19541fd87bef'
const motionDigest = '60aa4ab68e422d640ee0dfed0f8698698e426a936ba314762694f6af6cd6a781'
const G = 6.67430e-11
const dayNanos = 86_400_000_000_000

interface TtEpoch {
  readonly day: number
  readonly nanos: number
  readonly scale: 'tt'
}

interface MotionPublication {
  readonly world_sha256: string
  readonly reference_epoch: TtEpoch
  readonly semi_major_axis_meters: number
  readonly period_seconds: number
  readonly axes: readonly [Vec3, Vec3, Vec3]
  readonly axial_spin_rps: Vec3
  readonly star_mass_kg: number
  readonly planet_mass_kg: number
  readonly star_radius_meters: number
  readonly planet_radius_meters: number
  readonly surface_pressure_pascals: number
}

interface WorldPublication {
  readonly revision: string
  readonly planet: { readonly id: string }
  readonly star: { readonly id: string }
  readonly physical: { readonly radius_meters: number }
  readonly arrival: {
    readonly ship_tangent_xz_meters: readonly [number, number]
    readonly traveler_tangent_xz_meters: readonly [number, number]
    readonly ship_clearance_radius_meters: number
  }
  readonly resources: {
    readonly outcrops: readonly { readonly id: string; readonly material: string;
      readonly tangent_xz_meters: readonly [number, number]; readonly initial_mass_kg: number }[]
  }
  readonly terrain: {
    readonly algorithm_version: number
    readonly ridge_height_meters: number
    readonly ridge_frequency: number
    readonly landing_cap_radius_meters: number
    readonly transition_width_meters: number
  }
}

async function readPinned<T>(bytes: string, expected: string): Promise<T> {
  // The native publication hashes the compact bytes without the file's final newline.
  const content = bytes.endsWith('\n') ? bytes.slice(0, -1) : bytes
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(content))
  const digest = Array.from(new Uint8Array(hash), value => value.toString(16).padStart(2, '0')).join('')
  if (digest !== expected) throw new Error('Unverified canonical Vesper publication')
  return JSON.parse(content) as T
}

function normalizeTerrainDirection([x, y, z]: Vec3): Vec3 {
  const max = Math.max(Math.abs(x), Math.abs(y), Math.abs(z))
  if (!Number.isFinite(max) || max === 0) throw new RangeError('Invalid Vesper terrain direction')
  const a = x / max, b = y / max, c = z / max
  const norm = Math.sqrt((a * a + b * b) + c * c)
  return [a / norm, b / norm, c / norm]
}

function vesperTerrain(world: WorldPublication, verifiedBytes: string) {
  const terrain = world.terrain
  // The pinned v1 JSON encodes this u64 as an unquoted decimal. Never use JSON.parse's rounded value.
  const seedDigits = /"terrain":\{"algorithm_version":1,"seed":(0|[1-9]\d{0,19}),/.exec(verifiedBytes)?.[1]
  if (terrain.algorithm_version !== 1 || seedDigits === undefined) throw new Error('Unsupported Vesper terrain publication')
  const seed = BigInt(seedDigits)
  if (seed > 0xffff_ffff_ffff_ffffn) throw new Error('Invalid Vesper terrain seed')

  const radiusM = world.physical.radius_meters
  const ridgeHeightM = terrain.ridge_height_meters
  const frequency = terrain.ridge_frequency
  const widthM = terrain.transition_width_meters
  const phase = Number(seed >> 32n) / 4_294_967_296

  // Archived U11 starting_system.rs height and surface_point in body-local +X/+Y north/+Z axes.
  function elevationM(direction: Vec3): number {
    const [x, y, z] = normalizeTerrainDirection(direction)
    const northOffset = y - 1
    const chord = radiusM * Math.sqrt((x * x + z * z) + northOffset * northOffset)
    const taper = Math.max(0, Math.min(1, (chord - terrain.landing_cap_radius_meters) / widthM))
    const smooth = (taper * taper) * (3 - 2 * taper)
    const remainder = ((x + 0.5 * z) * frequency + phase) % 1
    const wave = 1 - Math.abs(2 * (remainder < 0 ? remainder + 1 : remainder) - 1)
    return (ridgeHeightM * wave) * smooth
  }

  /** The point of the ground in a direction from the planet's centre. */
  function groundM(direction: Vec3): Vec3 {
    const outward = normalizeTerrainDirection(direction)
    return scale(outward, radiusM + elevationM(outward))
  }

  return {
    seed,
    radiusM,
    elevationBoundsM: [0, ridgeHeightM] as const,
    // Native collision.rs bound for radial clearance in the uncertain shell at radius >= radiusM.
    radialClearanceLipschitz: 1 + ridgeHeightM * (2 * frequency * Math.sqrt(1.25) / radiusM + 1.5 / widthM),
    elevationM,
    groundM,
    surfacePointM([x, z]: readonly [number, number]): Vec3 {
      if (!Number.isFinite(x) || !Number.isFinite(z) || Math.hypot(x, z) > 1_000) {
        throw new RangeError('Outside Vesper north-pole terrain chart')
      }
      return groundM([x, radiusM, z])
    },
  }
}

/** Read-only analytic gravity, motion and radial terrain inputs. */
export async function openVesperMotionSource(worldBytes: string, motionBytes: string,
  referenceDigests = { worldDigest, motionDigest }) {
  const { worldDigest, motionDigest } = referenceDigests
  const [world, motion] = await Promise.all([
    readPinned<WorldPublication>(worldBytes, worldDigest), readPinned<MotionPublication>(motionBytes, motionDigest),
  ])
  if (motion.world_sha256 !== worldDigest) throw Error('Canonical motion does not match world')
  const reference = motion.reference_epoch
  const [axisX, axisZ] = motion.axes
  const angular = 2 * Math.PI / motion.period_seconds
  const radius = motion.semi_major_axis_meters
  // Seconds relative to the pinned TT reference, in the translating zero-spin axes.
  function sampleOffset(epochS: number) {
    const remainder = epochS % motion.period_seconds
    const phase = (remainder < 0 ? remainder + motion.period_seconds : remainder) / motion.period_seconds * (2 * Math.PI)
    const cosine = Math.cos(phase), sine = Math.sin(phase)
    const originM = add(scale(axisX, radius * cosine), scale(axisZ, radius * sine))
    const originVelocityMps = add(scale(axisX, -radius * angular * sine), scale(axisZ, radius * angular * cosine))
    return {
      // System-local inertial origin and transport terms, as in the native translating axes.
      originM,
      originVelocityMps,
      originAccelerationMps2: scale(originM, -angular * angular),
      bodies: [
        { id: world.planet.id, centerM: [0, 0, 0] as Vec3, radiusM: motion.planet_radius_meters,
          muM3PerS2: G * motion.planet_mass_kg },
        { id: world.star.id, centerM: scale(originM, -1), radiusM: motion.star_radius_meters,
          muM3PerS2: G * motion.star_mass_kg },
      ],
    }
  }
  function checkTtOffsetS(epochS: number) {
    const fromMidnightS = epochS + reference.nanos * 1e-9
    if (!Number.isFinite(epochS) || fromMidnightS < (-3_000_000 - reference.day) * 86_400 ||
        fromMidnightS >= (3_000_001 - reference.day) * 86_400) {
      throw new RangeError('Invalid Vesper TT offset')
    }
  }
  const terrain = vesperTerrain(world, worldBytes)
  return {
    arrivalOutcrop(id: string) {
      const outcrop = world.resources.outcrops.find(entry => entry.id === id)
      if (!outcrop) return undefined
      const initialGrams = outcrop.initial_mass_kg * 1000
      if (!Number.isSafeInteger(initialGrams) || initialGrams <= 0) throw Error('Invalid published outcrop mass')
      return { id, material: outcrop.material, initialGrams, positionM: terrain.surfacePointM(outcrop.tangent_xz_meters) }
    },
    worldRevision: world.revision,
    worldDigest,
    motionDigest,
    terrain,
    referenceEpoch: { ...reference },
    axialSpinRadPerS: [...motion.axial_spin_rps],
    surfacePressurePa: motion.surface_pressure_pascals,
    arrival: {
      bodyId: world.planet.id,
      shipTangentXZMetres: [...world.arrival.ship_tangent_xz_meters] as [number, number],
      travelerTangentXZMetres: [...world.arrival.traveler_tangent_xz_meters] as [number, number],
      shipClearanceRadiusM: world.arrival.ship_clearance_radius_meters,
      authoredCapRadiusM: world.terrain.landing_cap_radius_meters,
    },
    sample(epoch: TtEpoch) {
      if (epoch.scale !== 'tt' || !Number.isSafeInteger(epoch.day) || Math.abs(epoch.day) > 3_000_000 ||
          !Number.isSafeInteger(epoch.nanos) || epoch.nanos < 0 || epoch.nanos >= dayNanos) {
        throw new RangeError('Invalid Vesper TT epoch')
      }
      const elapsedNs = BigInt(epoch.day - reference.day) * BigInt(dayNanos) + BigInt(epoch.nanos - reference.nanos)
      return sampleOffset(Number(elapsedNs) * 1e-9)
    },
    checkTtOffsetS,
    sampleTtOffsetS(epochS: number) {
      checkTtOffsetS(epochS)
      return sampleOffset(epochS)
    },
  }
}
