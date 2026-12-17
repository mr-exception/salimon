import { add, scale, type Vec3 } from '../math.ts'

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
  readonly arrival: {
    readonly ship_tangent_xz_meters: readonly [number, number]
    readonly traveler_tangent_xz_meters: readonly [number, number]
    readonly ship_clearance_radius_meters: number
  }
  readonly terrain: { readonly landing_cap_radius_meters: number }
}

async function readPinned<T>(bytes: string, expected: string): Promise<T> {
  // The native publication hashes the compact bytes without the file's final newline.
  const content = bytes.endsWith('\n') ? bytes.slice(0, -1) : bytes
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(content))
  const digest = Array.from(new Uint8Array(hash), value => value.toString(16).padStart(2, '0')).join('')
  if (digest !== expected) throw new Error('Unverified canonical Vesper publication')
  return JSON.parse(content) as T
}

/** Read-only analytic kinematics and gravity-source inputs. Terrain and swept contact require a separate adapter. */
export async function openVesperMotionSource(worldBytes: string, motionBytes: string) {
  const [world, motion] = await Promise.all([
    readPinned<WorldPublication>(worldBytes, worldDigest), readPinned<MotionPublication>(motionBytes, motionDigest),
  ])
  const reference = motion.reference_epoch
  const [axisX, axisZ] = motion.axes
  const angular = 2 * Math.PI / motion.period_seconds
  const radius = motion.semi_major_axis_meters
  return {
    worldRevision: world.revision,
    worldDigest,
    motionDigest,
    referenceEpoch: { ...reference },
    axialSpinRadPerS: [...motion.axial_spin_rps],
    surfacePressurePa: motion.surface_pressure_pascals,
    arrival: {
      bodyId: world.planet.id,
      shipTangentXZMetres: [...world.arrival.ship_tangent_xz_meters],
      travelerTangentXZMetres: [...world.arrival.traveler_tangent_xz_meters],
      shipClearanceRadiusM: world.arrival.ship_clearance_radius_meters,
      authoredCapRadiusM: world.terrain.landing_cap_radius_meters,
    },
    sample(epoch: TtEpoch) {
      if (epoch.scale !== 'tt' || !Number.isSafeInteger(epoch.day) || Math.abs(epoch.day) > 3_000_000 ||
          !Number.isSafeInteger(epoch.nanos) || epoch.nanos < 0 || epoch.nanos >= dayNanos) {
        throw new RangeError('Invalid Vesper TT epoch')
      }
      const elapsedNs = BigInt(epoch.day - reference.day) * BigInt(dayNanos) + BigInt(epoch.nanos - reference.nanos)
      const remainder = Number(elapsedNs) * 1e-9 % motion.period_seconds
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
    },
  }
}
